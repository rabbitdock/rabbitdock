import { describe, expect, it } from 'vitest'
import type { LibraryFiles, LibraryItem } from './library'
import { dayOf, DEFAULT_SORT, fileStates, foundOf, nextSort, noticesOf, PAGE_SIZE, pageOf, qualityOf, rangeOf, searchItems, sortItems, summaryOf, type Sort } from './library-list'

let nextId = 1
const item = (fields: Partial<LibraryItem> = {}): LibraryItem => ({
    id: nextId++,
    title: 'Me at the zoo',
    channel: 'jawed',
    kind: 'video',
    duration: 19,
    height: 240,
    size: 600_000,
    downloadedAt: '2026-12-21T10:00:00.000Z',
    folder: 'E:\\Videos',
    file: 'Me at the zoo [jNQXAC9IVRw] 240p.mp4',
    ...fields,
})
const titles = (items: readonly LibraryItem[]) => items.map(({ title }) => title)

describe('searchItems', () => {
    const items = [item({ title: 'Receita de Pão de Açúcar', channel: 'Cozinha da Vovó' }), item({ title: 'Ｗｉｄｅ letters', channel: null }), item({ title: 'İstanbul', channel: 'ŁÓDŹ' }), item({ title: 'ガ', channel: 'カ' }), item({ title: 'Straße der Lieder', channel: 'ΟΔΟΣ' })]

    it('finds every word of the search in the title or the channel, in any order, case and accents', () => {
        const found = (query: string) => titles(searchItems(items, query))
        expect(found('acucar')).toEqual(['Receita de Pão de Açúcar'])
        expect(found('  VOVO   pão ')).toEqual(['Receita de Pão de Açúcar'])
        expect(found('pão jawed')).toEqual([])
        expect(found('wide')).toEqual(['Ｗｉｄｅ letters'])
        expect(found('istanbul łódz')).toEqual(['İstanbul'])
        // Small letters that share their capitals are the same.
        expect(found('strasse οδός')).toEqual(['Straße der Lieder'])
        expect(found('null')).toEqual([])
        // A mark that makes another letter, not an accent, stays.
        expect(found('カ')).toEqual(['ガ'])
        expect(found('ガ')).toEqual(['ガ'])
        expect(titles(searchItems([item({ title: 'カ', channel: null })], 'ガ'))).toEqual([])
    })

    it('does not find a word that goes from the end of the title into the channel', () => {
        expect(searchItems([item({ title: 'Me at the zoo', channel: 'jawed' })], 'zoojawed')).toEqual([])
    })

    it('finds every item for a search of nothing', () => {
        expect(searchItems(items, '')).toBe(items)
        expect(searchItems(items, ' \t')).toBe(items)
    })
})

describe('nextSort', () => {
    it('turns the order of the column around, and starts another one with what one looks for first', () => {
        expect(nextSort(DEFAULT_SORT, 'downloadedAt')).toEqual({ column: 'downloadedAt', direction: 'ascending' })
        expect(nextSort({ column: 'downloadedAt', direction: 'ascending' }, 'downloadedAt')).toEqual(DEFAULT_SORT)
        expect(nextSort(DEFAULT_SORT, 'title')).toEqual({ column: 'title', direction: 'ascending' })
        for (const column of ['duration', 'height', 'size'] as const) expect(nextSort(DEFAULT_SORT, column)).toEqual({ column, direction: 'descending' })
        expect(nextSort({ column: 'title', direction: 'descending' }, 'downloadedAt')).toEqual(DEFAULT_SORT)
    })
})

