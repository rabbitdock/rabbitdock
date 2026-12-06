import { describe, expect, it } from 'vitest'
import { downloadArgs, lineReader, parseLine } from './download-run'
import type { ToolPaths } from './inspect'

const paths: ToolPaths = { ytDlp: 'C:/tools/yt-dlp/yt-dlp.exe', ffmpeg: 'C:/tools/ffmpeg', deno: 'C:/tools/deno/deno.exe', cache: 'C:/cache/yt-dlp' }

describe('downloadArgs', () => {
    it("downloads with Media's tools and no configuration into the folder given, joining into MP4 when asked, the URL after --", () => {
        const args = downloadArgs(paths, 'C:/cache/downloads/1', "b*[format_id='137']+b*[format_id='140']", true, 'https://www.youtube.com/watch?v=jNQXAC9IVRw')
        expect(args).toEqual([
            '--ignore-config',
            '--no-playlist',
            '--no-warnings',
            '--cache-dir',
            'C:/cache/yt-dlp',
            '--ffmpeg-location',
            'C:/tools/ffmpeg',
            '--js-runtimes',
            'deno:C:/tools/deno/deno.exe',
            '-f',
            "b*[format_id='137']+b*[format_id='140']",
            '--merge-output-format',
            'mp4',
            '-P',
            'C:/cache/downloads/1',
            '-o',
            'media.%(ext)s',
            '--no-mtime',
            '--socket-timeout',
            '30',
            '--progress',
            '--newline',
            '--progress-delta',
            '0.5',
            '--progress-template',
            'download:rabbitdock-download %(info.format_id)s %(progress.downloaded_bytes)s %(progress.total_bytes)s %(progress.total_bytes_estimate)s %(progress.speed)s %(progress.eta)s',
            '--progress-template',
            'postprocess:rabbitdock-processing %(progress.postprocessor)s',
            '--print',
            'after_move:rabbitdock-file %(filepath)j',
            '--',
            'https://www.youtube.com/watch?v=jNQXAC9IVRw',
        ])
        // A single format keeps its own kind of file.
        const single = downloadArgs(paths, 'dir', "b*[format_id='18']", false, 'https://example.com/v')
        expect(single.slice(9, 14)).toEqual(['-f', "b*[format_id='18']", '-P', 'dir', '-o'])
        expect(single).toHaveLength(args.length - 2)
    })
})

describe('parseLine', () => {
    it('reads the progress of a format, with the estimate when the size is not known, its speed and the time left', () => {
        const unknown = { speed: null, eta: null }
        expect(parseLine('rabbitdock-download 137 1048576 2097152 NA 524288.7 2')).toEqual({ kind: 'progress', format: '137', downloaded: 1048576, total: 2097152, speed: 524289, eta: 2 })
        expect(parseLine('rabbitdock-download 140 512 NA 1000.6 NA NA')).toEqual({ kind: 'progress', format: '140', downloaded: 512, total: 1001, ...unknown })
        expect(parseLine('rabbitdock-download hls-1 NA NA NA 0 0')).toEqual({ kind: 'progress', format: 'hls-1', downloaded: null, total: null, speed: 0, eta: 0 })
        expect(parseLine('rabbitdock-download 18 -1 Infinity  -5 ')).toEqual({ kind: 'progress', format: '18', downloaded: null, total: null, ...unknown })
        expect(parseLine('rabbitdock-download 18 0 100 NA')).toEqual({ kind: 'progress', format: '18', downloaded: 0, total: 100, ...unknown })
        expect(parseLine('rabbitdock-download ')).toEqual({ kind: 'progress', format: '', downloaded: null, total: null, ...unknown })
    })

    it("reads FFmpeg's steps and where the file is", () => {
        expect(parseLine('rabbitdock-processing Merger')).toEqual({ kind: 'processing' })
        expect(parseLine('rabbitdock-file "C:\\\\cache\\\\downloads\\\\1\\\\media.mp4"')).toEqual({ kind: 'file', path: 'C:\\cache\\downloads\\1\\media.mp4' })
        expect(parseLine('rabbitdock-file "/tmp/\\u00e7\\u00e3o/media.mp4"')).toEqual({ kind: 'file', path: '/tmp/ção/media.mp4' })
        expect(parseLine('rabbitdock-file 7')).toBeUndefined()
        expect(() => parseLine('rabbitdock-file C:/media.mp4')).toThrow(SyntaxError)
    })

    it("passes over the rest of yt-dlp's lines", () => {
        expect(['[youtube] Extracting URL', 'ERROR: unavailable', '', 'rabbitdock-downloads 1 2 3', ' rabbitdock-file "x"'].map(parseLine)).toEqual(Array(5).fill(undefined))
    })
})

describe('lineReader', () => {
    it('hands over each whole line, also one cut between chunks, in UTF-8, and the last one at the end', () => {
        const lines: string[] = []
        const reader = lineReader((line) => lines.push(line))
        const text = Buffer.from('first\r\nsecond ção\nthird 🐇')
        // The ç and the rabbit cut in the middle of their bytes.
        reader.push(text.subarray(0, 16))
        reader.push(text.subarray(16, 29))
        expect(lines).toEqual(['first', 'second ção'])
        reader.push(text.subarray(29))
        reader.end()
        expect(lines).toEqual(['first', 'second ção', 'third 🐇'])
        reader.end()
        expect(lines).toHaveLength(3)
    })

    it('ends with what is left of a character cut at the end of the output', () => {
        const lines: string[] = []
        const reader = lineReader((line) => lines.push(line))
        reader.push(Buffer.from([0x61, 0xc3]))
        reader.end()
        expect(lines).toEqual(['a\ufffd'])
    })
})
