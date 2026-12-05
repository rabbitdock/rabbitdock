import { execFile } from 'node:child_process'
import { parseInspection, type Inspection } from '../formats'

// Where the tools that Media manages are, so that yt-dlp runs with them alone and with no
// configuration of its own, see paths in createTools in tools.ts.
export interface ToolPaths {
    ytDlp: string
    // The folder with ffmpeg and ffprobe.
    ffmpeg: string
    deno: string
    // A folder of Media's cache for yt-dlp's own, instead of the user's.
    cache: string
}

// Runs an executable for at most timeoutMs, and resolves with what it writes, or rejects with why it
// failed, see failureOf.
export type Run = (file: string, args: string[], options: { timeoutMs: number; maxBuffer: number }) => Promise<string>

export const runExecutable: Run = (file, args, { timeoutMs, maxBuffer }) =>
    new Promise((resolve, reject) => {
        // Stryker disable next-line BooleanLiteral
        execFile(file, args, { timeout: timeoutMs, maxBuffer, windowsHide: true }, (error, stdout, stderr) => {
            if (!error) return resolve(String(stdout))
            // Node also ends a process that writes more than maxBuffer, and says so by its code.
            const ended = error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER' ? 'output' : error.killed ? 'time' : undefined
            reject(new Error(failureOf(String(stderr), ended, timeoutMs)))
        })
    })

// Less than a call to the backend may take, see CALL_TIMEOUT_SECONDS in the app, so that a slow
// answer never ends the backend.
export const INSPECT_TIMEOUT_MS = 25_000
// yt-dlp describes every format of a video, which takes a few hundred kilobytes for a long one.
const INSPECT_MAX_BUFFER = 2 ** 26
const MAX_URL_LENGTH = 2048

// The arguments that ask yt-dlp about one video, with the tools Media manages and no configuration
// of its own or the user's. The URL comes last, after --, so that it is never read as an option.
export function inspectArgs(paths: ToolPaths, url: string): string[] {
    return ['--ignore-config', '--no-playlist', '--dump-single-json', '--no-warnings', '--cache-dir', paths.cache, '--ffmpeg-location', paths.ffmpeg, '--js-runtimes', `deno:${paths.deno}`, '--', url]
}

// What yt-dlp says of the video at the URL, and the formats Media offers for it.
export async function inspect(paths: ToolPaths, url: string, run: Run): Promise<Inspection> {
    const output = await run(paths.ytDlp, inspectArgs(paths, url), { timeoutMs: INSPECT_TIMEOUT_MS, maxBuffer: INSPECT_MAX_BUFFER })
    let parsed: unknown
    // Text that is not JSON reads as nothing, which parseInspection refuses with the same message.
    // Stryker disable BlockStatement
    try {
        parsed = JSON.parse(output)
    } catch {
        parsed = undefined
    }
    // Stryker restore BlockStatement
    return parseInspection(parsed)
}

// The URL to ask about, a web address of at most 2048 characters, or an error that says what it must
// be.
export function checkUrl(value: unknown): string {
    // The URL parser drops the spaces around an address itself.
    const url = typeof value === 'string' && value.length <= MAX_URL_LENGTH && URL.canParse(value) ? new URL(value) : undefined
    if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) throw new Error('Write the whole address of a video, starting with https://')
    return url.href
}

// Why yt-dlp failed, which it was ended for taking too long or writing too much, or else it says in
// the last of the lines that start with ERROR:, or in the last line it wrote.
export function failureOf(stderr: string, ended: 'time' | 'output' | undefined, timeoutMs: number): string {
    if (ended === 'time') return `yt-dlp took longer than ${timeoutMs / 1000} seconds to answer`
    if (ended === 'output') return 'yt-dlp said more about this URL than Media reads'
    const lines = stderr.split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '')
    const error = lines.findLast((line) => line.startsWith('ERROR:'))
    return error?.slice('ERROR:'.length).trim() ?? lines.at(-1) ?? 'yt-dlp failed without saying why'
}