describe('sortItems', () => {
    // The order is the same in whichever order the items come.
    const sorted = (items: LibraryItem[], column: Sort['column'], direction: Sort['direction'], locale = 'en-US') => {
        const result = sortItems(items, { column, direction }, locale)
        expect(sortItems(items.toReversed(), { column, direction }, locale)).toEqual(result)
        return result
    }

    it('sorts by title the way the language does, with the numbers in it as numbers', () => {
        const items = ['Part 10', 'Éclair', 'part 2', 'Zebra', 'eclipse'].map((title) => item({ title }))
        expect(titles(sorted(items, 'title', 'ascending'))).toEqual(['Éclair', 'eclipse', 'part 2', 'Part 10', 'Zebra'])
        expect(titles(sorted(items, 'title', 'descending'))).toEqual(['Zebra', 'Part 10', 'part 2', 'eclipse', 'Éclair'])
        const swedish = ['Ö', 'Z', 'O'].map((title) => item({ title }))
        expect(titles(sorted(swedish, 'title', 'ascending', 'sv-SE'))).toEqual(['O', 'Z', 'Ö'])
        expect(titles(sorted(swedish, 'title', 'ascending', 'de-DE'))).toEqual(['O', 'Ö', 'Z'])
    })

    it('sorts by length, size and the time of the download', () => {
        const items = [
            item({ title: 'a', duration: 60, size: 3, downloadedAt: '2026-12-21T09:00:00.000Z' }),
            item({ title: 'b', duration: 3600, size: 1, downloadedAt: '2026-12-21T10:00:00.000Z' }),
            item({ title: 'c', duration: 5, size: 2, downloadedAt: '2026-11-30T23:00:00.000Z' }),
        ]
        expect(titles(sorted(items, 'duration', 'descending'))).toEqual(['b', 'a', 'c'])
        expect(titles(sorted(items, 'duration', 'ascending'))).toEqual(['c', 'a', 'b'])
        expect(titles(sorted(items, 'size', 'descending'))).toEqual(['a', 'c', 'b'])
        expect(titles(sorted(items, 'downloadedAt', 'descending'))).toEqual(['b', 'a', 'c'])
        expect(titles(sorted(items, 'downloadedAt', 'ascending'))).toEqual(['c', 'a', 'b'])
        // The list that came stays as it was.
        expect(titles(items)).toEqual(['a', 'b', 'c'])
    })

    it('sorts by quality, with every audio under every video, and what is not known last either way', () => {
        const items = [item({ title: 'audio', kind: 'audio', height: null }), item({ title: 'unknown', kind: null, height: null }), item({ title: '1080', height: 1080 }), item({ title: '144', height: 144 }), item({ title: 'none', height: null })]
        expect(titles(sorted(items, 'height', 'descending'))).toEqual(['1080', '144', 'audio', 'none', 'unknown'])
        expect(titles(sorted(items, 'height', 'ascending'))).toEqual(['audio', '144', '1080', 'none', 'unknown'])
        const lengths = [item({ title: 'unknown', duration: null }), item({ title: 'live', duration: 0 }), item({ title: 'long', duration: 9 })]
        expect(titles(sorted(lengths, 'duration', 'ascending'))).toEqual(['live', 'long', 'unknown'])
        expect(titles(sorted(lengths, 'duration', 'descending'))).toEqual(['long', 'live', 'unknown'])
    })

    it('puts the last one noted first among those that tie', () => {
        const items = ['first', 'second', 'third'].map((file) => item({ file }))
        for (const column of ['title', 'duration', 'height', 'size', 'downloadedAt'] as const) {
            for (const direction of ['ascending', 'descending'] as const) expect(sorted(items, column, direction).map(({ file }) => file)).toEqual(['third', 'second', 'first'])
        }
    })
})

