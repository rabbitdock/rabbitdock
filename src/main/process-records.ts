// Notes of the process groups that a backend started on Linux, so that the main process, before it
// touches a module's files, and the next backend of the module, as it starts, can end any of them
// that outlived the backend, see spawn-linux.ts.
//
// A pid, an executable or the time a process started cannot name the processes of a group, since
// the group's leader does not know the pids of what its executable starts, which can be any
// executable. So each group gets a random token in the environment of its leader, which every
// process the group starts inherits, and the note, a file named after the token, exists before the
// leader does. A process whose environment holds the token belongs to the group, and a process
// that is not of the group cannot hold it by chance. The note also says the boot it was written in,
// since a note from an earlier one names processes that are gone, and the group, once the leader
// started, so that what ends a whole group is a process with the token that is still in that group.
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The variable of the environment that holds a group's token.
export const PROCESS_TOKEN = 'RABBITDOCK_PROCESS'
// The name of a note, its token, which randomUUID gives, and .json, and of a note being written.
const NOTE_NAME = /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.json$/
const NOTE_BEING_WRITTEN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json\.new$/
// How often endRecorded checks whether the processes are gone.
const POLL_MS = 20

export class ProcessRecords {
    constructor(
        private readonly dir: string,
        // Only the tests on Linux, which run in CI, read the real one.
        // Stryker disable next-line StringLiteral
        private readonly proc = '/proc',
    ) {}

    // Notes a new group, before its leader starts, and gives its token.
    add(): string {
        mkdirSync(this.dir, { recursive: true })
        const token = randomUUID()
        this.write(token, {})
        return token
    }

    // Notes the group of the token, once its leader started, whose pid it is.
    setGroup(token: string, group: number): void {
        this.write(token, { group })
    }

    // Forgets a group once none of its processes is left.
    remove(token: string): void {
        rmSync(join(this.dir, `${token}.json`), { force: true })
    }

    // Writes the note beside it and renames it over the one before, so that a note is always one
    // or the other whole, also when this stops in the middle.
    private write(token: string, fields: { group?: number }): void {
        const path = join(this.dir, `${token}.json`)
        writeFileSync(`${path}.new`, JSON.stringify({ boot: bootId(this.proc), token, ...fields }))
        renameSync(`${path}.new`, path)
    }
}

// Ends every process of the groups noted in dir and removes their notes, and rejects when some are
// still running after timeoutMs, keeping the notes. A process with a group's token that is still in
// the noted group ends with the whole group, since another process of it can have a cleared
// environment, and one that is in another group ends alone. A note of an earlier boot, or whose token
// is not its name, is removed without ending anything, and so is a note that was being written when
// its backend stopped, while a file not named like a note is left. A folder that is not there has no
// notes, while one that cannot be read rejects, like processes still running, so that nothing touches
// the module's files.
// Stryker disable next-line StringLiteral: only the tests on Linux read the real /proc
export async function endRecorded(dir: string, timeoutMs: number, proc = '/proc'): Promise<void> {
    let names: string[]
    try {
        names = readdirSync(dir)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
    }
    const boot = bootId(proc)
    const groups = new Map<string, number | undefined>()
    for (const name of names) {
        const token = NOTE_NAME.exec(name)?.[1]
        if (token === undefined) {
            // Stryker disable next-line ObjectLiteral,BooleanLiteral: like the notes below
            if (NOTE_BEING_WRITTEN.test(name)) rmSync(join(dir, name), { force: true })
            continue
        }
        const note = noteOf(join(dir, name))
        if (note?.boot === boot && note.token === token) {
            // Only a group that can be a process's other than init's.
            groups.set(token, Number.isSafeInteger(note.group) && (note.group as number) > 1 ? (note.group as number) : undefined)
            continue
        }
        // A note that its backend removes in the meantime is gone already, which no test times.
        // Stryker disable next-line ObjectLiteral,BooleanLiteral
        rmSync(join(dir, name), { force: true })
    }
    const deadline = Date.now() + timeoutMs
    for (;;) {
        const running = processesWith(new Set(groups.keys()), proc)
        if (running.length === 0) break
        if (Date.now() >= deadline) throw new Error(`${running.length} processes that the backend started were still running after ${timeoutMs} ms`)
        for (const { pid, group, token } of running) kill(groups.get(token) === group ? -group : pid)
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    }
    // Like above.
    // Stryker disable next-line ObjectLiteral,BooleanLiteral
    for (const token of groups.keys()) rmSync(join(dir, `${token}.json`), { force: true })
}

// The note at path, or nothing when it is gone, which its backend removes as it ends, or when it is
// not JSON. Any other failure to read it throws, so that a note that could not be read is never
// taken for one to forget.
function noteOf(path: string): { boot?: unknown; token?: unknown; group?: unknown } | undefined {
    let text: string
    try {
        // Stryker disable next-line StringLiteral: JSON.parse reads the bytes as text all the same
        text = readFileSync(path, 'utf8')
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
    }
    // Stryker disable BlockStatement: a function that returns nothing returns undefined
    try {
        return JSON.parse(text) as { boot?: unknown; token?: unknown; group?: unknown }
    } catch {
        return undefined
    }
    // Stryker restore BlockStatement
}

// The processes whose environment holds one of the tokens, with their groups and the token. A
// process that ended and waits to be reaped has an empty environment.
// Only the processes, whose folders are named after their pids, and not self, which is the process
// that reads.
// Stryker disable next-line StringLiteral: only the tests on Linux read the real /proc
export function processesWith(tokens: ReadonlySet<string>, proc = '/proc'): { pid: number; group: number; token: string }[] {
    const variables = new Set([...tokens].map((token) => `${PROCESS_TOKEN}=${token}`))
    const found: { pid: number; group: number; token: string }[] = []
    for (const entry of readdirSync(proc)) {
        if (!/^\d+$/.test(entry)) continue
        const environ = readProc(join(proc, entry, 'environ'))
        const variable = environ?.split('\0').find((line) => variables.has(line))
        if (variable === undefined) continue
        const stat = readProc(join(proc, entry, 'stat'))
        if (stat === undefined) continue
        found.push({ pid: Number(entry), group: groupOf(stat), token: variable.slice(PROCESS_TOKEN.length + 1) })
    }
    return found
}

// A file of a process in /proc, or nothing for a process of another user, or one that ended while
// this read it.
function readProc(path: string): string | undefined {
    // Stryker disable BlockStatement: a function that returns nothing returns undefined
    try {
        return readFileSync(path, 'latin1')
    } catch {
        return undefined
    }
    // Stryker restore BlockStatement
}

// The process group in /proc/<pid>/stat, the third field after the name, which is in parentheses
// and can hold spaces and parentheses itself.
export function groupOf(stat: string): number {
    return Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[2])
}

// The id of the system's current boot, which changes each time it starts.
// Stryker disable next-line StringLiteral: only the tests on Linux read the real /proc
export function bootId(proc = '/proc'): string {
    return readFileSync(join(proc, 'sys', 'kernel', 'random', 'boot_id'), 'utf8').trim()
}

// Sends SIGKILL to a process, or to a group by its negative id, which may be gone already.
export function kill(target: number): void {
    try {
        process.kill(target, 'SIGKILL')
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ESRCH') throw error
    }
}
