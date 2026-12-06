// Media's downloads, one at a time, of a format of a URL that was checked, into the library.
//
// Each download has a folder of its own in Media's cache, where yt-dlp puts the file and its parts,
// with a journal of how far the download got, see Journal, which no backup holds, since the cache
// never goes in one. Once yt-dlp is done, Media reads the file for its SHA-256, by which a file in the
// library is known to be this one, and moves it into the library under its name, see naming.ts,
// with moveNew, which never replaces a file, so a name that is taken gets the next number. When the
// library is on another volume than the cache, the file is first copied beside its name, checked
// against the SHA-256, and then moved. Only then is the download in the library, and in the
// database. A file that cannot reach the library, like when its drive is gone, waits in the cache
// until the user tries again or discards it, also after the app starts again.
import { createHash, randomUUID } from 'node:crypto'
import { createReadStream, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { open, statfs } from 'node:fs/promises'
import { basename, dirname, extname, join, resolve } from 'node:path'
import type { Database, ModuleProcess } from '@rabbitdock/contract'
import type { ActiveDownload, DownloadResult, DownloadsState } from '../downloads'
import { formatSelector, type Inspected } from '../formats'
import { downloadArgs, lineReader, parseLine } from './download-run'
import { failureOf, type ToolPaths } from './inspect'
import { fileName } from './naming'
import type { Spawn } from './processes'

// Only ever appended, see the migrations in index.ts. Each download that reached the library, by its
// path there, which a download that gets the same path replaces.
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
    // Once yt-dlp is done, the name of its file in the folder, and once Media read it, its size and
    // SHA-256.
    file?: string
    size?: number
    sha256?: string
    // The copy being made in the library, when that is on another volume.
    provisional?: string
    // The path in the library that the file is being moved to, noted before each try.
    target?: string
    // Why the file waits in the cache, which only a download that does has.
    reason?: string
}

export interface DownloadsOptions {
    cacheDir: string
    database: Database
    emit(state: DownloadsState): void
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
    const record = database.prepare(`INSERT INTO downloads (path, url, title, channel, video_id, format, size, sha256, downloaded_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (path) DO UPDATE SET url = excluded.url, title = excluded.title, channel = excluded.channel, video_id = excluded.video_id, format = excluded.format, size = excluded.size, sha256 = excluded.sha256, downloaded_at = excluded.downloaded_at`)
    let active: Job | undefined
    const waiting = new Map<string, Journal>()
    let last: DownloadResult | null = null
    let recovering = true
    let lastUpdate = 0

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

    // Writes the journal beside the one before and renames it over it, so that it is always whole.
    function save(journal: Journal): void {
        const path = join(folderOf(journal.id), JOURNAL)
        writeFileSync(`${path}.new`, JSON.stringify(journal))
        renameSync(`${path}.new`, path)
    }

    // Removes what the download left, its folder and the copy it was making in the library, which
    // are its own and there.
    function forget(journal: Journal): void {
        // Stryker disable next-line ObjectLiteral,BooleanLiteral
        if (journal.provisional) rmSync(journal.provisional, { force: true })
        // Stryker disable next-line BooleanLiteral
        rmSync(folderOf(journal.id), { recursive: true, force: true })
    }

