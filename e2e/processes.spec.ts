import { execFileSync } from 'node:child_process'
import { readdirSync, readFileSync } from 'node:fs'
import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { launchApp, userDataDir } from './app'
import { answerDialogs } from './dialogs'

// What a module's backend starts ends with the backend, however the backend ends. The fixture's
// backend starts a tree whose grandchild leaves what Node does to keep a child with its parent, see
// its backend.
const GRANDCHILD = process.platform === 'win32' ? 'PING.EXE' : 'sleep'

function alive(pid: number): boolean {
    try {
        process.kill(pid, 0)
        return true
    } catch {
        return false
    }
}

// The pid of the child of parent with the name given, if there is one.
function childOf(parent: number, name: string): number | undefined {
    if (process.platform === 'win32') {
        const output = execFileSync('powershell.exe', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${parent} and Name='${name}'").ProcessId`], { encoding: 'utf8' })
        return Number(output.trim()) || undefined
    }
    for (const entry of readdirSync('/proc').filter((entry) => /^\d+$/.test(entry))) {
        try {
            const stat = readFileSync(join('/proc', entry, 'stat'), 'latin1')
            const comm = stat.slice(stat.indexOf('(') + 1, stat.lastIndexOf(')'))
            const parentPid = Number(stat.slice(stat.lastIndexOf(')') + 2).split(' ')[1])
            if (parentPid === parent && comm === name) return Number(entry)
        } catch {
            // A process that ended while this read it.
        }
    }
    return undefined
}

async function start(): Promise<{ app: ElectronApplication; window: Page }> {
    await cp(join('out', 'modules', 'processes'), join(userDataDir(), 'modules', 'processes'), { recursive: true })
    const app = await launchApp()
    const window = await app.firstWindow()
    return { app, window }
}

// Starts a tree, and gives the pids of its first process and of the grandchild, once that runs.
async function startTree(window: Page, method = 'startTree'): Promise<number[]> {
    const { pid } = (await window.evaluate(`rabbitdock.callModule("processes", "${method}")`)) as { pid: number }
    let grandchild: number | undefined
    await expect.poll(() => (grandchild = childOf(pid, GRANDCHILD))).toBeDefined()
    return [pid, grandchild!]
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

test('a backend that is killed leaves nothing it started running', async () => {
    const { app, window } = await start()
    try {
        await answerDialogs(app, {})
        const pids = await startTree(window)
        const backends = await app.evaluate(({ app }) => app.getAppMetrics().filter((metric) => metric.name === 'RabbitDock module processes').map((metric) => metric.pid))
        expect(backends).toHaveLength(1)
        process.kill(backends[0]!, 'SIGKILL')
        await expect.poll(() => pids.map(alive)).toEqual([false, false])
    } finally {
        await app.close()
    }
})

test('stopping one process a backend started leaves the others running', async () => {
    const { app, window } = await start()
    try {
        await answerDialogs(app, {})
        const first = await startTree(window)
        const second = await startTree(window)
        await window.evaluate(`rabbitdock.callModule("processes", "stopTree", ${first[0]})`)
        expect(first.map(alive)).toEqual([false, false])
        expect(second.map(alive)).toEqual([true, true])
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
    process.kill(await app.evaluate(() => process.pid), 'SIGKILL')
    await expect.poll(() => pids.map(alive)).toEqual([false, false])
})

test('on Windows, the job of a backend ends also what it started without the app', async () => {
    test.skip(process.platform !== 'win32', 'Only Windows has a job for each backend')
    const { app, window } = await start()
    try {
        await answerDialogs(app, {})
        const pids = await startTree(window, 'startUnmanaged')
        await expect(window.evaluate('rabbitdock.callModule("processes", "crash")')).rejects.toThrow()
        await expect.poll(() => pids.map(alive)).toEqual([false, false])
    } finally {
        await app.close()
    }
})
