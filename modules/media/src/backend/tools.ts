import { execFile, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, createReadStream, existsSync, openSync, writeSync } from 'node:fs'
import { chmod, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { Unzip, UnzipInflate } from 'fflate'
import { checksumOf, TOOLS, toolSource, type InstalledTool, type ToolId, type ToolSource, type ToolsState } from '../tools'
import type { ToolPaths } from './inspect'

// What the tools need from outside, which the tests replace.
export interface ToolDependencies {
    // Where GitHub's API is.
    api: string
    fetch(url: string, init: RequestInit): Promise<Response>
    // Runs an executable and resolves with what it writes, or rejects when it fails.
    run(file: string, args: string[]): Promise<string>
    // Runs an executable and hands what it writes to onData as it comes, ending it when onData throws,
    // and resolves once it ends well.
    stream(file: string, args: string[], onData: (chunk: Uint8Array) => void): Promise<void>
    platform: string
    arch: string
    // The most a download may hold, and a file of a tool, far more than any of the tools takes,
    // against a release or an archive that sends without end.
    maxDownload: number
    maxFile: number
}

export function defaultDependencies(): ToolDependencies {
    return {
        // RABBITDOCK_GITHUB_API, which the end-to-end tests set, takes the place of GitHub's API, which
        // trusts nothing more than before, since whoever sets the app's environment can as well put
        // anything in the tools' folder.
        api: process.env['RABBITDOCK_GITHUB_API'] || 'https://api.github.com',
        fetch,
        run: (file, args) =>
            new Promise((resolve, reject) => {
                // No console window on Windows, and no tool that hangs forever, neither of which a
                // test sees.
                // Stryker disable next-line ObjectLiteral,BooleanLiteral
                execFile(file, args, { timeout: 60_000, windowsHide: true }, (error, stdout) => (error ? reject(error) : resolve(stdout)))
            }),
        stream: (file, args, onData) =>
            new Promise((resolve, reject) => {
                // Stryker disable next-line ObjectLiteral,BooleanLiteral
                const child = spawn(file, args, { timeout: TIMEOUT_MS, windowsHide: true })
                let failure: unknown
                let errors = ''
                child.stdout.on('data', (chunk: Buffer) => {
                    // What the tool wrote before it was ended may still come, which no test times.
                    // Stryker disable next-line ConditionalExpression
                    if (failure !== undefined) return
                    try {
                        onData(chunk)
                    } catch (error) {
                        failure = error
                        child.kill()
                    }
                })
                child.stderr.on('data', (chunk: Buffer) => (errors += chunk))
                child.on('error', reject)
                child.on('close', (code) => {
                    if (failure !== undefined) reject(failure as Error)
                    else if (code === 0) resolve()
                    else reject(new Error(`${basename(file)} failed: ${errors.trim() || `it ended with ${code}`}`))
                })
            }),
        platform: process.platform,
        arch: process.arch,
        maxDownload: 2 ** 29,
        maxFile: 2 ** 30,
    }
}

// GitHub answers its API only to a request that says who makes it.
const API_HEADERS = { 'User-Agent': 'RabbitDock', Accept: 'application/vnd.github+json' }
const DOWNLOAD_HEADERS = { 'User-Agent': 'RabbitDock' }
// A download of FFmpeg is about 200 MB, which a slow connection takes a while for.
const TIMEOUT_MS = 30 * 60_000

// The tools in the cache folder, each in a folder of its own with a tool.json that says its version
// and what was downloaded. An update writes the new version beside the folder and swaps it in only
// once it is checked, so a failure leaves the version before as it was. busy says why an update
// cannot start now, like while yt-dlp runs, which it would swap out from under it.
export async function createTools(cacheDir: string, emit: (state: ToolsState) => void, dependencies: ToolDependencies, busy: () => string | undefined = () => undefined) {
    const dir = join(cacheDir, 'tools')
    await recover(dir)
    const state: ToolsState = { installed: await readInstalled(dir), working: null, failures: {} }

    async function updateAll() {
        for (const { id } of TOOLS) {
            state.working = id
            emit(state)
            try {
                const tool = await install(dir, id, state.installed[id], dependencies)
                if (tool) state.installed[id] = tool
                delete state.failures[id]
            } catch (error) {
                state.failures[id] = reason(error)
            }
        }
        state.working = null
        emit(state)
    }

    return {
        state: () => state,
        // Installs or updates every tool, one at a time, in the background, unless that is already
        // happening, and answers at once. The page hears of each step through the backend's events.
        update(): ToolsState {
            if (state.working !== null) return state
            const reason = busy()
            if (reason) throw new Error(reason)
            void updateAll()
            return state
        },
        // Where each tool is, for a run of yt-dlp, or an error when one is being updated or is
        // missing a file.
        paths(): ToolPaths {
            if (state.working !== null) throw new Error('The tools are being updated, so try again once they are')
            const missing = TOOLS.some(({ id }) => !toolSource(id, dependencies.platform, dependencies.arch).files.every(({ to }) => existsSync(join(dir, id, to))))
            if (missing) throw new Error('Install the tools first, in Tools below')
            const exe = dependencies.platform === 'win32' ? '.exe' : ''
            return { ytDlp: join(dir, 'yt-dlp', `yt-dlp${exe}`), ffmpeg: join(dir, 'ffmpeg'), deno: join(dir, 'deno', `deno${exe}`), cache: join(cacheDir, 'yt-dlp') }
        },
    }
}

// Downloads the latest release of a tool and swaps it in, or resolves with undefined when the one
// installed is the same.
async function install(dir: string, id: ToolId, installed: InstalledTool | undefined, dependencies: ToolDependencies): Promise<InstalledTool | undefined> {
    const source = toolSource(id, dependencies.platform, dependencies.arch)
    const release = (await (await get(dependencies, `${dependencies.api}/repos/${source.repo}/releases/latest`, API_HEADERS)).json()) as { assets?: Asset[] }
    const asset = (name: string) => {
        const found = release.assets?.find((item) => item.name === name)
        if (!found) throw new Error(`The latest release of ${source.repo} has no ${name}`)
        return found
    }
    const checksums = await (await get(dependencies, asset(source.checksums).browser_download_url, DOWNLOAD_HEADERS)).text()
    const sha256 = checksumOf(checksums, source.asset)
    if (!sha256) throw new Error(`${source.checksums} gives no checksum for ${source.asset}`)
    // The same release again only when a file of it went missing.
    if (installed?.sha256 === sha256 && source.files.every(({ to }) => existsSync(join(dir, id, to)))) return undefined
    const staging = join(dir, `.new-${id}`)
    await rm(staging, { recursive: true, force: true })
    await mkdir(staging, { recursive: true })
    try {
        const download = join(staging, source.asset)
        if ((await save(dependencies, asset(source.asset), download)) !== sha256) {
            throw new Error(`${source.asset} is not the file whose checksum ${source.repo} published`)
        }
        await extract(source, download, staging, dependencies)
        if (dependencies.platform !== 'win32') for (const { to } of source.files) await chmod(join(staging, to), 0o755)
        const tool = { version: await check(source, staging, dependencies), sha256 }
        await writeFile(join(staging, 'tool.json'), JSON.stringify(tool))
        await swap(dir, id)
        return tool
    } catch (error) {
        // What failed says why, not a folder that would not go, which the next start removes.
        await rm(staging, { recursive: true }).catch(() => {})
        throw error
    }
}

interface Asset {
    name: string
    browser_download_url: string
    size: number
}

async function get(dependencies: ToolDependencies, url: string, headers: Record<string, string>): Promise<Response> {
    const response = await dependencies.fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) })
    if (!response.ok) {
        await response.body?.cancel()
        throw new Error(`${url} answered ${response.status}`)
    }
    return response
}

