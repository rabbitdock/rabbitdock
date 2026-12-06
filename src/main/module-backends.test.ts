import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { utilityProcess } from 'electron'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Contain } from './backend-containment'
import { ModuleBackends } from './module-backends'

// A utility process that spawns and answers when the test says, and exits when it is killed.
class FakeProcess extends EventEmitter {
    pid = 1234
    postMessage = vi.fn()
    kill = vi.fn(() => {
        setImmediate(() => this.emit('exit', 0))
        return true
    })
}

vi.mock(import('electron'), () => ({ utilityProcess: { fork: vi.fn(() => new FakeProcess()) } }) as never)
const fork = vi.mocked(utilityProcess.fork)

// Keeps nothing together, and so ends at once, unless a test says otherwise.
const contain = vi.fn<Contain>()
const ends = () => contain.mock.results.map((result) => (result.value as ReturnType<Contain>).end)
// Finds nothing left over, unless a test says otherwise.
const endLeftovers = vi.fn<(dir: string, timeoutMs: number) => Promise<void>>()

const folders: string[] = []

beforeEach(() => {
    contain.mockReset().mockImplementation(() => ({ end: vi.fn(async () => {}) }))
    endLeftovers.mockReset().mockResolvedValue(undefined)
})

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
        const backends = new ModuleBackends('host.js', root, join(root, 'data'), join(root, 'cache'), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        void backends.call('media', 'backend.cjs', 'list', {}).catch(() => {})
        expect(spawned().postMessage).toHaveBeenCalledWith({ type: 'start', backendPath: 'backend.cjs', appDir: root, dataDir: join(root, 'data', 'media'), cacheDir: join(root, 'cache', 'media'), processDir: join(tmpdir(), 'no-processes', 'media') })
        expect([existsSync(join(root, 'data', 'media')), existsSync(join(root, 'cache', 'media'))]).toEqual([true, true])
    })

    it('refuses a call while the module is stopped, without starting it, and takes calls again afterwards', async () => {
        const root = dataRoot()
        const backends = new ModuleBackends('host.js', root, root, join(root, 'cache'), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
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
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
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
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        const call = backends.call('finance', 'backend.cjs', 'list', {})
        const child = spawned()
        child.emit('message', { type: 'failed', error: 'database is locked' })
        expect(child.kill).toHaveBeenCalled()
        await expect(call).rejects.toThrow('The backend of finance stopped because it could not start: database is locked')
        const again = backends.call('finance', 'backend.cjs', 'list', {})
        // Once the process before exited, see the next test.
        await vi.waitFor(() => expect(fork).toHaveBeenCalledTimes(2))
        answer(spawned(1), ['Rent'])
        await expect(again).resolves.toEqual(['Rent'])
    })

    it('ends a backend whose call took too long, also before its process spawned', async () => {
        vi.useFakeTimers()
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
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
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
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

    it('runs no task while an ended backend has not exited after a while, and runs the next once it has', async () => {
        vi.useFakeTimers()
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        void backends.call('finance', 'backend.cjs', 'list', {}).catch(() => {})
        const child = spawned()
        child.kill.mockImplementation(() => true)
        const task = vi.fn(async () => 'done')
        const stopped = backends.whileStopped(['finance'], 'because its data was imported', task).then(() => undefined, (error: unknown) => error as Error)
        await vi.advanceTimersByTimeAsync(9_999)
        expect(task).not.toHaveBeenCalled()
        await vi.advanceTimersByTimeAsync(1)
        expect((await stopped)?.message).toBe('The processes of finance did not end within 10 seconds, so the app left its files as they were')
        expect(task).not.toHaveBeenCalled()
        child.emit('exit', 0)
        await expect(backends.whileStopped(['finance'], 'because its data was imported', task)).resolves.toBe('done')
    })

    it('keeps the processes of a backend together before the module code starts, and starts no code when it cannot', async () => {
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        void backends.call('finance', 'backend.cjs', 'list', {}).catch(() => {})
        const child = spawned()
        expect(contain).toHaveBeenCalledExactlyOnceWith(1234)
        expect(contain.mock.invocationCallOrder[0]).toBeLessThan(child.postMessage.mock.invocationCallOrder[0]!)

        contain.mockImplementation(() => {
            throw new Error('AssignProcessToJobObject failed with Windows error 5')
        })
        const refused = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        const call = refused.call('media', 'backend.cjs', 'list', {})
        const other = spawned(1)
        expect(other.postMessage).not.toHaveBeenCalled()
        expect(other.kill).toHaveBeenCalled()
        await expect(call).rejects.toThrow('The backend of media stopped because the app could not keep its processes together: AssignProcessToJobObject failed with Windows error 5')
    })

    it('runs a task only once what the backend started has ended, and none when that is not confirmed', async () => {
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        void backends.call('finance', 'backend.cjs', 'list', {}).catch(() => {})
        spawned()
        let finish = () => {}
        vi.mocked(ends()[0]!).mockImplementation(() => new Promise<void>((resolve) => (finish = resolve)))
        const task = vi.fn(async () => 'done')
        const stopped = backends.whileStopped(['finance'], 'because its module was updated', task)
        await vi.waitFor(() => expect(ends()[0]).toHaveBeenCalledWith(10_000))
        expect(task).not.toHaveBeenCalled()
        finish()
        await expect(stopped).resolves.toBe('done')

        void backends.call('finance', 'backend.cjs', 'list', {}).catch(() => {})
        spawned(1)
        const stuck = new Error('1 processes were still running after 10000 ms')
        vi.mocked(ends()[1]!).mockRejectedValue(stuck)
        vi.spyOn(console, 'warn').mockImplementation(() => {})
        const refused = backends.whileStopped(['finance'], 'because its module was uninstalled', task).then(() => undefined, (error: unknown) => error as Error)
        expect(await refused).toMatchObject({ message: 'The processes of finance did not end within 10 seconds, so the app left its files as they were', cause: stuck })
        expect(task).toHaveBeenCalledOnce()
        vi.mocked(console.warn).mockRestore()
    })

    it('runs no task while processes that a backend of the module started are still running', async () => {
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        const task = vi.fn(async () => 'done')
        await expect(backends.whileStopped(['finance'], 'because its module was updated', task)).resolves.toBe('done')
        expect(endLeftovers).toHaveBeenCalledExactlyOnceWith(join(tmpdir(), 'no-processes', 'finance'), 10_000)

        const stuck = new Error('2 processes that the backend started were still running after 10000 ms')
        endLeftovers.mockRejectedValue(stuck)
        const refused = backends.whileStopped(['finance'], 'because its module was uninstalled', task).then(() => undefined, (error: unknown) => error as Error)
        expect(await refused).toMatchObject({ message: 'The processes of finance did not end within 10 seconds, so the app left its files as they were', cause: stuck })
        expect(task).toHaveBeenCalledOnce()
    })

    it('starts no backend while the one before may still run, and starts one for all the calls once it is gone', async () => {
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        void backends.call('finance', 'backend.cjs', 'list', {}).catch(() => {})
        const before = spawned()
        before.kill.mockImplementation(() => true)
        backends.stop('finance', 'because its module was installed again')
        const calls = [backends.call('finance', 'backend.cjs', 'list', {}), backends.call('finance', 'backend.cjs', 'list', {})]
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(fork).toHaveBeenCalledOnce()
        before.emit('exit', 0)
        await vi.waitFor(() => expect(fork).toHaveBeenCalledTimes(2))
        const after = spawned(1)
        await vi.waitFor(() => expect(after.postMessage).toHaveBeenCalledTimes(3))
        for (const [message] of after.postMessage.mock.calls.slice(1) as [{ id: number }][]) after.emit('message', { type: 'result', id: message.id, result: ['Rent'] })
        await expect(Promise.all(calls)).resolves.toEqual([['Rent'], ['Rent']])
    })

    it('fails a call, and starts nothing, when the backend before is not confirmed gone', async () => {
        vi.useFakeTimers()
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        void backends.call('finance', 'backend.cjs', 'list', {}).catch(() => {})
        spawned().kill.mockImplementation(() => true)
        backends.stop('finance', 'because its module was installed again')
        const refused = backends.call('finance', 'backend.cjs', 'list', {}).then(() => undefined, (error: unknown) => error as Error)
        await vi.advanceTimersByTimeAsync(10_000)
        expect((await refused)?.message).toBe('The processes of finance did not end within 10 seconds, so the app left its files as they were')
        expect(fork).toHaveBeenCalledOnce()
    })

    it('starts nothing for a call that waited when the module was paused or the app began to close in the meantime', async () => {
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        void backends.call('finance', 'backend.cjs', 'list', {}).catch(() => {})
        const before = spawned()
        before.kill.mockImplementation(() => true)
        backends.stop('finance', 'because its module was installed again')
        const paused = backends.call('finance', 'backend.cjs', 'list', {})
        let finish = () => {}
        const task = backends.whileStopped(['finance'], 'because its data was imported', () => new Promise<void>((resolve) => (finish = resolve)))
        before.emit('exit', 0)
        await expect(paused).rejects.toThrow('The backend of finance is stopped because its data was imported')
        finish()
        await task

        void backends.call('finance', 'backend.cjs', 'list', {}).catch(() => {})
        const next = spawned(1)
        next.kill.mockImplementation(() => true)
        backends.stop('finance', 'because its module was installed again')
        const closed = backends.call('finance', 'backend.cjs', 'list', {})
        const stopped = backends.stopAll('because the app is closing')
        next.emit('exit', 0)
        await expect(closed).rejects.toThrow('The backend of finance is stopped because the app is closing')
        await stopped
        expect(fork).toHaveBeenCalledTimes(2)
    })

    it('stops every backend for the app to close, waits for what they started, and refuses calls from then on', async () => {
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        void backends.call('finance', 'backend.cjs', 'list', {}).catch(() => {})
        void backends.call('media', 'backend.cjs', 'list', {}).catch(() => {})
        const [finance, media] = [spawned(0), spawned(1)]
        // One end for every call, like a job's, see Job.end.
        let finish = () => {}
        vi.mocked(ends()[1]!).mockReturnValue(new Promise<void>((resolve) => (finish = resolve)))
        const stopped = backends.stopAll('because the app is closing')
        expect(backends.stopAll('because the app is closing')).toBe(stopped)
        expect([finance.kill, media.kill].map((kill) => kill.mock.calls.length)).toEqual([1, 1])
        await new Promise((resolve) => setTimeout(resolve, 50))
        expect(endLeftovers).not.toHaveBeenCalled()
        finish()
        await stopped
        expect(endLeftovers.mock.calls.map(([dir]) => dir).sort()).toEqual([join(tmpdir(), 'no-processes', 'finance'), join(tmpdir(), 'no-processes', 'media')])
        await expect(backends.call('finance', 'backend.cjs', 'list', {})).rejects.toThrow('The backend of finance is stopped because the app is closing')
        expect(fork).toHaveBeenCalledTimes(2)
    })

    it('says which module did not end in time as the app closes', async () => {
        vi.useFakeTimers()
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        void backends.call('finance', 'backend.cjs', 'list', {}).catch(() => {})
        spawned().kill.mockImplementation(() => true)
        const stopped = backends.stopAll('because the app is closing').then(() => undefined, (error: unknown) => error as Error)
        await vi.advanceTimersByTimeAsync(10_000)
        expect((await stopped)?.message).toBe('The processes of finance did not end within 10 seconds, so the app left its files as they were')

        vi.useRealTimers()
        const leftovers = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        void leftovers.call('media', 'backend.cjs', 'list', {}).catch(() => {})
        spawned(1)
        endLeftovers.mockRejectedValueOnce(new Error('1 processes that the backend started were still running after 10000 ms'))
        await expect(leftovers.stopAll('because the app is closing')).rejects.toThrow('The processes of media did not end within 10 seconds')
    })

    it('ends what a backend started when it crashes', async () => {
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        void backends.call('finance', 'backend.cjs', 'list', {}).catch(() => {})
        spawned().emit('exit', 1)
        await vi.waitFor(() => expect(ends()[0]).toHaveBeenCalledWith(10_000))
    })

    it('leaves the other modules running while one is stopped', async () => {
        const backends = new ModuleBackends('host.js', dataRoot(), dataRoot(), dataRoot(), join(tmpdir(), 'no-processes'), () => {}, contain, endLeftovers)
        let finish = () => {}
        const task = backends.whileStopped(['finance'], 'because its data was imported', () => new Promise<void>((resolve) => (finish = resolve)))
        const call = backends.call('notes', 'backend.cjs', 'list', {})
        answer(spawned(), [])
        await expect(call).resolves.toEqual([])
        finish()
        await task
    })
})