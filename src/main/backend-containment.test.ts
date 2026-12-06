import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { endAllLeftovers, endLeftovers } from './backend-containment'
import { endRecorded } from './process-records'

vi.mock(import('./process-records'), () => ({ endRecorded: vi.fn(async () => {}) }))

const folders: string[] = []

afterEach(() => {
    vi.mocked(endRecorded).mockReset().mockResolvedValue(undefined)
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

// A folder of notes with a folder for each module given.
function root(...ids: string[]): string {
    const path = mkdtempSync(join(tmpdir(), 'rabbitdock-leftovers-'))
    folders.push(path)
    for (const id of ids) mkdirSync(join(path, id))
    return path
}

describe('endLeftovers', () => {
    it('ends what the notes of the module name on Linux', async () => {
        await endLeftovers('notes', 5000, 'linux')
        expect(endRecorded).toHaveBeenCalledExactlyOnceWith('notes', 5000)
    })

    it('has nothing to look for on Windows, where the job of each backend ended its processes', async () => {
        await endLeftovers('notes', 5000, 'win32')
        expect(endRecorded).not.toHaveBeenCalled()
    })
})

describe('endAllLeftovers', () => {
    it('ends what the notes of every module name on Linux', async () => {
        const notes = root('finance', 'media')
        await endAllLeftovers(notes, 5000, 'linux')
        expect(vi.mocked(endRecorded).mock.calls.sort()).toEqual([
            [join(notes, 'finance'), 5000],
            [join(notes, 'media'), 5000],
        ])
    })

    it('says which module left processes that did not end', async () => {
        const notes = root('media')
        const stuck = new Error('1 processes that the backend started were still running after 5000 ms')
        vi.mocked(endRecorded).mockRejectedValue(stuck)
        await expect(endAllLeftovers(notes, 5000, 'linux')).rejects.toMatchObject({
            message: 'The processes that media started before the app last closed did not end: 1 processes that the backend started were still running after 5000 ms',
            cause: stuck,
        })
    })

    it('has nothing to end without notes, and rejects when it cannot read them', async () => {
        const notes = root()
        await expect(endAllLeftovers(join(notes, 'missing'), 5000, 'linux')).resolves.toBeUndefined()
        writeFileSync(join(notes, 'file'), '')
        await expect(endAllLeftovers(join(notes, 'file'), 5000, 'linux')).rejects.toThrow(expect.objectContaining({ code: 'ENOTDIR' }))
        expect(endRecorded).not.toHaveBeenCalled()
    })

    it('has nothing to look for on Windows, where the crash of the main process ended its jobs', async () => {
        await endAllLeftovers(root('media'), 5000, 'win32')
        expect(endRecorded).not.toHaveBeenCalled()
    })
})
