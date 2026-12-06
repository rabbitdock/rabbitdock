import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { bootId, endRecorded, groupOf, kill, processesWith, ProcessRecords } from './process-records'

// readFileSync reads as ever, unless a test makes a note vanish as it is read.
vi.mock(import('node:fs'), async (importOriginal) => {
    const actual = await importOriginal()
    return { ...actual, readFileSync: vi.fn(actual.readFileSync as (...args: unknown[]) => unknown) as unknown as typeof actual.readFileSync }
})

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

// Kills nothing, but takes the killed processes out of proc, or the groups, as the kernel would.
function killInto(proc: string) {
    return vi.spyOn(process, 'kill').mockImplementation((target: number) => {
        for (const entry of readdirSync(proc)) {
            if (!/^\d+$/.test(entry)) continue
            const killed = target < 0 ? groupOf(readFileSync(join(proc, entry, 'stat'), 'utf8')) === -target : Number(entry) === target
            if (killed) rmSync(join(proc, entry), { recursive: true })
        }
        return true
    })
}

// A note written by hand.
function note(notes: string, name: string, content: unknown) {
    mkdirSync(notes, { recursive: true })
    writeFileSync(join(notes, name), typeof content === 'string' ? content : JSON.stringify(content))
}

const pids = (proc: string) => readdirSync(proc).filter((entry) => /^\d+$/.test(entry))

describe('ProcessRecords', () => {
    it('notes a group with the boot it started in and then its group, and forgets it', () => {
        const { proc, notes } = system()
        const records = new ProcessRecords(notes, proc)
        const token = records.add()
        expect(token).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/)
        expect(JSON.parse(readFileSync(join(notes, `${token}.json`), 'utf8'))).toEqual({ boot: 'boot-1', token })
        records.setGroup(token, 4321)
        expect(JSON.parse(readFileSync(join(notes, `${token}.json`), 'utf8'))).toEqual({ boot: 'boot-1', token, group: 4321 })
        expect(records.add()).not.toBe(token)
        records.remove(token)
        records.remove(token)
        expect(readdirSync(notes)).toHaveLength(1)
    })

    it('keeps the note before whole when writing the next one stops in the middle', () => {
        const { proc, notes } = system()
        const records = new ProcessRecords(notes, proc)
        const token = records.add()
        // A folder where the next note is written, which writing it fails on.
        mkdirSync(join(notes, `${token}.json.new`))
        expect(() => records.setGroup(token, 4321)).toThrow()
        expect(JSON.parse(readFileSync(join(notes, `${token}.json`), 'utf8'))).toEqual({ boot: 'boot-1', token })
    })
})

