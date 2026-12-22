import { describe, expect, it } from 'vitest'
import { checksumOf, hasEveryTool, TOOLS, toolSource } from './tools'

describe('hasEveryTool', () => {
    it('is true only once each of them is installed', () => {
        const tool = { version: '1', sha256: 'a' }
        const state = (installed: Parameters<typeof hasEveryTool>[0]['installed']) => ({ installed, working: null, failures: {} })
        expect(hasEveryTool(state({}))).toBe(false)
        expect(hasEveryTool(state({ 'yt-dlp': tool, deno: tool }))).toBe(false)
        expect(hasEveryTool(state({ 'yt-dlp': tool, ffmpeg: tool, deno: tool }))).toBe(true)
    })
})

describe('toolSource', () => {
    it('takes each tool from its project, in the files for Windows on x64 and ARM', () => {
        expect(toolSource('yt-dlp', 'win32', 'x64')).toEqual({
            repo: 'yt-dlp/yt-dlp',
            asset: 'yt-dlp.exe',
            checksums: 'SHA2-256SUMS',
            archive: 'none',
            files: [{ from: null, to: 'yt-dlp.exe' }],
            checks: [{ file: 'yt-dlp.exe', args: ['--version'], version: /^(\S+)/ }],
        })
        expect(toolSource('ffmpeg', 'win32', 'x64')).toEqual({
            repo: 'yt-dlp/FFmpeg-Builds',
            asset: 'ffmpeg-master-latest-win64-gpl.zip',
            checksums: 'checksums.sha256',
            archive: 'zip',
            files: [
                { from: 'ffmpeg-master-latest-win64-gpl/bin/ffmpeg.exe', to: 'ffmpeg.exe' },
                { from: 'ffmpeg-master-latest-win64-gpl/bin/ffprobe.exe', to: 'ffprobe.exe' },
                { from: 'ffmpeg-master-latest-win64-gpl/LICENSE.txt', to: 'LICENSE.txt' },
            ],
            checks: [
                { file: 'ffmpeg.exe', args: ['-version'], version: /^ffmpeg version (\S+)/ },
                { file: 'ffprobe.exe', args: ['-version'], version: /^ffprobe version (\S+)/ },
            ],
        })
        expect(toolSource('deno', 'win32', 'x64')).toEqual({
            repo: 'denoland/deno',
            asset: 'deno-x86_64-pc-windows-msvc.zip',
            checksums: 'deno-x86_64-pc-windows-msvc.zip.sha256sum',
            archive: 'zip',
            files: [{ from: 'deno.exe', to: 'deno.exe' }],
            checks: [{ file: 'deno.exe', args: ['--version'], version: /^deno (\S+)/ }],
        })
        expect(['yt-dlp', 'ffmpeg', 'deno'].map((id) => toolSource(id as never, 'win32', 'arm64').asset)).toEqual(['yt-dlp_arm64.exe', 'ffmpeg-master-latest-winarm64-gpl.zip', 'deno-aarch64-pc-windows-msvc.zip'])
    })

    it('takes the files for Linux, with no extension, and FFmpeg in a tar.xz', () => {
        expect(toolSource('yt-dlp', 'linux', 'x64')).toMatchObject({ asset: 'yt-dlp_linux', files: [{ from: null, to: 'yt-dlp' }], checks: [{ file: 'yt-dlp' }] })
        expect(toolSource('ffmpeg', 'linux', 'x64')).toMatchObject({
            asset: 'ffmpeg-master-latest-linux64-gpl.tar.xz',
            archive: 'tar.xz',
            files: [
                { from: 'ffmpeg-master-latest-linux64-gpl/bin/ffmpeg', to: 'ffmpeg' },
                { from: 'ffmpeg-master-latest-linux64-gpl/bin/ffprobe', to: 'ffprobe' },
                { from: 'ffmpeg-master-latest-linux64-gpl/LICENSE.txt', to: 'LICENSE.txt' },
            ],
            checks: [{ file: 'ffmpeg' }, { file: 'ffprobe' }],
        })
        expect(toolSource('deno', 'linux', 'x64')).toMatchObject({ asset: 'deno-x86_64-unknown-linux-gnu.zip', files: [{ from: 'deno', to: 'deno' }], checks: [{ file: 'deno' }] })
        expect(['yt-dlp', 'ffmpeg', 'deno'].map((id) => toolSource(id as never, 'linux', 'arm64').asset)).toEqual(['yt-dlp_linux_aarch64', 'ffmpeg-master-latest-linuxarm64-gpl.tar.xz', 'deno-aarch64-unknown-linux-gnu.zip'])
    })

    it('has nothing for a system or a processor that the projects publish nothing for', () => {
        expect(() => toolSource('ffmpeg', 'darwin', 'arm64')).toThrow('Media has no FFmpeg and FFprobe for darwin on arm64')
        expect(() => toolSource('deno', 'linux', 'ia32')).toThrow('Media has no Deno for linux on ia32')
    })

    it('reads the version as each tool says it', () => {
        const version = (id: 'yt-dlp' | 'ffmpeg' | 'deno', output: string, check = 0) => toolSource(id, 'linux', 'x64').checks[check]!.version.exec(output)?.[1]
        expect(version('yt-dlp', '2026.11.23\n')).toBe('2026.11.23')
        expect(version('ffmpeg', 'ffmpeg version N-129528-gc707d0ca31-20261204 Copyright (c) 2000-2026')).toBe('N-129528-gc707d0ca31-20261204')
        expect(version('ffmpeg', 'ffprobe version N-1 Copyright', 1)).toBe('N-1')
        expect(version('ffmpeg', 'Copyright\nffmpeg version N-1')).toBeUndefined()
        expect(version('deno', 'deno 2.9.8 (stable, release, x86_64-pc-windows-msvc)\nv8 14')).toBe('2.9.8')
    })

    it('names each tool and its license', () => {
        expect(TOOLS.map(({ id, name, license }) => `${id} ${name} ${license}`)).toEqual(['yt-dlp yt-dlp GPL 3.0 or later', 'ffmpeg FFmpeg and FFprobe GPL 3.0 or later', 'deno Deno MIT'])
    })
})

