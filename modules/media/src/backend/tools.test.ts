import { createHash, randomBytes } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { ToolsState } from '../tools'
import { createTools, defaultDependencies, retrying, type ToolDependencies } from './tools'

// rename and chmod pass through, unless a test makes the next rename to a path fail.
const renameFailures = new Map<string, NodeJS.ErrnoException>()
vi.mock(import('node:fs/promises'), async (importOriginal) => {
    const original = await importOriginal()
    return {
        ...original,
        rename: vi.fn(async (...args: Parameters<typeof original.rename>) => {
            const failure = renameFailures.get(String(args[1]))
            if (failure) {
                renameFailures.delete(String(args[1]))
                throw failure
            }
            return original.rename(...args)
        }),
        chmod: vi.fn(original.chmod),
    }
})

const folders: string[] = []
afterEach(() => {
    renameFailures.clear()
    vi.mocked(fs.chmod).mockClear()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function cacheDir(): string {
    const path = mkdtempSync(join(tmpdir(), 'rabbitdock-tools-'))
    folders.push(path)
    return path
}

const sha256 = (content: Uint8Array) => createHash('sha256').update(content).digest('hex')
const bytes = (content: Uint8Array | string) => (typeof content === 'string' ? strToU8(content) : content)
const BASE = 'ffmpeg-master-latest-win64-gpl'
// Enough that the zip reads FFmpeg in several chunks, with nothing to compress.
const PADDING = randomBytes(300_000).toString('base64')
const ffmpegOf = (version: string) => `ffmpeg version N-${version} Copyright\n${PADDING}`

// The files of each project's latest release for Windows on x64. Each executable holds what it says
// when it runs, see run below.
function windowsReleases(version = '1') {
    const ytDlp = strToU8(`2026.11.2${version}\n`)
    const ffmpeg = zipSync({
        [`${BASE}/bin/ffmpeg.exe`]: strToU8(ffmpegOf(version)),
        [`${BASE}/bin/ffprobe.exe`]: strToU8(`ffprobe version N-${version} Copyright`),
        [`${BASE}/bin/ffplay.exe`]: strToU8('ffplay'),
        [`${BASE}/LICENSE.txt`]: strToU8('GNU GPL'),
    })
    const deno = zipSync({ 'deno.exe': strToU8(`deno 2.9.${version} (stable)`), 'README.md': strToU8('Deno') })
    return {
        'yt-dlp/yt-dlp': { 'yt-dlp.exe': ytDlp, 'yt-dlp_linux': 'other', 'SHA2-256SUMS': `${sha256(strToU8('other'))}  yt-dlp_linux\n${sha256(ytDlp)}  yt-dlp.exe\n` },
        'yt-dlp/FFmpeg-Builds': { [`${BASE}.zip`]: ffmpeg, 'checksums.sha256': `${sha256(ffmpeg)}  ${BASE}.zip\n` },
        'denoland/deno': {
            'deno-x86_64-pc-windows-msvc.zip': deno,
            'deno-x86_64-pc-windows-msvc.zip.sha256sum': `Algorithm : SHA256\r\nHash      : ${sha256(deno).toUpperCase()}\r\nPath      : C:\\a\\deno-x86_64-pc-windows-msvc.zip\r\n`,
        },
    } as Record<string, Record<string, Uint8Array | string>>
}

// GitHub's API and downloads, from releases by repository, each asset as large as its content
// unless sizes says otherwise.
function github(releases: Record<string, Record<string, Uint8Array | string>>, sizes: Record<string, number> = {}) {
    return vi.fn<ToolDependencies['fetch']>(async (url) => {
        const api = /^https:\/\/api\.github\.com\/repos\/(.+)\/releases\/latest$/.exec(url)
        if (api) {
            const assets = Object.entries(releases[api[1]!]!).map(([name, content]) => ({ name, browser_download_url: `https://download.test/${api[1]}/${name}`, size: sizes[name] ?? bytes(content).length }))
            return Response.json({ assets })
        }
        const [, repo, name] = /^https:\/\/download\.test\/(.+)\/([^/]+)$/.exec(url)!
        return new Response(bytes(releases[repo!]![name!]!))
    })
}

// Each executable says what it holds.
const run = vi.fn<ToolDependencies['run']>(async (file) => readFileSync(file, 'utf8'))

// Starts the tools and runs an update to its end, resolving with every state the page heard.
async function updated(dir: string, dependencies: ToolDependencies) {
    const heard: ToolsState[] = []
    let finish = () => {}
    const finished = new Promise<void>((resolve) => (finish = resolve))
    const tools = await createTools(dir, (state) => {
        heard.push(structuredClone(state))
        if (state.working === null) finish()
    }, dependencies)
    const answered = structuredClone(tools.update())
    await finished
    return { tools, heard, answered }
}

const windows = (fetch: ToolDependencies['fetch']): ToolDependencies => ({ api: 'https://api.github.com', fetch, run, platform: 'win32', arch: 'x64' })
const files = (dir: string, id: string) => readdirSync(join(dir, 'tools', id)).sort()

describe('the tools of the media backend', () => {
    it('installs each tool from its latest release, keeping only the files it runs, which it checks first', async () => {
        const dir = cacheDir()
        const releases = windowsReleases()
        const fetch = github(releases)
        const { tools, heard, answered } = await updated(dir, windows(fetch))
        expect(answered).toEqual({ installed: {}, working: 'yt-dlp', failures: {} })
        expect(heard.map((state) => state.working)).toEqual(['yt-dlp', 'ffmpeg', 'deno', null])
        const installed = {
            'yt-dlp': { version: '2026.11.21', sha256: sha256(bytes(releases['yt-dlp/yt-dlp']!['yt-dlp.exe']!)) },
            ffmpeg: { version: 'N-1', sha256: sha256(bytes(releases['yt-dlp/FFmpeg-Builds']![`${BASE}.zip`]!)) },
            deno: { version: '2.9.1', sha256: sha256(bytes(releases['denoland/deno']!['deno-x86_64-pc-windows-msvc.zip']!)) },
        }
        expect(tools.state()).toStrictEqual({ installed, working: null, failures: {} })
        expect(readdirSync(join(dir, 'tools')).sort()).toEqual(['deno', 'ffmpeg', 'yt-dlp'])
        expect([files(dir, 'yt-dlp'), files(dir, 'ffmpeg'), files(dir, 'deno')]).toEqual([['tool.json', 'yt-dlp.exe'], ['LICENSE.txt', 'ffmpeg.exe', 'ffprobe.exe', 'tool.json'], ['deno.exe', 'tool.json']])
        expect(readFileSync(join(dir, 'tools', 'ffmpeg', 'LICENSE.txt'), 'utf8')).toBe('GNU GPL')
        expect(readFileSync(join(dir, 'tools', 'ffmpeg', 'ffmpeg.exe'), 'utf8')).toBe(ffmpegOf('1'))
        expect(JSON.parse(readFileSync(join(dir, 'tools', 'deno', 'tool.json'), 'utf8'))).toEqual(installed.deno)
        // The API with the headers it asks for, the downloads with the name of the app only.
        expect(fetch).toHaveBeenCalledWith('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest', { headers: { 'User-Agent': 'RabbitDock', Accept: 'application/vnd.github+json' }, signal: expect.any(AbortSignal) })
        expect(fetch).toHaveBeenCalledWith('https://download.test/yt-dlp/yt-dlp/yt-dlp.exe', { headers: { 'User-Agent': 'RabbitDock' }, signal: expect.any(AbortSignal) })
        expect(run).toHaveBeenCalledWith(join(dir, 'tools', '.new-ffmpeg', 'ffprobe.exe'), ['-version'])
        expect(fs.chmod).not.toHaveBeenCalled()

        // Started again, it knows what it installed.
        expect((await createTools(dir, () => {}, windows(fetch))).state()).toStrictEqual({ installed, working: null, failures: {} })
    })

    it("uses GitHub's API, fetch, the system and the processor it runs on, and runs a tool for what it writes", async () => {
        const dependencies = defaultDependencies()
        expect([dependencies.api, dependencies.fetch, dependencies.platform, dependencies.arch]).toEqual(['https://api.github.com', fetch, process.platform, process.arch])
        vi.stubEnv('RABBITDOCK_GITHUB_API', 'http://127.0.0.1:9')
        expect(defaultDependencies().api).toBe('http://127.0.0.1:9')
        vi.unstubAllEnvs()
        await expect(dependencies.run(process.execPath, ['-e', 'process.stdout.write("2.9.8")'])).resolves.toBe('2.9.8')
        await expect(dependencies.run(process.execPath, ['-e', 'process.exit(3)'])).rejects.toThrow('Command failed')
    })

    it('downloads nothing for a tool whose latest release is the one installed, and swaps in a newer one', async () => {
        const dir = cacheDir()
        await updated(dir, windows(github(windowsReleases())))
        const fetch = github({ ...windowsReleases(), 'denoland/deno': windowsReleases('2')['denoland/deno']! })
        const { tools } = await updated(dir, windows(fetch))
        expect(fetch.mock.calls.map(([url]) => url).filter((url) => url.startsWith('https://download.test/'))).toEqual([
            'https://download.test/yt-dlp/yt-dlp/SHA2-256SUMS',
            'https://download.test/yt-dlp/FFmpeg-Builds/checksums.sha256',
            'https://download.test/denoland/deno/deno-x86_64-pc-windows-msvc.zip.sha256sum',
            'https://download.test/denoland/deno/deno-x86_64-pc-windows-msvc.zip',
        ])
        expect(Object.entries(tools.state().installed).map(([id, tool]) => `${id} ${tool.version}`)).toStrictEqual(['yt-dlp 2026.11.21', 'ffmpeg N-1', 'deno 2.9.2'])
        expect(readFileSync(join(dir, 'tools', 'deno', 'deno.exe'), 'utf8')).toBe('deno 2.9.2 (stable)')
        expect(readdirSync(join(dir, 'tools')).sort()).toEqual(['deno', 'ffmpeg', 'yt-dlp'])
    })

    it('clears what an update that stopped left after the start, before it writes the new version', async () => {
        const dir = cacheDir()
        await updated(dir, windows(github(windowsReleases())))
        const tools = await createTools(dir, () => {}, windows(github(windowsReleases('2'))))
        for (const folder of ['.new-deno', '.old-deno']) mkdirSync(join(dir, 'tools', folder, 'left'), { recursive: true })
        tools.update()
        await vi.waitFor(() => expect(tools.state().working).toBeNull())
        expect(tools.state()).toMatchObject({ installed: { deno: { version: '2.9.2' } }, failures: {} })
        expect(readdirSync(join(dir, 'tools')).sort()).toEqual(['deno', 'ffmpeg', 'yt-dlp'])
    })

    it('says which files a download lacks, and that a release lists no files', async () => {
        const releases = withAsset(windowsReleases(), 'yt-dlp/FFmpeg-Builds', `${BASE}.zip`, zipSync({ [`${BASE}/bin/ffmpeg.exe`]: strToU8('ffmpeg version N-1') }))
        const fetch = github(releases)
        const answers = fetch.getMockImplementation()!
        fetch.mockImplementation(async (url, init) => (url.includes('repos/denoland') ? Response.json({}) : answers(url, init)))
        const { tools } = await updated(cacheDir(), windows(fetch))
        expect(tools.state().failures).toStrictEqual({
            ffmpeg: `The download has no ${BASE}/bin/ffprobe.exe, ${BASE}/LICENSE.txt`,
            deno: 'The latest release of denoland/deno has no deno-x86_64-pc-windows-msvc.zip.sha256sum',
        })
    })

    it.each([
        ['a release that answers with an error', (releases: ReturnType<typeof windowsReleases>) => releases, { status: 503 }, 'https://api.github.com/repos/denoland/deno/releases/latest answered 503'],
        ['a release without the file', (releases: ReturnType<typeof windowsReleases>) => ({ ...releases, 'denoland/deno': { 'deno-x86_64-pc-windows-msvc.zip.sha256sum': `${'1'.repeat(64)}  deno-x86_64-pc-windows-msvc.zip` } }), undefined, 'The latest release of denoland/deno has no deno-x86_64-pc-windows-msvc.zip'],
        ['a release without the checksums', (releases: ReturnType<typeof windowsReleases>) => ({ ...releases, 'denoland/deno': { 'deno-x86_64-pc-windows-msvc.zip': 'x' } }), undefined, 'The latest release of denoland/deno has no deno-x86_64-pc-windows-msvc.zip.sha256sum'],
        ['checksums that do not list the file', (releases: ReturnType<typeof windowsReleases>) => ({ ...releases, 'denoland/deno': { ...releases['denoland/deno'], 'deno-x86_64-pc-windows-msvc.zip.sha256sum': `${'1'.repeat(64)}  other.zip` } }), undefined, 'deno-x86_64-pc-windows-msvc.zip.sha256sum gives no checksum for deno-x86_64-pc-windows-msvc.zip'],
        ['a file that is not the one published', (releases: ReturnType<typeof windowsReleases>) => ({ ...releases, 'denoland/deno': { ...releases['denoland/deno'], 'deno-x86_64-pc-windows-msvc.zip': windowsReleases('3')['denoland/deno']!['deno-x86_64-pc-windows-msvc.zip']! } }), undefined, 'deno-x86_64-pc-windows-msvc.zip is not the file whose checksum denoland/deno published'],
        ['a zip without the executable', (releases: ReturnType<typeof windowsReleases>) => withAsset(releases, 'denoland/deno', 'deno-x86_64-pc-windows-msvc.zip', zipSync({ 'README.md': strToU8('Deno') })), undefined, 'The download has no deno.exe'],
        ['a damaged zip', (releases: ReturnType<typeof windowsReleases>) => withAsset(releases, 'denoland/deno', 'deno-x86_64-pc-windows-msvc.zip', damaged()), undefined, 'invalid block type'],
        ['an executable that does not say its version', (releases: ReturnType<typeof windowsReleases>) => withAsset(releases, 'denoland/deno', 'deno-x86_64-pc-windows-msvc.zip', zipSync({ 'deno.exe': strToU8('Deno 3') })), undefined, 'deno.exe did not say its version'],
    ])('keeps the version before after %s, and goes on with the other tools', async (_name, change, answer, message) => {
        const dir = cacheDir()
        await updated(dir, windows(github(windowsReleases())))
        const releases = change(windowsReleases('2'))
        const fetch = github(releases)
        if (answer) fetch.mockImplementation(async (url) => (url.includes('denoland') ? new Response('busy', answer) : github(releases)(url, {})))
        const { tools } = await updated(dir, windows(fetch))
        expect(tools.state().installed['yt-dlp']!.version).toBe('2026.11.22')
        expect(tools.state().installed.deno!.version).toBe('2.9.1')
        expect(tools.state().failures).toEqual({ deno: expect.stringContaining(message) })
        expect(readFileSync(join(dir, 'tools', 'deno', 'deno.exe'), 'utf8')).toBe('deno 2.9.1 (stable)')
        expect(readdirSync(join(dir, 'tools')).sort()).toEqual(['deno', 'ffmpeg', 'yt-dlp'])

        // Once it works again, the failure goes.
        const { tools: again } = await updated(dir, windows(github(windowsReleases('2'))))
        expect(again.state()).toMatchObject({ installed: { deno: { version: '2.9.2' } }, failures: {} })
    })

    it('stops a download larger than its release says, and a response with an error, whose body it cancels', async () => {
        const dir = cacheDir()
        const { tools } = await updated(dir, windows(github(windowsReleases(), { 'yt-dlp.exe': 5 })))
        expect(tools.state().failures['yt-dlp']).toBe('yt-dlp.exe is larger than the 5 bytes its release gives')
        expect(existsSync(join(dir, 'tools', 'yt-dlp'))).toBe(false)
        const cancel = vi.fn()
        const body = new ReadableStream({ cancel })
        const { tools: failed } = await updated(cacheDir(), windows(vi.fn(async () => new Response(body, { status: 404 }))))
        expect(failed.state().failures['yt-dlp']).toBe('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest answered 404')
        expect(cancel).toHaveBeenCalled()
        const { tools: empty } = await updated(cacheDir(), windows(vi.fn(async () => new Response(null, { status: 500 }))))
        expect(empty.state().failures['yt-dlp']).toBe('https://api.github.com/repos/yt-dlp/yt-dlp/releases/latest answered 500')
    })

    it('says why fetch failed, which it keeps in the cause, and what else failed as it is', async () => {
        const refused = new TypeError('fetch failed', { cause: new Error('connect ECONNREFUSED 127.0.0.1:9') })
        const { tools } = await updated(cacheDir(), windows(vi.fn(async () => Promise.reject(refused))))
        expect(tools.state().failures['yt-dlp']).toBe('fetch failed: connect ECONNREFUSED 127.0.0.1:9')
        const { tools: odd } = await updated(cacheDir(), windows(vi.fn(async () => Promise.reject('down'))))
        expect(odd.state().failures['yt-dlp']).toBe('down')
        const { tools: plain } = await updated(cacheDir(), windows(vi.fn(async () => Promise.reject(new Error('down', { cause: 'busy' })))))
        expect(plain.state().failures['yt-dlp']).toBe('down')
    })

    it('says that it has no tools for a system they are not published for', async () => {
        const { tools } = await updated(cacheDir(), { api: 'https://api.github.com', fetch: github(windowsReleases()), run, platform: 'darwin', arch: 'arm64' })
        expect(tools.state().failures).toEqual({ 'yt-dlp': 'Media has no yt-dlp for darwin on arm64', ffmpeg: 'Media has no FFmpeg and FFprobe for darwin on arm64', deno: 'Media has no Deno for darwin on arm64' })
    })

    it('starts no second update while one is going on', async () => {
        const fetch = github(windowsReleases())
        const tools = await createTools(cacheDir(), () => {}, windows(fetch))
        tools.update()
        expect(tools.update().working).toBe('yt-dlp')
        await vi.waitFor(() => expect(tools.state().working).toBeNull())
        expect(fetch.mock.calls.filter(([url]) => url.includes('api.github.com'))).toHaveLength(3)
    })

    it('extracts FFmpeg with tar on Linux and lets every file run', async () => {
        const dir = cacheDir()
        const base = 'ffmpeg-master-latest-linux64-gpl'
        const archive = strToU8('a tar.xz')
        const ytDlp = strToU8('2026.11.21')
        const deno = zipSync({ deno: strToU8('deno 2.9.1') })
        const releases = {
            'yt-dlp/yt-dlp': { yt_dlp: '', 'yt-dlp_linux': ytDlp, 'SHA2-256SUMS': `${sha256(ytDlp)}  yt-dlp_linux` },
            'yt-dlp/FFmpeg-Builds': { [`${base}.tar.xz`]: archive, 'checksums.sha256': `${sha256(archive)}  ${base}.tar.xz` },
            'denoland/deno': { 'deno-x86_64-unknown-linux-gnu.zip': deno, 'deno-x86_64-unknown-linux-gnu.zip.sha256sum': `${sha256(deno)}  deno-x86_64-unknown-linux-gnu.zip` },
        }
        // tar puts each file it is asked for under its path, and refuses an archive it was not given.
        const linuxRun = vi.fn<ToolDependencies['run']>(async (file, args) => {
            if (file !== 'tar') return readFileSync(file, 'utf8')
            const [flags, from, , into, ...paths] = args
            expect([flags, readFileSync(from!, 'utf8')]).toEqual(['-xJf', 'a tar.xz'])
            for (const path of paths) {
                mkdirSync(dirname(join(into!, path)), { recursive: true })
                writeFileSync(join(into!, path), basename(path) === 'LICENSE.txt' ? 'GNU GPL' : `${basename(path)} version N-1`)
            }
            mkdirSync(join(into!, base, 'doc'))
            return ''
        })
        const { tools } = await updated(dir, { api: 'https://api.github.com', fetch: github(releases), run: linuxRun, platform: 'linux', arch: 'x64' })
        expect(tools.state()).toMatchObject({ installed: { 'yt-dlp': { version: '2026.11.21' }, ffmpeg: { version: 'N-1' }, deno: { version: '2.9.1' } }, failures: {} })
        const staging = join(dir, 'tools', '.new-ffmpeg')
        expect(linuxRun).toHaveBeenCalledWith('tar', ['-xJf', join(staging, `${base}.tar.xz`), '-C', staging, `${base}/bin/ffmpeg`, `${base}/bin/ffprobe`, `${base}/LICENSE.txt`])
        expect(files(dir, 'ffmpeg')).toEqual(['LICENSE.txt', 'ffmpeg', 'ffprobe', 'tool.json'])
        expect([files(dir, 'yt-dlp'), files(dir, 'deno')]).toEqual([['tool.json', 'yt-dlp'], ['deno', 'tool.json']])
        expect(vi.mocked(fs.chmod).mock.calls.map(([path, mode]) => `${basename(String(path))} ${mode}`)).toEqual(['yt-dlp 493', 'ffmpeg 493', 'ffprobe 493', 'LICENSE.txt 493', 'deno 493'])
    })

    it('puts the tool back when the new version cannot move in, and tries a busy folder again', async () => {
        const dir = cacheDir()
        await updated(dir, windows(github(windowsReleases())))
        const busy = Object.assign(new Error('busy'), { code: 'EBUSY' })
        renameFailures.set(join(dir, 'tools', '.old-deno'), busy)
        renameFailures.set(join(dir, 'tools', 'deno'), Object.assign(new Error('denied'), { code: 'ENOTDIR' }))
        const { tools } = await updated(dir, windows(github(windowsReleases('2'))))
        expect(tools.state()).toMatchObject({ installed: { 'yt-dlp': { version: '2026.11.22' }, deno: { version: '2.9.1' } }, failures: { deno: 'denied' } })
        expect(readFileSync(join(dir, 'tools', 'deno', 'deno.exe'), 'utf8')).toBe('deno 2.9.1 (stable)')
        expect(readdirSync(join(dir, 'tools')).sort()).toEqual(['deno', 'ffmpeg', 'yt-dlp'])
    })

    it('leaves no folder behind when the first version of a tool cannot move in', async () => {
        const dir = cacheDir()
        renameFailures.set(join(dir, 'tools', 'deno'), Object.assign(new Error('denied'), { code: 'ENOTDIR' }))
        const { tools } = await updated(dir, windows(github(windowsReleases())))
        expect(tools.state().failures).toStrictEqual({ deno: 'denied' })
        expect(readdirSync(join(dir, 'tools')).sort()).toEqual(['ffmpeg', 'yt-dlp'])
    })

    it('finishes at the start what a stopped update left, putting back a tool that had moved aside', async () => {
        const dir = cacheDir()
        const tools = join(dir, 'tools')
        for (const folder of ['.new-yt-dlp', '.old-ffmpeg', 'ffmpeg', '.old-deno']) mkdirSync(join(tools, folder), { recursive: true })
        writeFileSync(join(tools, '.old-deno', 'tool.json'), JSON.stringify({ version: '2.9.1', sha256: 'a' }))
        writeFileSync(join(tools, '.old-ffmpeg', 'old'), '')
        expect((await createTools(dir, () => {}, windows(github(windowsReleases())))).state().installed).toStrictEqual({ deno: { version: '2.9.1', sha256: 'a' } })
        expect(readdirSync(tools).sort()).toEqual(['deno', 'ffmpeg'])
    })
})

describe('retrying', () => {
    it('tries again a move that Windows refuses for a moment, a little later each time, and gives up after the last try', async () => {
        const busy = (code: string) => Object.assign(new Error(code), { code })
        const action = vi.fn<() => Promise<string>>().mockRejectedValueOnce(busy('EPERM')).mockRejectedValueOnce(busy('EACCES')).mockResolvedValue('moved')
        const started = Date.now()
        await expect(retrying(action, 3, 20)).resolves.toBe('moved')
        expect(Date.now() - started).toBeGreaterThanOrEqual(55)
        const stuck = vi.fn(async () => Promise.reject(busy('EBUSY')))
        await expect(retrying(stuck, 2, 1)).rejects.toThrow('EBUSY')
        expect(stuck).toHaveBeenCalledTimes(2)
        const other = vi.fn(async () => Promise.reject(busy('ENOENT')))
        await expect(retrying(other)).rejects.toThrow('ENOENT')
        expect(other).toHaveBeenCalledTimes(1)
        await expect(retrying(vi.fn(async () => Promise.reject(new Error('plain'))))).rejects.toThrow('plain')
    })
})

function withAsset(releases: ReturnType<typeof windowsReleases>, repo: string, name: string, content: Uint8Array) {
    const checksums = Object.keys(releases[repo]!).find((file) => file !== name)!
    return { ...releases, [repo]: { [name]: content, [checksums]: `${sha256(content)}  ${name}` } }
}

// A zip whose compressed file starts with a block of a type that deflate does not have, right after
// the 30 bytes of its header and the 8 of its name.
function damaged(): Uint8Array {
    const zip = zipSync({ 'deno.exe': strToU8('deno 2.9.3 (stable)'.repeat(50)) }, { level: 9 })
    zip[38] = 0xff
    return zip
}
