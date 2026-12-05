import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { closeSync, createReadStream, existsSync, openSync, writeSync } from 'node:fs'
import { chmod, mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Unzip, UnzipInflate } from 'fflate'
import { checksumOf, TOOLS, toolSource, type InstalledTool, type ToolId, type ToolSource, type ToolsState } from '../tools'

// What the tools need from outside, which the tests replace.
export interface ToolDependencies {
    // Where GitHub's API is.
    api: string
    fetch(url: string, init: RequestInit): Promise<Response>
    // Runs an executable and resolves with what it writes, or rejects when it fails.
    run(file: string, args: string[]): Promise<string>
    platform: string
    arch: string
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
        platform: process.platform,
        arch: process.arch,
    }
}

// GitHub answers its API only to a request that says who makes it.
const API_HEADERS = { 'User-Agent': 'RabbitDock', Accept: 'application/vnd.github+json' }
const DOWNLOAD_HEADERS = { 'User-Agent': 'RabbitDock' }
// A download of FFmpeg is about 200 MB, which a slow connection takes a while for.
const TIMEOUT_MS = 30 * 60_000

// The tools in the cache folder, each in a folder of its own with a tool.json that says its version
// and what was downloaded. An update writes the new version beside the folder and swaps it in only
// once it is checked, so a failure leaves the version before as it was.
export async function createTools(cacheDir: string, emit: (state: ToolsState) => void, dependencies: ToolDependencies) {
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
            if (state.working === null) void updateAll()
            return state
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
    if (installed?.sha256 === sha256) return undefined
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
        // Still there, since only a swap that worked moves it.
        await rm(staging, { recursive: true })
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
// holds.
async function save(dependencies: ToolDependencies, asset: Asset, path: string): Promise<string> {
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

// Puts the files that Media keeps into folder, by the names they get there.
async function extract(source: ToolSource, download: string, folder: string, dependencies: ToolDependencies): Promise<void> {
    if (source.archive === 'none') return rename(download, join(folder, source.files[0]!.to))
    const wanted = new Map(source.files.map(({ from, to }) => [from!, join(folder, to)]))
    if (source.archive === 'zip') {
        await unzip(download, wanted)
    } else {
        // Node reads no xz, and every Linux has tar, which does.
        await dependencies.run('tar', ['-xJf', download, '-C', folder, ...wanted.keys()])
        for (const [from, to] of wanted) await rename(join(folder, from), to)
        await rm(join(folder, source.files[0]!.from!.split('/')[0]!), { recursive: true })
    }
    await rm(download)
}

// Writes the files of the zip that wanted names, as they come, without holding the zip in memory.
async function unzip(zip: string, wanted: Map<string, string>): Promise<void> {
    const missing = new Set(wanted.keys())
    let failure: Error | null = null
    const reader = new Unzip((file) => {
        const to = wanted.get(file.name)
        if (to === undefined) return
        missing.delete(file.name)
        const fd = openSync(to, 'w')
        file.ondata = (error, data, final) => {
            if (error) failure = error
            else writeSync(fd, data)
            if (error || final) closeSync(fd)
        }
        file.start()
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

// Moves the checked folder in place of the tool's, and the tool's back when that fails.
async function swap(dir: string, id: ToolId): Promise<void> {
    const current = join(dir, id)
    const old = join(dir, `.old-${id}`)
    await rm(old, { recursive: true, force: true })
    if (existsSync(current)) await retrying(() => rename(current, old))
    try {
        await retrying(() => rename(join(dir, `.new-${id}`), current))
    } catch (error) {
        if (existsSync(old)) await rename(old, current)
        throw error
    }
    await rm(old, { recursive: true, force: true })
}

// Finishes what a stopped update left, putting back a tool whose folder had moved aside.
async function recover(dir: string): Promise<void> {
    for (const { id } of TOOLS) {
        const old = join(dir, `.old-${id}`)
        await rm(join(dir, `.new-${id}`), { recursive: true, force: true })
        if (!existsSync(join(dir, id)) && existsSync(old)) await rename(old, join(dir, id))
        await rm(old, { recursive: true, force: true })
    }
}

async function readInstalled(dir: string): Promise<ToolsState['installed']> {
    const installed: ToolsState['installed'] = {}
    for (const { id } of TOOLS) {
        const tool = await readFile(join(dir, id, 'tool.json')).then(
            (data) => JSON.parse(String(data)) as InstalledTool,
            () => undefined,
        )
        if (tool) installed[id] = tool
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