    async function start(inspected: Inspected, optionId: unknown): Promise<DownloadsState> {
        if (recovering) throw new Error('Media is still checking the downloads from before it last closed, so try again in a moment')
        if (active) throw new Error('Media downloads one video at a time, so start this one once the other is done')
        const option = inspected.options.find((candidate) => candidate.id === optionId)
        const selector = option && formatSelector(option.id)
        if (!option || !selector) throw new Error('Choose one of the formats of this video')
        const paths = options.toolPaths()
        const library = options.library()
        const parts = option.id.split('+').length
        const journal: Journal = { id: randomUUID(), url: inspected.url, title: inspected.title, channel: inspected.channel, videoId: inspected.videoId, format: option.id, height: option.height }
        // Taken before the checks below wait, so that a second start meanwhile is refused.
        const job: Job = { journal, view: { id: journal.id, title: journal.title, phase: 'downloading', fraction: null, part: parts > 1 ? { index: 1, count: parts } : null }, canceled: false }
        active = job
        try {
            await checkRoom(option.filesize, parts, library)
            mkdirSync(folderOf(journal.id), { recursive: true })
            save(journal)
        } catch (error) {
            active = undefined
            throw error
        }
        last = null
        changed()
        void run(job, paths, selector, parts > 1)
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
                job.view = { ...job.view, phase: 'downloading', part, fraction: parsed.downloaded !== null && parsed.total ? Math.min(parsed.downloaded / parsed.total, 1) : null }
            } else if (parsed.kind === 'processing') {
                job.view = { ...job.view, phase: 'processing', part: null, fraction: null }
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
            forget(job.journal)
            end({ id: job.journal.id, title: job.journal.title, ...(job.canceled ? { outcome: 'canceled' } : { outcome: 'failed', error: messageOf(error) }) })
            return
        }
        job.journal.file = basename(file)
        job.view = { ...job.view, phase: 'finishing', part: null, fraction: 0 }
        await finish(job)
    }

    // Moves the file of a download that yt-dlp is done with into the library, see the top of the
    // file, or makes it wait, or forgets it when it was canceled.
    async function finish(job: Job): Promise<void> {
        const { journal } = job
        changed()
        try {
            // An earlier try that moved the file there but stopped before the database knew.
            if (journal.target && (await holds(journal.target, journal))) return done(journal, journal.target)
            const library = options.library()
            const file = join(folderOf(journal.id), journal.file!)
            const size = statSync(file).size
            const copying = !sameVolume(file, library)
            const steps = copying ? 2 : 1
            // Noted with the target or the copy below.
            journal.sha256 ??= await hashFile(file, job, (bytes) => progress(job, bytes / size / steps))
            journal.size = size
            delete journal.reason
            let source = copying ? await copyInto(job, file, library, (bytes) => progress(job, (size + bytes) / size / steps)) : file
            for (let attempt = 1; ; attempt++) {
                if (attempt > MAX_ATTEMPTS) throw new Error(`Every name for this video is taken in ${library}`)
                if (job.canceled) throw new Canceled()
                journal.target = join(library, fileName(journal.title, journal.videoId, journal.height, extname(journal.file!), attempt))
                save(journal)
                try {
                    await moveNew(source, journal.target)
                    return done(journal, journal.target)
                } catch (error) {
                    const code = (error as NodeJS.ErrnoException).code
                    // The volume of the cache, which said it was the library's, is not, so it is
                    // copied after all, and tried again under the same name.
                    if (code === 'EXDEV' && source === file) {
                        source = await copyInto(job, file, library, () => {})
                        attempt--
                    } else if (code !== 'EEXIST') {
                        throw error
                    }
                }
            }
        } catch (error) {
            if (job.canceled) {
                forget(journal)
                end({ id: journal.id, title: journal.title, outcome: 'canceled' })
                return
            }
            // Stryker disable next-line ObjectLiteral,BooleanLiteral
            if (journal.provisional) rmSync(journal.provisional, { force: true })
            delete journal.provisional
            journal.reason = messageOf(error)
            save(journal)
            waiting.set(journal.id, journal)
            end(last)
        }
    }

    // Copies the file beside its name in the library, checking it against the SHA-256 as it goes.
    async function copyInto(job: Job, file: string, library: string, onBytes: (bytes: number) => void): Promise<string> {
        const { journal } = job
        if ((await freeSpace(library)) < journal.size!) throw new Error(`The library has less room than this video needs, ${sizeOf(journal.size!)}`)
        journal.provisional = join(library, `${journal.id}.rabbitdock-part`)
        save(journal)
        const hash = createHash('sha256')
        const output = await open(journal.provisional, 'wx')
        try {
            let bytes = 0
            for await (const chunk of createReadStream(file) as AsyncIterable<Buffer>) {
                if (job.canceled) throw new Canceled()
                await output.write(chunk)
                hash.update(chunk)
                bytes += chunk.length
                onBytes(bytes)
            }
            await output.sync()
        } finally {
            await output.close()
        }
        if (hash.digest('hex') !== journal.sha256) throw new Error(`The copy in ${library} came out different from the video, so Media left it out`)
        return journal.provisional
    }

    function done(journal: Journal, target: string): void {
        record.run(target, journal.url, journal.title, journal.channel, journal.videoId, journal.format, journal.size!, journal.sha256!, new Date().toISOString())
        forget({ ...journal, provisional: undefined })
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
        const journal = waiting.get(id as string)
        if (!journal) throw new Error('That download does not wait for the library')
        if (active) throw new Error('Media downloads one video at a time, so try again once the other is done')
        waiting.delete(journal.id)
        const job: Job = { journal, view: { id: journal.id, title: journal.title, phase: 'finishing', fraction: 0, part: null }, canceled: false }
        active = job
        last = null
        void finish(job)
        return state()
    }

    function discard(id: unknown): DownloadsState {
        const journal = waiting.get(id as string)
        if (!journal) throw new Error('That download does not wait for the library')
        waiting.delete(journal.id)
        forget(journal)
        changed()
        return state()
    }

    // What a download from before the app last closed left in the cache. One is in the library when
    // the file at its target has its SHA-256, which the file in the cache no longer is then. Else one
    // without the file of yt-dlp is gone, since it starts over anyway, and one with it waits. A folder
    // whose journal cannot be read is left as it is.
    async function recover(): Promise<void> {
        let ids: string[]
        try {
            ids = readdirSync(root)
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
            throw error
        }
        for (const id of ids) {
            let journal: Journal | undefined
            try {
                journal = journalIn(folderOf(id))
            } catch {
                continue
            }
            if (journal?.target && (await holds(journal.target, journal))) {
                done(journal, journal.target)
                continue
            }
            if (!journal?.file || !isFile(join(folderOf(id), journal.file))) {
                forget({ ...journal, id } as Journal)
                continue
            }
            // Stryker disable next-line ObjectLiteral,BooleanLiteral
            if (journal.provisional) rmSync(journal.provisional, { force: true })
            delete journal.provisional
            journal.reason ??= 'The app closed before the video reached the library'
            waiting.set(id, journal)
        }
    }

    const recovered = recover()
        .catch((error: unknown) => console.warn('Media could not check the downloads from before', error))
        .finally(() => {
            recovering = false
            changed()
        })

    return { state, start, cancel, retry, discard, recovered, busy: () => active !== undefined }
}

// The journal in a download's folder, or nothing when there is none or it is not JSON. A journal
// that cannot be read throws, so that its download is not taken for one that left nothing.
function journalIn(dir: string): Journal | undefined {
    let text: string
    try {
        // Stryker disable next-line StringLiteral: JSON.parse reads the bytes as text all the same
        text = readFileSync(join(dir, JOURNAL), 'utf8')
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
    }
    // Stryker disable BlockStatement: a function that returns nothing returns undefined
    try {
        return JSON.parse(text) as Journal
    } catch {
        return undefined
    }
    // Stryker restore BlockStatement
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

// Stryker disable BlockStatement: a catch that returned nothing would read as false too
function isFile(path: string): boolean {
    try {
        return statSync(path).isFile()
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

// A size the way a person reads it, like 1.5 GB.
export function sizeOf(bytes: number): string {
    const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
    let value = bytes
    let unit = 0
    while (value >= 1000 && unit < units.length - 1) {
        value /= 1000
        unit++
    }
    return `${unit === 0 ? value : value.toFixed(1)} ${units[unit]}`
}

function messageOf(error: unknown): string {
    return error instanceof Error ? error.message : String(error)
}
