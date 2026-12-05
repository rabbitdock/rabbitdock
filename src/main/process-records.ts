// Notes of the process groups that a backend started on Linux, so that the main process, before it
// touches a module's files, and the next backend of the module, as it starts, can end any of them
// that outlived the backend, see spawn-linux.ts.
//
// A pid, an executable or the time a process started cannot name the processes of a group, since
// the group's leader does not know the pids of what its executable starts, which can be any
// executable. So each group gets a random token in the environment of its leader, which every
// process the group starts inherits, and the note, a file named after the token, exists before the
// leader does. A process whose environment holds the token belongs to the group, and a process
// that is not of the group cannot hold it by chance.
import { randomUUID } from 'node:crypto'
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The variable of the environment that holds a group's token.
export const PROCESS_TOKEN = 'RABBITDOCK_PROCESS'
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
        writeFileSync(join(this.dir, `${token}.json`), JSON.stringify({ boot: bootId(this.proc) }))
        return token
    }

    // Forgets a group once none of its processes is left.
    remove(token: string): void {
        rmSync(join(this.dir, `${token}.json`), { force: true })
    }
}

// Ends every process of the groups noted in dir and removes their notes, and rejects when some are
// still running after timeoutMs, keeping the notes. A note from before the system last started
// names processes that are gone.
// Stryker disable next-line StringLiteral: only the tests on Linux read the real /proc
export async function endRecorded(dir: string, timeoutMs: number, proc = '/proc'): Promise<void> {
    let names: string[]
    try {
        names = readdirSync(dir).filter((name) => name.endsWith('.json'))
    } catch {
        return
    }
    const boot = bootId(proc)
    const tokens = new Set<string>()
    for (const name of names) {
        if (noteOf(join(dir, name))?.boot === boot) {
            tokens.add(name.slice(0, -'.json'.length))
            continue
        }
        // A note that its backend removes in the meantime is gone already, which no test times.
        // Stryker disable next-line ObjectLiteral,BooleanLiteral
        rmSync(join(dir, name), { force: true })
    }
    const deadline = Date.now() + timeoutMs
    for (;;) {
        const running = processesWith(tokens, proc)
        if (running.length === 0) break
        if (Date.now() >= deadline) throw new Error(`${running.length} processes that the backend started were still running after ${timeoutMs} ms`)
        // The whole group, since a process of it can have a cleared environment.
        for (const { group } of running) kill(-group)
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
    }
    // Like above.
    // Stryker disable next-line ObjectLiteral,BooleanLiteral
    for (const token of tokens) rmSync(join(dir, `${token}.json`), { force: true })
}

function noteOf(path: string): { boot?: unknown } | undefined {
    // Stryker disable BlockStatement: a function that returns nothing returns undefined
    try {
        return JSON.parse(readFileSync(path, 'utf8')) as { boot?: unknown }
    } catch {
        return undefined
    }
    // Stryker restore BlockStatement
}

// The processes whose environment holds one of the tokens, with their groups. A process that ended
// and waits to be reaped has an empty environment.
// Only the processes, whose folders are named after their pids, and not self, which is the process
// that reads.
// Stryker disable next-line StringLiteral: only the tests on Linux read the real /proc
export function processesWith(tokens: ReadonlySet<string>, proc = '/proc'): { pid: number; group: number }[] {
    const found: { pid: number; group: number }[] = []
    for (const entry of readdirSync(proc)) {
        if (!/^\d+$/.test(entry)) continue
        try {
            const variables = readFileSync(join(proc, entry, 'environ'), 'latin1').split('\0')
            if (!variables.some((variable) => variable.startsWith(`${PROCESS_TOKEN}=`) && tokens.has(variable.slice(PROCESS_TOKEN.length + 1)))) continue
            found.push({ pid: Number(entry), group: groupOf(readFileSync(join(proc, entry, 'stat'), 'latin1')) })
        } catch {
            // A process of another user, or one that ended while this read it.
        }
    }
    return found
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