describe('endRecorded', () => {
    it('ends the whole noted group through a process with the token that is still in it, and forgets the note', async () => {
        const { proc, notes } = system({
            101: { environ: 'HOME=/home/a\0RABBITDOCK_PROCESS=noted\0', group: 100 },
            // Its own environment cleared, but in the same group.
            102: { environ: '', group: 100 },
            201: { environ: 'RABBITDOCK_PROCESS=noted-not\0RABBITDOCK_PROCESS_X=noted\0', group: 200 },
        })
        const records = new ProcessRecords(notes, proc)
        const token = records.add()
        records.setGroup(token, 100)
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
        expect(pids(proc)).toEqual(['201', '202'])
        expect(readdirSync(notes)).toEqual([])
    })

    it('ends alone a process with the token in another group, or in a group not noted yet', async () => {
        const { proc, notes } = system()
        const records = new ProcessRecords(notes, proc)
        const [moved, early] = [records.add(), records.add()]
        records.setGroup(moved, 300)
        addProcess(proc, 301, `RABBITDOCK_PROCESS=${moved}\0`, 310)
        addProcess(proc, 311, '', 310)
        addProcess(proc, 401, `RABBITDOCK_PROCESS=${early}\0`, 400)
        addProcess(proc, 402, '', 400)
        const killed = killInto(proc)
        await endRecorded(notes, 1000, proc)
        expect(killed.mock.calls).toEqual([
            [301, 'SIGKILL'],
            [401, 'SIGKILL'],
        ])
        expect(pids(proc)).toEqual(['311', '402'])
        expect(readdirSync(notes)).toEqual([])
    })

    it("ends no group that a note says is init's or not a group at all", async () => {
        const { proc, notes } = system()
        const records = new ProcessRecords(notes, proc)
        const tokens = [records.add(), records.add(), records.add(), records.add()]
        ;[1, 0, -5].forEach((group, index) => records.setGroup(tokens[index]!, group))
        note(notes, `${tokens[3]}.json`, { boot: 'boot-1', token: tokens[3], group: '600' })
        tokens.forEach((token, index) => addProcess(proc, 501 + index, `RABBITDOCK_PROCESS=${token}\0`, [1, 0, -5, 600][index]!))
        const killed = killInto(proc)
        await endRecorded(notes, 1000, proc)
        expect(killed.mock.calls.map(([target]) => target)).toEqual([501, 502, 503, 504])
    })

    it('forgets a note of another boot, or whose token is not its name, without ending anything, and leaves other files', async () => {
        const { proc, notes } = system()
        const records = new ProcessRecords(notes, proc)
        const [earlier, renamed, broken] = [records.add(), records.add(), records.add()]
        records.setGroup(earlier, 100)
        addProcess(proc, 101, `RABBITDOCK_PROCESS=${earlier}\0`, 100)
        note(notes, `${earlier}.json`, { boot: 'boot-0', token: earlier, group: 100 })
        const other = 'abcdef00-0000-4000-8000-000000000000'
        note(notes, `${renamed}.json`, { boot: 'boot-1', token: other })
        addProcess(proc, 201, `RABBITDOCK_PROCESS=${renamed}\0`, 200)
        addProcess(proc, 202, `RABBITDOCK_PROCESS=${other}\0`, 200)
        note(notes, `${broken}.json`, '{')
        note(notes, 'broken.json', '{')
        note(notes, `${other.toUpperCase()}.json`, { boot: 'boot-1', token: other.toUpperCase() })
        note(notes, `${other}.json.tmp`, { boot: 'boot-1', token: other })
        note(notes, `old-${other}.json`, { boot: 'boot-1', token: other })
        note(notes, 'other.txt', '')
        const killed = killInto(proc)
        await endRecorded(notes, 1000, proc)
        expect(killed.mock.calls).toEqual([])
        expect(readdirSync(notes).sort()).toEqual([`${other.toUpperCase()}.json`, `${other}.json.tmp`, `old-${other}.json`, 'broken.json', 'other.txt'].sort())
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

    it('rejects when a note cannot be read, and keeps it, while one that is not JSON is forgotten', async () => {
        const { proc, notes } = system()
        const records = new ProcessRecords(notes, proc)
        const [unreadable, broken] = [records.add(), records.add()]
        // A folder in place of the note, which reading fails on like a note it may not read.
        rmSync(join(notes, `${unreadable}.json`))
        mkdirSync(join(notes, `${unreadable}.json`))
        note(notes, `${broken}.json`, '{')
        await expect(endRecorded(notes, 1000, proc)).rejects.toThrow(expect.objectContaining({ code: 'EISDIR' }))
        expect(readdirSync(notes)).toContain(`${unreadable}.json`)
        rmSync(join(notes, `${unreadable}.json`), { recursive: true })
        await endRecorded(notes, 1000, proc)
        expect(readdirSync(notes)).toEqual([])
    })

    it('passes over a note that its backend removes as this reads it', async () => {
        const { proc, notes } = system()
        const token = new ProcessRecords(notes, proc).add()
        const read = vi.mocked(readFileSync as (...args: unknown[]) => unknown)
        const actual = read.getMockImplementation()!
        read.mockImplementation((path: unknown, ...rest: unknown[]) => {
            if (String(path).endsWith(`${token}.json`)) throw Object.assign(new Error('gone'), { code: 'ENOENT' })
            return actual(path, ...rest)
        })
        try {
            await expect(endRecorded(notes, 1000, proc)).resolves.toBeUndefined()
        } finally {
            read.mockImplementation(actual)
        }
    })

    it('rejects when the folder of notes cannot be read, so that nothing goes on as if it had none', async () => {
        const { proc, notes } = system()
        writeFileSync(notes, 'not a folder')
        await expect(endRecorded(notes, 1000, proc)).rejects.toThrow(expect.objectContaining({ code: 'ENOTDIR' }))
    })

    it('removes a note that was being written when its backend stopped, and nothing else of the kind', async () => {
        const { proc, notes } = system()
        const token = new ProcessRecords(notes, proc).add()
        note(notes, `${token}.json.new`, { boot: 'boot-1', token, group: 100 })
        note(notes, `${token}.json.new.old`, '')
        note(notes, `x${token}.json.new`, '')
        await endRecorded(notes, 1000, proc)
        expect(readdirSync(notes).sort()).toEqual([`${token}.json.new.old`, `x${token}.json.new`])
    })
})

describe('processesWith', () => {
    it('reads past what is not a process it can read, and what has ended', () => {
        const { proc } = system({ 101: { environ: 'RABBITDOCK_PROCESS=a\0', group: 100 }, 102: { environ: '', group: 100 } })
        mkdirSync(join(proc, '103'))
        // One that ended between the two reads.
        mkdirSync(join(proc, '104'))
        writeFileSync(join(proc, '104', 'environ'), 'RABBITDOCK_PROCESS=a\0')
        expect(processesWith(new Set(['a']), proc)).toEqual([{ pid: 101, group: 100, token: 'a' }])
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
