import { accessSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { BackendContext } from '@rabbitdock/contract'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openModuleDatabase, type ModuleDatabase } from '../../../../src/main/module-database'
import type { DownloadsState } from '../downloads'
import backend from './index'
import type { Run } from './inspect'

// accessSync and statSync check as ever, unless a test says that the library cannot be written in, and
// tell the tests what was looked at.
vi.mock(import('node:fs'), async (importOriginal) => {
    const actual = await importOriginal()
    return { ...actual, accessSync: vi.fn(actual.accessSync), statSync: vi.fn(actual.statSync) as unknown as typeof actual.statSync }
})

// yt-dlp, which the tests answer for.
const runYtDlp = vi.hoisted(() => vi.fn<Run>())
vi.mock(import('./inspect'), async (importOriginal) => ({ ...(await importOriginal()), runWith: () => runYtDlp }))

// No test reaches the internet, which these tests only need to fail to reach, see tools.test.ts.
vi.mock(import('./tools'), async (importOriginal) => ({
    ...(await importOriginal()),
    defaultDependencies: () => ({ api: 'https://api.github.com', fetch: async () => Promise.reject(new Error('offline')), run: async () => '', stream: async () => {}, platform: 'win32', arch: 'x64', maxDownload: 1, maxFile: 1 }),
}))

const folders = new Set<string>()
const opened: ModuleDatabase[] = []

// Media looks for the files in the background, also as a test ends, which closes the database that it
// reads, of which it only warns, and removes the folder that it reads, which Windows can refuse for a
// moment.
vi.spyOn(console, 'warn').mockImplementation(() => {})
afterEach(() => {
    for (const db of opened.splice(0)) db.close()
    for (const folder of folders) rmSync(folder, { recursive: true, force: true, maxRetries: 5 })
    folders.clear()
})

function folder(): string {
    const path = mkdtempSync(join(tmpdir(), 'rabbitdock-media-'))
    folders.add(path)
    return path
}

// Starts the backend the way the app's module host does, with its database in the given folder, and its
// cache in a folder that is there. The app's profile is the given folder, or none.
async function start(dataDir = folder(), emit: (event: string, data?: unknown) => void = () => {}, profile?: string, spawn?: BackendContext['spawn'], moveNew?: BackendContext['moveNew']) {
    mkdirSync(join(dataDir, 'cache'), { recursive: true })
    const methods = await backend({
        dataDir,
        cacheDir: join(dataDir, 'cache'),
        // The app's own check also follows links, see isAppFolder in src/main/folders.ts.
        isAppFolder: (path) => profile !== undefined && path.startsWith(profile),
        // The tests answer for yt-dlp and the tools, see runYtDlp and defaultDependencies above,
        // and downloads.test.ts runs a fake yt-dlp for the downloads.
        spawn: spawn ?? (() => Promise.reject(new Error('Media starts no process in these tests'))),
        moveNew: moveNew ?? (() => Promise.reject(new Error('Media moves no file in this test'))),
        emit,
        database: (migrations) => {
            const db = openModuleDatabase(join(dataDir, 'data.sqlite'), migrations)
            opened.push(db)
            return db
        },
    })
    // Async like the host, which answers a method that throws with a rejected call.
    return { dataDir, call: async (method: string, params?: unknown) => methods[method]!(params) }
}

describe('the tools of the media backend', () => {
    it('says what tools it has, and updates them in the background, telling the page each step', async () => {
        const heard: [string, unknown][] = []
        const { call } = await start(folder(), (event, data) => heard.push([event, structuredClone(data)]))
        expect(await call('tools')).toStrictEqual({ installed: {}, working: null, failures: {} })
        expect(await call('updateTools')).toMatchObject({ working: 'yt-dlp' })
        const tools = () => heard.filter(([event]) => event === 'tools')
        await vi.waitFor(() => expect(tools().at(-1)).toStrictEqual(['tools', { installed: {}, working: null, failures: { 'yt-dlp': 'offline', ffmpeg: 'offline', deno: 'offline' } }]))
        expect(tools()[0]).toStrictEqual(['tools', { installed: {}, working: 'yt-dlp', failures: {} }])
    })
})

// The tools in place, on Windows like the mocked dependencies say.
function installTools(dataDir: string) {
    for (const file of ['yt-dlp/yt-dlp.exe', 'ffmpeg/ffmpeg.exe', 'ffmpeg/ffprobe.exe', 'ffmpeg/LICENSE.txt', 'deno/deno.exe']) {
        mkdirSync(join(dataDir, 'cache', 'tools', file, '..'), { recursive: true })
        writeFileSync(join(dataDir, 'cache', 'tools', file), '')
    }
}
const answer = JSON.stringify({ title: 'Me at the zoo', id: 'jNQXAC9IVRw', channel: 'jawed', duration: 19, formats: [{ format_id: '18', vcodec: 'avc1', acodec: 'mp4a' }] })

