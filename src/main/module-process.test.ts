import { afterEach, describe, expect, it, vi } from 'vitest'
import { findExecutable } from './find-executable'
import { PROCESS_TIMEOUT_MS, spawnContained } from './module-process'
import { ProcessRecords } from './process-records'
import { spawnLinux } from './spawn-linux'
import { spawnWindows } from './spawn-windows'

vi.mock(import('./find-executable'), async (importOriginal) => ({ findExecutable: vi.fn((await importOriginal()).findExecutable) }))
vi.mock(import('./spawn-linux'), () => ({ spawnLinux: vi.fn(async () => ({ pid: 1, exited: Promise.resolve(0), stop: async () => {} })) }))
vi.mock(import('./spawn-windows'), () => ({ spawnWindows: vi.fn(async () => ({ pid: 2, exited: Promise.resolve(0), stop: async () => {} })) }))

afterEach(() => vi.clearAllMocks())

describe('spawnContained', () => {
    it('starts the executable it finds the way of the system, with ten seconds to end it', async () => {
        const records = new ProcessRecords('notes')
        const output = { stdout: () => {} }
        vi.mocked(findExecutable).mockReturnValueOnce('C:\\tools\\tar.exe')
        expect(await spawnContained('tar', ['-x'], output, records, 'win32')).toMatchObject({ pid: 2 })
        expect(findExecutable).toHaveBeenLastCalledWith('tar', 'win32')
        expect(spawnWindows).toHaveBeenCalledExactlyOnceWith('C:\\tools\\tar.exe', ['-x'], output, 10_000)
        vi.mocked(findExecutable).mockReturnValueOnce('/usr/bin/tar')
        expect(await spawnContained('tar', ['-x'], output, records, 'linux')).toMatchObject({ pid: 1 })
        expect(findExecutable).toHaveBeenLastCalledWith('tar', 'linux')
        expect(spawnLinux).toHaveBeenCalledExactlyOnceWith('/usr/bin/tar', ['-x'], output, records, 10_000)
        expect(PROCESS_TIMEOUT_MS).toBe(10_000)
    })

    it('rejects when there is no such executable, and starts nothing', async () => {
        await expect(spawnContained('rabbitdock-no-such-tool', [], {}, new ProcessRecords('notes'))).rejects.toThrow('rabbitdock-no-such-tool was not found')
        expect(spawnWindows).not.toHaveBeenCalled()
        expect(spawnLinux).not.toHaveBeenCalled()
    })
})
