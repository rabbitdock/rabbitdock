import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bootId, endRecorded, groupOf, kill, processesWith, ProcessRecords } from './process-records'

const folders: string[] = []

afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

// A /proc of its own, with a boot id and processes with the given environments and groups, and a
// folder of notes next to it.
function system(processes: Record<number, { environ: string; group: number }> = {}) {
    const root = mkdtempSync(join(tmpdir(), 'rabbitdock-records-'))
    folders.push(root)
    const proc = join(root, 'proc')
    mkdirSync(join(proc, 'sys', 'kernel', 'random'), { recursive: true })
    writeFileSync(join(proc, 'sys', 'kernel', 'random', 'boot_id'), 'boot-1\n')
    mkdirSync(join(proc, 'self'))
    for (const [pid, { environ, group }] of Object.entries(processes)) addProcess(proc, Number(pid), environ, group)
    return { proc, notes: join(root, 'notes') }
}

function addProcess(proc: string, pid: number, environ: string, group: number) {
    mkdirSync(join(proc, String(pid)))
    writeFileSync(join(proc, String(pid), 'environ'), environ)
    // A name with a space and a parenthesis, like a process can have.
    writeFileSync(join(proc, String(pid), 'stat'), `${pid} (a (b) c) S 1 ${group} ${group} 0 -1`)
}

// Kills nothing, but takes the killed groups out of proc, as the kernel would.
function killInto(proc: string) {
    return vi.spyOn(process, 'kill').mockImplementation((target: number) => {
        for (const entry of readdirSync(proc)) {
            if (!/^\d+$/.test(entry)) continue
            if (groupOf(readFileSync(join(proc, entry, 'stat'), 'utf8')) === -target) rmSync(join(proc, entry), { recursive: true })
        }
        return true
    })
}

describe('ProcessRecords', () => {
    it('notes a group with the boot it started in, and forgets it', () => {
        const { proc, notes } = system()
        const records = new ProcessRecords(notes, proc)
        const token = records.add()
        expect(token).toMatch(/^[0-9a-f-]{36}$/)
        expect(JSON.parse(readFileSync(join(notes, `${token}.json`), 'utf8'))).toEqual({ boot: 'boot-1' })
        expect(records.add()).not.toBe(token)
        records.remove(token)
        records.remove(token)
        expect(readdirSync(notes)).toHaveLength(1)
    })
})

describe('endRecorded', () => {
    it('ends the whole group of each process that holds a noted token, and forgets the notes', async () => {
        const { proc, notes } = system({
            101: { environ: 'HOME=/home/a\0RABBITDOCK_PROCESS=noted\0', group: 100 },
            // Its own environment cleared, but in the same group.
            102: { environ: '', group: 100 },
            201: { environ: 'RABBITDOCK_PROCESS=noted-not\0RABBITDOCK_PROCESS_X=noted\0', group: 200 },
        })
        const records = new ProcessRecords(notes, proc)
        const token = records.add()
        // A variable of another name, as long, and folders that are not processes.
        addProcess(proc, 202, `ABCDEFGHIJKLMNOPQR=${token}\0`, 200)
        for (const entry of ['self', 'abc123', '123abc']) {
            mkdirSync(join(proc, entry), { recursive: true })
            writeFileSync(join(proc, entry, 'environ'), `RABBITDOCK_PROCESS=${token}\0`)
            writeFileSync(join(proc, entry, 'stat'), '1 (x) S 1 300 300 0')
        }
        rmSync(join(proc, '101'), { recursive: true })
        addProcess(proc, 101, `RABBITDOCK_PROCESS=${token}\0`, 100)
        const killed = killInto(proc)
        await endRecorded(notes, 1000, proc)
        expect(killed.mock.calls).toEqual([[-100, 'SIGKILL']])
        expect(readdirSync(proc).filter((entry) => /^\d+$/.test(entry))).toEqual(['201', '202'])
        expect(readdirSync(notes)).toEqual([])
    })

    it('forgets the notes of another boot without ending anything', async () => {
        const { proc, notes } = system()
        const token = new ProcessRecords(notes, proc).add()
        addProcess(proc, 101, `RABBITDOCK_PROCESS=${token}\0`, 100)
        writeFileSync(join(proc, 'sys', 'kernel', 'random', 'boot_id'), 'boot-2\n')
        writeFileSync(join(notes, 'broken.json'), '{')
        writeFileSync(join(notes, 'other.txt'), '')
        const killed = killInto(proc)
        await endRecorded(notes, 1000, proc)
        expect(killed).not.toHaveBeenCalled()
        expect(readdirSync(notes)).toEqual(['other.txt'])
    })

    it('keeps trying until the time runs out, and keeps the notes', async () => {
        vi.useFakeTimers()
        const { proc, notes } = system()
        const token = new ProcessRecords(notes, proc).add()
        addProcess(proc, 101, `RABBITDOCK_PROCESS=${token}\0`, 100)
        const killed = vi.spyOn(process, 'kill').mockReturnValue(true)
        const ended = endRecorded(notes, 100, proc).then(() => undefined, (error: unknown) => error as Error)
        await vi.advanceTimersByTimeAsync(99)
        expect(await Promise.race([ended, Promise.resolve('waiting')])).toBe('waiting')
        await vi.advanceTimersByTimeAsync(1)
        expect((await ended)?.message).toBe('1 processes that the backend started were still running after 100 ms')
        expect(killed.mock.calls.length).toBeGreaterThan(1)
        expect(existsSync(join(notes, `${token}.json`))).toBe(true)
    })

    it('has nothing to end without notes', async () => {
        const { proc, notes } = system()
        await expect(endRecorded(notes, 1000, proc)).resolves.toBeUndefined()
    })
})

describe('processesWith', () => {
    it('reads past what is not a process it can read, and what has ended', () => {
        const { proc } = system({ 101: { environ: 'RABBITDOCK_PROCESS=a\0', group: 100 }, 102: { environ: '', group: 100 } })
        mkdirSync(join(proc, '103'))
        expect(processesWith(new Set(['a']), proc)).toEqual([{ pid: 101, group: 100 }])
        expect(processesWith(new Set(), proc)).toEqual([])
    })
})

describe('groupOf', () => {
    it('reads the group after a name with spaces and parentheses', () => {
        expect(groupOf('123 (a) b (c d) S 1 456 457 0')).toBe(456)
    })
})

describe('bootId', () => {
    it('reads the boot id without its line break', () => {
        expect(bootId(system().proc)).toBe('boot-1')
    })
})

describe('kill', () => {
    it('kills with SIGKILL, and takes a process that is gone as killed', () => {
        const calls = vi.spyOn(process, 'kill').mockReturnValueOnce(true)
        kill(-5)
        expect(calls).toHaveBeenCalledWith(-5, 'SIGKILL')
        calls.mockImplementationOnce(() => {
            throw Object.assign(new Error('gone'), { code: 'ESRCH' })
        })
        expect(() => kill(-5)).not.toThrow()
        calls.mockImplementationOnce(() => {
            throw Object.assign(new Error('not allowed'), { code: 'EPERM' })
        })
        expect(() => kill(-5)).toThrow('not allowed')
    })
})
