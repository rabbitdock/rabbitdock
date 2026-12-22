// Media's downloads, one at a time, of a format of a URL that was checked, into the library.
//
// Each download has a folder of its own in Media's cache, where yt-dlp puts the file and its parts,
// with a journal of how far the download got, see Journal, which no backup holds, since the cache
// never goes in one. Once yt-dlp is done, Media reads the file for its SHA-256 and moves it into the
// library under its name, see naming.ts, with moveNew, which never replaces a file, so a name that
// is taken gets the next number. When the library is on another volume than the cache, the file is
// first copied beside its name, and the copy, read back from the disk, has to have the SHA-256
// before it moves. Only then is the download in the library, and in the database. A file that cannot
// reach the library, like when its drive is gone, waits in the cache until the user tries again or
// discards it, also after the app starts again, and another try goes on only while the file still
// has the SHA-256.
//
// The journal notes each move before it starts, see moveOutcome, and each copy once Media made it,
// which Media alone removes. A copy that the app stopped right as it made it, before the journal
// said so, or that an uninstall stopped, which takes the cache with it, stays in the library, since
// nothing tells it for Media's then. A download's files go only once the processes of yt-dlp are
// confirmed gone, and what cannot go now, or a journal that cannot be written, stays for the next
// start, see recover. A later version of Media reads the journals that an earlier one left, so they
// only gain fields.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, statSync } from 'node:fs'
import { open, rm, statfs } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { Database, ModuleProcess, SqlValue } from '@rabbitdock/contract'
import { sizeOf, type ActiveDownload, type DownloadResult, type DownloadsState } from '../downloads'
import { formatSelector, type Inspected } from '../formats'
import { downloadArgs, lineReader, parseLine } from './download-run'
import { failureOf, type ToolPaths } from './inspect'
import { fileName } from './naming'
import type { Spawn } from './processes'
import { retrying } from './tools'

// Only ever appended, see the migrations in index.ts. Each download that reached the library, an item
// of it, by its path there.
export const DOWNLOADS_MIGRATION = `CREATE TABLE downloads (
    id INTEGER PRIMARY KEY,
    path TEXT NOT NULL UNIQUE,
    url TEXT NOT NULL,
    title TEXT NOT NULL,
    channel TEXT,
    video_id TEXT NOT NULL,
    format TEXT NOT NULL,
    size INTEGER NOT NULL,
    sha256 TEXT NOT NULL,
    downloaded_at TEXT NOT NULL
) STRICT`

// What the library lists of a download besides its file, and what the site alone knows, which nobody
// says again once the video is gone from there, see Inspection in formats.ts. The downloads from
// before have none of it.
export const DETAILS_MIGRATION = `
    ALTER TABLE downloads ADD COLUMN duration INTEGER;
    ALTER TABLE downloads ADD COLUMN height INTEGER;
    ALTER TABLE downloads ADD COLUMN kind TEXT CHECK (kind IN ('video', 'audio'));
    ALTER TABLE downloads ADD COLUMN published_on TEXT;
    ALTER TABLE downloads ADD COLUMN site TEXT;
    ALTER TABLE downloads ADD COLUMN channel_id TEXT;
`

const COLUMNS = ['path', 'url', 'title', 'channel', 'video_id', 'format', 'size', 'sha256', 'downloaded_at', 'duration', 'height', 'kind', 'published_on', 'site', 'channel_id'] as const

