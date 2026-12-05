import { describe, expect, it, vi } from 'vitest'
import { endLeftovers } from './backend-containment'
import { endRecorded } from './process-records'

vi.mock(import('./process-records'), () => ({ endRecorded: vi.fn(async () => {}) }))

describe('endLeftovers', () => {
    it('ends what the notes of the module name on Linux', async () => {
        await endLeftovers('notes', 5000, 'linux')
        expect(endRecorded).toHaveBeenCalledExactlyOnceWith('notes', 5000)
    })

    it('has nothing to look for on Windows, where the job of each backend ended its processes', async () => {
        vi.mocked(endRecorded).mockClear()
        await endLeftovers('notes', 5000, 'win32')
        expect(endRecorded).not.toHaveBeenCalled()
    })
})
