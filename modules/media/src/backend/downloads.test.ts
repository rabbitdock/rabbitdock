import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import type { DownloadsState } from '../downloads'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { openModuleDatabase, type ModuleDatabase } from '../../../../src/main/module-database'
import { spawnContained } from '../../../../src/main/module-process'
import { moveNew } from '../../../../src/main/move-new'
import { ProcessRecords } from '../../../../src/main/process-records'
import { buildOptions, preferredOption, type Format, type Inspected } from '../formats'
import { createDownloads, DOWNLOADS_MIGRATION, sizeOf, type DownloadsOptions } from './downloads'

// Plays yt-dlp, as the path of the URL says. ok writes the progress of each format of -f, a step
// of FFmpeg's when they are joined, the file and where it is, that last without a line break, which
// only the end of the output ends. big does the same with a file of 32 MB. hang writes some progress
// and waits to be stopped, fail fails, silent fails without a word, nofile says nothing of the file,
// and elsewhere says it is outside the folder of -P. A format that is not joined is WEBM, unless the
// URL says ext.
const FAKE_YT_DLP = `import { writeFileSync } from 'node:fs'
import { join, parse } from 'node:path'
const args = process.argv.slice(2)
const value = (flag) => args[args.indexOf(flag) + 1]
const url = new URL(args.at(-1))
const dir = value('-P')
const formats = [...value('-f').matchAll(/format_id='([^']+)'/g)].map((match) => match[1])
const ext = args.includes('--merge-output-format') ? 'mp4' : url.searchParams.get('ext') ?? 'webm'
const mode = url.pathname.slice(1)
if (mode === 'fail') {
    console.error('[youtube] x: Downloading')
    process.stderr.write('ERROR: [youtube] x: Video unavailable')
    process.exit(1)
}
if (mode === 'silent') process.exit(1)
for (const format of formats) {
    console.log('rabbitdock-download ' + format + ' NA 100 NA')
    console.log('rabbitdock-download ' + format + ' 50 100 NA')
    console.log('rabbitdock-download ' + format + ' 100 NA 100')
}
if (mode === 'hang') setInterval(() => {}, 1000)
else {
    if (formats.length > 1) console.error('rabbitdock-processing Merger')
    const file = join(mode === 'elsewhere' ? join(dir, '..', '..') : dir, 'media.' + ext)
    writeFileSync(file, mode === 'big' ? Buffer.alloc(2 ** 25, 7) : 'video of ' + url.href)
    if (mode !== 'nofile') process.stdout.write('rabbitdock-file ' + JSON.stringify(file))
}
`

let scripts: string
const folders: string[] = []
const opened: ModuleDatabase[] = []

beforeAll(() => {
    scripts = mkdtempSync(join(tmpdir(), 'rabbitdock-yt-dlp-'))
    writeFileSync(join(scripts, 'yt-dlp.mjs'), FAKE_YT_DLP)
})

