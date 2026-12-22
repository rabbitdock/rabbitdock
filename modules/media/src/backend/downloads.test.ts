import { createHash } from 'node:crypto'
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, parse } from 'node:path'
import type { DownloadsState } from '../downloads'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { openModuleDatabase, type ModuleDatabase } from '../../../../src/main/module-database'
import { spawnContained } from '../../../../src/main/module-process'
import { moveNew } from '../../../../src/main/move-new'
import { ProcessRecords } from '../../../../src/main/process-records'
import { buildOptions, preferredOption, type Format, type Inspected } from '../formats'
import { createDownloads, DETAILS_MIGRATION, DOWNLOADS_MIGRATION, type DownloadsOptions } from './downloads'
import { fileName } from './naming'

// Plays yt-dlp, as the path of the URL says. ok writes the progress of each format of -f, with the
// speed and the time left in the middle, a step of FFmpeg's when they are joined, the file and where
// it is, that last without a line break, which only the end of the output ends. big does the same
// with a file of 32 MB. hang writes some progress and waits to be stopped, fail fails, silent fails
// without a word, nofile says nothing of the file, and elsewhere says it is outside the folder of
// -P. A format that is not joined is WEBM, unless the URL says ext.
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
    console.log('rabbitdock-download ' + format + ' 50 100 NA 2500000.5 2')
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

// rm removes as ever, unless a test says it fails.
vi.mock(import('node:fs/promises'), async (importOriginal) => {
    const actual = await importOriginal()
    return { ...actual, rm: vi.fn(actual.rm) }
})

let scripts: string
const folders: string[] = []
const opened: ModuleDatabase[] = []

beforeAll(() => {
    scripts = mkdtempSync(join(tmpdir(), 'rabbitdock-yt-dlp-'))
    writeFileSync(join(scripts, 'yt-dlp.mjs'), FAKE_YT_DLP)
})

afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(rm).mockReset()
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
    return {
        token: 1,
        url: `https://example.com/${path}`,
        title: 'Me at the zoo',
        videoId: 'jNQXAC9IVRw',
        site: 'Youtube',
        channel: 'jawed',
        channelId: 'UC4QobU6STFB0P71PMvOGN5A',
        duration: 19,
        publishedOn: '2005-04-24',
        options,
        preferred: preferredOption(options),
    }
}
// What the library notes of it besides the file.
const details = { duration: 19, published_on: '2005-04-24', site: 'Youtube', channel_id: 'UC4QobU6STFB0P71PMvOGN5A' }

// Downloads as the backend sets them up, with the fake yt-dlp through the app's own spawn.
function downloads(changes: Partial<DownloadsOptions> = {}) {
    const cacheDir = folder()
    const library = folder()
    const db = openModuleDatabase(join(folder(), 'data.sqlite'), [DOWNLOADS_MIGRATION, DETAILS_MIGRATION])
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
    const rows = () => db.prepare('SELECT path, url, title, channel, video_id, format, size, sha256, duration, height, kind, published_on, site, channel_id FROM downloads ORDER BY id').all()
    return { cacheDir, library, db, states, rows, options, manager: () => createDownloads(options) }
}

