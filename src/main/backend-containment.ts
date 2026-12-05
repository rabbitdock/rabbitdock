// Keeps a module's backend and every process it starts together, so that stopping the backend leaves
// nothing of the module running, see ModuleBackends.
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
