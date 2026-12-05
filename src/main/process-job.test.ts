import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { containBackend } from './backend-containment'
import { Job } from './process-job'
import { kernel32 } from './windows-api'

// A tree like a backend's, a Node process that, once it reads a line, starts cmd.exe, which starts
// a Node process of its own like yt-dlp starts FFmpeg, and writes the pids of both. cmd.exe puts its
// child in no job, so the child leaves the job Node gave cmd.exe.
let scripts: string
const started: number[] = []

beforeAll(() => {
    scripts = mkdtempSync(join(tmpdir(), 'rabbitdock-job-'))
    writeFileSync(join(scripts, 'leaf.ts'), 'console.log(process.pid)\nsetInterval(() => {}, 1000)\n')
    writeFileSync(
        join(scripts, 'tree.ts'),
        `import { spawn } from 'node:child_process'
process.stdin.once('data', () => {
    const cmd = spawn('cmd.exe', ['/d', '/c', process.execPath, ${JSON.stringify(join(scripts, 'leaf.ts'))}], { stdio: ['ignore', 'pipe', 'ignore'] })
    cmd.stdout.once('data', (leaf) => console.log(JSON.stringify({ cmd: cmd.pid, leaf: Number(String(leaf)) })))
})
setInterval(() => {}, 1000)
`,
    )
})

afterEach(() => {
    vi.restoreAllMocks()
    for (const pid of started.splice(0)) if (alive(pid)) process.kill(pid)
})

afterAll(() => rmSync(scripts, { recursive: true, force: true }))

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

// Starts the tree's first process, which starts the rest when grow is called.
function tree() {
    const parent = spawn(process.execPath, [join(scripts, 'tree.ts')], { stdio: ['pipe', 'pipe', 'ignore'] })
    started.push(parent.pid!)
    return {
        pid: parent.pid!,
        async grow(): Promise<number[]> {
            const line = new Promise<string>((resolve) => parent.stdout.once('data', (data: Buffer) => resolve(String(data))))
            parent.stdin.write('go\n')
            const { cmd, leaf } = JSON.parse(await line) as { cmd: number; leaf: number }
            started.push(cmd, leaf)
            return [parent.pid!, cmd, leaf]
        },
    }
}

