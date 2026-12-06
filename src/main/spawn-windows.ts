// Starts an executable on Windows in a job object of its own before it runs, see spawn in the module
// contract. CreateProcessW makes the process suspended, the process goes in the job, and only then
// its first thread resumes, so that nothing it starts can be outside the job. Node's spawn cannot
// make a process suspended, which is why this calls CreateProcessW itself, and why what the process
// writes comes through named pipes that this process makes and Node reads. CreateProcessW gives a
// child every handle of this process that may be inherited, unless a list names the ones it gets,
// so a list names the three of its standard streams, and the child gets none of the others that
// this process may hold, like those it got from whoever started it.
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { connect, type Socket } from 'node:net'
import { basename } from 'node:path'
import koffi from 'koffi'
import type { ModuleProcess, ProcessOutput } from '../shared/module-contract'
import { Job } from './process-job'
import { relayOutput } from './process-output'
import { isInvalidHandle, kernel32, win32Error, type Handle } from './windows-api'

const CREATE_SUSPENDED = 0x4
const EXTENDED_STARTUPINFO_PRESENT = 0x80000
const PROC_THREAD_ATTRIBUTE_HANDLE_LIST = 0x20002
// No console window, like Node's windowsHide.
const CREATE_NO_WINDOW = 0x08000000
const STARTF_USESHOWWINDOW = 0x1
const STARTF_USESTDHANDLES = 0x100
const SW_HIDE = 0
const PIPE_ACCESS_OUTBOUND = 0x2
// Fails when a pipe of the same name exists already, so that nobody else made the one this reads.
const FILE_FLAG_FIRST_PIPE_INSTANCE = 0x80000
const PIPE_REJECT_REMOTE_CLIENTS = 0x8
const GENERIC_READ = 0x80000000
const FILE_SHARE_READ = 0x1
const FILE_SHARE_WRITE = 0x2
const OPEN_EXISTING = 3
const HANDLE_FLAG_INHERIT = 0x1
const WAIT_OBJECT_0 = 0
const RESUME_FAILED = 0xffffffff
// How often whether the process exited is checked.
const POLL_MS = 50

export async function spawnWindows(file: string, args: readonly string[], output: ProcessOutput, timeoutMs: number): Promise<ModuleProcess> {
    const api = kernel32()
    const job = Job.create()
    // The handles of this process to the child's standard input and output, which the child gets
    // copies of, and which close here once it has them.
    const handles: Handle[] = []
    const sockets: Socket[] = []
    let started: { process: Handle; thread: Handle; pid: number }
    try {
        // One for the standard output and one for the standard error.
        while (sockets.length < 2) {
            const pipe = await outputPipe()
            handles.push(pipe.server)
            sockets.push(pipe.socket)
        }
        const nul = api.CreateFileW('NUL', GENERIC_READ, FILE_SHARE_READ | FILE_SHARE_WRITE, null, OPEN_EXISTING, 0, null) as Handle
        if (isInvalidHandle(nul)) throw win32Error('CreateFileW')
        handles.unshift(nul)
        // Nothing awaits from here until the handles close, so no other process the backend starts
        // in the meantime can get copies of them.
        started = create(file, args, handles as [Handle, Handle, Handle])
    } catch (error) {
        for (const socket of sockets) socket.destroy()
        job.close()
        throw error
    } finally {
        for (const handle of handles) api.CloseHandle(handle)
    }
    const { process, thread, pid } = started
    try {
        job.assign(process)
    } catch (error) {
        api.TerminateProcess(process, 1)
        api.CloseHandle(thread)
        api.CloseHandle(process)
        for (const socket of sockets) socket.destroy()
        job.close()
        throw new Error(`${basename(file)} did not start, since the app could not keep it with the backend: ${(error as Error).message}`, { cause: error })
    }
    const resumed = api.ResumeThread(thread) !== RESUME_FAILED
    const error = resumed ? undefined : win32Error('ResumeThread')
    api.CloseHandle(thread)
    if (error) {
        // Closing the job ends the process in it.
        job.close()
        api.CloseHandle(process)
        for (const socket of sockets) socket.destroy()
        throw error
    }
    return watch(process, pid, job, sockets as [Socket, Socket], output, timeoutMs)
}

// A named pipe that the child writes into, and the socket of this process that reads it. The pipe
// takes one client and no remote one, so once this connects, nobody else can.
async function outputPipe(): Promise<{ server: Handle; socket: Socket }> {
    const api = kernel32()
    const name = `\\\\.\\pipe\\rabbitdock-${randomUUID()}`
    const server = api.CreateNamedPipeW(name, PIPE_ACCESS_OUTBOUND | FILE_FLAG_FIRST_PIPE_INSTANCE, PIPE_REJECT_REMOTE_CLIENTS, 1, 65536, 0, 0, null) as Handle
    if (isInvalidHandle(server)) throw win32Error('CreateNamedPipeW')
    const socket = connect(name)
    try {
        await once(socket, 'connect')
    } catch (error) {
        // Node destroyed the socket already as it failed.
        api.CloseHandle(server)
        throw error
    }
    return { server, socket }
}