describe('checking a URL with the media backend', () => {

    it("asks yt-dlp with Media's tools, and gives each answer a token of its own", async () => {
        runYtDlp.mockReset().mockResolvedValue(answer)
        const dataDir = folder()
        installTools(dataDir)
        const { call } = await start(dataDir)
        const url = 'https://www.youtube.com/watch?v=jNQXAC9IVRw'
        expect(await call('inspect', ` ${url}`)).toMatchObject({ token: 1, url, title: 'Me at the zoo', channel: 'jawed', duration: 19, preferred: '18' })
        expect((await call('inspect', url)) as { token: number }).toMatchObject({ token: 2 })
        expect(runYtDlp).toHaveBeenCalledWith(join(dataDir, 'cache', 'tools', 'yt-dlp', 'yt-dlp.exe'), expect.arrayContaining(['--ignore-config', `deno:${join(dataDir, 'cache', 'tools', 'deno', 'deno.exe')}`, url]), expect.anything())
    })

    it('refuses an address that is not one, and asks for the tools when they are missing', async () => {
        runYtDlp.mockReset()
        const { call } = await start()
        await expect(call('inspect', 'not a url')).rejects.toThrow('Write the whole address of a video, starting with https://')
        await expect(call('inspect', 'https://example.com/video')).rejects.toThrow("Install the tools first, in Media's settings")
        expect(runYtDlp).not.toHaveBeenCalled()
    })

    it('updates no tool while yt-dlp answers, and does once it has', async () => {
        let finish = (_output: string) => {}
        runYtDlp.mockReset().mockImplementation(() => new Promise((resolve) => (finish = resolve)))
        const dataDir = folder()
        installTools(dataDir)
        const { call } = await start(dataDir)
        const checking = call('inspect', 'https://example.com/video')
        await vi.waitFor(() => expect(runYtDlp).toHaveBeenCalled())
        await expect(call('updateTools')).rejects.toThrow('Media is checking a URL with the tools, so update them once it is done')
        finish(answer)
        await checking
        expect(await call('updateTools')).toMatchObject({ working: 'yt-dlp' })
        // And a failure lets the tools be updated too.
        runYtDlp.mockReset().mockRejectedValue(new Error('Video unavailable'))
        const failed = await start(dataDir)
        await expect(failed.call('inspect', 'https://example.com/video')).rejects.toThrow('Video unavailable')
        await expect(failed.call('updateTools')).resolves.toMatchObject({ working: 'yt-dlp' })
    })
})

