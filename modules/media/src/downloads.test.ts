import { describe, expect, it } from 'vitest'
import { progressOf, sizeOf, type ActiveDownload } from './downloads'

const download: ActiveDownload = { id: '1', title: 'Me at the zoo', phase: 'downloading', fraction: null, part: null, speed: null, eta: null }

describe('progressOf', () => {
    it('says the phase, and which part of a joined format arrives', () => {
        expect(progressOf(download)).toBe('Downloading')
        expect(progressOf({ ...download, part: { index: 1, count: 2 } })).toBe('Downloading the video (1 of 2)')
        expect(progressOf({ ...download, part: { index: 2, count: 2 } })).toBe('Downloading the audio (2 of 2)')
        expect(progressOf({ ...download, phase: 'processing' })).toBe('Processing')
        expect(progressOf({ ...download, phase: 'finishing' })).toBe('Finishing')
    })

    it('adds how far it got, how fast it arrives and for how long still, as far as it knows them', () => {
        expect(progressOf({ ...download, part: { index: 1, count: 2 }, fraction: 0.456, speed: 2_500_000, eta: 65 })).toBe('Downloading the video (1 of 2) · 46% · 2.5 MB/s · 1:05 left')
        expect(progressOf({ ...download, fraction: 0, speed: 0, eta: 0 })).toBe('Downloading · 0% · 0 bytes/s · 0:00 left')
        expect(progressOf({ ...download, speed: 512 })).toBe('Downloading · 512 bytes/s')
        expect(progressOf({ ...download, eta: 3725 })).toBe('Downloading · 1:02:05 left')
        expect(progressOf({ ...download, phase: 'finishing', fraction: 1 })).toBe('Finishing · 100%')
    })
})

describe('sizeOf', () => {
    it('writes a size the way a person reads it', () => {
        expect([0, 999, 1000, 1_500_000, 2 ** 30, 5e12, 7e15].map(sizeOf)).toEqual(['0 bytes', '999 bytes', '1.0 KB', '1.5 MB', '1.1 GB', '5.0 TB', '7000.0 TB'])
    })
})
