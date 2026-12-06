// What Media asks yt-dlp to download, and what it reads of yt-dlp's output as it does, see
// downloads.ts. yt-dlp writes, each in a line that starts with a mark of Media's own, the progress of
// each format it receives, each step of FFmpeg's after that, and where the file is once it is done.
import type { ToolPaths } from './inspect'

const PROGRESS = 'rabbitdock-download '
const PROCESSING = 'rabbitdock-processing '
const FILE = 'rabbitdock-file '

// The arguments that download the formats of selector from url into dir, as media.<ext>, a name
// that Media replaces as it moves the file into the library, with yt-dlp's parts beside it. A video
// and an audio joined go in MP4, see formats.ts. The URL comes last, after --, like for inspect.
export function downloadArgs(paths: ToolPaths, dir: string, selector: string, joined: boolean, url: string): string[] {
    return [
        '--ignore-config',
        '--no-playlist',
        '--no-warnings',
        '--cache-dir',
        paths.cache,
        '--ffmpeg-location',
        paths.ffmpeg,
        '--js-runtimes',
        `deno:${paths.deno}`,
        '-f',
        selector,
        ...(joined ? ['--merge-output-format', 'mp4'] : []),
        '-P',
        dir,
        '-o',
        'media.%(ext)s',
        // The file is dated when it arrives, not when the site last changed it.
        '--no-mtime',
        // A connection that stops sending fails after half a minute, and yt-dlp tries again, ten times
        // at most, so that a download that stalls fails instead of hanging.
        '--socket-timeout',
        '30',
        // --print makes yt-dlp quiet, and --progress keeps the progress, a line every half second.
        '--progress',
        '--newline',
        '--progress-delta',
        '0.5',
        '--progress-template',
        `download:${PROGRESS}%(info.format_id)s %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s`,
        '--progress-template',
        `postprocess:${PROCESSING}%(progress.postprocessor)s`,
        // In JSON, which writes every character that is not ASCII as an escape.
        '--print',
        `after_move:${FILE}%(filepath)j`,
        '--',
        url,
    ]
}

// A line of yt-dlp's that Media reads. The sizes are in bytes, the speed in bytes a second and the
// time left in seconds, and each is null when yt-dlp does not know it, which it writes as NA.
export type DownloadLine = { kind: 'progress'; format: string; downloaded: number | null; total: number | null; speed: number | null; eta: number | null } | { kind: 'processing' } | { kind: 'file'; path: string }

export function parseLine(line: string): DownloadLine | undefined {
    if (line.startsWith(PROGRESS)) {
        const [format, downloaded, total, estimate, speed, eta] = line.slice(PROGRESS.length).split(' ')
        return { kind: 'progress', format: format!, downloaded: size(downloaded), total: size(total) ?? size(estimate), speed: size(speed), eta: size(eta) }
    }
    if (line.startsWith(PROCESSING)) return { kind: 'processing' }
    if (line.startsWith(FILE)) {
        const path: unknown = JSON.parse(line.slice(FILE.length))
        if (typeof path === 'string') return { kind: 'file', path }
    }
    return undefined
}

// Number reads nothing as NaN, but an empty text as 0, which is no size either.
function size(value: string | undefined): number | null {
    const number = Number(value)
    return value !== '' && Number.isFinite(number) && number >= 0 ? Math.round(number) : null
}

// Hands each whole line of what comes in chunks to onLine, as it is decoded from UTF-8, with a line
// cut between two chunks put together first, and the last one when the output ends.
export function lineReader(onLine: (line: string) => void): { push(chunk: Uint8Array): void; end(): void } {
    const decoder = new TextDecoder()
    let rest = ''
    const emit = (text: string) => {
        const lines = (rest + text).split(/\r?\n/)
        rest = lines.pop()!
        for (const line of lines) onLine(line)
    }
    return {
        push: (chunk) => emit(decoder.decode(chunk, { stream: true })),
        end: () => {
            emit(decoder.decode())
            if (rest !== '') onLine(rest)
            rest = ''
        },
    }
}