describe('downloading with the media backend', () => {
    // A yt-dlp that runs until it is stopped.
    const hanging: BackendContext['spawn'] = async () => {
        let end = () => {}
        const exited = new Promise<number | null>((resolve) => (end = () => resolve(null)))
        return { pid: 1, exited, stop: async () => end() }
    }

    // A backend with the tools, a library and a URL checked, whose token is 1.
    async function ready(spawn?: BackendContext['spawn']) {
        runYtDlp.mockReset().mockResolvedValue(answer)
        const dataDir = folder()
        installTools(dataDir)
        const heard: DownloadsState[] = []
        const media = await start(dataDir, (event, data) => event === 'downloads' && heard.push(structuredClone(data) as DownloadsState), undefined, spawn)
        const library = folder()
        await media.call('setLibrary', library)
        await media.call('inspect', 'https://www.youtube.com/watch?v=jNQXAC9IVRw')
        // Once the downloads from before are checked.
        await vi.waitFor(() => expect(heard.length).toBeGreaterThan(0))
        return { ...media, heard, library }
    }

    it('downloads a format of a URL checked, by its token, and tells the page', async () => {
        const { call, heard } = await ready()
        await expect(call('startDownload', { token: 2, format: '18' })).rejects.toThrow('Check the address again, since Media no longer has what yt-dlp said of it')
        await expect(call('startDownload', undefined)).rejects.toThrow('Check the address again')
        expect(await call('startDownload', { token: 1, format: '18' })).toMatchObject({ active: { title: 'Me at the zoo', phase: 'downloading' } })
        await vi.waitFor(() => expect(heard.at(-1)).toMatchObject({ active: null, last: { outcome: 'failed', error: 'Media starts no process in these tests' } }))
        expect(await call('downloads')).toEqual(heard.at(-1))
    })

    it('keeps only the last ten URLs checked', async () => {
        const { call } = await ready()
        for (let checked = 0; checked < 10; checked++) await call('inspect', 'https://www.youtube.com/watch?v=jNQXAC9IVRw')
        await expect(call('startDownload', { token: 1, format: '18' })).rejects.toThrow('Check the address again')
        expect(await call('startDownload', { token: 2, format: '18' })).toMatchObject({ active: { phase: 'downloading' } })
    })

    it('updates no tool while a video downloads, and cancels, tries again and discards by id', async () => {
        const { call, heard } = await ready(hanging)
        const { active } = (await call('startDownload', { token: 1, format: '18' })) as DownloadsState
        await expect(call('updateTools')).rejects.toThrow('Media is downloading a video with the tools, so update them once it is done')
        await expect(call('cancelDownload', 'other')).rejects.toThrow('That download is not running')
        await expect(call('retryDownload', 'other')).rejects.toThrow('That download does not wait for the library')
        await expect(call('discardDownload', 'other')).rejects.toThrow('That download does not wait for the library')
        await call('cancelDownload', active!.id)
        await vi.waitFor(() => expect(heard.at(-1)).toMatchObject({ active: null, last: { outcome: 'canceled' } }))
        expect(await call('updateTools')).toMatchObject({ working: 'yt-dlp' })
    })

    it('updates no tool while a yt-dlp that it stopped is not confirmed gone', async () => {
        const stuck: BackendContext['spawn'] = async () => {
            let fail = (_error: Error) => {}
            const exited = new Promise<number | null>((_resolve, reject) => (fail = reject))
            return {
                pid: 1,
                exited,
                stop: async () => {
                    fail(new Error('Time ran out'))
                    throw new Error('Time ran out')
                },
            }
        }
        const { call, heard } = await ready(stuck)
        const { active } = (await call('startDownload', { token: 1, format: '18' })) as DownloadsState
        await call('cancelDownload', active!.id)
        await vi.waitFor(() => expect(heard.at(-1)).toMatchObject({ active: null, last: { outcome: 'failed' } }))
        await expect(call('updateTools')).rejects.toThrow('A yt-dlp that Media stopped did not end, so update the tools once the app starts again')
    })

    it('checks the library before a download, and says why it cannot take one', async () => {
        const { call, library, dataDir } = await ready()
        rmSync(library, { recursive: true })
        await expect(call('startDownload', { token: 1, format: '18' })).rejects.toThrow(`There is no folder at ${library}, so connect its drive or choose the library again`)
        mkdirSync(library)
        vi.mocked(accessSync).mockImplementationOnce(() => {
            throw Object.assign(new Error('read-only'), { code: 'EACCES' })
        })
        await expect(call('startDownload', { token: 1, format: '18' })).rejects.toThrow(`Media cannot write in ${library}`)
        const profile = await start(dataDir, () => {}, library)
        await profile.call('inspect', 'https://www.youtube.com/watch?v=jNQXAC9IVRw')
        await expect(profile.call('startDownload', { token: 1, format: '18' })).rejects.toThrow(`${library} is in the folder where RabbitDock keeps its own files, so choose another folder for the library`)
        const fresh = await start()
        installTools(fresh.dataDir)
        await fresh.call('inspect', 'https://www.youtube.com/watch?v=jNQXAC9IVRw')
        await expect(fresh.call('startDownload', { token: 1, format: '18' })).rejects.toThrow('Choose a folder for the library first')
    })

    it('looks in no way at a library that the user did not choose on this computer, like one that imported data brought', async () => {
        // Even whether it is among the app's folders, which this one would be, takes a look.
        const elsewhere = '\\\\rabbitdock.invalid\\media\\videos'
        const { call, dataDir } = await start(folder(), () => {}, elsewhere)
        installTools(dataDir)
        runYtDlp.mockReset().mockResolvedValue(answer)
        await call('inspect', 'https://www.youtube.com/watch?v=jNQXAC9IVRw')
        opened.at(-1)!.prepare('INSERT INTO settings (id, library) VALUES (1, ?)').run(elsewhere)
        vi.mocked(statSync).mockClear()
        await expect(call('startDownload', { token: 1, format: '18' })).rejects.toThrow(`Media looks at ${elsewhere} only once you choose it on this computer, so choose the library again`)
        expect(statSync).not.toHaveBeenCalled()
    })
})

