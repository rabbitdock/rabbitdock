// Starts an executable on Linux in a session and process group of its own, see spawn in the module
// contract. Linux has no job objects, so a shell watches the backend for the group. The shell
// starts a subshell that holds the read end of a pipe whose only write end the backend holds, and
// then becomes the executable, with the same pid. Once that end closes, which happens when the
// backend closes it and when the backend ends in any way, the subshell reads the end of the pipe and
// kills the whole group, itself included. Both happen before the executable runs, so nothing it
// starts is outside the group or unwatched. The subshell writes nowhere, so that it never keeps the
// executable's output open, and the executable does not get the pipe. Node opens the backend's end
// with close-on-exec, so no other process gets it either, and so does every other descriptor of the
// backend's process before each start, see closeOnExec.
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { readdirSync } from 'node:fs'
import type { Socket } from 'node:net'
import type { ModuleProcess, ProcessOutput } from '../shared/module-contract'
import { libc } from './libc'
import { relayOutput } from './process-output'
import { kill, PROCESS_TOKEN, type ProcessRecords } from './process-records'

export const WATCHER = '(read -r _ <&3; kill -s KILL 0) >/dev/null 2>&1 &\nexec "$@" 3<&-'
// How often stop checks whether the group is gone.
const POLL_MS = 20
const F_SETFD = 2
const FD_CLOEXEC = 1

// Gives close-on-exec to every descriptor of this process past the standard three, so that a
// process started here gets only what it is given. Node opens its own with it, but the process can
// hold others from whoever started it, like Electron or a test runner, which a tool would get and
// could keep open. Only an exec reads the flag, so this process keeps using them.
export function closeOnExec(): void {
    for (const entry of readdirSync('/proc/self/fd')) {
        const fd = Number(entry)
        // The folder that readdirSync lists through is closed by now, and fcntl fails on it.
        if (fd > 2) libc().fcntl(fd, F_SETFD, 'int', FD_CLOEXEC)
    }
}

export async function spawnLinux(file: string, args: readonly string[], output: ProcessOutput, records: ProcessRecords, timeoutMs: number): Promise<ModuleProcess> {
    // Noted before the group exists, so that the main process never misses it, see ProcessRecords.
    const token = records.add()
    closeOnExec()
    const child = spawn('/bin/sh', ['-c', WATCHER, 'rabbitdock', file, ...args], {
        detached: true,
        stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
        env: { ...process.env, [PROCESS_TOKEN]: token },
    })
    try {
        await once(child, 'spawn')
    } catch (error) {
        records.remove(token)
        throw error
    }
    const group = child.pid!
    const watcher = child.stdio[3] as Socket
    watcher.on('error', () => {})
    let stopped = false
    // Once the group is gone, nothing signals its id again, which the system may give to another.
    let gone = false
    // The end in progress, which a second call joins, and which a call after one ran out of time
    // starts again.
    let ending: Promise<void> | undefined
    // Ends the group, also once the executable exited, since what it left running ends with it.
    const end = (): Promise<void> => {
        if (gone) return Promise.resolve()
        ending ??= (async () => {
            kill(-group)
            const deadline = Date.now() + timeoutMs
            while (groupExists(group)) {
                if (Date.now() >= deadline) throw new Error(`The processes of ${file} were still running after ${timeoutMs} ms`)
                await new Promise((resolve) => setTimeout(resolve, POLL_MS))
            }
            gone = true
            watcher.destroy()
            records.remove(token)
        })().finally(() => (ending = undefined))
        return ending
    }
    // A group whose note cannot say its group still has the token, by which a later end finds its
    // processes, but it ends now, since nobody would hold it.
    try {
        records.setGroup(token, group)
    } catch (error) {
        await end().catch(() => {})
        throw error
    }
    const relay = relayOutput(output, () => end().catch(() => {}))
    const written = Promise.all([relay.take('stdout', child.stdout!), relay.take('stderr', child.stderr!)])
    const exited = once(child, 'exit').then(async ([code]: unknown[]) => {
        await end()
        await written
        relay.rethrow()
        return stopped ? null : (code as number | null)
    })
    // The backend may never wait for it, and a rejection nobody handles would end the backend.
    exited.catch(() => {})
    return {
        pid: group,
        exited,
        stop: async () => {
            stopped = true
            await end()
        },
    }
}

// Whether a process of the group is left, one that ended but waits to be reaped included.
function groupExists(group: number): boolean {
    try {
        process.kill(-group, 0)
        return true
    } catch (error) {
        return (error as NodeJS.ErrnoException).code !== 'ESRCH'
    }
}