// Writes the asset into path and resolves with its SHA-256, refusing more than the release says it
// holds, and a release that says it holds far more than a tool takes.
async function save(dependencies: ToolDependencies, asset: Asset, path: string): Promise<string> {
    if (asset.size > dependencies.maxDownload) throw new Error(`${asset.name} is larger than the ${dependencies.maxDownload} bytes that Media downloads`)
    const response = await get(dependencies, asset.browser_download_url, DOWNLOAD_HEADERS)
    const hash = createHash('sha256')
    let received = 0
    const file = await open(path, 'w')
    try {
        for await (const chunk of response.body!) {
            received += chunk.length
            if (received > asset.size) throw new Error(`${asset.name} is larger than the ${asset.size} bytes its release gives`)
            hash.update(chunk)
            await file.write(chunk)
        }
    } finally {
        await file.close()
    }
    return hash.digest('hex')
}

// Puts the files that Media keeps into folder, by the names they get there. Media writes each of
// them itself, as a new file of its own, from what the archive holds under a name it looks for, so
// no name in an archive becomes a path, and no link in it, to a file or through a folder, becomes
// one on disk. Each file is refused once it grows past maxFile, while it is written.
async function extract(source: ToolSource, download: string, folder: string, dependencies: ToolDependencies): Promise<void> {
    if (source.archive === 'none') return rename(download, join(folder, source.files[0]!.to))
    const wanted = new Map(source.files.map(({ from, to }) => [from!, join(folder, to)]))
    if (source.archive === 'zip') {
        await unzip(download, wanted, dependencies.maxFile)
    } else {
        // Node reads no xz, and every Linux has tar, which does. It lists the files first, each of
        // which must be there once and be a plain file, not a link, and then writes each to its
        // output, which Media writes to the file.
        const listing = (await dependencies.run('tar', ['-tvJf', download, ...wanted.keys()])).split('\n')
        for (const from of wanted.keys()) {
            const lines = listing.filter((line) => line.trimEnd().endsWith(` ${from}`))
            if (lines.length !== 1 || !lines[0]!.startsWith('-')) throw new Error(`${from} in the download is not a plain file`)
        }
        for (const [from, to] of wanted) {
            const file = newFile(to, dependencies.maxFile)
            try {
                await dependencies.stream('tar', ['-xJOf', download, from], (chunk) => file.write(chunk))
            } finally {
                file.close()
            }
        }
    }
    await rm(download)
}

