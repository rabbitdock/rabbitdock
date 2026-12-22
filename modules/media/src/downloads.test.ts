import { describe, expect, it } from 'vitest'
import { progressOf, sizeOf, type ActiveDownload } from './downloads'

const download: ActiveDownload = { id: '1', title: 'Me at the zoo', phase: 'downloading', fraction: null, part: null, speed: null, eta: null }

describe('progressOf', () => {
    it('says the phase, and which part of a joined format arrives', () => {
        expect(progressOf(download, 'en-US')).toBe('Downloading')
        expect(progressOf({ ...download, part: { index: 1, count: 2 } }, 'en-US')).toBe('Downloading the video (1 of 2)')
        expect(progressOf({ ...download, part: { index: 2, count: 2 } }, 'en-US')).toBe('Downloading the audio (2 of 2)')
        expect(progressOf({ ...download, phase: 'processing' }, 'en-US')).toBe('Processing')
        expect(progressOf({ ...download, phase: 'finishing' }, 'en-US')).toBe('Finishing')
    })

    it('adds how far it got, how fast it arrives and for how long still, as far as it knows them', () => {
        expect(progressOf({ ...download, part: { index: 1, count: 2 }, fraction: 0.456, speed: 2_500_000, eta: 65 }, 'en-US')).toBe('Downloading the video (1 of 2) · 46% · 2.5 MB/s · 1:05 left')
        expect(progressOf({ ...download, fraction: 0, speed: 0, eta: 0 }, 'en-US')).toBe('Downloading · 0% · 0 bytes/s · 0:00 left')
        expect(progressOf({ ...download, speed: 512 }, 'en-US')).toBe('Downloading · 512 bytes/s')
        expect(progressOf({ ...download, eta: 3725 }, 'en-US')).toBe('Downloading · 1:02:05 left')
        expect(progressOf({ ...download, phase: 'finishing', fraction: 1 }, 'en-US')).toBe('Finishing · 100%')
        expect(progressOf({ ...download, speed: 2_500_000 }, 'pt-BR')).toBe('Downloading · 2,5 MB/s')
    })
})

describe('sizeOf', () => {
    it('writes a size the way a person reads it', () => {
        expect([0, 999, 1000, 1_500_000, 2 ** 30, 5e12, 7e15].map((bytes) => sizeOf(bytes))).toEqual(['0 bytes', '999 bytes', '1.0 KB', '1.5 MB', '1.1 GB', '5.0 TB', '7000.0 TB'])
        expect([999, 1_500_000, 7e15].map((bytes) => sizeOf(bytes, 'pt-BR'))).toEqual(['999 bytes', '1,5 MB', '7000,0 TB'])
        expect(sizeOf(1_500_000, 'ar-EG')).toMatch(/^1.5 MB$/)
    })
})
