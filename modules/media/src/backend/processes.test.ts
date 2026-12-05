import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { spawnContained } from '../../../../src/main/module-process'
import { ProcessRecords } from '../../../../src/main/process-records'
import { capture, runTool, type Spawn } from './processes'

// The app's own spawn, as the module host gives it.
const appSpawn: Spawn = (file, args, output) => spawnContained(file, args, output ?? {}, new ProcessRecords(join(tmpdir(), 'rabbitdock-media-processes')))
const node = (code: string): [string, string[]] => [process.execPath, ['-e', code]]

// A process that runs until it is stopped.
function hanging(): { spawn: Spawn; stop: ReturnType<typeof vi.fn> } {
    const stop = vi.fn()
    const spawn: Spawn = async () => {
        let end = () => {}
        const exited = new Promise<number | null>((resolve) => (end = () => resolve(null)))
        stop.mockImplementation(async () => end())
        return { pid: 1, exited, stop }
    }
    return { spawn, stop }
}

afterEach(() => vi.useRealTimers())

describe('runTool', () => {
    it('hands over what the tool writes as it comes, with the end of its errors and its exit code', async () => {
        const chunks: string[] = []
        const result = await runTool(appSpawn, ...node('process.stdout.write("out"); process.stderr.write("err"); process.exitCode = 2'), 10_000, (chunk) => chunks.push(Buffer.from(chunk).toString()))
        expect(chunks.join('')).toBe('out')
        expect(result).toEqual({ code: 2, stderr: 'err', timedOut: false })
    })

    it('keeps only the end of a long standard error', async () => {
        const { stderr } = await runTool(appSpawn, ...node('process.stderr.write("a".repeat(70000) + "the end")'), 10_000, () => {})
        expect(stderr).toHaveLength(2 ** 16)
        expect(stderr.endsWith('the end')).toBe(true)
    })

    it('ends a tool that runs out of time', async () => {
        vi.useFakeTimers()
        const { spawn, stop } = hanging()
        const result = runTool(spawn, 'yt-dlp', [], 60_000, () => {})
        await vi.advanceTimersByTimeAsync(59_999)
        expect(stop).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect(await result).toEqual({ code: null, stderr: '', timedOut: true })
    })

    it('leaves no timer behind once the tool exited', async () => {
        vi.useFakeTimers()
        let finish = () => {}
        const spawn: Spawn = async () => ({ pid: 1, exited: new Promise<number | null>((resolve) => (finish = () => resolve(0))), stop: async () => {} })
        const result = runTool(spawn, 'yt-dlp', [], 60_000, () => {})
        await vi.advanceTimersByTimeAsync(0)
        expect(vi.getTimerCount()).toBe(1)
        finish()
        expect(await result).toEqual({ code: 0, stderr: '', timedOut: false })
        expect(vi.getTimerCount()).toBe(0)
    })

    it('rejects with what onData threw, having ended the tool', async () => {
        const failure = new Error('Too large')
        await expect(runTool(appSpawn, ...node('setInterval(() => process.stdout.write("x"), 10)'), 10_000, () => {
            throw failure
        })).rejects.toBe(failure)
    })

    it('rejects when the tool cannot start', async () => {
        await expect(runTool(appSpawn, join(tmpdir(), 'no-such-tool'), [], 10_000, () => {})).rejects.toThrow('was not found')
    })
})

describe('capture', () => {
    it('gives what the tool wrote, decoded whole', async () => {
        expect(await capture(appSpawn, ...node('process.stdout.write(Buffer.from("çã🐇")); process.stderr.write("warn")'), { timeoutMs: 10_000, maxBuffer: 100 })).toEqual({ code: 0, stdout: 'çã🐇', stderr: 'warn', ended: undefined })
    })

    it('ends a tool that writes more than it may, or runs out of time, and says which', async () => {
        expect(await capture(appSpawn, ...node('process.stdout.write("x".repeat(101)); setInterval(() => {}, 1000)'), { timeoutMs: 10_000, maxBuffer: 100 })).toEqual({ code: null, stdout: '', stderr: '', ended: 'output' })
        expect(await capture(appSpawn, ...node('process.stdout.write("x".repeat(100))'), { timeoutMs: 10_000, maxBuffer: 100 })).toMatchObject({ code: 0, ended: undefined })
        vi.useFakeTimers()
        const result = capture(hanging().spawn, 'yt-dlp', [], { timeoutMs: 1000, maxBuffer: 100 })
        await vi.advanceTimersByTimeAsync(1000)
        expect(await result).toEqual({ code: null, stdout: '', stderr: '', ended: 'time' })
    })

    it('rejects with any other failure', async () => {
        await expect(capture(appSpawn, join(tmpdir(), 'no-such-tool'), [], { timeoutMs: 10_000, maxBuffer: 100 })).rejects.toThrow('was not found')
    })
})
