import { execFile } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it, vi } from 'vitest'
import { spawnContained } from '../../../../src/main/module-process'
import { ProcessRecords } from '../../../../src/main/process-records'
import { createTools, defaultDependencies } from './tools'

// Installs the real tools from each project, the way Media does, which reaches the internet and takes
// minutes, so it runs only with RABBITDOCK_REAL_TOOLS set, like the workflow tools.yml does.
describe.runIf(process.env['RABBITDOCK_REAL_TOOLS'])('the real tools of Media', () => {
    it('installs each tool, and yt-dlp finds FFmpeg, FFprobe and Deno where Media keeps them', { timeout: 900_000 }, async () => {
        const cache = mkdtempSync(join(tmpdir(), 'rabbitdock-real-tools-'))
        try {
            // Through the app's own spawn, as the module host gives it.
            const dependencies = defaultDependencies((file, args, output) => spawnContained(file, args, output ?? {}, new ProcessRecords(join(cache, 'processes'))))
            const tools = await createTools(cache, () => {}, dependencies)
            tools.update()
            await vi.waitFor(() => expect(tools.state().working).toBeNull(), { timeout: 900_000, interval: 1000 })
            console.log(JSON.stringify(tools.state(), null, 4))
            expect(tools.state().failures).toStrictEqual({})

            // yt-dlp's verbose header names the FFmpeg and the JavaScript runtimes it found, and exits
            // with an error for the missing URL.
            const exe = process.platform === 'win32' ? '.exe' : ''
            const dir = join(cache, 'tools')
            const args = ['--verbose', '--ignore-config', '--ffmpeg-location', join(dir, 'ffmpeg'), '--js-runtimes', `deno:${join(dir, 'deno', `deno${exe}`)}`]
            const header = await new Promise<string>((resolve) => execFile(join(dir, 'yt-dlp', `yt-dlp${exe}`), args, { timeout: 60_000 }, (_error, stdout, stderr) => resolve(`${stdout}${stderr}`)))
            console.log(header)
            const installed = tools.state().installed
            expect(header).toContain(`ffmpeg ${installed.ffmpeg!.version}`)
            expect(header).toContain(`ffprobe ${installed.ffmpeg!.version}`)
            expect(header).toMatch(new RegExp(`JS runtimes: .*deno-${installed.deno!.version.replace(/\./g, '\\.')}`))
        } finally {
            rmSync(cache, { recursive: true, force: true })
        }
    })
})