// A file that did not exist, which refuses to hold more than max bytes. It closes once, and says whether
// it is still open.
function newFile(path: string, max: number) {
    const fd = openSync(path, 'wx')
    let size = 0
    let open = true
    return {
        get open() {
            return open
        },
        write(chunk: Uint8Array) {
            size += chunk.length
            if (size > max) throw new Error(`${basename(path)} is larger than the ${max} bytes that Media keeps of a tool`)
            writeSync(fd, chunk)
        },
        close() {
            closeSync(fd)
            open = false
        },
    }
}

// Writes the files of the zip that wanted names, as they come, without holding the zip in memory.
async function unzip(zip: string, wanted: Map<string, string>, maxFile: number): Promise<void> {
    const missing = new Set(wanted.keys())
    let failure: Error | null = null
    const reader = new Unzip((entry) => {
        const to = wanted.get(entry.name)
        if (to === undefined) return
        missing.delete(entry.name)
        const file = newFile(to, maxFile)
        entry.ondata = (error, data, final) => {
            // What still comes of a file after it was refused.
            if (!file.open) return
            try {
                if (error) throw error
                file.write(data)
            } catch (problem) {
                failure ??= problem as Error
                // Stopping the file's inflate spares the work, and closing it at once frees it sooner
                // than the end of the zip, neither of which a test sees, since Windows lets a file
                // that is still open be deleted.
                // Stryker disable next-line CallExpression
                entry.terminate()
                // Stryker disable next-line CallExpression
                file.close()
                return
            }
            if (final) file.close()
        }
        entry.start()
    })
    reader.register(UnzipInflate)
    for await (const chunk of createReadStream(zip)) reader.push(chunk as Uint8Array)
    // Each file ends with its own data, so the end of the zip only lets fflate check what follows.
    // Stryker disable next-line BooleanLiteral,CallExpression
    reader.push(new Uint8Array(0), true)
    if (failure) throw failure
    if (missing.size > 0) throw new Error(`The download has no ${[...missing].join(', ')}`)
}

