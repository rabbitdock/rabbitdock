import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { openModuleDatabase, type ModuleDatabase } from '../../../../src/main/module-database'
import backend from './index'

// No test reaches the internet, which these tests only need to fail to reach, see tools.test.ts.
vi.mock(import('./tools'), async (importOriginal) => ({
    ...(await importOriginal()),
    defaultDependencies: () => ({ api: 'https://api.github.com', fetch: async () => Promise.reject(new Error('offline')), run: async () => '', stream: async () => {}, platform: 'win32', arch: 'x64', maxDownload: 1, maxFile: 1 }),
}))

const folders = new Set<string>()
const opened: ModuleDatabase[] = []

afterEach(() => {
    for (const db of opened.splice(0)) db.close()
    for (const folder of folders) rmSync(folder, { recursive: true, force: true })
    folders.clear()
})

function folder(): string {
    const path = mkdtempSync(join(tmpdir(), 'rabbitdock-media-'))
    folders.add(path)
    return path
}

// Starts the backend the way the app's module host does, with its database in the given folder.
// The app's profile is the given folder, or none.
async function start(dataDir = folder(), emit: (event: string, data?: unknown) => void = () => {}, profile?: string) {
    const methods = await backend({
        dataDir,
        cacheDir: join(dataDir, 'cache'),
        // The app's own check also follows links, see isAppFolder in src/main/folders.ts.
        isAppFolder: (path) => profile !== undefined && path.startsWith(profile),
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
        const heard: unknown[] = []
        const { call } = await start(folder(), (event, data) => heard.push([event, structuredClone(data)]))
        expect(await call('tools')).toStrictEqual({ installed: {}, working: null, failures: {} })
        expect(await call('updateTools')).toMatchObject({ working: 'yt-dlp' })
        await vi.waitFor(() => expect(heard.at(-1)).toStrictEqual(['tools', { installed: {}, working: null, failures: { 'yt-dlp': 'offline', ffmpeg: 'offline', deno: 'offline' } }]))
        expect(heard[0]).toStrictEqual(['tools', { installed: {}, working: 'yt-dlp', failures: {} }])
    })
})

describe('the library of the media backend', () => {
    it('has no library until one is chosen, and keeps the one chosen', async () => {
        const { dataDir, call } = await start()
        expect(await call('settings')).toEqual({ library: null, problem: null })
        const library = folder()
        expect(await call('setLibrary', library)).toEqual({ library, problem: null })
        const again = await start(dataDir)
        expect(await again.call('settings')).toEqual({ library, problem: null })
    })

    it('changes only the setting when another folder is chosen, leaving what the first one holds', async () => {
        const { call } = await start()
        const first = folder()
        writeFileSync(join(first, 'video.mp4'), 'a video')
        await call('setLibrary', first)
        const second = folder()
        expect(await call('setLibrary', second)).toEqual({ library: second, problem: null })
        expect(await call('settings')).toEqual({ library: second, problem: null })
        expect(readFileSync(join(first, 'video.mp4'), 'utf8')).toBe('a video')
    })

    it('keeps the whole path of the folder, without the steps that went through other folders', async () => {
        const { call } = await start()
        const library = folder()
        mkdirSync(join(library, 'inner'))
        expect(await call('setLibrary', join(library, 'inner', '..'))).toEqual({ library, problem: null })
    })

    it('says when the folder is no longer there, like a drive that is not connected', async () => {
        const { call } = await start()
        const library = folder()
        await call('setLibrary', library)
        rmSync(library, { recursive: true })
        expect(await call('settings')).toEqual({ library, problem: 'missing' })
    })

    it.each([
        ['a relative path', 'videos', 'The library must be the whole path of a folder'],
        ['no path', undefined, 'The library must be the whole path of a folder'],
        ['a path that is not text', 42, 'The library must be the whole path of a folder'],
    ])('refuses %s', async (_name, path, message) => {
        const { call } = await start()
        await expect(call('setLibrary', path)).rejects.toThrow(message)
        expect(await call('settings')).toEqual({ library: null, problem: null })
    })

    it("refuses a folder among the app's own, and says that one which imported data brought cannot be used", async () => {
        const profile = folder()
        const inside = join(profile, 'module-data', 'videos')
        mkdirSync(inside, { recursive: true })
        const { dataDir, call } = await start(folder(), () => {}, profile)
        await expect(call('setLibrary', inside)).rejects.toThrow(`${inside} is in the folder where RabbitDock keeps its own files, so choose a folder outside it`)
        expect(await call('settings')).toStrictEqual({ library: null, problem: null })
        // Data from a computer whose profile was elsewhere, imported here.
        const elsewhere = await start(dataDir)
        await elsewhere.call('setLibrary', inside)
        expect(await (await start(dataDir, () => {}, profile)).call('settings')).toStrictEqual({ library: inside, problem: 'appFolder' })
    })

    it('refuses a path where there is no folder, or a file instead of one', async () => {
        const { call } = await start()
        const missing = join(folder(), 'missing')
        await expect(call('setLibrary', missing)).rejects.toThrow(`There is no folder at ${missing}`)
        const file = join(folder(), 'video.mp4')
        writeFileSync(file, 'a video')
        await expect(call('setLibrary', file)).rejects.toThrow(`There is no folder at ${file}`)
        expect(await call('settings')).toEqual({ library: null, problem: null })
    })
})
