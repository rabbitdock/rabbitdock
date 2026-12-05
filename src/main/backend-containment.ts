// Keeps a module's backend and every process it starts together, so that stopping the backend leaves
// nothing of the module running, see ModuleBackends.
import { Job } from './process-job'

export interface Containment {
    // Ends the backend's process and everything it started, and resolves once none of them is
    // left, or rejects when that is not confirmed within timeoutMs. It can be called again.
    end(timeoutMs: number): Promise<void>
}

// Takes in a backend's process, which has started but not run the module's code yet, or throws
// when it cannot, and then the module's code must not run.
export type Contain = (pid: number) => Containment

// On Windows, a job that ends the backend's processes, also when the main process crashes, since
// the main process holds the only handle to it. Linux has no jobs, so there the main process only
// waits for the backend's own process to exit.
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
