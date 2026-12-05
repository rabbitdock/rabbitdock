import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { utilityProcess } from 'electron'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ModuleBackends } from './module-backends'

// A utility process that spawns and answers when the test says, and exits when it is killed.
class FakeProcess extends EventEmitter {
    postMessage = vi.fn()
    kill = vi.fn(() => {
        setImmediate(() => this.emit('exit', 0))
        return true
    })
}

vi.mock(import('electron'), () => ({ utilityProcess: { fork: vi.fn(() => new FakeProcess()) } }) as never)
const fork = vi.mocked(utilityProcess.fork)

const folders: string[] = []

afterEach(() => {
    vi.useRealTimers()
    fork.mockClear()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function dataRoot(): string {
    const path = mkdtempSync(join(tmpdir(), 'rabbitdock-backends-'))
    folders.push(path)
    return path
}

// The process the nth start forked, spawned.
function spawned(nth = 0): FakeProcess {
    const child = fork.mock.results[nth]!.value as unknown as FakeProcess
    child.emit('spawn')
    return child
}

// Answers the call that the process got last.
function answer(child: FakeProcess, result: unknown): void {
    const [message] = child.postMessage.mock.lastCall as [{ id: number }]
    child.emit('message', { type: 'result', id: message.id, result })
}

describe('ModuleBackends', () => {
    it('starts a backend with a data folder and a cache folder of its own, made when they are missing', () => {
        const root = dataRoot()
        const backends = new ModuleBackends('host.js', root, join(root, 'data'), join(root, 'cache'), () => {})
        void backends.call('media', 'backend.cjs', 'list', {}).catch(() => {})
        expect(spawned().postMessage).toHaveBeenCalledWith({ type: 'start', backendPath: 'backend.cjs', appDir: root, dataDir: join(root, 'data', 'media'), cacheDir: join(root, 'cache', 'media') })
        expect([existsSync(join(root, 'data', 'media')), existsSync(join(root, 'cache', 'media'))]).toEqual([true, true])
    })

    it('refuses a call while the module is stopped, without starting it, and takes calls again afterwards', async () => {
        const root = dataRoot()
        const backends = new ModuleBackends('host.js', root, root, join(root, 'cache'), () => {})
        let finish = () => {}
        const task = backends.whileStopped(['finance'], 'because its data was imported', () => new Promise<void>((resolve) => (finish = resolve)))
        await expect(backends.call('finance', 'backend.cjs', 'list', {})).rejects.toThrow('The backend of finance is stopped because its data was imported')
        // An uninstall that deleted the data folder would otherwise see it made again.
        expect(fork).not.toHaveBeenCalled()
        expect(existsSync(join(root, 'finance'))).toBe(false)
        finish()
        await task

        const call = backends.call('finance', 'backend.cjs', 'list', {})
        const child = spawned()
        answer(child, ['Rent'])
        await expect(call).resolves.toEqual(['Rent'])
        expect(existsSync(join(root, 'finance'))).toBe(true)
    })

    it('ends a call in flight with the reason, and runs the task once the process is gone', async () => {
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), () => {})
        const call = backends.call('finance', 'backend.cjs', 'list', {})
        const child = spawned()
        const task = vi.fn(async () => 'done')
        const stopped = backends.whileStopped(['finance'], 'because its module was updated', task)
        expect(child.kill).toHaveBeenCalled()
        await expect(call).rejects.toThrow('The backend of finance stopped because its module was updated')
        await expect(stopped).resolves.toBe('done')
        expect(task).toHaveBeenCalledOnce()
    })

    it('ends a backend that could not start, with the reason, and starts it again at the next call', async () => {
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), () => {})
        const call = backends.call('finance', 'backend.cjs', 'list', {})
        const child = spawned()
        child.emit('message', { type: 'failed', error: 'database is locked' })
        expect(child.kill).toHaveBeenCalled()
        await expect(call).rejects.toThrow('The backend of finance stopped because it could not start: database is locked')
        const again = backends.call('finance', 'backend.cjs', 'list', {})
        expect(fork).toHaveBeenCalledTimes(2)
        answer(spawned(1), ['Rent'])
        await expect(again).resolves.toEqual(['Rent'])
    })

    it('ends a backend whose call took too long, also before its process spawned', async () => {
        vi.useFakeTimers()
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), () => {})
        const failure = backends.call('finance', 'backend.cjs', 'list', {}).catch((error: unknown) => error)
        const child = fork.mock.results[0]!.value as unknown as FakeProcess
        await vi.advanceTimersByTimeAsync(30_000)
        expect(await failure).toEqual(new Error('The backend of finance did not answer list within 30 seconds'))
        // Once it spawns, it gets nothing to start the module with and is killed again.
        child.kill.mockClear()
        child.emit('spawn')
        expect(child.postMessage).not.toHaveBeenCalled()
        expect(child.kill).toHaveBeenCalled()
    })

    it('waits for a backend that was ended for taking too long before the task touches its files', async () => {
        vi.useFakeTimers()
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), () => {})
        const failure = backends.call('finance', 'backend.cjs', 'list', {}).catch((error: unknown) => error)
        const child = spawned()
        // A process that takes its time to exit once killed.
        child.kill.mockImplementation(() => true)
        await vi.advanceTimersByTimeAsync(30_000)
        await failure
        const task = vi.fn(async () => 'done')
        const stopped = backends.whileStopped(['finance'], 'because its data was imported', task)
        await vi.advanceTimersByTimeAsync(1000)
        expect(task).not.toHaveBeenCalled()
        child.emit('exit', 0)
        await expect(stopped).resolves.toBe('done')
    })

    it('goes on after a while when an ended backend never exits, with a warning', async () => {
        vi.useFakeTimers()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), () => {})
        void backends.call('finance', 'backend.cjs', 'list', {}).catch(() => {})
        spawned().kill.mockImplementation(() => true)
        const stopped = backends.whileStopped(['finance'], 'because its data was imported', async () => 'done')
        await vi.advanceTimersByTimeAsync(9_999)
        expect(warn).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        await expect(stopped).resolves.toBe('done')
        expect(warn).toHaveBeenCalledExactlyOnceWith('The backend of finance did not exit within 10 seconds')
        warn.mockRestore()
    })

    it('leaves the other modules running while one is stopped', async () => {
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), () => {})
        let finish = () => {}
        const task = backends.whileStopped(['finance'], 'because its data was imported', () => new Promise<void>((resolve) => (finish = resolve)))
        const call = backends.call('notes', 'backend.cjs', 'list', {})
        answer(spawned(), [])
        await expect(call).resolves.toEqual([])
        finish()
        await task
    })
})