// What a download notes in its folder as it goes, so that a start after the app closed or crashed
// in the middle knows what is left, see recover.
interface Journal {
    id: string
    url: string
    title: string
    channel: string | null
    videoId: string
    format: string
    // Of the video, and null for an audio, which has none.
    height: number | null
    // What else the library notes of it, see DETAILS_MIGRATION, which a journal from before has not.
    kind?: 'video' | 'audio'
    duration?: number | null
    publishedOn?: string | null
    site?: string | null
    channelId?: string | null
    // Once yt-dlp is done, the name of its file in the folder, and once Media read it, its size and
    // SHA-256.
    file?: string
    size?: number
    sha256?: string
    // A copy in the library, when that is on another volume, which is Media's own to remove only
    // once it made it.
    copy?: { path: string; made: boolean }
    // The move into the library that a try started, from the file in the cache or the copy.
    move?: { from: string; to: string }
    // Why the file waits in the cache, which only a download that does has.
    reason?: string
    // A download that is over, in the library, canceled or discarded, whose files the next start
    // removes, should they not all go now.
    closed?: true
}

export interface DownloadsOptions {
    cacheDir: string
    database: Database
    emit(state: DownloadsState): void
    // Hears of each download that reached the library, once the database has it.
    saved?(): void
    spawn: Spawn
    moveNew(from: string, to: string): Promise<void>
    // Where the tools are, or why they cannot run now, see paths in tools.ts.
    toolPaths(): ToolPaths
    // The library, or why it cannot take a file now.
    library(): string
    // The bytes free on the volume of a path, and whether two paths are on one volume, which the
    // tests replace.
    freeSpace?(path: string): Promise<number>
    sameVolume?(a: string, b: string): boolean
    // How often the progress of finishing, which reads the file, goes to the page at most.
    finishingUpdateMs?: number
}

interface Job {
    journal: Journal
    view: ActiveDownload
    child?: ModuleProcess
    canceled: boolean
}

// What a step that finds its download canceled throws, whose message nobody sees.
class Canceled extends Error {}

// A name that is taken gets a number, up to this one.
const MAX_ATTEMPTS = 999
const JOURNAL = 'download.json'