// Makes the process, suspended, with the handles for its standard input, output and error, which
// are the only ones it gets.
function create(file: string, args: readonly string[], handles: [Handle, Handle, Handle]): { process: Handle; thread: Handle; pid: number } {
    const api = kernel32()
    for (const handle of handles) {
        if (!api.SetHandleInformation(handle, HANDLE_FLAG_INHERIT, HANDLE_FLAG_INHERIT)) throw win32Error('SetHandleInformation')
    }
    const inherited = koffi.alloc('HANDLE', handles.length)
    koffi.encode(inherited, 'HANDLE', handles, handles.length)
    // The first call only says how large the list is.
    const size = [0]
    api.InitializeProcThreadAttributeList(null, 1, 0, size)
    const list = koffi.alloc('uint8_t', size[0]!)
    try {
        if (!api.InitializeProcThreadAttributeList(list, 1, 0, size)) throw win32Error('InitializeProcThreadAttributeList')
        try {
            if (!api.UpdateProcThreadAttribute(list, 0, PROC_THREAD_ATTRIBUTE_HANDLE_LIST, inherited, api.handleSize * handles.length, null, null)) throw win32Error('UpdateProcThreadAttribute')
            const [stdin, stdout, stderr] = handles
            const startup = {
                StartupInfo: { cb: api.startupInfoExSize, dwFlags: STARTF_USESTDHANDLES | STARTF_USESHOWWINDOW, wShowWindow: SW_HIDE, hStdInput: stdin, hStdOutput: stdout, hStdError: stderr },
                lpAttributeList: list,
            }
            const info: { hProcess?: Handle; hThread?: Handle; dwProcessId?: number } = {}
            if (!api.CreateProcessW(file, commandLine(file, args), null, null, 1, CREATE_SUSPENDED | CREATE_NO_WINDOW | EXTENDED_STARTUPINFO_PRESENT, null, null, startup, info)) throw win32Error('CreateProcessW')
            return { process: info.hProcess!, thread: info.hThread!, pid: info.dwProcessId! }
        } finally {
            api.DeleteProcThreadAttributeList(list)
        }
    } finally {
        koffi.free(list)
        koffi.free(inherited)
    }
}

function watch(process: Handle, pid: number, job: Job, [stdout, stderr]: [Socket, Socket], output: ProcessOutput, timeoutMs: number): ModuleProcess {
    const api = kernel32()
    let stopped = false
    const relay = relayOutput(output, () => job.end(timeoutMs).catch(() => {}))
    const written = Promise.all([relay.take('stdout', stdout), relay.take('stderr', stderr)])
    const code = new Promise<number>((resolve) => {
        const timer = setInterval(() => {
            if (api.WaitForSingleObject(process, 0) !== WAIT_OBJECT_0) return
            clearInterval(timer)
            const exitCode = [0]
            api.GetExitCodeProcess(process, exitCode)
            api.CloseHandle(process)
            resolve(exitCode[0]!)
        }, POLL_MS)
    })
    const exited = code.then(async (exitCode) => {
        // What the process left running ends with it.
        await job.end(timeoutMs)
        await written
        relay.rethrow()
        return stopped ? null : exitCode
    })
    // The backend may never wait for it, and a rejection nobody handles would end the backend.
    exited.catch(() => {})
    return {
        pid,
        exited,
        stop: async () => {
            stopped = true
            await job.end(timeoutMs)
        },
    }
}

// The command line that CreateProcessW takes, which the C runtime, Python and Node split back into
// the same arguments, quoted as libuv quotes it for Node's spawn. The executable's path goes in
// quotes, which a path never holds.
export function commandLine(file: string, args: readonly string[]): Buffer {
    return Buffer.from(`${[`"${file}"`, ...args.map(quoteArgument)].join(' ')}\0`, 'utf16le')
}

// An argument in quotes when it holds a space, a tab or a quote, in which a quote gets a backslash,
// and so does each backslash before a quote or before the closing quote.
export function quoteArgument(arg: string): string {
    if (arg === '') return '""'
    if (!/[ \t"]/.test(arg)) return arg
    let quoted = ''
    let backslashes = 0
    for (const char of arg) {
        if (char === '\\') {
            backslashes++
            continue
        }
        quoted += '\\'.repeat(char === '"' ? backslashes * 2 + 1 : backslashes) + char
        backslashes = 0
    }
    return `"${quoted}${'\\'.repeat(backslashes * 2)}"`
}
