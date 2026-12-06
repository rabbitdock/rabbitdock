import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { Socket } from 'node:net'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import koffi from 'koffi'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { Job } from './process-job'
import { commandLine, quoteArgument, spawnWindows } from './spawn-windows'
import { kernel32 } from './windows-api'

let scripts: string
const pids: number[] = []

// Small Node programs that the tests start.
const SCRIPTS = {
    'args.ts': 'process.stdout.write(JSON.stringify(process.argv.slice(2)))\n',
    'write.ts': "process.stdout.write('out')\nprocess.stderr.write('err')\nprocess.exitCode = 3\n",
    'loud.ts': "process.stdout.write('x'.repeat(2 ** 20))\nprocess.stderr.write('y'.repeat(2 ** 20))\n",
    'marker.ts': "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.argv[2]!, 'ran')\n",
    'forever.ts': "process.stdout.write('started')\nsetInterval(() => {}, 1000)\n",
    'leaf.ts': "import { writeFileSync } from 'node:fs'\nwriteFileSync(process.argv[2]!, String(process.pid))\nsetInterval(() => {}, 1000)\n",
    // Writes the path of the file that the handle with the value given is to, if it is one.
    'handle.ts': `import { createRequire } from 'node:module'
const koffi = createRequire(process.argv[2]!)('koffi')
const getPath = koffi.load('kernel32.dll').func('uint32_t __stdcall GetFinalPathNameByHandleW(uintptr_t file, void *path, uint32_t size, uint32_t flags)')
const path = Buffer.alloc(4096)
const length = getPath(BigInt(process.argv[3]!), path, 2048, 0)
process.stdout.write(length > 0 && length < 2048 ? path.toString('utf16le', 0, length * 2) : '')
`,
    // Starts cmd.exe, which starts leaf.ts, a grandchild that leaves the job Node gives cmd.exe, and
    // writes the grandchild's pid once it runs. With wait, it keeps running afterwards.
    'tree.ts': `import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
const file = join(import.meta.dirname, 'leaf-' + process.pid)
const cmd = spawn('cmd.exe', ['/d', '/c', process.execPath, join(import.meta.dirname, 'leaf.ts'), file], { stdio: 'ignore' })
if (process.argv[2] === 'wait') setInterval(() => {}, 1000)
else cmd.unref()
const timer = setInterval(() => {
    if (!existsSync(file) || readFileSync(file, 'utf8') === '') return
    clearInterval(timer)
    process.stdout.write(readFileSync(file, 'utf8'))
}, 20)
`,
}

beforeAll(() => {
    scripts = mkdtempSync(join(tmpdir(), 'rabbitdock-spawn-'))
    for (const [name, source] of Object.entries(SCRIPTS)) writeFileSync(join(scripts, name), source)
})