// A spawn whose processes end when asked, but are never confirmed gone.
function unconfirmed(spawn: DownloadsOptions['spawn']): DownloadsOptions['spawn'] {
    return async (file, args, output) => {
        const child = await spawn(file, args, output)
        return { ...child, stop: () => child.stop().then(() => Promise.reject(new Error('Time ran out'))) }
    }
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
        const speeds = states.flatMap(({ active }) => (active ? [`${active.phase} ${active.speed} ${active.eta}`] : []))
        expect(speeds).toEqual(expect.arrayContaining(['downloading null null', 'downloading 2500001 2', 'processing null null', 'finishing null null']))
        expect(speeds).not.toContain('processing 2500001 2')
        const content = 'video of https://example.com/ok'
        expect(readFileSync(join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4'), 'utf8')).toBe(content)
        expect(rows()).toEqual([
            { path: join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4'), url: 'https://example.com/ok', title: 'Me at the zoo', channel: 'jawed', video_id: 'jNQXAC9IVRw', format: '137+140', size: content.length, sha256: sha256(content), height: 1080, kind: 'video', ...details },
        ])
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
    })

    it('says each time that a download reached the library, once it is noted there', async () => {
        const noted: number[] = []
        const { states, options, rows } = downloads()
        options.saved = () => noted.push(rows().length)
        const media = createDownloads(options)
        await media.recovered
        await media.start(inspected('fail'), '140')
        await ended(states)
        expect(noted).toEqual([])
        await media.start(inspected(), '140')
        await ended(states)
        await media.start(inspected(), '137+140')
        await ended(states)
        expect(noted).toEqual([1, 2])
    })

    it('names an audio by its title and id, in its own kind of file', async () => {
        const { states, library, rows, manager } = downloads()
        const media = manager()
        await media.recovered
        const started = await media.start({ ...inspected('ok?ext=m4a') }, '140')
        expect(started.active!.part).toBeNull()
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw].m4a' })
        expect(states.every(({ active }) => active === null || active.part === null)).toBe(true)
        expect(existsSync(join(library, 'Me at the zoo [jNQXAC9IVRw].m4a'))).toBe(true)
        expect(rows()).toEqual([expect.objectContaining({ height: null, kind: 'audio', ...details })])
    })

    it('notes the download in its folder as it starts, and the name in the library before each try', async () => {
        const { states, cacheDir, library, options, manager } = downloads()
        const journal = (id: string) => JSON.parse(readFileSync(join(cacheDir, 'downloads', id, 'download.json'), 'utf8')) as Record<string, unknown>
        const tries: [string, unknown][] = []
        let id = ''
        options.moveNew = async (from, to) => {
            tries.push([to, (journal(id)['move'] as { to: string }).to])
            if (tries.length === 1) throw Object.assign(new Error('taken'), { code: 'EEXIST' })
            await moveNew(from, to)
        }
        const media = manager()
        await media.recovered
        id = (await media.start(inspected('hang'), '137+140')).active!.id
        expect(journal(id)).toEqual({
            id,
            url: 'https://example.com/hang',
            title: 'Me at the zoo',
            channel: 'jawed',
            videoId: 'jNQXAC9IVRw',
            format: '137+140',
            height: 1080,
            kind: 'video',
            duration: 19,
            publishedOn: '2005-04-24',
            site: 'Youtube',
            channelId: 'UC4QobU6STFB0P71PMvOGN5A',
        })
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
        const [first, second, third] = [1, 2, 3].map((attempt) => join(library, fileName('Me at the zoo', 'jNQXAC9IVRw', 1080, '.mp4', attempt)))
        writeFileSync(first!, 'mine')
        // Taken once Media has looked, right before the move.
        const move = vi.fn(async (from: string, to: string) => {
            if (to === second) writeFileSync(to, 'mine too')
            await moveNew(from, to)
        })
        options.moveNew = move
        const media = manager()
        await media.recovered
        await media.start(inspected(), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p (3).mp4' })
        // A name that is taken already gets no move, and each move takes the file of the cache.
        expect(move.mock.calls).toEqual([second, third].map((to) => [expect.stringMatching(/media\.mp4$/), to]))
        expect(readFileSync(first!, 'utf8')).toBe('mine')
        expect(readFileSync(second!, 'utf8')).toBe('mine too')
        expect(readFileSync(third!, 'utf8')).toBe('video of https://example.com/ok')
    })

    it('leaves the name of an item to it also while its file is not there, like on a drive that is not connected', async () => {
        const { states, library, rows, manager } = downloads()
        const media = manager()
        await media.recovered
        const [first, second] = [1, 2].map((attempt) => join(library, fileName('Me at the zoo', 'jNQXAC9IVRw', 1080, '.mp4', attempt)))
        await media.start(inspected(), '137+140')
        await ended(states)
        rmSync(first!)
        await media.start(inspected('ok?again'), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p (2).mp4' })
        expect(readdirSync(library)).toHaveLength(1)
        expect(rows()).toEqual([expect.objectContaining({ path: first, url: 'https://example.com/ok' }), expect.objectContaining({ path: second, url: 'https://example.com/ok?again' })])

        // On Windows a name in another case is the same name.
        rmSync(second!)
        await media.start({ ...inspected(), title: 'ME AT THE ZOO' }, '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'ME AT THE ZOO [jNQXAC9IVRw] 1080p (3).mp4' })
    })

    it('copies into a library on another volume beside the name, checks the copy and then moves it', async () => {
        const { states, library, manager } = downloads({ sameVolume: () => false })
        const media = manager()
        await media.recovered
        await media.start(inspected(), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
        expect(readdirSync(library)).toEqual(['Me at the zoo [jNQXAC9IVRw] 1080p.mp4'])
        // Reading the file takes the first third of finishing, copying it the second, and reading
        // the copy the last.
        const fractions = states.flatMap(({ active }) => (active?.phase === 'finishing' ? [active.fraction!] : []))
        expect(fractions).toHaveLength(4)
        ;[0, 1 / 3, 2 / 3, 1].forEach((fraction, index) => expect(fractions[index]).toBeCloseTo(fraction))
    })

    it('tells how far it read, copied and checked a large file', async () => {
        const { states, manager } = downloads({ sameVolume: () => false })
        const media = manager()
        await media.recovered
        await media.start(inspected('big'), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
        const fractions = states.flatMap(({ active }) => (active?.phase === 'finishing' ? [active.fraction!] : []))
        expect(fractions.some((fraction) => fraction > 0 && fraction < 1 / 3)).toBe(true)
        expect(fractions.some((fraction) => fraction > 1 / 3 && fraction < 2 / 3)).toBe(true)
        expect(fractions.some((fraction) => fraction > 2 / 3 && fraction < 1)).toBe(true)
        expect(fractions.every((fraction, index) => fraction >= (fractions[index - 1] ?? 0) && fraction <= 1)).toBe(true)
    })

    it('checks the copy as the disk has it, and leaves out one that came out different', async () => {
        const { states, library, cacheDir, options } = downloads({ sameVolume: () => false })
        let changedCopy = false
        options.emit = (state) => {
            states.push(structuredClone(state))
            // Once the last bytes are written, before the copy is read back.
            if (!changedCopy && state.active?.phase === 'finishing' && state.active.fraction! > 0.6) {
                changedCopy = true
                const journal = JSON.parse(readFileSync(join(cacheDir, 'downloads', state.active.id, 'download.json'), 'utf8')) as { copy: { path: string } }
                appendFileSync(journal.copy.path, 'more')
            }
        }
        const media = createDownloads(options)
        await media.recovered
        await media.start(inspected(), '137+140')
        expect((await ended(states)).waiting).toEqual([expect.objectContaining({ reason: `The copy in ${library} came out different from the video, so Media left it out` })])
        expect(changedCopy).toBe(true)
        expect(readdirSync(library)).toEqual([])
    })

    it('reads the file for the whole of finishing in a library on the same volume', async () => {
        const { states, manager } = downloads()
        const media = manager()
        await media.recovered
        await media.start(inspected(), '137+140')
        await ended(states)
        expect(states.flatMap(({ active }) => (active?.phase === 'finishing' ? [active.fraction] : []))).toEqual([0, 1])
    })

    it('notes the copy it makes in the library, and that it made it', async () => {
        const { states, cacheDir, library, options } = downloads({ sameVolume: () => false })
        let noted: unknown
        options.emit = (state) => {
            states.push(structuredClone(state))
            if (noted === undefined && state.active?.phase === 'finishing' && state.active.fraction! > 0.5) {
                const journal = JSON.parse(readFileSync(join(cacheDir, 'downloads', state.active.id, 'download.json'), 'utf8')) as { copy: { path: string } }
                noted = existsSync(journal.copy.path) && journal.copy
            }
        }
        const media = createDownloads(options)
        await media.recovered
        const { active } = await media.start(inspected('big'), '137+140')
        await ended(states)
        expect(noted).toEqual({ path: join(library, `${active!.id}.rabbitdock-part`), made: true })
    })

    it('never removes a file that has the name of its copy, which it did not make', async () => {
        const { states, library, cacheDir, options } = downloads({ sameVolume: () => false })
        let id = ''
        // Asked right before the copy is made.
        options.freeSpace = async () => {
            writeFileSync(join(library, `${id}.rabbitdock-part`), 'not Media’s')
            return 2 ** 40
        }
        const media = createDownloads(options)
        await media.recovered
        id = (await media.start(inspected(), '137+140')).active!.id
        expect((await ended(states)).waiting).toEqual([expect.objectContaining({ reason: expect.stringContaining('EEXIST') })])
        expect(readFileSync(join(library, `${id}.rabbitdock-part`), 'utf8')).toBe('not Media’s')
        await media.discard(id)
        expect(readFileSync(join(library, `${id}.rabbitdock-part`), 'utf8')).toBe('not Media’s')
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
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

    it('gives up once every name up to 999 is taken, and takes the last one once it is free', async () => {
        const move = vi.fn(moveNew)
        const { states, library, manager } = downloads({ moveNew: move })
        const names = Array.from({ length: 999 }, (_, index) => fileName('Me at the zoo', 'jNQXAC9IVRw', null, '.webm', index + 1))
        for (const name of names) writeFileSync(join(library, name), '')
        const media = manager()
        await media.recovered
        const { active } = await media.start(inspected(), '140')
        expect((await ended(states)).waiting).toEqual([expect.objectContaining({ reason: `Every name for this video is taken in ${library}` })])
        expect(move).not.toHaveBeenCalled()
        rmSync(join(library, names.at(-1)!))
        media.retry(active!.id)
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] (999).webm' })
        expect(move).toHaveBeenCalledOnce()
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
        expect(Math.max(...after)).toBeLessThan(1 / 3)
        expect(readdirSync(library)).toEqual([])
    })

    it('stops copying the file once the download is canceled, and takes the copy out', async () => {
        const { final, after, library } = await cancelWhen((fraction) => fraction > 0.4 && fraction < 0.6, false)
        expect(final.last).toMatchObject({ outcome: 'canceled' })
        expect(Math.max(...after)).toBeLessThan(2 / 3)
        expect(readdirSync(library)).toEqual([])
    })

    it('stops checking the copy once the download is canceled, and takes the copy out', async () => {
        const { final, after, library, cacheDir } = await cancelWhen((fraction) => fraction > 0.7 && fraction < 0.9, false)
        expect(final.last).toMatchObject({ outcome: 'canceled' })
        expect(Math.max(...after)).toBeLessThan(1)
        expect(readdirSync(library)).toEqual([])
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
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
        expect(media.retry(running.active!.id)).toEqual({ active: { id: running.active!.id, title: 'Me at the zoo', phase: 'finishing', fraction: 0, part: null, speed: null, eta: null }, waiting: [], last: null })
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
        expect(rows()).toHaveLength(1)

        const discarded = await media.start(inspected(), '140')
        available = false
        expect((await ended(states)).waiting).toHaveLength(1)
        expect(await media.discard(discarded.active!.id)).toMatchObject({ waiting: [] })
        expect(states.at(-1)).toMatchObject({ waiting: [] })
        await expect(media.discard(discarded.active!.id)).rejects.toThrow('That download does not wait for the library')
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
            throw new Error('Install the tools first')
        }
        await expect(media.start(inspected(), '140')).rejects.toThrow('Install the tools first')
        expect(media.busy()).toBe(false)
    })

    it('refuses to try again or to discard while it checks the downloads from before', async () => {
        const { manager } = downloads()
        const media = manager()
        const checking = 'Media is still checking the downloads from before it last closed, so try again in a moment'
        expect(() => media.retry('other')).toThrow(checking)
        await expect(media.discard('other')).rejects.toThrow(checking)
        await media.recovered
        expect(() => media.retry('other')).toThrow('That download does not wait for the library')
        await expect(media.discard('other')).rejects.toThrow('That download does not wait for the library')
    })

    it('removes what a download left again a little later while another program holds it', async () => {
        const { states, cacheDir, manager } = downloads()
        const media = manager()
        await media.recovered
        vi.mocked(rm).mockRejectedValueOnce(Object.assign(new Error('busy'), { code: 'EBUSY' }))
        const { active } = await media.start(inspected(), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
        expect(vi.mocked(rm).mock.calls.map(([path]) => path)).toEqual([join(cacheDir, 'downloads', active!.id), join(cacheDir, 'downloads', active!.id)])
    })

    it('notes once a download whose folder it could not remove, which the next start removes', async () => {
        const { states, cacheDir, rows, manager } = downloads()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const media = manager()
        await media.recovered
        vi.mocked(rm).mockRejectedValueOnce(Object.assign(new Error('not empty'), { code: 'ENOTEMPTY' }))
        const { active } = await media.start(inspected(), '137+140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
        expect(warn).toHaveBeenCalledWith('Media could not remove what a download left', expect.objectContaining({ code: 'ENOTEMPTY' }))
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([active!.id])
        const again = manager()
        await again.recovered
        expect(again.state()).toEqual({ active: null, waiting: [], last: null })
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
        expect(rows()).toHaveLength(1)
    })

    it('leaves the files of a yt-dlp that is not confirmed gone, says so, and starts no other download until the next start', async () => {
        const { states, cacheDir, options, manager } = downloads()
        const spawn = options.spawn
        options.spawn = unconfirmed(spawn)
        const media = manager()
        await media.recovered
        expect(media.stuck()).toBe(false)
        const { active } = await media.start(inspected('hang'), '137+140')
        await vi.waitFor(() => expect(states.at(-1)?.active?.fraction).toBe(1))
        media.cancel(active!.id)
        expect((await ended(states)).last).toEqual({ id: active!.id, title: 'Me at the zoo', outcome: 'failed', error: 'yt-dlp did not end when asked, so its files stay until the app starts again' })
        expect(media.stuck()).toBe(true)
        expect(media.busy()).toBe(false)
        await expect(media.start(inspected(), '140')).rejects.toThrow('A yt-dlp that Media stopped did not end, so download this video once the app starts again')
        expect(media.busy()).toBe(false)
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([active!.id])

        const again = createDownloads({ ...options, spawn })
        await again.recovered
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
        expect(again.stuck()).toBe(false)
        await again.start(inspected(), '140')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
    })

    // As it starts to finish, and right before the move, in a library on the same volume and on
    // another, where the copy is ready by then, and goes, since no move from it started.
    it.each([
        ['as it starts to finish', true, (fraction: number) => fraction === 0],
        ['before the move', true, (fraction: number) => fraction === 1],
        ['before the move of the copy', false, (fraction: number) => fraction === 1],
    ])('makes a download wait when its journal cannot be written %s, and finishes it on another try', async (_when, sameVolume, when) => {
        const { states, cacheDir, library, rows, options } = downloads({ sameVolume: () => sameVolume })
        let blocked = ''
        options.emit = (state) => {
            states.push(structuredClone(state))
            if (!blocked && state.active?.phase === 'finishing' && when(state.active.fraction!)) {
                blocked = join(cacheDir, 'downloads', state.active.id, 'download.json.new')
                mkdirSync(blocked)
            }
        }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const media = createDownloads(options)
        await media.recovered
        const { active } = await media.start(inspected(), '137+140')
        expect((await ended(states)).waiting).toEqual([{ id: active!.id, title: 'Me at the zoo', reason: expect.stringContaining('download.json.new') }])
        expect(media.busy()).toBe(false)
        expect(warn).toHaveBeenCalledWith('Media could not note a download, or take out its copy', expect.objectContaining({ code: 'EISDIR' }))
        expect(readdirSync(library)).toEqual([])
        rmSync(blocked, { recursive: true })
        media.retry(active!.id)
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
        expect(rows()).toHaveLength(1)
        expect(readdirSync(library)).toEqual(['Me at the zoo [jNQXAC9IVRw] 1080p.mp4'])
    })

    it('notes the file of yt-dlp before it reads it, so that the download waits should the app close meanwhile', async () => {
        const { states, cacheDir, options } = downloads()
        let noted: unknown
        options.emit = (state) => {
            states.push(structuredClone(state))
            if (noted === undefined && state.active?.phase === 'finishing' && state.active.fraction! > 0) {
                noted = JSON.parse(readFileSync(join(cacheDir, 'downloads', state.active.id, 'download.json'), 'utf8')).file
            }
        }
        const media = createDownloads(options)
        await media.recovered
        await media.start(inspected('big'), '137+140')
        await ended(states)
        expect(noted).toBe('media.mp4')
    })

    it('ends a download whose step fails in a way that it does not handle itself, like the page not hearing of it', async () => {
        const { states, library, options } = downloads()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        let fail: ((state: DownloadsState) => boolean) | undefined = (state) => state.active?.phase === 'finishing'
        options.emit = (state) => {
            if (fail?.(state)) {
                fail = undefined
                throw new Error('The page is gone')
            }
            states.push(structuredClone(state))
        }
        const media = createDownloads(options)
        await media.recovered
        const { active } = await media.start(inspected(), '137+140')
        expect((await ended(states)).last).toEqual({ id: active!.id, title: 'Me at the zoo', outcome: 'failed', error: 'The page is gone' })
        expect(warn).toHaveBeenCalledWith('A download of Media failed', expect.objectContaining({ message: 'The page is gone' }))
        expect(media.busy()).toBe(false)

        // One that has ended already, like one that waits, stays as it ended.
        let available = true
        options.library = () => {
            if (!available) throw new Error('No library')
            return library
        }
        fail = (state) => state.waiting.length > 0
        const again = createDownloads(options)
        await again.recovered
        await again.start(inspected(), '140')
        available = false
        await vi.waitFor(() => expect(again.busy()).toBe(false))
        expect(again.state()).toMatchObject({ waiting: [expect.objectContaining({ reason: 'No library' })], last: null })
    })

    it('takes out the folder of a download whose journal cannot be written as it starts', async () => {
        const { cacheDir, manager } = downloads()
        const media = manager()
        await media.recovered
        // What JSON cannot write, like a journal that cannot be written.
        await expect(media.start({ ...inspected(), channel: 1n as unknown as string }, '140')).rejects.toThrow('BigInt')
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
        expect(media.busy()).toBe(false)
    })

    it('finishes on the next start the removal of a download that was discarded, should it fail now', async () => {
        const denied = Object.assign(new Error('Access is denied'), { code: 'EPERM' })
        const { states, cacheDir, options, manager } = downloads({ sameVolume: () => false })
        let copy = ''
        // A copy that turns into a folder, which its removal fails on, like a file it may not remove.
        options.moveNew = async (from) => {
            copy = from
            rmSync(from)
            mkdirSync(join(from, 'inside'), { recursive: true })
            throw denied
        }
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const media = manager()
        await media.recovered
        const { active } = await media.start(inspected(), '140')
        expect((await ended(states)).waiting).toEqual([expect.objectContaining({ reason: 'Access is denied' })])
        expect(await media.discard(active!.id)).toMatchObject({ waiting: [] })
        expect(warn).toHaveBeenCalledWith('Media could not remove what a download left', expect.anything())
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([active!.id])
        // Not waiting again, though its removal fails again.
        const again = manager()
        await again.recovered
        expect(again.state().waiting).toEqual([])
        rmSync(copy, { recursive: true })
        await manager().recovered
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
    })
})

describe('DETAILS_MIGRATION', () => {
    it('keeps the downloads from before, which know nothing of what it adds', () => {
        const path = join(folder(), 'data.sqlite')
        const before = openModuleDatabase(path, [DOWNLOADS_MIGRATION])
        before.prepare("INSERT INTO downloads (path, url, title, video_id, format, size, sha256, downloaded_at) VALUES ('E:/a.mp4', 'https://example.com/ok', 'Me at the zoo', 'jNQXAC9IVRw', '18', 5, 'abc', '2026-12-06T10:00:00.000Z')").run()
        before.close()
        const db = openModuleDatabase(path, [DOWNLOADS_MIGRATION, DETAILS_MIGRATION])
        opened.push(db)
        expect(db.prepare('SELECT title, duration, height, kind, published_on, site, channel_id FROM downloads').all()).toEqual([{ title: 'Me at the zoo', duration: null, height: null, kind: null, published_on: null, site: null, channel_id: null }])
        expect(() => db.prepare("UPDATE downloads SET kind = 'picture'").run()).toThrow('CHECK constraint failed')
    })
})

describe('the downloads from before the app last closed', () => {
    // A download's folder with its journal and file as an earlier run left them.
    function leave(cacheDir: string, journal: Record<string, unknown>, file?: string) {
        const dir = join(cacheDir, 'downloads', String(journal['id']))
        mkdirSync(dir, { recursive: true })
        writeFileSync(join(dir, 'download.json'), JSON.stringify({ url: 'https://example.com/ok', title: 'Me at the zoo', channel: 'jawed', videoId: 'jNQXAC9IVRw', format: '137+140', height: 1080, ...journal }))
        if (file !== undefined) writeFileSync(join(dir, 'media.mp4'), file)
        return dir
    }
    const video = { file: 'media.mp4', size: 5, sha256: sha256('video') }

    it('notes one that a move put in the library, once its source is gone and the file there has its SHA-256', async () => {
        const { library, cacheDir, rows, states, manager } = downloads()
        const target = join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4')
        writeFileSync(target, 'video')
        const dir = leave(cacheDir, { id: 'moved', ...video, move: { from: join(cacheDir, 'downloads', 'moved', 'media.mp4'), to: target } })
        const media = manager()
        await media.recovered
        // A journal from before Media noted the details has none of them.
        expect(rows()).toEqual([expect.objectContaining({ path: target, size: 5, sha256: sha256('video'), height: 1080, kind: null, duration: null, published_on: null, site: null, channel_id: null })])
        expect(states.at(-1)).toMatchObject({ waiting: [], last: { outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4' } })
        expect(existsSync(dir)).toBe(false)
    })

    it('takes no file there for the download while the source of the move is still in its place, though they are alike', async () => {
        const { library, cacheDir, rows, states, manager } = downloads()
        // The same video, from an earlier download.
        const earlier = join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4')
        writeFileSync(earlier, 'video')
        const dir = leave(cacheDir, { id: 'again', ...video, move: { from: join(cacheDir, 'downloads', 'again', 'media.mp4'), to: earlier } }, 'video')
        const media = manager()
        await media.recovered
        expect(rows()).toEqual([])
        expect(states.at(-1)!.waiting).toEqual([{ id: 'again', title: 'Me at the zoo', reason: 'The app closed before the video reached the library' }])
        media.retry('again')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p (2).mp4' })
        expect(rows()).toEqual([expect.objectContaining({ path: join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p (2).mp4') })])
        expect(existsSync(dir)).toBe(false)
    })

    it('keeps a move whose library cannot be reached, also with its file gone from the cache, until it can tell', async () => {
        const { library, cacheDir, rows, states, manager } = downloads()
        const gone = join(library, 'drive')
        const target = join(gone, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4')
        const dir = leave(cacheDir, { id: 'away', ...video, move: { from: join(cacheDir, 'downloads', 'away', 'media.mp4'), to: target } })
        const media = manager()
        await media.recovered
        expect(states.at(-1)!.waiting).toEqual([{ id: 'away', title: 'Me at the zoo', reason: `Media cannot reach ${gone}, so it cannot tell whether the video reached the library` }])
        expect(existsSync(join(dir, 'download.json'))).toBe(true)
        // Tried while the drive is still away, it waits again.
        media.retry('away')
        expect((await ended(states)).waiting).toHaveLength(1)
        mkdirSync(gone)
        writeFileSync(target, 'video')
        media.retry('away')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4' })
        expect(rows()).toEqual([expect.objectContaining({ path: target })])
    })

    it('forgets a move whose file left the cache but is not in the library, and says so on another try', async () => {
        const { library, cacheDir, rows, states, manager } = downloads()
        // Another file of the same size.
        const target = join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4')
        writeFileSync(target, 'other')
        leave(cacheDir, { id: 'lost', ...video, move: { from: join(cacheDir, 'downloads', 'lost', 'media.mp4'), to: target } })
        const media = manager()
        await media.recovered
        expect(states.at(-1)).toMatchObject({ waiting: [] })
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
        expect(rows()).toEqual([])
        rmSync(target)

        // A move that could not tell when the app started, and is lost once it can.
        const gone = join(library, 'drive')
        leave(cacheDir, { id: 'away', ...video, move: { from: join(cacheDir, 'downloads', 'away', 'media.mp4'), to: join(gone, 'video.mp4') } })
        const again = manager()
        await again.recovered
        mkdirSync(gone)
        again.retry('away')
        expect((await ended(states)).last).toEqual({ id: 'away', title: 'Me at the zoo', outcome: 'failed', error: `The video left Media's cache for ${join(gone, 'video.mp4')}, where it no longer is` })
        expect(rows()).toEqual([])
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
    })

    it('makes a download wait whose copy was lost, while the cache still has the file, and copies it again', async () => {
        const { library, cacheDir, rows, states, manager } = downloads({ sameVolume: () => false })
        const target = join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4')
        const move = { from: join(library, 'lost.rabbitdock-part'), to: target }
        leave(cacheDir, { id: 'at-start', ...video, move }, 'video')
        const media = manager()
        await media.recovered
        expect(media.state().waiting).toEqual([{ id: 'at-start', title: 'Me at the zoo', reason: 'The app closed before the video reached the library' }])
        media.retry('at-start')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })

        // And on another try, which finds it lost once it can tell.
        leave(cacheDir, { id: 'on-a-try', ...video, move: { from: move.from, to: join(library, 'drive', 'video.mp4') } }, 'video')
        const again = manager()
        await again.recovered
        mkdirSync(join(library, 'drive'))
        again.retry('on-a-try')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p (2).mp4' })
        expect(rows()).toHaveLength(2)
    })

    it('forgets one that is over, whose files did not all go', async () => {
        const { cacheDir, manager } = downloads()
        leave(cacheDir, { id: 'closed', ...video, reason: 'No library', closed: true }, 'video')
        const media = manager()
        await media.recovered
        expect(media.state().waiting).toEqual([])
        expect(readdirSync(join(cacheDir, 'downloads'))).toEqual([])
    })

    it('goes on with the database and the library that the app has when it starts, like after an import', async () => {
        const { library, cacheDir, rows, states, manager } = downloads()
        // A library that the data before the import had.
        const before = folder()
        const target = join(before, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4')
        writeFileSync(target, 'video')
        writeFileSync(join(before, 'copied.rabbitdock-part'), 'vid')
        leave(cacheDir, { id: 'a-moved', ...video, move: { from: join(before, 'gone.rabbitdock-part'), to: target } })
        leave(cacheDir, { id: 'b-copied', ...video, copy: { path: join(before, 'copied.rabbitdock-part'), made: true } }, 'video')
        const media = manager()
        await media.recovered
        // The file that reached the library before is noted where it is, and the copy goes.
        expect(rows()).toEqual([expect.objectContaining({ path: target })])
        expect(readdirSync(before)).toEqual(['Me at the zoo [jNQXAC9IVRw] 1080p.mp4'])
        media.retry('b-copied')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved' })
        expect(readdirSync(library)).toEqual(['Me at the zoo [jNQXAC9IVRw] 1080p.mp4'])
    })

    it('removes a copy in the library only when Media made it', async () => {
        const { library, cacheDir, manager } = downloads()
        writeFileSync(join(library, 'mine.rabbitdock-part'), 'vid')
        writeFileSync(join(library, 'not-mine.rabbitdock-part'), 'someone else')
        leave(cacheDir, { id: 'made', ...video, copy: { path: join(library, 'mine.rabbitdock-part'), made: true } }, 'video')
        leave(cacheDir, { id: 'not-made', ...video, copy: { path: join(library, 'not-mine.rabbitdock-part'), made: false } }, 'video')
        const media = manager()
        await media.recovered
        expect(readdirSync(library)).toEqual(['not-mine.rabbitdock-part'])
        expect(media.state().waiting).toHaveLength(2)
    })

    it('forgets one that yt-dlp had not finished, one without its file, and a folder without a journal, but leaves one whose journal it cannot read or is not JSON', async () => {
        const { cacheDir, states, manager } = downloads()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        leave(cacheDir, { id: 'downloading' }, 'part')
        leave(cacheDir, { id: 'no-file', file: 'media.mp4' })
        mkdirSync(join(cacheDir, 'downloads', 'none'))
        // Cut short, and empty, like a power cut may leave it.
        for (const [id, text] of [['broken', '{'], ['empty', '']]) {
            leave(cacheDir, { id }, 'video')
            writeFileSync(join(cacheDir, 'downloads', id!, 'download.json'), text!)
        }
        // A folder in place of the journal, which reading fails on like a journal it may not read.
        mkdirSync(join(cacheDir, 'downloads', 'unreadable', 'download.json'), { recursive: true })
        const media = manager()
        await media.recovered
        expect(readdirSync(join(cacheDir, 'downloads')).toSorted()).toEqual(['broken', 'empty', 'unreadable'])
        expect(readdirSync(join(cacheDir, 'downloads', 'empty'))).toEqual(['download.json', 'media.mp4'])
        expect(warn).toHaveBeenCalledWith('Media could not check a download from before', expect.any(SyntaxError))
        expect(states.at(-1)).toMatchObject({ waiting: [] })
    })

    it('finishes in a library chosen since the one it moved to cannot be reached, while the cache has the file whole', async () => {
        const { library, cacheDir, rows, states, manager } = downloads({ sameVolume: () => false })
        const gone = join(library, 'drive')
        const target = join(gone, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4')
        for (const [id, file] of [['whole', 'video'], ['cut', 'vid']]) {
            const copy = join(gone, `${id}.rabbitdock-part`)
            leave(cacheDir, { id, ...video, copy: { path: copy, made: true }, move: { from: copy, to: target } }, file)
        }
        const media = manager()
        await media.recovered
        expect(media.state().waiting).toHaveLength(2)
        media.retry('whole')
        expect((await ended(states)).last).toMatchObject({ id: 'whole', outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4' })
        expect(rows()).toEqual([expect.objectContaining({ path: join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4') })])
        media.retry('cut')
        expect((await ended(states)).waiting).toEqual([{ id: 'cut', title: 'Me at the zoo', reason: `Media cannot reach ${gone}, so it cannot tell whether the video reached the library` }])
    })

    it('keeps waiting for the library it moved to, while that is still the library, and then goes on there', async () => {
        const { library, cacheDir, rows, states, options, manager } = downloads({ sameVolume: () => false })
        const gone = join(library, 'drive')
        options.library = () => gone
        const copy = join(gone, 'kept.rabbitdock-part')
        const target = join(gone, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4')
        leave(cacheDir, { id: 'kept', ...video, copy: { path: copy, made: true }, move: { from: copy, to: target } }, 'video')
        const media = manager()
        await media.recovered
        media.retry('kept')
        expect((await ended(states)).waiting).toEqual([{ id: 'kept', title: 'Me at the zoo', reason: `Media cannot reach ${gone}, so it cannot tell whether the video reached the library` }])
        // The drive comes back with the copy that did not move, which goes, since Media made it.
        mkdirSync(gone)
        writeFileSync(copy, 'video')
        media.retry('kept')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4' })
        expect(readdirSync(gone)).toEqual(['Me at the zoo [jNQXAC9IVRw] 1080p.mp4'])
        expect(rows()).toEqual([expect.objectContaining({ path: target })])
    })

    it('leaves for the next start a download that fails along the way, and checks the others', async () => {
        const { library, cacheDir, db, manager, options } = downloads()
        options.database = { ...db, prepare: (sql: string) => ({ ...db.prepare(sql), run: () => { throw new Error('database is locked') } }) } as typeof db
        const target = join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4')
        writeFileSync(target, 'video')
        const dir = leave(cacheDir, { id: 'a-moved', ...video, move: { from: join(cacheDir, 'downloads', 'a-moved', 'media.mp4'), to: target } })
        leave(cacheDir, { id: 'b-waiting', ...video, reason: 'No library' }, 'video')
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const media = manager()
        await media.recovered
        expect(warn).toHaveBeenCalledWith('Media could not check a download from before', expect.objectContaining({ message: 'database is locked' }))
        expect(existsSync(join(dir, 'download.json'))).toBe(true)
        expect(media.state().waiting).toEqual([{ id: 'b-waiting', title: 'Me at the zoo', reason: 'No library' }])
    })

    it.each([
        ['on the same volume', true],
        ['on another volume', false],
    ])('puts none that changed in the cache since in a library %s, and keeps it until it is what was downloaded again', async (_where, sameVolume) => {
        const move = vi.fn(moveNew)
        const { library, cacheDir, rows, states, manager } = downloads({ sameVolume: () => sameVolume, moveNew: move })
        // Another file of the same size.
        const dir = leave(cacheDir, { id: 'changed', ...video, reason: 'No library' }, 'other')
        const media = manager()
        await media.recovered
        media.retry('changed')
        expect((await ended(states)).waiting).toEqual([{ id: 'changed', title: 'Me at the zoo', reason: "The video in Media's cache changed since it was downloaded, so discard it and download it again" }])
        expect(move).not.toHaveBeenCalled()
        expect(readdirSync(library)).toEqual([])
        expect(rows()).toEqual([])
        writeFileSync(join(dir, 'media.mp4'), 'video')
        media.retry('changed')
        expect((await ended(states)).last).toMatchObject({ outcome: 'saved', name: 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4' })
        expect(rows()).toEqual([expect.objectContaining({ size: 5, sha256: sha256('video') })])
    })

    it('puts one that waits in the library also while a yt-dlp that it stopped is not confirmed gone', async () => {
        const { cacheDir, states, options, manager } = downloads()
        leave(cacheDir, { id: 'ready', ...video, reason: 'No library' }, 'video')
        options.spawn = unconfirmed(options.spawn)
        const media = manager()
        await media.recovered
        const { active } = await media.start(inspected('hang'), '137+140')
        media.cancel(active!.id)
        await ended(states)
        expect(media.stuck()).toBe(true)
        media.retry('ready')
        expect((await ended(states)).last).toMatchObject({ id: 'ready', outcome: 'saved' })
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