describe('the items of the media backend', () => {
    // A backend with a library, and what the page heard of it.
    async function withLibrary(dataDir = folder(), moveNew?: BackendContext['moveNew']) {
        const heard: [string, unknown][] = []
        const media = await start(dataDir, (event, data) => heard.push([event, structuredClone(data)]), undefined, undefined, moveNew)
        const library = folder()
        await media.call('setLibrary', library)
        return { ...media, library, heard, of: (name: string) => heard.filter(([event]) => event === name).map(([, data]) => data) }
    }

    it('lists what it downloaded, with where each file went, and looks for the files when asked', async () => {
        const { call, library, of } = await withLibrary()
        expect(await call('items')).toEqual([])
        const insert = opened.at(-1)!.prepare(`INSERT INTO downloads (path, url, title, channel, video_id, format, size, sha256, downloaded_at, duration, height, kind)
            VALUES (?, 'https://example.com/ok', ?, ?, 'jNQXAC9IVRw', '18', 5, 'abc', ?, ?, ?, ?)`)
        insert.run(join(library, 'a.mp4'), 'Me at the zoo', 'jawed', '2026-12-21T10:00:00.000Z', 19, 240, 'video')
        insert.run(join(library, 'b.m4a'), 'A song', null, '2026-12-20T10:00:00.000Z', null, null, null)
        writeFileSync(join(library, 'a.mp4'), 'video')
        expect(await call('items')).toStrictEqual([
            { id: 1, title: 'Me at the zoo', channel: 'jawed', kind: 'video', duration: 19, height: 240, size: 5, downloadedAt: '2026-12-21T10:00:00.000Z', folder: library, file: 'a.mp4' },
            { id: 2, title: 'A song', channel: null, kind: null, duration: null, height: null, size: 5, downloadedAt: '2026-12-20T10:00:00.000Z', folder: library, file: 'b.m4a' },
        ])
        // At once, with nothing found yet, and then as each folder answers.
        expect(await call('checkFiles')).toEqual({ missing: [], unknown: [], folders: [], appFolder: null })
        await vi.waitFor(() => expect(of('files').at(-1)).toEqual({ missing: [2], unknown: [], folders: [], appFolder: null }))
        rmSync(library, { recursive: true })
        expect(await call('checkFiles')).toEqual({ missing: [2], unknown: [], folders: [], appFolder: null })
        await vi.waitFor(() => expect(of('files').at(-1)).toEqual({ missing: [], unknown: [], folders: [{ folder: library, state: 'unreachable' }], appFolder: null }))
        // Not one of them leaves the list.
        expect(await call('items')).toHaveLength(2)
    })

    it('tells the page of each download that reaches the library', async () => {
        const dataDir = folder()
        const waiting = join(dataDir, 'cache', 'downloads', 'waiting')
        mkdirSync(waiting, { recursive: true })
        writeFileSync(join(waiting, 'media.mp4'), 'video')
        writeFileSync(join(waiting, 'download.json'), JSON.stringify({ id: 'waiting', url: 'https://example.com/ok', title: 'Me at the zoo', channel: 'jawed', videoId: 'jNQXAC9IVRw', format: '18', height: 240, file: 'media.mp4', reason: 'No library' }))
        const { call, library, of } = await withLibrary(dataDir, async (from, to) => renameSync(from, to))
        await vi.waitFor(async () => expect(await call('downloads')).toMatchObject({ waiting: [{ id: 'waiting' }] }))
        expect(of('items')).toEqual([])
        await call('retryDownload', 'waiting')
        await vi.waitFor(() => expect(of('items')).toEqual([undefined]))
        const file = 'Me at the zoo [jNQXAC9IVRw] 240p.mp4'
        expect(await call('items')).toEqual([expect.objectContaining({ id: 1, title: 'Me at the zoo', size: 5, folder: library, file })])
        expect(existsSync(join(library, file))).toBe(true)
    })

    it('looks at the library as soon as it is chosen, also when it is the same one', async () => {
        const { call, library, of } = await withLibrary()
        await vi.waitFor(() => expect(of('files')).toEqual([{ missing: [], unknown: [], folders: [], appFolder: null }]))
        await call('setLibrary', library)
        await vi.waitFor(() => expect(of('files')).toHaveLength(2))
    })

    it('looks at the library of its data only once the user chooses it on this computer', async () => {
        const { dataDir, call } = await start()
        const library = folder()
        await call('setLibrary', library)
        // The data of another computer comes without the cache, which an uninstall takes too.
        rmSync(join(dataDir, 'cache'), { recursive: true })
        const heard: unknown[] = []
        const hear = (event: string, data?: unknown) => event === 'files' && heard.push(structuredClone(data))
        const here = await start(dataDir, hear)
        expect(await here.call('settings')).toEqual({ library })
        await here.call('checkFiles')
        await vi.waitFor(() => expect(heard).toEqual([{ missing: [], unknown: [], folders: [{ folder: library, state: 'unchosen' }], appFolder: null }]))
        await here.call('setLibrary', library)
        await vi.waitFor(() => expect(heard.slice(1)).toEqual([{ missing: [], unknown: [], folders: [], appFolder: null }]))
        // From then on it does also after the app starts again.
        const again = await start(dataDir, hear)
        await again.call('checkFiles')
        await vi.waitFor(() => expect(heard.slice(2)).toEqual([{ missing: [], unknown: [], folders: [], appFolder: null }]))
    })

    it('says when the library that imported data brought is among the app’s own folders', async () => {
        const profile = folder()
        const inside = join(profile, 'module-data', 'videos')
        mkdirSync(inside, { recursive: true })
        // From a computer whose profile was elsewhere.
        const { dataDir, call } = await start()
        await call('setLibrary', inside)
        const heard: unknown[] = []
        const here = await start(dataDir, (event, data) => event === 'files' && heard.push(structuredClone(data)), profile)
        await here.call('checkFiles')
        await vi.waitFor(() => expect(heard).toEqual([{ missing: [], unknown: [], folders: [], appFolder: inside }]))
    })
})