afterEach(() => {
    vi.restoreAllMocks()
    for (const pid of pids.splice(0)) if (alive(pid)) process.kill(pid)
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

// Starts a script with Node, and collects what it writes.
async function run(script: string, args: string[] = [], timeoutMs = 5000) {
    const written = { stdout: '', stderr: '' }
    const child = await spawnWindows(process.execPath, [join(scripts, script), ...args], { stdout: (chunk) => (written.stdout += String(chunk)), stderr: (chunk) => (written.stderr += String(chunk)) }, timeoutMs)
    pids.push(child.pid)
    return { child, written }
}

// The handles of the next process that CreateProcessW makes, once it made it.
function nextProcess(): { hProcess?: object; hThread?: object } {
    const api = kernel32()
    const create = api.CreateProcessW
    const info: { hProcess?: object; hThread?: object } = {}
    vi.spyOn(api, 'CreateProcessW').mockImplementationOnce((...args: unknown[]) => {
        const created = create(...args) as number
        Object.assign(info, args[9])
        return created
    })
    return info
}

// The pid that tree.ts writes, once its grandchild runs.
async function leafOf(written: { stdout: string }): Promise<number> {
    await vi.waitFor(() => expect(written.stdout).toMatch(/^\d+$/), { timeout: 5000 })
    const leaf = Number(written.stdout)
    pids.push(leaf)
    return leaf
}

describe('quoteArgument', () => {
    it('quotes an argument as the C runtime reads it back', () => {
        expect(['plain', '', 'two words', 'tab\there', 'say "hi"', 'C:\\path\\', 'end slash\\', 'slash\\"quote', 'a\\\\"b', 'no\\quote'].map(quoteArgument)).toEqual([
            'plain',
            '""',
            '"two words"',
            '"tab\there"',
            '"say \\"hi\\""',
            'C:\\path\\',
            '"end slash\\\\"',
            '"slash\\\\\\"quote"',
            '"a\\\\\\\\\\"b"',
            'no\\quote',
        ])
        expect(commandLine('C:\\tools\\yt-dlp.exe', ['-J', 'a b']).toString('utf16le')).toBe('"C:\\tools\\yt-dlp.exe" -J "a b"\0')
    })
})

describe.runIf(process.platform === 'win32')('spawnWindows', () => {
    it('passes each argument as it is, through no shell', async () => {
        const args = ['plain', 'two words', '', 'say "hi"', 'C:\\path\\', 'end slash \\', '\\\\server\\share', '&|<>^%PATH%!', 'ção 🐇', '"', '\\"']
        const { child, written } = await run('args.ts', args)
        expect(await child.exited).toBe(0)
        expect(JSON.parse(written.stdout)).toEqual(args)
    })

    it('hands over what the process writes, and its exit code', async () => {
        const { child, written } = await run('write.ts')
        expect(await child.exited).toBe(3)
        expect(written).toEqual({ stdout: 'out', stderr: 'err' })
    })

    it('opens a pipe for each output, and closes the process and stops checking on it once it exited', async () => {
        const api = kernel32()
        const pipes = vi.spyOn(api, 'CreateNamedPipeW')
        const info = nextProcess()
        const close = vi.spyOn(api, 'CloseHandle')
        const wait = vi.spyOn(api, 'WaitForSingleObject')
        const alloc = vi.spyOn(koffi, 'alloc')
        const free = vi.spyOn(koffi, 'free')
        const { child } = await run('write.ts')
        await child.exited
        // The memory of the list of handles is freed once the process is made.
        expect(free.mock.calls.map(([pointer]) => pointer).sort()).toEqual(alloc.mock.results.map(({ value }) => value).sort())
        expect(alloc).toHaveBeenCalledTimes(2)
        expect(pipes).toHaveBeenCalledTimes(2)
        expect(close).toHaveBeenCalledWith(info.hProcess)
        const checks = wait.mock.calls.length
        await new Promise((resolve) => setTimeout(resolve, 200))
        expect(wait).toHaveBeenCalledTimes(checks)
    })

    it('gives the process its three standard handles and none of the others that may be inherited', async () => {
        const api = kernel32()
        writeFileSync(join(scripts, 'held.txt'), '')
        // GENERIC_READ, shared for reading, writing and deleting, and OPEN_EXISTING.
        const held = api.CreateFileW(join(scripts, 'held.txt'), 0x80000000, 7, null, 3, 0, null) as object
        expect(api.SetHandleInformation(held, 1, 1)).not.toBe(0)
        try {
            const pathIn = async () => {
                const { child, written } = await run('handle.ts', [join(process.cwd(), 'package.json'), String(koffi.address(held))])
                await child.exited
                return written.stdout
            }
            // Without the list, the child gets the handle, which shows that it can tell.
            const create = api.CreateProcessW
            vi.spyOn(api, 'CreateProcessW').mockImplementationOnce((...args: unknown[]) => create(...args.slice(0, 5), (args[5] as number) & ~0x80000, ...args.slice(6)))
            expect(await pathIn()).toMatch(/held\.txt$/)
            expect(await pathIn()).not.toMatch(/held\.txt$/)
        } finally {
            api.CloseHandle(held)
        }
    })

    it('reads and drops what nobody takes, so the process never waits on a full pipe', async () => {
        const child = await spawnWindows(process.execPath, [join(scripts, 'loud.ts')], {}, 5000)
        expect(await child.exited).toBe(0)
    })

    it('runs nothing when the process cannot go in its job, and closes what it opened', async () => {
        const marker = join(scripts, 'marker-job')
        const failure = new Error('AssignProcessToJobObject failed with Windows error 5')
        vi.spyOn(Job.prototype, 'assign').mockImplementation(() => {
            throw failure
        })
        const info = nextProcess()
        const terminate = vi.spyOn(kernel32(), 'TerminateProcess')
        const close = vi.spyOn(kernel32(), 'CloseHandle')
        const destroy = vi.spyOn(Socket.prototype, 'destroy')
        const closeJob = vi.spyOn(Job.prototype, 'close')
        const refused = await spawnWindows(process.execPath, [join(scripts, 'marker.ts'), marker], {}, 5000).then(() => undefined, (error: unknown) => error as Error)
        expect(refused).toMatchObject({ message: `${basename(process.execPath)} did not start, since the app could not keep it with the backend: AssignProcessToJobObject failed with Windows error 5`, cause: failure })
        expect(terminate).toHaveBeenCalledOnce()
        expect(close).toHaveBeenCalledWith(info.hThread)
        expect(close).toHaveBeenCalledWith(info.hProcess)
        expect(destroy).toHaveBeenCalledTimes(2)
        expect(closeJob).toHaveBeenCalledOnce()
        await new Promise((resolve) => setTimeout(resolve, 1000))
        expect(existsSync(marker)).toBe(false)
    })

    it('runs nothing when its first thread does not resume, and closes what it opened', async () => {
        const marker = join(scripts, 'marker-resume')
        vi.spyOn(kernel32(), 'ResumeThread').mockReturnValueOnce(0xffffffff)
        const info = nextProcess()
        const close = vi.spyOn(kernel32(), 'CloseHandle')
        const destroy = vi.spyOn(Socket.prototype, 'destroy')
        const closeJob = vi.spyOn(Job.prototype, 'close')
        await expect(spawnWindows(process.execPath, [join(scripts, 'marker.ts'), marker], {}, 5000)).rejects.toThrow(/^ResumeThread failed with Windows error \d+$/)
        expect(close).toHaveBeenCalledWith(info.hThread)
        expect(close).toHaveBeenCalledWith(info.hProcess)
        expect(destroy).toHaveBeenCalledTimes(2)
        expect(closeJob).toHaveBeenCalledOnce()
        await new Promise((resolve) => setTimeout(resolve, 1000))
        expect(existsSync(marker)).toBe(false)
    })

    it('ends what the process left running once it exits', async () => {
        const { child, written } = await run('tree.ts')
        const leaf = await leafOf(written)
        expect(await child.exited).toBe(0)
        expect(alive(leaf)).toBe(false)
    })

    it('stops one process and what it started, and leaves another running', async () => {
        const first = await run('tree.ts', ['wait'])
        const second = await run('tree.ts', ['wait'])
        const [firstLeaf, secondLeaf] = [await leafOf(first.written), await leafOf(second.written)]
        await first.child.stop()
        expect([alive(first.child.pid), alive(firstLeaf)]).toEqual([false, false])
        expect(await first.child.exited).toBeNull()
        expect([alive(second.child.pid), alive(secondLeaf)]).toEqual([true, true])
        await second.child.stop()
        expect([alive(second.child.pid), alive(secondLeaf)]).toEqual([false, false])
    })

    it('ends the process when an output function throws, and rejects with what it threw', async () => {
        const failure = new Error('No room for more')
        const child = await spawnWindows(process.execPath, [join(scripts, 'forever.ts')], {
            stdout: () => {
                throw failure
            },
        }, 5000)
        pids.push(child.pid)
        await expect(child.exited).rejects.toBe(failure)
        expect(alive(child.pid)).toBe(false)
    })

    it('ends no backend when nobody waits for a process that fails', async () => {
        const unhandled = vi.fn()
        process.on('unhandledRejection', unhandled)
        try {
            const child = await spawnWindows(process.execPath, [join(scripts, 'forever.ts')], {
                stdout: () => {
                    throw new Error('No room for more')
                },
            }, 5000)
            await vi.waitFor(() => expect(alive(child.pid)).toBe(false))
            await new Promise((resolve) => setTimeout(resolve, 100))
            expect(unhandled).not.toHaveBeenCalled()
        } finally {
            process.off('unhandledRejection', unhandled)
        }
    })

    it('rejects when the processes are not confirmed gone in time', async () => {
        const { child } = await run('forever.ts')
        vi.spyOn(Job.prototype, 'end').mockRejectedValue(new Error('1 processes were still running after 5000 ms'))
        await expect(child.stop()).rejects.toThrow('1 processes were still running after 5000 ms')
        vi.mocked(Job.prototype.end).mockRestore()
        await child.stop()
        expect(alive(child.pid)).toBe(false)
    })

    it('says which Windows function failed, and leaves nothing open', async () => {
        const api = kernel32()
        const close = vi.spyOn(Job.prototype, 'close')
        const destroy = vi.spyOn(Socket.prototype, 'destroy')
        await expect(spawnWindows(join(scripts, 'args.ts'), [], {}, 5000)).rejects.toThrow('CreateProcessW failed with Windows error 193')
        expect(close).toHaveBeenCalledOnce()
        expect(destroy).toHaveBeenCalledTimes(2)

        const createPipe = api.CreateNamedPipeW
        vi.spyOn(api, 'CreateNamedPipeW').mockImplementationOnce((...args: unknown[]) => createPipe('not a pipe name', ...args.slice(1)))
        await expect(spawnWindows(process.execPath, [], {}, 5000)).rejects.toThrow(/^CreateNamedPipeW failed with Windows error \d+$/)

        // A pipe of another name, which the socket cannot reach.
        let other: unknown
        vi.spyOn(api, 'CreateNamedPipeW').mockImplementationOnce((name: unknown, ...args: unknown[]) => (other = createPipe(`${String(name)}-other`, ...args)))
        const closeHandle = vi.spyOn(api, 'CloseHandle')
        await expect(spawnWindows(process.execPath, [], {}, 5000)).rejects.toThrow(/ENOENT/)
        expect(closeHandle).toHaveBeenCalledWith(other)

        const createFile = api.CreateFileW
        vi.spyOn(api, 'CreateFileW').mockImplementationOnce((...args: unknown[]) => createFile(join(scripts, 'missing', 'NUL'), ...args.slice(1)))
        await expect(spawnWindows(process.execPath, [], {}, 5000)).rejects.toThrow(/^CreateFileW failed with Windows error \d+$/)

        vi.spyOn(api, 'SetHandleInformation').mockReturnValueOnce(0)
        await expect(spawnWindows(process.execPath, [], {}, 5000)).rejects.toThrow(/^SetHandleInformation failed with Windows error \d+$/)

        // The first call only asks for the size, so the second is the one that fails.
        const initialize = api.InitializeProcThreadAttributeList
        const remove = vi.spyOn(api, 'DeleteProcThreadAttributeList')
        vi.spyOn(api, 'InitializeProcThreadAttributeList').mockImplementationOnce((...args: unknown[]) => initialize(...args)).mockReturnValueOnce(0)
        await expect(spawnWindows(process.execPath, [], {}, 5000)).rejects.toThrow(/^InitializeProcThreadAttributeList failed with Windows error \d+$/)
        expect(remove).not.toHaveBeenCalled()
        vi.spyOn(api, 'UpdateProcThreadAttribute').mockReturnValueOnce(0)
        const free = vi.spyOn(koffi, 'free')
        await expect(spawnWindows(process.execPath, [], {}, 5000)).rejects.toThrow(/^UpdateProcThreadAttribute failed with Windows error \d+$/)
        expect(remove).toHaveBeenCalledOnce()
        expect(free).toHaveBeenCalledTimes(2)
    })
})
