import { describe, expect, it } from 'vitest'
import { fileName } from './naming'

describe('fileName', () => {
    it('names a video by its title, its id and its resolution, and an audio, which has none, by its title and id', () => {
        expect(fileName('Me at the zoo', 'jNQXAC9IVRw', 240, 'mp4')).toBe('Me at the zoo [jNQXAC9IVRw] 240p.mp4')
        expect(fileName('Me at the zoo', 'jNQXAC9IVRw', null, 'm4a')).toBe('Me at the zoo [jNQXAC9IVRw].m4a')
        expect(fileName('Me at the zoo', '', 240, 'mp4')).toBe('Me at the zoo 240p.mp4')
    })

    it('numbers a name that is taken, from 2', () => {
        expect([1, 2, 3].map((attempt) => fileName('Me at the zoo', 'jNQXAC9IVRw', 240, 'mp4', attempt))).toEqual([
            'Me at the zoo [jNQXAC9IVRw] 240p.mp4',
            'Me at the zoo [jNQXAC9IVRw] 240p (2).mp4',
            'Me at the zoo [jNQXAC9IVRw] 240p (3).mp4',
        ])
    })

    it('writes what Windows refuses as its look-alike, control characters as spaces, and drops the dots and spaces of the end', () => {
        expect(fileName('A/B: "C" <D> E|F? G* H\\I', 'a/b', null, 'm4a')).toBe('A⧸B： ＂C＂ ＜D＞ E｜F？ G＊ H⧹I [a⧸b].m4a')
        expect(fileName('  Line\tone\n\nline\x7ftwo\x85three\x00  ', 'x', null, 'm4a')).toBe('Line one line two three [x].m4a')
        expect(fileName('The end. . .  ', 'x', null, 'm4a')).toBe('The end [x].m4a')
        expect(fileName(' ... ', '', null, 'm4a')).toBe('Untitled.m4a')
    })

    it('marks a name that Windows keeps for a device, up to its first dot', () => {
        expect(fileName('CON', '', null, 'm4a')).toBe('_CON.m4a')
        expect(fileName('lpt1.notes', 'x', 240, 'mp4')).toBe('_lpt1.notes [x] 240p.mp4')
        expect(fileName('nul .notes', '', null, 'm4a')).toBe('_nul .notes.m4a')
        expect(['Console', 'com0', 'auxiliary', 'Falcon', 'xcom1'].map((title) => fileName(title, '', null, 'm4a'))).toEqual(['Console.m4a', 'com0.m4a', 'auxiliary.m4a', 'Falcon.m4a', 'xcom1.m4a'])
    })

    it('keeps the extension to its letters and digits, in lower case, with or without its dot', () => {
        expect(['MP4', '.webm', 'we/bm', '', 'abcdefghijklmnop'].map((ext) => fileName('T', '', null, ext))).toEqual(['T.mp4', 'T.webm', 'T.webm', 'T.bin', 'T.abcdefghij'])
    })

    it('cuts a long title to whole characters, so that the name takes at most 240 bytes', () => {
        const name = fileName('ç'.repeat(200) + '🐇'.repeat(50), 'jNQXAC9IVRw', 1080, 'mp4', 12)
        expect(Buffer.byteLength(name)).toBeLessThanOrEqual(240)
        expect(Buffer.byteLength(name)).toBeGreaterThan(236)
        expect(name).toMatch(/^ç+ \[jNQXAC9IVRw\] 1080p \(12\)\.mp4$/)
        expect(fileName('🐇'.repeat(100), '', null, 'm4a')).toBe(`${'🐇'.repeat(59)}.m4a`)
        // An id is cut too, so that the title keeps its room.
        expect(fileName('T', 'i'.repeat(50), null, 'm4a')).toBe(`T [${'i'.repeat(32)}].m4a`)
        expect(fileName('Ends here.  and more', '', null, 'm4a')).toBe('Ends here. and more.m4a')
    })
})
