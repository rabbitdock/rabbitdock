import { spawn as spawnUnmanaged } from 'node:child_process'
import type { Backend, ModuleProcess } from '@rabbitdock/contract'

// Starts processes that would outlive the backend unless the app ends them with it, a tree whose
// grandchild leaves whatever Node does to keep a child with its parent. On Windows cmd.exe starts
// ping, which leaves the job Node puts cmd.exe in, like the FFmpeg that yt-dlp starts, and on Linux
// sh starts sleep. startTree starts it with the app's spawn, and startUnmanaged with Node's own,
// which on Windows the backend's job still ends.
const [file, args] = process.platform === 'win32' ? ['cmd.exe', ['/d', '/c', 'ping', '-n', '3600', '127.0.0.1']] : ['sh', ['-c', 'sleep 3600 & wait']]

// moveNew calls the app's, which koffi gives on both systems, so that the smoke tests of the packaged
// app check that koffi loads there.
const backend: Backend = ({ spawn, moveNew: moveFile }) => {
    const started = new Map<number, ModuleProcess>()
    return {
        async startTree() {
            const child = await spawn(file, args)
            started.set(child.pid, child)
            return { pid: child.pid }
        },
        async stopTree(pid) {
            await started.get(Number(pid))?.stop()
            return null
        },
        startUnmanaged() {
            const child = spawnUnmanaged(file, args, { stdio: 'ignore', windowsHide: true })
            return { pid: child.pid }
        },
        async moveNew(params) {
            const { from, to } = params as { from: string; to: string }
            await moveFile(from, to)
            return null
        },
        crash() {
            process.exit(1)
        },
    }
}

export default backend
