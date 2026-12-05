import { spawn } from 'node:child_process'
import type { Backend } from '@rabbitdock/contract'

// Starts processes that would outlive the backend unless the app ends them with it. On Windows,
// cmd.exe starts ping, which leaves the job Node puts cmd.exe in, like the FFmpeg that yt-dlp starts.
const backend: Backend = () => ({
    startTree() {
        const child = spawn('cmd.exe', ['/d', '/c', 'ping', '-n', '3600', '127.0.0.1'], { stdio: 'ignore', windowsHide: true })
        return { pid: child.pid }
    },
    crash() {
        process.exit(1)
    },
})

export default backend