describe('pageOf', () => {
    const items = Array.from({ length: 205 }, (_, index) => index)

    it('gives a hundred items a page, and what is left on the last one', () => {
        expect(PAGE_SIZE).toBe(100)
        expect(pageOf(items, 0)).toEqual({ items: items.slice(0, 100), page: 0, pages: 3 })
        expect(pageOf(items, 2)).toEqual({ items: items.slice(200), page: 2, pages: 3 })
        expect(pageOf(items.slice(0, 100), 0).pages).toBe(1)
        expect(pageOf(items.slice(0, 101), 1)).toEqual({ items: [100], page: 1, pages: 2 })
    })

    it('stays on the last page when there are fewer pages than before, and has one also of nothing', () => {
        expect(pageOf(items.slice(0, 150), 2)).toMatchObject({ page: 1, pages: 2 })
        expect(pageOf([], 4)).toEqual({ items: [], page: 0, pages: 1 })
    })

    it('says which of them a page has', () => {
        expect(rangeOf(0, 1234, 'en-US')).toBe('1 to 100 of 1,234')
        expect(rangeOf(12, 1234, 'pt-BR')).toBe('1.201 to 1.234 of 1.234')
        expect(rangeOf(1, 101, 'ar-EG')).toBe('101 to 101 of 101')
    })

    it('says how many a search found', () => {
        expect(foundOf(1200, 12_345, 'en-US')).toBe('1,200 of 12,345 found')
        expect(foundOf(0, 1000, 'pt-BR')).toBe('0 of 1.000 found')
    })
})

describe('what the list says of an item', () => {
    it('says its quality by its height, or that it is an audio, or nothing', () => {
        expect([item(), item({ kind: 'audio', height: null }), item({ height: null }), item({ height: 0 }), item({ kind: null, height: 1080 })].map(qualityOf)).toEqual(['240p', 'Audio', '', '', '1080p'])
    })

    it('says the day it was downloaded here, in the system’s regional format', () => {
        // The tests run in New York, where it is still the day before.
        const late = item({ downloadedAt: '2026-12-21T03:00:00.000Z' })
        expect(dayOf(late, 'en-US')).toBe('Dec 20, 2026')
        expect(dayOf(late, 'pt-BR')).toBe('20 de dez. de 2026')
        expect(dayOf(late, 'ar-EG')).toMatch(/2026/)
    })
})

describe('summaryOf', () => {
    it('counts the videos and the audio files, and what they take on the disk', () => {
        const videos = Array.from({ length: 1234 }, () => item({ size: 1_000_000 }))
        expect(summaryOf(videos, 'en-US')).toBe('1,234 videos, 1.2 GB')
        expect(summaryOf(videos, 'pt-BR')).toBe('1.234 videos, 1,2 GB')
        expect(summaryOf([item({ size: 1500 }), item({ kind: 'audio', size: 500 })], 'en-US')).toBe('1 video, 1 audio file, 2.0 KB')
        expect(summaryOf([item({ kind: 'audio', size: 1 }), item({ kind: 'audio', size: 1 })], 'en-US')).toBe('2 audio files, 2 bytes')
        // One from before Media noted its kind counts as a video, which most are.
        expect(summaryOf([item({ kind: null, size: 0 })], 'ar-EG')).toBe('1 video, 0 bytes')
    })
})

