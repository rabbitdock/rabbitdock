// Runs the tools through the app's spawn, so that each one, and what it starts, like the FFmpeg that
// yt-dlp starts, ends when Media ends it and with Media's backend, see spawn in the module contract.
import type { BackendContext } from '@rabbitdock/contract'

export type Spawn = BackendContext['spawn']

// How much of what a tool writes to its standard error is kept, the end of it, where tools say why
// they failed.
const MAX_STDERR = 2 ** 16

// Runs file with args, handing what it writes to onData as it comes, for at most timeoutMs, after
// which it ends it. A throw of onData ends it too, and the run rejects with what onData threw. Resolves
// with the exit code, null when it was ended, the end of what it wrote to its standard error, and
// whether it ran out of time.
export async function runTool(spawn: Spawn, file: string, args: string[], timeoutMs: number, onData: (chunk: Uint8Array) => void): Promise<{ code: number | null; stderr: string; timedOut: boolean }> {
    let stderr = ''
    const child = await spawn(file, args, { stdout: onData, stderr: (chunk) => (stderr = (stderr + Buffer.from(chunk).toString()).slice(-MAX_STDERR)) })
    let timedOut = false
    const timer = setTimeout(() => {
        timedOut = true
        // exited rejects as well when the processes do not end.
        child.stop().catch(() => {})
    }, timeoutMs)
    try {
        const code = await child.exited
        return { code, stderr, timedOut }
    } finally {
        clearTimeout(timer)
    }
}

// What a tool wrote, its exit code and why it was ended, if it was, for running out of time or for
// writing more than maxBuffer bytes.
export interface Captured {
    code: number | null
    stdout: string
    stderr: string
    ended: 'time' | 'output' | undefined
}

export async function capture(spawn: Spawn, file: string, args: string[], { timeoutMs, maxBuffer }: { timeoutMs: number; maxBuffer: number }): Promise<Captured> {
    const chunks: Buffer[] = []
    let size = 0
    // Told apart from other failures by being this one, and never shown.
    const tooMuch = new Error()
    try {
        const { code, stderr, timedOut } = await runTool(spawn, file, args, timeoutMs, (chunk) => {
            size += chunk.byteLength
            if (size > maxBuffer) throw tooMuch
            chunks.push(Buffer.from(chunk))
        })
        return { code, stdout: Buffer.concat(chunks).toString(), stderr, ended: timedOut ? 'time' : undefined }
    } catch (error) {
        if (error !== tooMuch) throw error
        return { code: null, stdout: '', stderr: '', ended: 'output' }
    }
}
