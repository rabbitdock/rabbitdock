// A Windows job object that ends every process in it once nothing holds it anymore, which keeps a
// process and everything it starts together.
//
// Node puts each child in a job of its own that ends the child with its parent, but lets the
// child's own children leave it, so a grandchild like the FFmpeg that yt-dlp starts would outlive
// both. A process starts in the jobs of the process that starts it, and this job lets nothing leave,
// so a grandchild that leaves Node's job stays in this one. Windows 8 and later nest jobs, so a
// process already in a job, like Node's, can go in this one too.
import { kernel32, win32Error, type Handle } from './windows-api'

const JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE = 0x2000
// A process that crashes ends instead of waiting on Windows Error Reporting's dialog.
const JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION = 0x400
const JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION = 1
const JOB_OBJECT_EXTENDED_LIMIT_INFORMATION = 9
// What assigning a process to a job needs of its handle.
const PROCESS_SET_QUOTA = 0x0100
const PROCESS_TERMINATE = 0x0001
// How often end checks whether the processes are gone.
const POLL_MS = 20

export class Job {
    // The end in progress, which a second call joins.
    private ending: Promise<void> | undefined

    private constructor(private handle: Handle | undefined) {}

    static create(): Job {
        const api = kernel32()
        const handle = api.CreateJobObjectW(null, null) as Handle | null
        if (!handle) throw win32Error('CreateJobObjectW')
        const job = new Job(handle)
        const info = { BasicLimitInformation: { LimitFlags: JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE | JOB_OBJECT_LIMIT_DIE_ON_UNHANDLED_EXCEPTION } }
        if (!api.SetInformationJobObject(handle, JOB_OBJECT_EXTENDED_LIMIT_INFORMATION, info, api.extendedLimitSize)) {
            const error = win32Error('SetInformationJobObject')
            job.close()
            throw error
        }
        return job
    }

    // Puts a process in the job by the handle given, which needs PROCESS_SET_QUOTA and
    // PROCESS_TERMINATE.
    assign(process: Handle): void {
        if (!kernel32().AssignProcessToJobObject(this.open(), process)) throw win32Error('AssignProcessToJobObject')
    }

    // Puts the process with this pid in the job. Whatever it started before stays out.
    assignPid(pid: number): void {
        const api = kernel32()
        const process = api.OpenProcess(PROCESS_SET_QUOTA | PROCESS_TERMINATE, 0, pid) as Handle | null
        if (!process) throw win32Error('OpenProcess')
        try {
            this.assign(process)
        } finally {
            api.CloseHandle(process)
        }
    }

    activeProcesses(): number {
        const api = kernel32()
        const info: { ActiveProcesses?: number } = {}
        if (!api.QueryInformationJobObject(this.open(), JOB_OBJECT_BASIC_ACCOUNTING_INFORMATION, info, api.accountingSize, null)) throw win32Error('QueryInformationJobObject')
        return info.ActiveProcesses!
    }

    // Ends every process in the job and resolves once none is left, or rejects after timeoutMs
    // with the processes still there. It can be called again, and it closes the job only once the
    // job is empty, so that a later call still sees what is left.
    end(timeoutMs: number): Promise<void> {
        this.ending ??= this.terminate(timeoutMs).finally(() => (this.ending = undefined))
        return this.ending
    }

    private async terminate(timeoutMs: number): Promise<void> {
        if (!this.handle) return
        if (!kernel32().TerminateJobObject(this.handle, 1)) throw win32Error('TerminateJobObject')
        const deadline = Date.now() + timeoutMs
        while (this.activeProcesses() > 0) {
            if (Date.now() >= deadline) throw new Error(`${this.activeProcesses()} processes were still running after ${timeoutMs} ms`)
            await new Promise((resolve) => setTimeout(resolve, POLL_MS))
        }
        this.close()
    }

    // Closes the job, which ends the processes still in it, without waiting for them.
    close(): void {
        if (this.handle) kernel32().CloseHandle(this.handle)
        this.handle = undefined
    }

    private open(): Handle {
        if (!this.handle) throw new Error('The job was closed')
        return this.handle
    }
}
