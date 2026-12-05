import { execFileSync } from 'node:child_process'
import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp, userDataDir } from './app'
import { answerDialogs } from './dialogs'

// What a module's backend starts ends with the backend, however the backend ends. The fixture's
// backend starts cmd.exe, which starts ping, a grandchild that Node's own job lets go.
test.skip(process.platform !== 'win32', 'Only Windows keeps the processes of a backend in a job')

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

// The ping that cmd.exe started, once it runs.
async function pingOf(cmd: number): Promise<number> {
    let ping: number | undefined
    await expect
        .poll(() => {
            const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${cmd} and Name='PING.EXE'").ProcessId`], { encoding: 'utf8' })
            ping = Number(output.trim()) || undefined
            return ping
        })
        .toBeDefined()
    return ping!
}

async function start(): Promise<{ app: ElectronApplication; window: Page }> {
    await cp(join('out', 'modules', 'processes'), join(userDataDir(), 'modules', 'processes'), { recursive: true })
    const app = await launchApp()
    const window = await app.firstWindow()
    return { app, window }
}

// Starts the tree, and gives the pids of cmd.exe and of its ping.
async function startTree(window: Page): Promise<number[]> {
    const { pid } = (await window.evaluate('rabbitdock.callModule("processes", "startTree")')) as { pid: number }
    return [pid, await pingOf(pid)]
}

test('a crashed backend leaves nothing it started running', async () => {
    const { app, window } = await start()
    try {
        await answerDialogs(app, {})
        const pids = await startTree(window)
        await expect(window.evaluate('rabbitdock.callModule("processes", "crash")')).rejects.toThrow()
        await expect.poll(() => pids.map(alive)).toEqual([false, false])
    } finally {
        await app.close()
    }
})

test('uninstalling a module ends what its backend started before it removes the module', async () => {
    const { app, window } = await start()
    try {
        await answerDialogs(app, { message: [0] })
        const pids = await startTree(window)
        expect(await window.evaluate('rabbitdock.uninstallModule("processes")')).toBe(true)
        expect(pids.map(alive)).toEqual([false, false])
    } finally {
        await app.close()
    }
})

test('closing the app leaves nothing a backend started running', async () => {
    const { app, window } = await start()
    await answerDialogs(app, {})
    const pids = await startTree(window)
    await app.close()
    await expect.poll(() => pids.map(alive)).toEqual([false, false])
})

test('a main process that is killed leaves nothing a backend started running', async () => {
    const { app, window } = await start()
    await answerDialogs(app, {})
    const pids = await startTree(window)
    // Not app.process(), which can be a cmd.exe that starts Electron.
    process.kill(await app.evaluate(() => process.pid))
    await expect.poll(() => pids.map(alive)).toEqual([false, false])
})