export function createDownloads(options: DownloadsOptions) {
    const { cacheDir, database, spawn, moveNew } = options
    const freeSpace = options.freeSpace ?? defaultFreeSpace
    const sameVolume = options.sameVolume ?? defaultSameVolume
    const finishingUpdateMs = options.finishingUpdateMs ?? 250
    const root = join(cacheDir, 'downloads')
    // A download that is noted already, like one that the app closed on before its journal said it was
    // over, is noted again as the item it is.
    const record = database.prepare(`INSERT INTO downloads (${COLUMNS.join(', ')}) VALUES (${COLUMNS.map(() => '?').join(', ')})
        ON CONFLICT (path) DO UPDATE SET ${COLUMNS.map((column) => `${column} = excluded.${column}`).join(', ')}`)
    // Whether an item has this path, in any case, since Windows reads names in any case.
    const itemAt = database.prepare('SELECT 1 FROM downloads WHERE path = ? COLLATE NOCASE')
    let active: Job | undefined
    const waiting = new Map<string, Journal>()
    let last: DownloadResult | null = null
    let recovering = true
    let lastUpdate = 0
    // Whether a yt-dlp that was stopped is not confirmed gone, which may still download and use the
    // tools, so that no other download starts, and no tool updates, see index.ts, until the app starts
    // again.
    let stuck = false

    function state(): DownloadsState {
        return {
            active: active ? { ...active.view } : null,
            waiting: [...waiting.values()].map(({ id, title, reason }) => ({ id, title, reason: reason! })),
            last,
        }
    }

    function changed(): void {
        options.emit(state())
    }

    const folderOf = (id: string) => join(root, id)

    // Writes the journal beside the one before, onto the disk, so that a power cut never leaves it
    // empty, and renames it over it, so that it is always whole. Like each removal below, it goes
    // again a little later while another program holds the file, like an antivirus on Windows.
    async function save(journal: Journal): Promise<void> {
        const path = join(folderOf(journal.id), JOURNAL)
        await retrying(async () => {
            const file = await open(`${path}.new`, 'w')
            try {
                await file.writeFile(JSON.stringify(journal))
                await file.sync()
            } finally {
                await file.close()
            }
            renameSync(`${path}.new`, path)
        })
    }

    // Removes the copy that Media made, and only one it made.
    async function removeCopy(journal: Journal): Promise<void> {
        const copy = journal.copy
        // Stryker disable next-line ObjectLiteral,BooleanLiteral: a copy that was moved is gone already
        if (copy?.made) await retrying(() => rm(copy.path, { force: true }))
        delete journal.copy
    }

    // Removes what the download left, its copy and its folder. What it cannot remove now stays for
    // the next start, see recover.
    async function forget(journal: Journal): Promise<void> {
        try {
            await removeCopy(journal)
            // Stryker disable next-line BooleanLiteral
            await retrying(() => rm(folderOf(journal.id), { recursive: true, force: true }))
        } catch (error) {
            console.warn('Media could not remove what a download left', error)
        }
    }

    // Forgets a download that is over, which the journal says first, so that the next start removes
    // what is left instead of making it wait again, or noting it again.
    async function close(journal: Journal): Promise<void> {
        journal.closed = true
        await tryTo(() => save(journal))
        await forget(journal)
    }

    // Runs a step of a download in the background, and ends the download should the step fail in a
    // way that it does not handle itself, like a journal that cannot be written, so that it never
    // stays running.
    function background(job: Job, step: Promise<void>): void {
        step.catch((error: unknown) => {
            console.warn('A download of Media failed', error)
            if (active === job) end({ id: job.journal.id, title: job.journal.title, outcome: 'failed', error: messageOf(error) })
        })
    }

    // The downloads from before wait for the check of all of them, which may note one in the library
    // and end the download that runs, see recover.
    function refuseWhileRecovering(): void {
        if (recovering) throw new Error('Media is still checking the downloads from before it last closed, so try again in a moment')
    }

    async function start(inspected: Inspected, optionId: unknown): Promise<DownloadsState> {
        refuseWhileRecovering()
        if (stuck) throw new Error('A yt-dlp that Media stopped did not end, so download this video once the app starts again')
        if (active) throw new Error('Media downloads one video at a time, so start this one once the other is done')
        const option = inspected.options.find((candidate) => candidate.id === optionId)
        const selector = option && formatSelector(option.id)
        if (!option || !selector) throw new Error('Choose one of the formats of this video')
        const paths = options.toolPaths()
        const library = options.library()
        const parts = option.id.split('+').length
        const journal: Journal = {
            id: randomUUID(),
            url: inspected.url,
            title: inspected.title,
            channel: inspected.channel,
            videoId: inspected.videoId,
            format: option.id,
            height: option.height,
            kind: option.hasVideo ? 'video' : 'audio',
            duration: inspected.duration,
            publishedOn: inspected.publishedOn,
            site: inspected.site,
            channelId: inspected.channelId,
        }
        // Taken before the checks below wait, so that a second start meanwhile is refused.
        const job: Job = { journal, view: { id: journal.id, title: journal.title, phase: 'downloading', fraction: null, part: parts > 1 ? { index: 1, count: parts } : null, speed: null, eta: null }, canceled: false }
        active = job
        try {
            await checkRoom(option.filesize, parts, library)
            mkdirSync(folderOf(journal.id), { recursive: true })
            await save(journal)
        } catch (error) {
            active = undefined
            await forget(journal)
            throw error
        }
        last = null
        changed()
        background(job, run(job, paths, selector, parts > 1))
        return state()
    }

    // A download whose size yt-dlp knows needs that much free in the cache, twice when a video and an
    // audio are joined beside them, and as much in a library on another volume.
    async function checkRoom(filesize: number | null, parts: number, library: string): Promise<void> {
        if (filesize === null) return
        const cache = filesize * parts
        if ((await freeSpace(cacheDir)) < cache) throw new Error(`Media's cache has less room than this video needs, about ${sizeOf(cache)}`)
        if (!sameVolume(cacheDir, library) && (await freeSpace(library)) < filesize) throw new Error(`The library has less room than this video needs, about ${sizeOf(filesize)}`)
    }

    async function run(job: Job, paths: ToolPaths, selector: string, joined: boolean): Promise<void> {
        const dir = folderOf(job.journal.id)
        const formats = job.journal.format.split('+')
        let file: string | undefined
        let errors = ''
        const onLine = (line: string) => {
            const parsed = parseLine(line)
            if (!parsed) return
            if (parsed.kind === 'progress') {
                const part = formats.length > 1 ? { index: Math.max(formats.indexOf(parsed.format), 0) + 1, count: formats.length } : null
                const fraction = parsed.downloaded !== null && parsed.total ? Math.min(parsed.downloaded / parsed.total, 1) : null
                job.view = { ...job.view, phase: 'downloading', part, fraction, speed: parsed.speed, eta: parsed.eta }
            } else if (parsed.kind === 'processing') {
                job.view = { ...job.view, phase: 'processing', part: null, fraction: null, speed: null, eta: null }
            } else {
                file = parsed.path
            }
            changed()
        }
        const stdout = lineReader(onLine)
        const stderr = lineReader((line) => {
            // Only the end, where yt-dlp says why it failed, which only spares memory.
            // Stryker disable next-line MethodExpression
            errors = `${errors}${line}\n`.slice(-(2 ** 16))
            onLine(line)
        })
        try {
            job.child = await spawn(paths.ytDlp, downloadArgs(paths, dir, selector, joined, job.journal.url), { stdout: (chunk) => stdout.push(chunk), stderr: (chunk) => stderr.push(chunk) })
            // A cancel while yt-dlp was starting.
            if (job.canceled) await job.child.stop()
            // A yt-dlp that was stopped has no exit code.
            const code = await job.child.exited
            stdout.end()
            stderr.end()
            if (code !== 0) throw new Error(failureOf(errors, undefined, 0))
            if (file === undefined || resolve(dirname(file)) !== resolve(dir)) throw new Error('yt-dlp did not say where it put the video')
        } catch (error) {
            const { id, title } = job.journal
            // The files go only once yt-dlp and what it started are confirmed gone, since they may
            // still write there, and else stay for the next start.
            if (!(await stoppedFor(job))) {
                stuck = true
                end({ id, title, outcome: 'failed', error: 'yt-dlp did not end when asked, so its files stay until the app starts again' })
                return
            }
            await forget(job.journal)
            end({ id, title, ...(job.canceled ? { outcome: 'canceled' } : { outcome: 'failed', error: messageOf(error) }) })
            return
        }
        job.journal.file = basename(file)
        job.view = { ...job.view, phase: 'finishing', part: null, fraction: 0, speed: null, eta: null }
        await finish(job)
    }

    // Whether the processes of the download's yt-dlp are gone, which stop confirms again, or there
    // never were any.
    async function stoppedFor(job: Job): Promise<boolean> {
        // Stryker disable next-line ArrowFunction: undefined reads as false all the same
        return !job.child || (await job.child.stop().then(() => true, () => false))
    }

    // Moves the file of a download that yt-dlp is done with into the library, see the top of the
    // file, or makes it wait, or forgets it when it was canceled.
    async function finish(job: Job): Promise<void> {
        const { journal } = job
        changed()
        try {
            const file = join(folderOf(journal.id), journal.file!)
            if (journal.move) {
                const outcome = await moveOutcome(journal.move, journal)
                if (outcome === 'moved') return await done(journal, journal.move.to)
                // A library chosen since the one that cannot be reached takes the file, while the
                // cache still has it whole. Should the move have happened, the video is in both.
                if (outcome === 'unreachable' && (options.library() === dirname(journal.move.to) || !(await holds(file, journal)))) throw new Error(unreachable(journal.move))
                // A copy that was lost leaves the file in the cache, which goes again. Media takes the
                // file out of the cache only after the copy, so one that did not move still has it.
                // Stryker disable next-line ConditionalExpression: the same without the file
                if (outcome === 'lost' && !isFile(file)) {
                    await forget(journal)
                    end({ id: journal.id, title: journal.title, outcome: 'failed', error: `The video left Media's cache for ${journal.move.to}, where it no longer is` })
                    return
                }
                delete journal.move
            }
            // A copy that an earlier try made goes, since this one makes its own. The journal notes
            // the file of yt-dlp first, so that the download waits should the app close meanwhile.
            await removeCopy(journal)
            await save(journal)
            const library = options.library()
            const size = statSync(file).size
            // Reading the file, and on another volume, copying it and reading the copy back.
            const steps = sameVolume(file, library) ? 1 : 3
            // Each try reads the file, which may have waited long in the cache, and goes on only while
            // it is the one that the first try read.
            const sha256 = await hashFile(file, job, (bytes) => progress(job, bytes / size / steps))
            if ((journal.sha256 ??= sha256) !== sha256) throw new Error("The video in Media's cache changed since it was downloaded, so discard it and download it again")
            journal.size = size
            delete journal.reason
            let source = steps === 1 ? file : await copyInto(job, file, library, steps)
            for (let attempt = 1; ; attempt++) {
                if (attempt > MAX_ATTEMPTS) throw new Error(`Every name for this video is taken in ${library}`)
                if (job.canceled) throw new Canceled()
                const target = join(library, fileName(journal.title, journal.videoId, journal.height, extname(journal.file!), attempt))
                // A name that is taken already is passed over before its move is noted, which takes a
                // write onto the disk, and one taken since is moveNew's to refuse. The name of an item
                // stays its own also while its file is not there, like on a drive that is not
                // connected, so that no download ever takes the place of another in the library.
                if (existsSync(target) || itemAt.get(target)) continue
                // Noted only once the journal on the disk says it, since a move starts only then.
                const move = { from: source, to: target }
                await save({ ...journal, move })
                journal.move = move
                const failure = await moveNew(source, target).then(
                    () => undefined,
                    (error: unknown) => error as NodeJS.ErrnoException,
                )
                if (!failure) return await done(journal, target)
                // moveNew moves at once or not at all, so nothing moved.
                delete journal.move
                // The volume of the cache, which said it was the library's, is not, so it is copied
                // after all, and tried again under the same name.
                if (failure.code === 'EXDEV' && source === file) {
                    source = await copyInto(job, file, library, 1)
                    attempt--
                } else if (failure.code !== 'EEXIST') {
                    throw failure
                }
            }
        } catch (error) {
            // A move that may have happened keeps the journal and its source, which may be the copy,
            // also when the download was canceled, see moveOutcome.
            if (job.canceled && !journal.move) {
                await close(journal)
                end({ id: journal.id, title: journal.title, outcome: 'canceled' })
                return
            }
            if (!journal.move) await tryTo(() => removeCopy(journal))
            journal.reason = messageOf(error)
            await tryTo(() => save(journal))
            waiting.set(journal.id, journal)
            end(last)
        }
    }

    // Copies the file beside its name in the library, and reads the copy back from the disk, which
    // has to have the SHA-256 of the file. The copy is Media's own once it made it, so a name that
    // turns out taken is left as it is.
    async function copyInto(job: Job, file: string, library: string, steps: number): Promise<string> {
        const { journal } = job
        const size = journal.size!
        if ((await freeSpace(library)) < size) throw new Error(`The library has less room than this video needs, ${sizeOf(size)}`)
        const copy = { path: join(library, `${journal.id}.rabbitdock-part`), made: false }
        journal.copy = copy
        const output = await open(copy.path, 'wx')
        copy.made = true
        try {
            await save(journal)
            let bytes = 0
            for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) {
                if (job.canceled) throw new Canceled()
                // A write may take less than the whole chunk.
                for (let written = 0; written < chunk.length; ) written += (await output.write(chunk, written)).bytesWritten
                bytes += chunk.length
                progress(job, (size + bytes) / size / steps)
            }
            await output.sync()
        } finally {
            await output.close()
        }
        const written = await hashFile(copy.path, job, (bytes) => progress(job, (2 * size + bytes) / size / steps))
        if (written !== journal.sha256) throw new Error(`The copy in ${library} came out different from the video, so Media left it out`)
        return copy.path
    }

    async function done(journal: Journal, target: string): Promise<void> {
        const item: Record<(typeof COLUMNS)[number], SqlValue> = {
            path: target,
            url: journal.url,
            title: journal.title,
            channel: journal.channel,
            video_id: journal.videoId,
            format: journal.format,
            size: journal.size!,
            sha256: journal.sha256!,
            downloaded_at: new Date().toISOString(),
            duration: journal.duration ?? null,
            height: journal.height,
            kind: journal.kind ?? null,
            published_on: journal.publishedOn ?? null,
            site: journal.site ?? null,
            channel_id: journal.channelId ?? null,
        }
        record.run(...COLUMNS.map((column) => item[column]))
        // The copy, if there was one, is the file in the library now.
        delete journal.copy
        await close(journal)
        options.saved?.()
        end({ id: journal.id, title: journal.title, outcome: 'saved', name: basename(target) })
    }

    function end(result: DownloadResult | null): void {
        active = undefined
        last = result
        changed()
    }

    // Updates the progress of finishing, which goes to the page every finishingUpdateMs at most.
    function progress(job: Job, fraction: number): void {
        job.view = { ...job.view, fraction: Math.min(fraction, 1) }
        // Stryker disable next-line EqualityOperator: the same millisecond either way
        if (Date.now() - lastUpdate < finishingUpdateMs) return
        lastUpdate = Date.now()
        changed()
    }

    // Ends the running download, which leaves nothing behind, unless its file is already moving into
    // the library, which then goes on.
    function cancel(id: unknown): DownloadsState {
        if (!active || active.journal.id !== id) throw new Error('That download is not running')
        active.canceled = true
        active.child?.stop().catch(() => {})
        return state()
    }

    function retry(id: unknown): DownloadsState {
        refuseWhileRecovering()
        const journal = waiting.get(id as string)
        if (!journal) throw new Error('That download does not wait for the library')
        if (active) throw new Error('Media downloads one video at a time, so try again once the other is done')
        waiting.delete(journal.id)
        const job: Job = { journal, view: { id: journal.id, title: journal.title, phase: 'finishing', fraction: 0, part: null, speed: null, eta: null }, canceled: false }
        active = job
        last = null
        background(job, finish(job))
        return state()
    }

    async function discard(id: unknown): Promise<DownloadsState> {
        refuseWhileRecovering()
        const journal = waiting.get(id as string)
        if (!journal) throw new Error('That download does not wait for the library')
        waiting.delete(journal.id)
        await close(journal)
        changed()
        return state()
    }

    // What a download from before the app last closed left in the cache. One that is over goes. A
    // move that it started is done, or waits for the library when that cannot be reached, which keeps
    // the journal also when the file left the cache, see moveOutcome. Else one without the file of
    // yt-dlp is gone, since it starts over anyway, and one with it waits, without the copy that Media
    // made. A folder whose journal cannot be read, or is not JSON, like one that a power cut left
    // empty, or that fails along the way, is left for the next start.
    async function recover(): Promise<void> {
        let ids: string[]
        try {
            ids = readdirSync(root)
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
            throw error
        }
        for (const id of ids) {
            try {
                const journal = journalIn(folderOf(id))
                if (!journal) {
                    await forget({ id } as Journal)
                    continue
                }
                if (journal.closed) {
                    await forget(journal)
                    continue
                }
                if (journal.move) {
                    const outcome = await moveOutcome(journal.move, journal)
                    if (outcome === 'moved') {
                        await done(journal, journal.move.to)
                        continue
                    }
                    if (outcome === 'unreachable') {
                        journal.reason = unreachable(journal.move)
                        waiting.set(id, journal)
                        continue
                    }
                    delete journal.move
                }
                if (!journal.file || !isFile(join(folderOf(id), journal.file))) {
                    await forget(journal)
                    continue
                }
                await removeCopy(journal)
                journal.reason ??= 'The app closed before the video reached the library'
                waiting.set(id, journal)
            } catch (error) {
                console.warn('Media could not check a download from before', error)
            }
        }
    }

    const recovered = recover()
        .catch((error: unknown) => console.warn('Media could not check the downloads from before', error))
        .finally(() => {
            recovering = false
            changed()
        })

    return { state, start, cancel, retry, discard, recovered, busy: () => active !== undefined, stuck: () => stuck }
}

