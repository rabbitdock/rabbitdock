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
    it('refuses a call while the module is stopped, without starting it, and takes calls again afterwards', async () => {
        const root = dataRoot()
        const backends = new ModuleBackends('host.js', root, () => {})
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
        const backends = new ModuleBackends('host.js', dataRoot(), () => {})
        const call = backends.call('finance', 'backend.cjs', 'list', {})
        const child = spawned()
        const task = vi.fn(async () => 'done')
        const stopped = backends.whileStopped(['finance'], 'because its module was updated', task)
        expect(child.kill).toHaveBeenCalled()
        await expect(call).rejects.toThrow('The backend of finance stopped because its module was updated')
        await expect(stopped).resolves.toBe('done')
        expect(task).toHaveBeenCalledOnce()
    })

    it('leaves the other modules running while one is stopped', async () => {
        const backends = new ModuleBackends('host.js', dataRoot(), () => {})
        let finish = () => {}
        const task = backends.whileStopped(['finance'], 'because its data was imported', () => new Promise<void>((resolve) => (finish = resolve)))
        const call = backends.call('notes', 'backend.cjs', 'list', {})
        answer(spawned(), [])
        await expect(call).resolves.toEqual([])
        finish()
        await task
    })
})