describe('checksumOf', () => {
    const hash = 'a'.repeat(32) + 'B'.repeat(32)

    it('finds the line of the asset in a list like sha256sum writes, in either mode', () => {
        const list = `${'1'.repeat(64)}  yt-dlp_linux\n${hash}  yt-dlp.exe\n${'2'.repeat(64)} *yt-dlp_x86.exe\n`
        expect(checksumOf(list, 'yt-dlp.exe')).toBe(hash.toLowerCase())
        expect(checksumOf(list, 'yt-dlp_x86.exe')).toBe('2'.repeat(64))
        expect(checksumOf(list, 'yt-dlp')).toBeUndefined()
        expect(checksumOf(`${hash}  yt-dlp.exe.zip\n${'1'.repeat(63)}  yt-dlp.exe\n`, 'yt-dlp.exe')).toBeUndefined()
        expect(checksumOf(`x${hash}  yt-dlp.exe`, 'yt-dlp.exe')).toBeUndefined()
    })

    it("reads the hash and the path that PowerShell's Get-FileHash writes, like Deno's Windows packages", () => {
        const file = `\r\nAlgorithm : SHA256\r\nHash      : ${hash}\r\nPath      : C:\\a\\deno\\target\\release\\deno.zip\r\n\r\n`
        expect(checksumOf(file, 'deno.zip')).toBe(hash.toLowerCase())
        expect(checksumOf(file.replace(/\\/g, '/'), 'deno.zip')).toBe(hash.toLowerCase())
        expect(checksumOf(file, 'deno-other.zip')).toBeUndefined()
        expect(checksumOf(file.replace('Hash', 'Size'), 'deno.zip')).toBeUndefined()
        expect(checksumOf(file.replace('Path', 'File'), 'deno.zip')).toBeUndefined()
        expect(checksumOf(`Hash:${hash}\nPath:deno.zip`, 'deno.zip')).toBe(hash.toLowerCase())
        // Only lines that start with the names.
        expect(checksumOf(`OldHash : ${hash}\nPath : deno.zip`, 'deno.zip')).toBeUndefined()
        expect(checksumOf(`Hash : ${hash}\nOldPath : deno.zip`, 'deno.zip')).toBeUndefined()
        expect(checksumOf(`Hash : ${hash}x\nPath : deno.zip`, 'deno.zip')).toBeUndefined()
    })
})