// Runs each executable of the tool, so that one that does not run never replaces one that does, and
// resolves with the tool's version.
async function check(source: ToolSource, folder: string, dependencies: ToolDependencies): Promise<string> {
    const versions: string[] = []
    for (const { file, args, version } of source.checks) {
        const match = version.exec(await dependencies.run(join(folder, file), args))
        if (!match) throw new Error(`${file} did not say its version`)
        versions.push(match[1]!)
    }
    return versions[0]!
}

// Moves the checked folder in place of the tool's, and the tool's back when that fails. A tool whose
// folder could not come back either stays in .old-<id>, the only version that works, which this
// puts back first the next time, or the next start does, see recover, and which stays as long as
// no version is in its place. The error says what failed first. Once the new folder is in, an old
// one that will not go away is left for the next update or start to remove, since the update worked.
async function swap(dir: string, id: ToolId): Promise<void> {
    const current = join(dir, id)
    const old = join(dir, `.old-${id}`)
    await putBack(current, old)
    if (existsSync(current)) {
        await rm(old, { recursive: true, force: true })
        await retrying(() => rename(current, old))
    }
    try {
        await retrying(() => rename(join(dir, `.new-${id}`), current))
    } catch (error) {
        // There may be no old folder, for a tool installed for the first time.
        await retrying(() => rename(old, current)).catch(() => {})
        throw error
    }
    await rm(old, { recursive: true }).catch(() => {})
}

// Finishes what a stopped update left, putting back a tool whose folder had moved aside, whose old
// folder goes only once the tool's is in place. A step that fails waits for the next start, since
// Media opens without its tools too.
async function recover(dir: string): Promise<void> {
    for (const { id } of TOOLS) {
        const current = join(dir, id)
        const old = join(dir, `.old-${id}`)
        await rm(join(dir, `.new-${id}`), { recursive: true }).catch(() => {})
        await putBack(current, old)
        if (existsSync(current)) await rm(old, { recursive: true }).catch(() => {})
    }
}

// Moves a tool's folder back from old when it is not in its place, which a stopped update or a
// rollback that failed left there, or leaves it there when it still will not move.
async function putBack(current: string, old: string): Promise<void> {
    if (!existsSync(current) && existsSync(old)) await retrying(() => rename(old, current)).catch(() => {})
}

// What each tool.json says, leaving out one that cannot be read, like a damaged one, whose tool an
// update installs again.
async function readInstalled(dir: string): Promise<ToolsState['installed']> {
    const installed: ToolsState['installed'] = {}
    for (const { id } of TOOLS) {
        try {
            // null throws here too, like any text that is not JSON.
            const tool = JSON.parse(String(await readFile(join(dir, id, 'tool.json')))) as Partial<InstalledTool>
            if (typeof tool.version === 'string' && typeof tool.sha256 === 'string') installed[id] = { version: tool.version, sha256: tool.sha256 }
        } catch {
            // Read as missing.
        }
    }
    return installed
}

// What went wrong, with its cause, since fetch says only that it failed and keeps why, like a
// connection refused, in the cause.
function reason(error: unknown): string {
    if (!(error instanceof Error)) return String(error)
    return error.cause instanceof Error ? `${error.message}: ${error.cause.message}` : error.message
}

// Windows refuses for a moment to move a folder whose new files an antivirus is still reading, so
// the move is tried again, a little later each time.
export async function retrying<T>(action: () => Promise<T>, tries = 5, delayMs = 200): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await action()
        } catch (error) {
            if (attempt >= tries || !['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException).code!)) throw error
            await new Promise((resolve) => setTimeout(resolve, delayMs * attempt))
        }
    }
}