describe('the library of the media backend', () => {
    it('has no library until one is chosen, and keeps the one chosen', async () => {
        const { dataDir, call } = await start()
        expect(await call('settings')).toEqual({ library: null })
        const library = folder()
        expect(await call('setLibrary', library)).toEqual({ library })
        const again = await start(dataDir)
        expect(await again.call('settings')).toEqual({ library })
    })

    it('changes only the setting when another folder is chosen, leaving what the first one holds', async () => {
        const { call } = await start()
        const first = folder()
        writeFileSync(join(first, 'video.mp4'), 'a video')
        await call('setLibrary', first)
        const second = folder()
        expect(await call('setLibrary', second)).toEqual({ library: second })
        expect(await call('settings')).toEqual({ library: second })
        expect(readFileSync(join(first, 'video.mp4'), 'utf8')).toBe('a video')
    })

    it('keeps the whole path of the folder, without the steps that went through other folders', async () => {
        const { call } = await start()
        const library = folder()
        mkdirSync(join(library, 'inner'))
        expect(await call('setLibrary', join(library, 'inner', '..'))).toEqual({ library })
    })

    it('keeps the folder that is no longer there, like on a drive that is not connected', async () => {
        const { call } = await start()
        const library = folder()
        await call('setLibrary', library)
        rmSync(library, { recursive: true })
        expect(await call('settings')).toEqual({ library })
    })

    it.each([
        ['a relative path', 'videos', 'The library must be the whole path of a folder'],
        ['no path', undefined, 'The library must be the whole path of a folder'],
        ['a path that is not text', 42, 'The library must be the whole path of a folder'],
    ])('refuses %s', async (_name, path, message) => {
        const { call } = await start()
        await expect(call('setLibrary', path)).rejects.toThrow(message)
        expect(await call('settings')).toEqual({ library: null })
    })

    it("refuses a folder among the app's own", async () => {
        const profile = folder()
        const inside = join(profile, 'module-data', 'videos')
        mkdirSync(inside, { recursive: true })
        const { call, dataDir } = await start(folder(), () => {}, profile)
        await expect(call('setLibrary', inside)).rejects.toThrow(`${inside} is in the folder where RabbitDock keeps its own files, so choose a folder outside it`)
        expect(await call('settings')).toStrictEqual({ library: null })
        // Nor does it count as chosen, should the data bring it later.
        expect(existsSync(join(dataDir, 'cache', 'chosen-folders.json'))).toBe(false)
    })

    it('refuses a path where there is no folder, or a file instead of one', async () => {
        const { call, dataDir } = await start()
        const missing = join(folder(), 'missing')
        await expect(call('setLibrary', missing)).rejects.toThrow(`There is no folder at ${missing}`)
        const file = join(folder(), 'video.mp4')
        writeFileSync(file, 'a video')
        await expect(call('setLibrary', file)).rejects.toThrow(`There is no folder at ${file}`)
        expect(await call('settings')).toEqual({ library: null })
        expect(existsSync(join(dataDir, 'cache', 'chosen-folders.json'))).toBe(false)
    })
})