function unreachable(move: { to: string }): string {
    return `Media cannot reach ${dirname(move.to)}, so it cannot tell whether the video reached the library`
}

// Whether a move that a try started happened, or nothing when it did not. moveNew moves at once or
// not at all, so a file still at from was not moved, whatever is at to, which can be the same video
// from an earlier download. One that is gone was moved, and is in the library when the file at to
// has its SHA-256, or else was lost, unless the folder of to cannot be reached to tell.
async function moveOutcome(move: { from: string; to: string }, journal: Journal): Promise<'moved' | 'unreachable' | 'lost' | undefined> {
    if (existsSync(move.from)) return undefined
    if (!isFolder(dirname(move.to))) return 'unreachable'
    return (await holds(move.to, journal)) ? 'moved' : 'lost'
}

// The journal in a download's folder, or nothing when there is none. A journal that cannot be read,
// or is not JSON, throws, so that its download is not taken for one that left nothing.
function journalIn(dir: string): Journal | undefined {
    let text: string
    try {
        // Stryker disable next-line StringLiteral: JSON.parse reads the bytes as text all the same
        text = readFileSync(join(dir, JOURNAL), 'utf8')
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
    }
    return JSON.parse(text) as Journal
}

// Whether the file at path is the download's, by its SHA-256.
async function holds(path: string, journal: Journal): Promise<boolean> {
    // Stryker disable next-line ConditionalExpression: a file of another size only spares the reading
    if (!isFile(path) || statSync(path).size !== journal.size) return false
    return (await hashFile(path, undefined, () => {})) === journal.sha256
}