afterEach(() => {
    vi.restoreAllMocks()
    for (const db of opened.splice(0)) db.close()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

afterAll(() => rmSync(scripts, { recursive: true, force: true }))

function folder(): string {
    const path = mkdtempSync(join(tmpdir(), 'rabbitdock-downloads-'))
    folders.push(path)
    return path
}

const sha256 = (content: string | Buffer) => createHash('sha256').update(content).digest('hex')

function format(fields: Partial<Format>): Format {
    return { id: '1', ext: 'mp4', hasVideo: true, hasAudio: false, height: null, filesize: null, abr: null, tbr: null, vcodec: null, protocol: null, language: null, languagePreference: null, ...fields }
}

// What yt-dlp said of the URL, with a video of 1080p and an audio, each of the given size.
function inspected(path = 'ok', filesize: number | null = null): Inspected {
    const options = buildOptions([format({ id: '137', height: 1080, filesize }), format({ id: '140', ext: 'm4a', hasVideo: false, hasAudio: true, filesize })])
    return { token: 1, url: `https://example.com/${path}`, title: 'Me at the zoo', videoId: 'jNQXAC9IVRw', channel: 'jawed', duration: 19, options, preferred: preferredOption(options) }
}

// Downloads as the backend sets them up, with the fake yt-dlp through the app's own spawn.
function downloads(changes: Partial<DownloadsOptions> = {}) {
    const cacheDir = folder()
    const library = folder()
    const db = openModuleDatabase(join(folder(), 'data.sqlite'), [DOWNLOADS_MIGRATION])
    opened.push(db)
    const states: DownloadsState[] = []
    const records = new ProcessRecords(join(cacheDir, 'processes'))
    const options: DownloadsOptions = {
        cacheDir,
        database: db,
        emit: (state) => states.push(structuredClone(state)),
        spawn: (_file, args, output) => spawnContained(process.execPath, [join(scripts, 'yt-dlp.mjs'), ...args], output ?? {}, records),
        moveNew,
        toolPaths: () => ({ ytDlp: 'yt-dlp', ffmpeg: 'ffmpeg', deno: 'deno', cache: join(cacheDir, 'yt-dlp') }),
        library: () => library,
        freeSpace: async () => 2 ** 40,
        sameVolume: () => true,
        finishingUpdateMs: 0,
        ...changes,
    }
    const rows = () => db.prepare('SELECT path, url, title, channel, video_id, format, size, sha256 FROM downloads ORDER BY id').all()
    return { cacheDir, library, db, states, rows, options, manager: () => createDownloads(options) }
}

// Waits until the download ends one way or another.
async function ended(states: DownloadsState[]): Promise<DownloadsState> {
    await vi.waitFor(() => expect(states.at(-1)).toMatchObject({ active: null }), { timeout: 10_000 })
    return states.at(-1)!
}

describe('createDownloads', () => {
    it('downloads a joined format into the library under its name, through each phase, and notes it', async () => {
        const { states, library, cacheDir, rows, manager } = downloads()
        const media = manager()
        await media.recovered
        const started = await media.start(inspected(), '137+140')
        expect(started.active).toMatchObject({ title: 'Me at the zoo', phase: 'downloading', part: { index: 1, count: 2 } })
        const final = await ended(states)
        expect(final).toMatchObject({ waiting: [], last: { outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4', title: 'Me at the zoo' } })
        const phases = states.flatMap(({ active }) => (active ? [`${active.phase} ${active.part?.index ?? '-'} ${active.fraction}`] : []))
        expect(phases).toEqual(expect.arrayContaining(['downloading 1 null', 'downloading 1 0.5', 'downloading 1 1', 'downloading 2 0.5', 'downloading 2 1', 'processing - null']))
        expect(phases.indexOf('processing - null')).toBeLessThan(phases.findIndex((phase) => phase.startsWith('finishing')))
        // A size that yt-dlp does not know yet is no progress.
        expect(phases).not.toContain('downloading 1 0')
        const content = 'video of https://example.com/ok'
        expect(readFileSync(join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4'), 'utf8')).toBe(content)
        expect(rows()).toEqual([{ path: join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4'), url: 'https://example.com/ok', title: 'Me at the zoo', channel: 'jawed', video_id: 'jNQXAC9IVRw', format: '137+140', size: content.length, sha256: sha256(content) }])
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
    })

    it('names an audio by its title and id, in its own kind of file', async () => {
        const { states, library, manager } = downloads()
        const media = manager()
        await media.recovered
        const started = await media.start({ ...inspected('ok?ext=m4a') }, '140')
        expect(started.active!.part).toBeNull()
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw].m4a' })
        expect(states.every(({ active }) => active === null || active.part === null)).toBe(true)
        expect(existsSync(join(library, 'Me at the zoo [jNQXAC9IVRw].m4a'))).toBe(true)
    })

    it('notes the download in its folder as it starts, and the name in the library before each try', async () => {
        const { states, cacheDir, library, options, manager } = downloads()
        const journal = (id: string) => JSON.parse(readFileSync(join(cacheDir, 'downloads', id, 'download.json'), 'utf8')) as Record<string, unknown>
        const tries: [string, unknown][] = []
        let id = ''
        options.moveNew = async (from, to) => {
            tries.push([to, journal(id)['target']])
            if (tries.length === 1) throw Object.assign(new Error('taken'), { code: 'EEXIST' })
            await moveNew(from, to)
        }
        const media = manager()
        await media.recovered
        id = (await media.start(inspected('hang'), '137+140')).active!.id
        expect(journal(id)).toEqual({ id, url: 'https://example.com/hang', title: 'Me at the zoo', channel: 'jawed', videoId: 'jNQXAC9IVRw', format: '137+140', height: 1080 })
        media.cancel(id)
        await ended(states)
        id = (await media.start(inspected(), '137+140')).active!.id
        await ended(states)
        expect(tries).toEqual([
            [join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4'), join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4')],
            [join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p (2).mp4'), join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p (2).mp4')],
        ])
    })

    it('never replaces a file in the library, and takes the next name', async () => {
        const { states, library, manager, options } = downloads()
        writeFileSync(join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4'), 'mine')
        writeFileSync(join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p (2).mp4'), 'mine too')
        const move = vi.fn(moveNew)
        options.moveNew = move
        const media = manager()
        await media.recovered
        await media.start(inspected(), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p (3).mp4' })
        // Each try moves the file of the cache, which a name that is taken does not copy.
        expect(move.mock.calls.map(([from]) => from.endsWith('media.mp4'))).toEqual([true, true, true])
        expect(readFileSync(join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4'), 'utf8')).toBe('mine')
        expect(readFileSync(join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p (2).mp4'), 'utf8')).toBe('mine too')
    })

    it('copies into a library on another volume beside the name, checks the copy and then moves it', async () => {
        const { states, library, manager } = downloads({ sameVolume: () => false })
        const media = manager()
        await media.recovered
        await media.start(inspected(), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
        expect(readdirSync(library)).toEqual(['Me at the zoo [jNQXAC9IVRw] 1080p.mp4'])
        // Reading the file takes the first half of finishing, and copying it the second.
        const fractions = states.flatMap(({ active }) => (active?.phase === 'finishing' ? [active.fraction] : []))
        expect(fractions).toEqual([0, 0.5, 1])
    })

    it('tells how far it read and copied a large file', async () => {
        const { states, manager } = downloads({ sameVolume: () => false })
        const media = manager()
        await media.recovered
        await media.start(inspected('big'), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
        const fractions = states.flatMap(({ active }) => (active?.phase === 'finishing' ? [active.fraction!] : []))
        expect(fractions.some((fraction) => fraction > 0 && fraction < 0.5)).toBe(true)
        expect(fractions.some((fraction) => fraction > 0.5 && fraction < 1)).toBe(true)
        expect(fractions.every((fraction, index) => fraction >= (fractions[index - 1] ?? 0) && fraction <= 1)).toBe(true)
    })

    it('reads the file for the whole of finishing in a library on the same volume', async () => {
        const { states, manager } = downloads()
        const media = manager()
        await media.recovered
        await media.start(inspected(), '137+140')
        await ended(states)
        expect(states.flatMap(({ active }) => (active?.phase === 'finishing' ? [active.fraction] : []))).toEqual([0, 1])
    })

    it('notes the copy it makes in the library before it makes it', async () => {
        const { states, cacheDir, options } = downloads({ sameVolume: () => false })
        let noted: unknown
        options.emit = (state) => {
            states.push(structuredClone(state))
            if (noted === undefined && state.active?.phase === 'finishing' && state.active.fraction! > 0.5) {
                const journal = JSON.parse(readFileSync(join(cacheDir, 'downloads', state.active.id, 'download.json'), 'utf8')) as { provisional: string }
                noted = existsSync(journal.provisional) && journal.provisional
            }
        }
        const media = createDownloads(options)
        await media.recovered
        await media.start(inspected('big'), '137+140')
        await ended(states)
        expect(noted).toMatch(/\.rabbitdock-part$/)
    })

    it('updates the progress of finishing four times a second when it is not told', async () => {
        const { states, manager } = downloads({ sameVolume: () => false, finishingUpdateMs: undefined })
        const media = manager()
        await media.recovered
        await media.start(inspected('big'), '137+140')
        await ended(states)
        expect(states.filter(({ active }) => active?.phase === 'finishing').length).toBeLessThan(20)
    })

    it('updates the progress of finishing at most as often as it is told', async () => {
        const { states, manager, options } = downloads({ sameVolume: () => false, finishingUpdateMs: 60_000 })
        const media = manager()
        await media.recovered
        await media.start(inspected('big'), '137+140')
        await ended(states)
        expect(states.filter(({ active }) => active?.phase === 'finishing').length).toBeLessThanOrEqual(2)
        expect(options.finishingUpdateMs).toBe(60_000)
    })

    it('copies after all when the cache turns out to be on another volume than the library', async () => {
        const move = vi.fn(async (from: string, to: string) => {
            if (from.endsWith('media.mp4')) throw Object.assign(new Error('cross-device'), { code: 'EXDEV' })
            await moveNew(from, to)
        })
        const { states, library, manager } = downloads({ moveNew: move })
        const media = manager()
        await media.recovered
        await media.start(inspected(), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4' })
        expect(readdirSync(library)).toEqual(['Me at the zoo [jNQXAC9IVRw] 1080p.mp4'])
        expect(move.mock.calls.map(([from]) => from.endsWith('.rabbitdock-part'))).toEqual([false, true])
    })

    it('makes the download wait when the move fails otherwise, without the copy it made, and moves it on a later try', async () => {
        const denied = Object.assign(new Error('Access is denied'), { code: 'EPERM' })
        for (const sameVolume of [true, false]) {
            const move = vi.fn(moveNew).mockRejectedValueOnce(denied)
            const { states, library, manager } = downloads({ sameVolume: () => sameVolume, moveNew: move })
            const media = manager()
            await media.recovered
            const { active } = await media.start(inspected(), '137+140')
            expect((await ended(states)).waiting).toEqual([expect.objectContaining({ reason: 'Access is denied' })])
            expect(readdirSync(library)).toEqual([])
            media.retry(active!.id)
            expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
            expect(readdirSync(library)).toEqual(['Me at the zoo [jNQXAC9IVRw] 1080p.mp4'])
        }
        // A copy that cannot move either says so, and is not copied again.
        const crossing = Object.assign(new Error('cross-device'), { code: 'EXDEV' })
        const { states, library, manager } = downloads({ moveNew: () => Promise.reject(crossing) })
        const media = manager()
        await media.recovered
        await media.start(inspected(), '137+140')
        expect((await ended(states)).waiting).toEqual([expect.objectContaining({ reason: 'cross-device' })])
        expect(readdirSync(library)).toEqual([])
    })

    it('gives up once every name up to 999 is taken', async () => {
        const move = vi.fn(() => Promise.reject(Object.assign(new Error('taken'), { code: 'EEXIST' })))
        const { states, library, manager } = downloads({ moveNew: move })
        const media = manager()
        await media.recovered
        await media.start(inspected(), '140')
        expect((await ended(states)).waiting).toEqual([expect.objectContaining({ reason: `Every name for this video is taken in ${library}` })])
        expect(move).toHaveBeenCalledTimes(999)
    })

    it('notes in the database a file that an earlier try moved, without moving it again', async () => {
        const { states, rows, db, manager, options } = downloads()
        let failing = true
        options.database = {
            ...db,
            prepare: (sql: string) => {
                const statement = db.prepare(sql)
                return {
                    run: (...args: Parameters<typeof statement.run>) => {
                        if (failing) throw new Error('database is locked')
                        return statement.run(...args)
                    },
                    get: statement.get.bind(statement),
                    all: statement.all.bind(statement),
                }
            },
        } as typeof db
        const move = vi.fn(moveNew)
        options.moveNew = move
        const media = manager()
        await media.recovered
        const { active } = await media.start(inspected(), '137+140')
        expect((await ended(states)).waiting).toEqual([expect.objectContaining({ reason: 'database is locked' })])
        failing = false
        media.retry(active!.id)
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4' })
        expect(move).toHaveBeenCalledOnce()
        expect(rows()).toHaveLength(1)
    })

    it('downloads one video at a time, and only a format that the URL has and yt-dlp selects as it is', async () => {
        const { states, manager } = downloads()
        const media = manager()
        await media.recovered
        await expect(media.start(inspected(), '999')).rejects.toThrow('Choose one of the formats of this video')
        const weird = inspected()
        weird.options[0] = { ...weird.options[0]!, id: 'best/137' }
        await expect(media.start(weird, 'best/137')).rejects.toThrow('Choose one of the formats of this video')
        const running = await media.start(inspected('hang'), '137+140')
        await expect(media.start(inspected(), '140')).rejects.toThrow('Media downloads one video at a time, so start this one once the other is done')
        media.cancel(running.active!.id)
        await ended(states)
    })

    it('says why yt-dlp failed, and leaves nothing behind', async () => {
        const { states, library, cacheDir, manager } = downloads()
        const media = manager()
        await media.recovered
        await media.start(inspected('fail'), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'failed', error: '[youtube] x: Video unavailable' })
        await media.start(inspected('nofile'), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'failed', error: 'yt-dlp did not say where it put the video' })
        await media.start(inspected('elsewhere'), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'failed', error: 'yt-dlp did not say where it put the video' })
        await media.start(inspected('silent'), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'failed', error: 'yt-dlp failed without saying why' })
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
        expect(readdirSync(library)).toEqual([])
    })

    it('cancels a download while yt-dlp runs, and while Media copies it, leaving nothing behind', async () => {
        const { states, library, cacheDir, manager, options } = downloads({ sameVolume: () => false })
        let media = manager()
        await media.recovered
        const running = await media.start(inspected('hang'), '137+140')
        await vi.waitFor(() => expect(states.at(-1)?.active?.fraction).toBe(1))
        expect(media.cancel(running.active!.id).active).toMatchObject({ id: running.active!.id })
        expect((await ended(states)).last).toMatchObject({ outcome: 'canceled', title: 'Me at the zoo' })
        expect(() => media.cancel(running.active!.id)).toThrow('That download is not running')

        let canceled = false
        options.emit = (state) => {
            states.push(structuredClone(state))
            if (!canceled && state.active?.phase === 'finishing') {
                canceled = true
                media.cancel(state.active.id)
            }
        }
        media = createDownloads(options)
        await media.recovered
        await media.start(inspected('big'), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'canceled' })
        expect(readdirSync(library)).toEqual([])
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
    })

    // Cancels the download once a state of finishing passes when, and gives the fractions of
    // finishing from then on.
    async function cancelWhen(when: (fraction: number) => boolean, sameVolume: boolean) {
        const { states, library, cacheDir, options } = downloads({ sameVolume: () => sameVolume })
        let canceledAt: number | undefined
        options.emit = (state) => {
            states.push(structuredClone(state))
            const fraction = state.active?.phase === 'finishing' ? state.active.fraction! : undefined
            if (canceledAt === undefined && fraction !== undefined && when(fraction)) {
                canceledAt = states.length
                media.cancel(state.active!.id)
            }
        }
        const media = createDownloads(options)
        await media.recovered
        await media.start(inspected('big'), '137+140')
        const final = await ended(states)
        const after = states.slice(canceledAt).flatMap(({ active }) => (active ? [active.fraction!] : []))
        return { final, after, library, cacheDir }
    }

    it('stops reading the file once the download is canceled', async () => {
        const { final, after, library } = await cancelWhen((fraction) => fraction > 0 && fraction < 0.25, false)
        expect(final.last).toMatchObject({ outcome: 'canceled' })
        expect(Math.max(...after)).toBeLessThan(0.5)
        expect(readdirSync(library)).toEqual([])
    })

    it('stops copying the file once the download is canceled, and takes the copy out', async () => {
        const { final, after, library } = await cancelWhen((fraction) => fraction > 0.5 && fraction < 0.75, false)
        expect(final.last).toMatchObject({ outcome: 'canceled' })
        expect(Math.max(...after)).toBeLessThan(1)
        expect(readdirSync(library)).toEqual([])
    })

    it('moves nothing into the library once the download is canceled', async () => {
        const { final, library, cacheDir } = await cancelWhen((fraction) => fraction === 1, true)
        expect(final.last).toMatchObject({ outcome: 'canceled' })
        expect(readdirSync(library)).toEqual([])
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
    })

    it('keeps a file that cannot reach the library, until the user tries again or discards it', async () => {
        const { states, library, cacheDir, rows, manager, options } = downloads()
        let available = false
        options.library = () => {
            if (!available) throw new Error('There is no folder at the library, so connect its drive')
            return library
        }
        const media = manager()
        await media.recovered
        // Checked before the download too, which then does not start.
        await expect(media.start(inspected(), '137+140')).rejects.toThrow('connect its drive')
        available = true
        const running = await media.start(inspected(), '137+140')
        available = false
        const waiting = await ended(states)
        expect(waiting).toMatchObject({ waiting: [{ id: running.active!.id, title: 'Me at the zoo', reason: 'There is no folder at the library, so connect its drive' }], last: null })
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([running.active!.id])
        expect(() => media.retry('other')).toThrow('That download does not wait for the library')
        // A start of the app in the meantime keeps it waiting, for the same reason.
        const again = createDownloads(options)
        await again.recovered
        expect(again.state().waiting).toEqual(waiting.waiting)
        available = true
        expect(media.retry(running.active!.id)).toEqual({ active: { id: running.active!.id, title: 'Me at the zoo', phase: 'finishing', fraction: 0, part: null }, waiting: [], last: null })
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
        expect(rows()).toHaveLength(1)

        const discarded = await media.start(inspected(), '140')
        available = false
        expect((await ended(states)).waiting).toHaveLength(1)
        expect(media.discard(discarded.active!.id)).toMatchObject({ waiting: [] })
        expect(states.at(-1)).toMatchObject({ waiting: [] })
        expect(() => media.discard(discarded.active!.id)).toThrow('That download does not wait for the library')
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
    })

    it('tries again one waiting download at a time', async () => {
        const { states, library, manager, options } = downloads()
        let available = false
        options.library = () => {
            if (!available) throw new Error('No library')
            return library
        }
        available = true
        const media = manager()
        await media.recovered
        const first = await media.start(inspected(), '140')
        available = false
        await ended(states)
        available = true
        const running = await media.start(inspected('hang'), '137+140')
        expect(() => media.retry(first.active!.id)).toThrow('Media downloads one video at a time, so try again once the other is done')
        media.cancel(running.active!.id)
        await ended(states)
    })

    it('needs room for the download in the cache, twice for a joined one, and in a library on another volume', async () => {
        const room = { cache: 3 * 2 ** 20, library: 2 ** 40 }
        const cache = downloads({ freeSpace: async (path) => (path === cache.cacheDir ? room.cache : room.library), sameVolume: () => false })
        const media = cache.manager()
        await media.recovered
        // Each of the two formats is 2 MB.
        await expect(media.start(inspected('ok', 2 ** 21), '137+140')).rejects.toThrow("Media's cache has less room than this video needs, about 8.4 MB")
        room.cache = 2 ** 40
        room.library = 2 ** 20
        await expect(media.start(inspected('ok', 2 ** 21), '140')).rejects.toThrow('The library has less room than this video needs, about 2.1 MB')
        expect(media.busy()).toBe(false)
        // An unknown size is not checked before the download, and the library's room is checked again
        // before the copy, with the size of the file.
        room.library = 10
        await media.start(inspected('ok'), '137+140')
        expect((await ended(cache.states)).waiting).toEqual([expect.objectContaining({ reason: 'The library has less room than this video needs, 31 bytes' })])
    })

    it('takes a volume with just the room needed', async () => {
        // Two formats of 31 bytes each, joined in 62, which the cache needs twice.
        const room = { cache: 124, library: 62 }
        const exact = downloads({ freeSpace: async (path) => (path === exact.cacheDir ? room.cache : room.library), sameVolume: () => false })
        const media = exact.manager()
        await media.recovered
        await media.start(inspected('ok', 31), '137+140')
        expect((await ended(exact.states)).last).toMatchObject({ outcome: 'saved' })
        // And a library with just the room of the file of 31 bytes, to copy it in.
        room.library = 31
        await media.start(inspected('ok'), '137+140')
        expect((await ended(exact.states)).last).toMatchObject({ outcome: 'saved' })
    })

    it('reads the room on the volume from the system', async () => {
        const { manager } = downloads({ freeSpace: undefined })
        const media = manager()
        await media.recovered
        await expect(media.start(inspected('ok', 10 ** 18), '140')).rejects.toThrow("Media's cache has less room than this video needs, about 1000000.0 TB")
    })

    // The repository is on another volume than the temporary folder.
    const otherVolume = process.platform === 'win32' ? parse(process.cwd()).root !== parse(tmpdir()).root : statSync(process.cwd()).dev !== statSync(tmpdir()).dev

    it.runIf(otherVolume)('copies into a library on another volume, by what the system says', async () => {
        const move = vi.fn(moveNew)
        const { states, options } = downloads({ sameVolume: undefined, moveNew: move })
        mkdirSync(join(process.cwd(), 'test-results'), { recursive: true })
        const library = mkdtempSync(join(process.cwd(), 'test-results', 'rabbitdock-library-'))
        folders.push(library)
        options.library = () => library
        const media = createDownloads(options)
        await media.recovered
        await media.start(inspected(), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
        expect(move.mock.calls.map(([from]) => from.endsWith('.rabbitdock-part'))).toEqual([true])
    })

    it('checks no room before a download whose size is not known', async () => {
        const free = vi.fn(async () => 2 ** 40)
        const { states, manager } = downloads({ freeSpace: free })
        const media = manager()
        await media.recovered
        await media.start(inspected(), '137+140')
        await ended(states)
        expect(free).not.toHaveBeenCalled()
    })

    it("reads the room and the volumes from the system when it is not told them", async () => {
        const move = vi.fn(moveNew)
        const { states, manager } = downloads({ freeSpace: undefined, sameVolume: undefined, moveNew: move })
        const media = manager()
        await media.recovered
        // A known size well within any disk, which a wrong reading of the room would not take.
        await media.start(inspected('ok', 10 ** 7), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
        // The cache and the library are both in the temporary folder, on one volume.
        expect(move.mock.calls.map(([from]) => from.endsWith('media.mp4'))).toEqual([true])
    })

    it('checks no room on the volume of the cache a second time for a library on it', async () => {
        const free = vi.fn(async () => 2 ** 40)
        const { states, manager } = downloads({ freeSpace: free })
        const media = manager()
        await media.recovered
        await media.start(inspected('ok', 2 ** 21), '137+140')
        await ended(states)
        expect(free).toHaveBeenCalledOnce()
    })

    it('refuses a download while it checks those from before, and when the tools cannot run', async () => {
        const { manager, options } = downloads()
        const media = manager()
        await expect(media.start(inspected(), '140')).rejects.toThrow('Media is still checking the downloads from before it last closed, so try again in a moment')
        await media.recovered
        options.toolPaths = () => {
            throw new Error('Install the tools first, in Tools below')
        }
        await expect(media.start(inspected(), '140')).rejects.toThrow('Install the tools first, in Tools below')
        expect(media.busy()).toBe(false)
    })
})

describe('the downloads from before the app last closed', () => {
    // A download's folder with its journal and file as an earlier run left them.
    function leave(cacheDir: string, journal: Record<string, unknown>, file?: string) {
        const dir = join(cacheDir, 'downloads', String(journal['id']))
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'download.json'), JSON.stringify({ url: 'https://example.com/ok', title: 'Me at the zoo', channel: 'jawed', videoId: 'jNQXAC9IVRw', format: '137+140', audioOnly: false, height: 1080, ...journal }))
        if (file !== undefined) writeFileSync(join(dir, 'media.mp4'), file)
        return dir
    }

    it('notes one that reached the library before the app closed, by the SHA-256 of the file there', async () => {
        const { library, cacheDir, rows, states, manager } = downloads()
        const target = join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4')
        writeFileSync(target, 'video')
        leave(cacheDir, { id: 'moved', phase: 'finishing', file: 'media.mp4', size: 5, sha256: sha256('video'), target })
        const media = manager()
        await media.recovered
        expect(rows()).toEqual([expect.objectContaining({ path: target, size: 5, sha256: sha256('video') })])
        expect(states.at(-1)).toMatchObject({ waiting: [], last: { outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4' } })
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
    })

    it('makes one wait whose target holds another file of the same size, or none, and takes out its copy', async () => {
        const { library, cacheDir, rows, states, manager } = downloads()
        const target = join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4')
        writeFileSync(target, 'other')
        writeFileSync(join(library, 'copy.rabbitdock-part'), 'vid')
        leave(cacheDir, { id: 'same-size', phase: 'finishing', file: 'media.mp4', size: 5, sha256: sha256('video'), target, provisional: join(library, 'copy.rabbitdock-part') }, 'video')
        leave(cacheDir, { id: 'not-yet', phase: 'finishing', file: 'media.mp4', size: 5, sha256: sha256('video'), target: join(library, 'missing.mp4') }, 'video')
        leave(cacheDir, { id: 'kept', phase: 'waiting', file: 'media.mp4', reason: 'No library' }, 'video')
        const media = manager()
        await media.recovered
        expect(rows()).toEqual([])
        expect(readdirSync(library)).toEqual(['Me at the zoo [jNQXAC9IVRw] 1080p.mp4'])
        expect(states.at(-1)!.waiting.sort((a, b) => a.id.localeCompare(b.id))).toEqual([
            { id: 'kept', title: 'Me at the zoo', reason: 'No library' },
            { id: 'not-yet', title: 'Me at the zoo', reason: 'The app closed before the video reached the library' },
            { id: 'same-size', title: 'Me at the zoo', reason: 'The app closed before the video reached the library' },
        ])
    })

    it('forgets one that yt-dlp had not finished, one without its file, and a folder without a journal, but leaves one it cannot read', async () => {
        const { cacheDir, states, manager } = downloads()
        leave(cacheDir, { id: 'downloading', phase: 'downloading' }, 'part')
        leave(cacheDir, { id: 'no-file', phase: 'finishing', file: 'media.mp4' })
        leave(cacheDir, { id: 'never-done', phase: 'finishing' })
        mkdirSync(join(cacheDir, 'downloads', 'empty'))
        mkdirSync(join(cacheDir, 'downloads', 'broken'))
        writeFileSync(join(cacheDir, 'downloads', 'broken', 'download.json'), '{')
        // A folder in place of the journal, which reading fails on like a journal it may not read.
        mkdirSync(join(cacheDir, 'downloads', 'unreadable', 'download.json'), { recursive: true })
        const media = manager()
        await media.recovered
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual(['unreadable'])
        expect(states.at(-1)).toMatchObject({ waiting: [] })
    })

    it('checks a copy against the SHA-256 of the video when it tries again, and keeps the file when they differ', async () => {
        const { library, cacheDir, states, manager } = downloads({ sameVolume: () => false })
        leave(cacheDir, { id: 'wrong', phase: 'waiting', file: 'media.mp4', size: 5, sha256: sha256('other'), reason: 'No library' }, 'video')
        const media = manager()
        await media.recovered
        media.retry('wrong')
        expect((await ended(states)).waiting).toEqual([{ id: 'wrong', title: 'Me at the zoo', reason: `The copy in ${library} came out different from the video, so Media left it out` }])
        expect(readdirSync(library)).toEqual([])
        expect(existsSync(join(cacheDir, 'downloads', 'wrong', 'media.mp4'))).toBe(true)
    })

    it('has nothing to check without downloads, and says so when it cannot read them', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const quiet = downloads()
        await expect(quiet.manager().recovered).resolves.toBeUndefined()
        expect(warn).not.toHaveBeenCalled()
        const broken = downloads()
        writeFileSync(join(broken.cacheDir, 'downloads'), '')
        const media = broken.manager()
        await media.recovered
        expect(warn).toHaveBeenCalledWith('Media could not check the downloads from before', expect.objectContaining({ code: 'ENOTDIR' }))
        expect(broken.states.at(-1)).toEqual({ active: null, waiting: [], last: null })
    })
})

describe('sizeOf', () => {
    it('writes a size the way a person reads it', () => {
        expect([0, 999, 1000, 1_500_000, 2 ** 30, 5e12, 7e15].map(sizeOf)).toEqual(['0 bytes', '999 bytes', '1.0 KB', '1.5 MB', '1.1 GB', '5.0 TB', '7000.0 TB'])
    })
})