describe.runIf(process.platform === 'win32')('Job', () => {
    it('ends a process and the processes it starts, also those that leave the job Node gives them', async () => {
        const job = Job.create()
        const root = tree()
        job.assignPid(root.pid)
        const pids = await root.grow()
        expect(job.activeProcesses()).toBe(3)
        await job.end(5000)
        expect(pids.map(alive)).toEqual([false, false, false])
        expect(() => job.assignPid(root.pid)).toThrow('The job was closed')
    })

    it('ends its processes once it closes, like when the main process that holds it ends', async () => {
        const job = Job.create()
        const root = tree()
        job.assignPid(root.pid)
        const pids = await root.grow()
        job.close()
        await vi.waitFor(() => expect(pids.map(alive)).toEqual([false, false, false]))
    })

    it('leaves out what a process started before it went in the job', async () => {
        const job = Job.create()
        const root = tree()
        const [parent, cmd, leaf] = await root.grow()
        job.assignPid(root.pid)
        expect(job.activeProcesses()).toBe(1)
        await job.end(5000)
        // cmd.exe ends with the job Node gave it, but its child left that job.
        await vi.waitFor(() => expect([alive(parent!), alive(cmd!)]).toEqual([false, false]))
        expect(alive(leaf!)).toBe(true)
    })

    it('joins an end in progress, and ends again after one ran out of time', async () => {
        const job = Job.create()
        const root = tree()
        job.assignPid(root.pid)
        const count = vi.spyOn(job, 'activeProcesses').mockReturnValue(1)
        const first = job.end(50)
        expect(job.end(50)).toBe(first)
        await expect(first).rejects.toThrow('1 processes were still running after 50 ms')
        count.mockRestore()
        await job.end(5000)
        expect(alive(root.pid)).toBe(false)
        await expect(job.end(5000)).resolves.toBeUndefined()
    })

    it('waits for the processes to go, up to the time given', async () => {
        vi.useFakeTimers()
        try {
            const job = Job.create()
            const count = vi.spyOn(job, 'activeProcesses').mockReturnValueOnce(2).mockReturnValueOnce(1).mockReturnValue(0)
            const ended = job.end(100)
            await vi.advanceTimersByTimeAsync(40)
            await expect(ended).resolves.toBeUndefined()
            expect(count).toHaveBeenCalledTimes(3)

            const stuck = Job.create()
            vi.spyOn(stuck, 'activeProcesses').mockReturnValue(1)
            const refused = stuck.end(100).then(() => undefined, (error: unknown) => error as Error)
            await vi.advanceTimersByTimeAsync(99)
            const state = await Promise.race([refused, Promise.resolve('waiting')])
            expect(state).toBe('waiting')
            await vi.advanceTimersByTimeAsync(1)
            expect((await refused)?.message).toBe('1 processes were still running after 100 ms')
            stuck.close()
        } finally {
            vi.useRealTimers()
        }
    })

    it('closes its handle once', () => {
        const close = vi.spyOn(kernel32(), 'CloseHandle')
        const job = Job.create()
        job.close()
        job.close()
        expect(close).toHaveBeenCalledOnce()
    })

    it('says which Windows function failed, with its error', async () => {
        const api = kernel32()
        expect(() => Job.create().assignPid(0)).toThrow(/^OpenProcess failed with Windows error \d+$/)

        vi.spyOn(api, 'CreateJobObjectW').mockReturnValueOnce(null)
        expect(() => Job.create()).toThrow(/^CreateJobObjectW failed with Windows error \d+$/)

        const close = vi.spyOn(api, 'CloseHandle')
        vi.spyOn(api, 'SetInformationJobObject').mockReturnValueOnce(0)
        expect(() => Job.create()).toThrow(/^SetInformationJobObject failed with Windows error \d+$/)
        expect(close).toHaveBeenCalledOnce()

        const job = Job.create()
        const root = tree()
        close.mockClear()
        vi.spyOn(api, 'AssignProcessToJobObject').mockReturnValueOnce(0)
        expect(() => job.assignPid(root.pid)).toThrow(/^AssignProcessToJobObject failed with Windows error \d+$/)
        // The handle to the process, and not the job's.
        expect(close).toHaveBeenCalledOnce()
        expect(job.activeProcesses()).toBe(0)

        vi.spyOn(api, 'QueryInformationJobObject').mockReturnValueOnce(0)
        expect(() => job.activeProcesses()).toThrow(/^QueryInformationJobObject failed with Windows error \d+$/)
        vi.spyOn(api, 'TerminateJobObject').mockReturnValueOnce(0)
        await expect(job.end(1000)).rejects.toThrow(/^TerminateJobObject failed with Windows error \d+$/)
        job.close()
    })
})

describe('containBackend', () => {
    it.runIf(process.platform === 'win32')("keeps a backend's processes in a job, ended with it", async () => {
        const root = tree()
        const containment = containBackend(root.pid)
        const pids = await root.grow()
        await containment.end(5000)
        expect(pids.map(alive)).toEqual([false, false, false])
    })

    it.runIf(process.platform === 'win32')('closes the job of a process it could not take in', () => {
        const close = vi.spyOn(Job.prototype, 'close')
        expect(() => containBackend(0)).toThrow(/^OpenProcess failed/)
        expect(close).toHaveBeenCalledOnce()
    })

    it('keeps nothing apart from the process itself on Linux, which has no jobs', async () => {
        const create = vi.spyOn(Job, 'create')
        await expect(containBackend(1234, 'linux').end(5000)).resolves.toBeUndefined()
        expect(create).not.toHaveBeenCalled()
    })
})