describe('what became of the files', () => {
    const [here, gone, unread, away, bare] = [item(), item(), item(), item({ folder: 'D:\\Old' }), item({ folder: 'F:\\Bare' })]
    const files: LibraryFiles = {
        folders: [{ folder: 'E:\\Videos', state: 'there' }, { folder: 'D:\\Old', state: 'unreachable' }, { folder: 'F:\\Bare', state: 'emptied' }],
        missing: [gone!.id],
        unknown: [unread!.id],
    }

    it('tells a file that is gone from one that is out of reach', () => {
        const nas = item({ folder: '\\\\nas\\videos' })
        const state = fileStates({ ...files, folders: [...files.folders, { folder: '\\\\nas\\videos', state: 'unchosen' }] })
        expect([here!, gone!, unread!, away!, bare!, nas].map(state)).toEqual([undefined, 'missing', 'outOfReach', 'outOfReach', 'outOfReach', 'outOfReach'])
    })

    it('takes no file for one that is there before its folder answered', () => {
        // Neither before the first answer, nor in a folder that is yet to answer, nor in one that the
        // last check did not come to.
        expect(fileStates(undefined)(here!)).toBe('unchecked')
        expect(fileStates({ folders: [], missing: [], unknown: [] })(here!)).toBe('unchecked')
        const waiting = item({ folder: 'G:\\Waits' })
        expect(fileStates({ ...files, folders: [...files.folders, { folder: 'G:\\Waits', state: 'unchecked' }] })(waiting)).toBe('unchecked')
        expect(noticesOf({ ...files, folders: [{ folder: 'G:\\Waits', state: 'unchecked' }] }, [waiting], 'G:\\Waits', 'en-US')).toEqual([])
    })

    it('says of each folder why its items are out of reach, and that they stay', () => {
        const items = [here!, gone!, away!, bare!, item({ folder: 'F:\\Bare' })]
        expect(noticesOf(files, items, 'E:\\Videos', 'en-US')).toEqual([
            { folder: 'D:\\Old', text: 'Media cannot reach D:\\Old, so its only item is out of reach for now. It stays in the library.', isLibrary: false },
            { folder: 'F:\\Bare', text: 'F:\\Bare has none of its 2 items now. They were moved or deleted, or another drive is in its place. They stay in the library.', isLibrary: false },
        ])
    })

    it('says of the library what to do about it, also when it has no items', () => {
        const unreachable = { ...files, missing: [], folders: [{ folder: 'E:\\Videos', state: 'unreachable' as const }] }
        expect(noticesOf(unreachable, [], 'E:\\Videos', 'en-US')).toEqual([{ folder: 'E:\\Videos', text: 'Media cannot reach E:\\Videos. Connect its drive, or choose another folder.', isLibrary: true }])
        expect(noticesOf(unreachable, [here!, gone!], 'E:\\Videos', 'en-US')).toEqual([
            { folder: 'E:\\Videos', text: 'Media cannot reach E:\\Videos, so its 2 items are out of reach for now. They stay in the library. Connect its drive, or choose another folder.', isLibrary: true },
        ])
        const emptied = { ...unreachable, folders: [{ folder: 'E:\\Videos', state: 'emptied' as const }] }
        expect(noticesOf(emptied, [here!], 'E:\\Videos', 'en-US')).toEqual([
            { folder: 'E:\\Videos', text: 'E:\\Videos does not have its only item now. It was moved or deleted, or another drive is in its place. It stays in the library.', isLibrary: true },
        ])
    })

    it('says of a folder that the user did not choose here that Media waits for that', () => {
        const unchosen: LibraryFiles = { ...files, missing: [], unknown: [], folders: [{ folder: 'E:\\Videos', state: 'unchosen' }] }
        const text = (count: number, library: string, locale = 'en-US') => noticesOf(unchosen, Array.from({ length: count }, () => item()), library, locale)[0]!.text
        expect(text(0, 'E:\\Videos')).toBe('Media looks at E:\\Videos only once you choose it on this computer. Choose it again, or another folder.')
        expect(text(1, 'E:\\Videos')).toBe('Media looks at E:\\Videos only once you choose it on this computer, so its only item is out of reach until then. It stays in the library. Choose it again, or another folder.')
        // One from before has nothing to do about it here, see library-section.tsx.
        expect(text(1234, 'F:\\', 'pt-BR')).toBe('Media looks at E:\\Videos only once you choose it on this computer, so its 1.234 items are out of reach until then. They stay in the library.')
    })

    it('says nothing before Media looked, nor when every folder has its items', () => {
        expect(noticesOf(undefined, [here!], 'E:\\Videos', 'en-US')).toEqual([])
        expect(noticesOf({ ...files, folders: [{ folder: 'E:\\Videos', state: 'there' }] }, [here!, gone!, unread!], 'E:\\Videos', 'en-US')).toEqual([])
    })
})
