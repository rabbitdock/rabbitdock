// Keeps a module's backend and every process it starts together, so that stopping the backend leaves
// nothing of the module running, see ModuleBackends.
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import { Job } from './process-job'
import { endRecorded } from './process-records'

export interface Containment {
    // Ends the backend's process and everything it started, and resolves once none of them is
    // left, or rejects when that is not confirmed within timeoutMs. It can be called again.
    end(timeoutMs: number): Promise<void>
}

// Takes in a backend's process, which has started but not run the module's code yet, or throws
// when it cannot, and then the module's code must not run.
export type Contain = (pid: number) => Containment

// On Windows, a job that ends the backend's processes, also when the main process crashes, since
// the main process holds the only handle to it. Linux has no jobs. There each process that the
// backend starts with spawn is in a group that ends with the backend, see spawn-linux.ts, and
// endLeftovers checks that none is left.
export function containBackend(pid: number, platform: NodeJS.Platform = process.platform): Containment {
    if (platform !== 'win32') return { end: async () => {} }
    const job = Job.create()
    try {
        job.assignPid(pid)
    } catch (error) {
        job.close()
        throw error
    }
    return { end: (timeoutMs) => job.end(timeoutMs) }
}

// Ends the processes of a module's backends that are still running although their backend ended,
// like those of a backend from before the app started, which on Linux are in the notes in dir, see
// process-records.ts, and resolves once none is left. On Windows each backend's job ended them.
export function endLeftovers(dir: string, timeoutMs: number, platform: NodeJS.Platform = process.platform): Promise<void> {
    return platform === 'win32' ? Promise.resolve() : endRecorded(dir, timeoutMs)
}

// Ends what the backends of every module, each with a folder of notes in root, left running when the
// app last ended by a crash, before the app puts back folders that the crash left halfway, so that
// nothing replaces files that one of them may still use. On Windows the crash of the main process
// ended them with its jobs. Rejects, with the module, when that is not confirmed, and when root
// cannot be read, which a root that is not there has nothing to end.
export async function endAllLeftovers(root: string, timeoutMs: number, platform: NodeJS.Platform = process.platform): Promise<void> {
    if (platform === 'win32') return
    let ids: string[]
    try {
        ids = readdirSync(root)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
    }
    await Promise.all(
        ids.map(async (id) => {
            try {
                await endRecorded(join(root, id), timeoutMs)
            } catch (error) {
                throw new Error(`The processes that ${id} started before the app last closed did not end: ${(error as Error).message}`, { cause: error })
            }
        }),
    )
}
