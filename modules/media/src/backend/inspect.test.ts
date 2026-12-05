import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { spawnContained } from '../../../../src/main/module-process'
import { ProcessRecords } from '../../../../src/main/process-records'
import { checkUrl, failureOf, inspect, inspectArgs, INSPECT_TIMEOUT_MS, runWith, type Run, type ToolPaths } from './inspect'

const paths: ToolPaths = { ytDlp: 'C:/tools/yt-dlp/yt-dlp.exe', ffmpeg: 'C:/tools/ffmpeg', deno: 'C:/tools/deno/deno.exe', cache: 'C:/cache/yt-dlp' }
const URL = 'https://www.youtube.com/watch?v=jNQXAC9IVRw'

describe('inspect', () => {
    it("asks yt-dlp about one video, with Media's tools and no configuration, the URL after --", () => {
        expect(inspectArgs(paths, URL)).toEqual([
            '--ignore-config',
            '--no-playlist',
            '--dump-single-json',
            '--no-warnings',
            '--cache-dir',
            'C:/cache/yt-dlp',
            '--ffmpeg-location',
            'C:/tools/ffmpeg',
            '--js-runtimes',
            'deno:C:/tools/deno/deno.exe',
            '--',
            URL,
        ])
    })

    it('reads what yt-dlp answers, for at most 25 seconds', async () => {
        const run = vi.fn<Run>(async () => JSON.stringify({ title: 'Me at the zoo', formats: [{ format_id: '18', vcodec: 'avc1', acodec: 'mp4a' }] }))
        expect(await inspect(paths, URL, run)).toMatchObject({ title: 'Me at the zoo', preferred: '18' })
        expect(run).toHaveBeenCalledWith(paths.ytDlp, inspectArgs(paths, URL), { timeoutMs: 25_000, maxBuffer: 2 ** 26 })
        expect(INSPECT_TIMEOUT_MS).toBeLessThan(30_000)
    })

    it('says that yt-dlp answered nothing it can read', async () => {
        await expect(inspect(paths, URL, async () => 'ERROR: not json')).rejects.toThrow('yt-dlp said nothing that Media can read about this URL')
        await expect(inspect(paths, URL, async () => 'null')).rejects.toThrow('yt-dlp said nothing that Media can read about this URL')
    })
})

describe('checkUrl', () => {
    it('takes the whole address of a web page, trimmed', () => {
        expect(checkUrl(`  ${URL} `)).toBe(URL)
        expect(checkUrl('http://example.com/video')).toBe('http://example.com/video')
    })

    it.each([['nothing', undefined], ['a number', 7], ['an empty text', '  '], ['a part of an address', 'youtube.com/watch'], ['another scheme', 'file:///C:/video.mp4'], ['an address too long', `https://example.com/${'a'.repeat(2048)}`]])('refuses %s', (_name, value) => {
        expect(() => checkUrl(value)).toThrow('Write the whole address of a video, starting with https://')
    })

    it('takes an address of just 2048 characters', () => {
        const url = `https://example.com/${'a'.repeat(2048 - 'https://example.com/'.length)}`
        expect(checkUrl(url)).toBe(url)
    })
})

describe('failureOf', () => {
    it('says what the last of yt-dlp’s errors says, or the last thing it wrote', () => {
        expect(failureOf('[youtube] x: Downloading\nERROR: first\r\nWARNING: later\nERROR:  [youtube] x: Video unavailable \n', undefined, 25_000)).toBe('[youtube] x: Video unavailable')
        expect(failureOf('Traceback\n  in a file\n  something broke\n\n', undefined, 25_000)).toBe('something broke')
        expect(failureOf(' \n', undefined, 25_000)).toBe('yt-dlp failed without saying why')
    })

    it('says that yt-dlp took too long, or wrote too much, when it was ended for it', () => {
        expect(failureOf('ERROR: late', 'time', 25_000)).toBe('yt-dlp took longer than 25 seconds to answer')
        expect(failureOf('ERROR: long', 'output', 25_000)).toBe('yt-dlp said more about this URL than Media reads')
    })
})

describe('runWith', () => {
    // Through the app's own spawn, as the module host gives it.
    const run = runWith((file, args, output) => spawnContained(file, args, output ?? {}, new ProcessRecords(join(tmpdir(), 'rabbitdock-media-processes'))))
    const node = (code: string): [string, string[]] => [process.execPath, ['-e', code]]

    it('resolves with what the executable writes', async () => {
        await expect(run(...node('process.stdout.write("{}")'), { timeoutMs: 10_000, maxBuffer: 1000 })).resolves.toBe('{}')
    })

    it('rejects with what it says when it fails, when it takes too long, and when it writes too much', async () => {
        await expect(run(...node('console.error("ERROR: Video unavailable"); process.exit(1)'), { timeoutMs: 10_000, maxBuffer: 1000 })).rejects.toThrow(/^Video unavailable$/)
        await expect(run(...node('setTimeout(() => {}, 10_000)'), { timeoutMs: 300, maxBuffer: 1000 })).rejects.toThrow('yt-dlp took longer than 0.3 seconds to answer')
        await expect(run(...node('process.stdout.write("x".repeat(5000)); setTimeout(() => {}, 10_000)'), { timeoutMs: 10_000, maxBuffer: 1000 })).rejects.toThrow('yt-dlp said more about this URL than Media reads')
    })
})
