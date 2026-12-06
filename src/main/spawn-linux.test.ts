import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtempSync, readdirSync, readFileSync, readlinkSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { groupOf, processesWith, ProcessRecords } from './process-records'
import { spawnLinux, WATCHER } from './spawn-linux'

let scripts: string
let records: ProcessRecords
const groups: number[] = []

// Small Node programs that the tests start.
const SCRIPTS = {
    'args.ts': 'process.stdout.write(JSON.stringify(process.argv.slice(2)))\n',
    'write.ts': "process.stdout.write('out')\nprocess.stderr.write('err')\nprocess.exitCode = 3\n",
    'loud.ts': "process.stdout.write('x'.repeat(2 ** 20))\nprocess.stderr.write('y'.repeat(2 ** 20))\n",
    'forever.ts': "process.stdout.write('started')\nsetInterval(() => {}, 1000)\n",
    // Starts sleep, which the program does not wait for, and writes its pid. With wait, it keeps
    // running afterwards, and with a path, it exits once there is a file there.
    'tree.ts': `import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
const sleep = spawn('sleep', ['600'], { stdio: 'ignore' })
process.stdout.write(String(sleep.pid))
sleep.unref()
const timer = setInterval(() => {
    if (process.argv[2] !== 'wait' && existsSync(process.argv[2]!)) clearInterval(timer)
}, 20)
`,
}

beforeAll(() => {
    scripts = mkdtempSync(join(tmpdir(), 'rabbitdock-spawn-'))
    records = new ProcessRecords(join(scripts, 'notes'))
    for (const [name, source] of Object.entries(SCRIPTS)) writeFileSync(join(scripts, name), source)
})