// The SHA-256 of a file, read in chunks, which stops at the next one once the job is canceled.
async function hashFile(path: string, job: Job | undefined, onBytes: (bytes: number) => void): Promise<string> {
    const hash = createHash('sha256')
    let bytes = 0
    for await (const chunk of createReadStream(path) as AsyncIterable<Buffer>) {
        if (job?.canceled) throw new Canceled()
        hash.update(chunk)
        bytes += chunk.length
        onBytes(bytes)
    }
    return hash.digest('hex')
}

// Runs what may fail on the way to making a download wait or closing it, which goes on all the
// same, with what the journal on the disk said before, see recover.
async function tryTo(action: () => Promise<void> | void): Promise<void> {
    try {
        await action()
    } catch (error) {
        console.warn('Media could not note a download, or take out its copy', error)
    }
}

// Stryker disable BlockStatement: a catch that returned nothing would read as false too
function isFile(path: string): boolean {
    try {
        return statSync(path).isFile()
    } catch {
        return false
    }
}

function isFolder(path: string): boolean {
    try {
        return statSync(path).isDirectory()
    } catch {
        return false
    }
}
// Stryker restore BlockStatement

async function defaultFreeSpace(path: string): Promise<number> {
    const { bavail, bsize } = await statfs(path)
    return bavail * bsize
}

function defaultSameVolume(a: string, b: string): boolean {
    return statSync(a).dev === statSync(b).dev
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}