afterEach(() => {
    vi.restoreAllMocks()
    for (const group of groups.splice(0)) if (groupExists(group)) process.kill(-group, 'SIGKILL')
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

function groupExists(group: number): boolean {
    try {
        process.kill(-group, 0)
        return true
    } catch {
        return false
    }
}

// The pids of the processes in the group.
function membersOf(group: number): number[] {
    return readdirSync('/proc')
        .filter((entry) => /^\d+$/.test(entry))
        .filter((entry) => {
            try {
                return groupOf(readFileSync(join('/proc', entry, 'stat'), 'latin1')) === group
            } catch {
                return false
            }
        })
        .map(Number)
}

// The descriptors of a process, by number, with what each points to, like socket:[1234].
function descriptorsOf(pid: number | 'self'): Map<string, string> {
    const descriptors = new Map<string, string>()
    for (const fd of readdirSync(join('/proc', String(pid), 'fd'))) {
        try {
            descriptors.set(fd, readlinkSync(join('/proc', String(pid), 'fd', fd)))
        } catch {
            // The descriptor that listing the folder opened, closed by now.
        }
    }
    return descriptors
}

function nameOf(pid: number): string {
    return readFileSync(join('/proc', String(pid), 'comm'), 'utf8').trim()
}

async function run(script: string, args: string[] = [], timeoutMs = 5000) {
    const written = { stdout: '', stderr: '' }
    const child = await spawnLinux(process.execPath, [join(scripts, script), ...args], { stdout: (chunk) => (written.stdout += String(chunk)), stderr: (chunk) => (written.stderr += String(chunk)) }, records, timeoutMs)
    groups.push(child.pid)
    return { child, written }
}

async function leafOf(written: { stdout: string }): Promise<number> {
    await vi.waitFor(() => expect(written.stdout).toMatch(/^\d+$/), { timeout: 5000 })
    return Number(written.stdout)
}

describe.runIf(process.platform === 'linux')('spawnLinux', () => {
    it('passes each argument as it is, through no shell', async () => {
        const args = ['plain', 'two words', '', '$HOME', '`id`', '$(id)', 'a;b|c&d', '*', "'quoted'", '"', '\\', 'ção 🐇']
        const { child, written } = await run('args.ts', args)
        expect(await child.exited).toBe(0)
        expect(JSON.parse(written.stdout)).toEqual(args)
    })

    it('hands over what the process writes, and its exit code', async () => {
        const { child, written } = await run('write.ts')
        expect(await child.exited).toBe(3)
        expect(written).toEqual({ stdout: 'out', stderr: 'err' })
    })

    it('reads and drops what nobody takes, so the process never waits on a full pipe', async () => {
        const child = await spawnLinux(process.execPath, [join(scripts, 'loud.ts')], {}, records, 5000)
        expect(await child.exited).toBe(0)
    })

    it('ends what the process left running once it exits, the watcher included, and forgets the group', async () => {
        const signal = join(scripts, 'exit-now')
        const { child, written } = await run('tree.ts', [signal])
        const leaf = await leafOf(written)
        expect(readdirSync(join(scripts, 'notes'))).toHaveLength(1)
        expect(membersOf(child.pid).length).toBeGreaterThanOrEqual(3)
        writeFileSync(signal, '')
        expect(await child.exited).toBe(0)
        expect(alive(leaf)).toBe(false)
        expect(groupExists(child.pid)).toBe(false)
        expect(readdirSync(join(scripts, 'notes'))).toEqual([])
    })

    it('stops one process and what it started, and leaves another running', async () => {
        const first = await run('tree.ts', ['wait'])
        const second = await run('tree.ts', ['wait'])
        const [firstLeaf, secondLeaf] = [await leafOf(first.written), await leafOf(second.written)]
        await first.child.stop()
        expect([groupExists(first.child.pid), alive(firstLeaf)]).toEqual([false, false])
        expect(await first.child.exited).toBeNull()
        expect([groupExists(second.child.pid), alive(secondLeaf)]).toEqual([true, true])
        await second.child.stop()
        expect([groupExists(second.child.pid), alive(secondLeaf)]).toEqual([false, false])
    })

    it('gives a process of a group none of the descriptors of the backend, only those it is given', async () => {
        const first = await run('tree.ts', ['wait'])
        const second = await run('tree.ts', ['wait'])
        await leafOf(first.written)
        await leafOf(second.written)
        // Node makes each end of a child's pipe a socket of its own, so a process that shares one
        // with the backend got the backend's end.
        const own = new Set([...descriptorsOf('self').values()].filter((target) => /^(socket|pipe):/.test(target)))
        const members = [...membersOf(first.child.pid), ...membersOf(second.child.pid)]
        expect(members.length).toBeGreaterThanOrEqual(6)
        for (const member of members) expect([...descriptorsOf(member).values()].filter((target) => own.has(target))).toEqual([])
        // Each watcher holds the other end of the pipe it watches.
        const watchers = members.filter((member) => nameOf(member) === 'sh')
        expect(watchers.map((watcher) => descriptorsOf(watcher).get('3'))).toEqual([expect.stringMatching(/^socket:/), expect.stringMatching(/^socket:/)])
        // sleep opens nothing, so it holds what it was given and nothing it got from the backend.
        const sleeps = members.filter((member) => nameOf(member) === 'sleep')
        expect(sleeps.map((sleep) => [...descriptorsOf(sleep).keys()].sort())).toEqual([
            ['0', '1', '2'],
            ['0', '1', '2'],
        ])
        await first.child.stop()
        await second.child.stop()
    })

    it('ends the process when an output function throws, and rejects with what it threw', async () => {
        const failure = new Error('No room for more')
        const child = await spawnLinux(process.execPath, [join(scripts, 'forever.ts')], {
            stdout: () => {
                throw failure
            },
        }, records, 5000)
        groups.push(child.pid)
        await expect(child.exited).rejects.toBe(failure)
        expect(groupExists(child.pid)).toBe(false)
    })

    it('joins an end in progress, and signals the group no more once it is gone', async () => {
        const { child } = await run('forever.ts')
        const signals = vi.spyOn(process, 'kill')
        const toGroup = () => signals.mock.calls.filter(([target, signal]) => target === -child.pid && signal === 'SIGKILL')
        await Promise.all([child.stop(), child.stop()])
        expect(toGroup()).toHaveLength(1)
        expect(await child.exited).toBeNull()
        const calls = signals.mock.calls.length
        // Neither a signal nor a check of whether the group is there.
        await child.stop()
        expect(signals).toHaveBeenCalledTimes(calls)
    })

    it('ends the group and rejects when its note cannot say the group', async () => {
        const add = vi.spyOn(records, 'add')
        vi.spyOn(records, 'setGroup').mockImplementationOnce(() => {
            throw new Error('No room on the disk')
        })
        await expect(spawnLinux(process.execPath, [join(scripts, 'forever.ts')], {}, records, 5000)).rejects.toThrow('No room on the disk')
        const token = add.mock.results[0]!.value as string
        expect(processesWith(new Set([token]))).toEqual([])
        expect(readdirSync(join(scripts, 'notes'))).not.toContain(`${token}.json`)
    })

    it('rejects when the group is not confirmed gone in time, keeps its note, and ends it at a later try', async () => {
        const { child } = await run('forever.ts', [], 100)
        vi.spyOn(process, 'kill').mockReturnValue(true)
        await expect(child.stop()).rejects.toThrow(`The processes of ${process.execPath} were still running after 100 ms`)
        expect(readdirSync(join(scripts, 'notes'))).toHaveLength(1)
        vi.mocked(process.kill).mockRestore()
        await child.stop()
        expect(readdirSync(join(scripts, 'notes'))).toEqual([])
    })
})

describe.runIf(process.platform === 'linux')('the watcher', () => {
    it('ends the whole group once the backend end of its pipe closes, as when the backend ends', async () => {
        const child = spawn('/bin/sh', ['-c', WATCHER, 'rabbitdock', 'sh', '-c', 'sleep 600 & wait'], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe'] })
        await once(child, 'spawn')
        groups.push(child.pid!)
        await vi.waitFor(() => expect(membersOf(child.pid!).length).toBeGreaterThanOrEqual(3))
        child.stdio[3]!.destroy()
        await vi.waitFor(() => expect(groupExists(child.pid!)).toBe(false))
    })

    it('becomes the executable, which does not get the pipe', async () => {
        const marker = join(scripts, 'fds')
        const child = spawn('/bin/sh', ['-c', WATCHER, 'rabbitdock', 'sh', '-c', `ls /proc/$$/fd > ${marker}; echo $$ >> ${marker}`], { detached: true, stdio: ['ignore', 'ignore', 'ignore', 'pipe'] })
        await once(child, 'exit')
        const lines = readFileSync(marker, 'utf8').trim().split('\n')
        expect(lines.at(-1)).toBe(String(child.pid))
        expect(lines).not.toContain('3')
        child.stdio[3]!.destroy()
    })
})
