// How the page lists the library, which items a search finds, in which order and a page at a time, and
// what it says of them, see library-section.tsx.
import { sizeOf } from './downloads'
import type { LibraryFiles, LibraryItem } from './library'

export type SortColumn = 'title' | 'duration' | 'height' | 'size' | 'downloadedAt'
// Named like the values of aria-sort, which the header of the column takes.
export type SortDirection = 'ascending' | 'descending'

export interface Sort {
    column: SortColumn
    direction: SortDirection
}

// The last download comes first.
export const DEFAULT_SORT: Sort = { column: 'downloadedAt', direction: 'descending' }

// The sort after a click on the header of a column. A second click on the same column turns the
// order around. Another column starts from A to Z for titles, and from the longest, the best, the
// largest or the last for the rest.
export function nextSort(current: Sort, column: SortColumn): Sort {
    if (current.column === column) return { column, direction: current.direction === 'ascending' ? 'descending' : 'ascending' }
    return { column, direction: column === 'title' ? 'ascending' : 'descending' }
}

// What each column of numbers sorts by. An audio has no picture, which puts it under every video.
const NUMBERS: Record<'duration' | 'height' | 'size', (item: LibraryItem) => number | null> = {
    duration: (item) => item.duration,
    height: (item) => (item.kind === 'audio' ? 0 : item.height),
    size: (item) => item.size,
}

// A sorted copy, whose titles follow the language of the locale. What is not known of an item puts it
// last either way, and among those that tie the last one noted comes first.
export function sortItems(items: readonly LibraryItem[], { column, direction }: Sort, locale: string): LibraryItem[] {
    const sign = direction === 'ascending' ? 1 : -1
    const collator = new Intl.Collator(locale, { numeric: true })
    const compare = (a: LibraryItem, b: LibraryItem) => {
        if (column === 'title') return sign * collator.compare(a.title, b.title)
        // Dates and times in one form and one zone, which sort like text.
        if (column === 'downloadedAt') return sign * (Number(a.downloadedAt > b.downloadedAt) - Number(a.downloadedAt < b.downloadedAt))
        const [first, second] = [NUMBERS[column](a), NUMBERS[column](b)]
        if (first === null || second === null) return Number(first === null) - Number(second === null)
        return sign * (first - second)
    }
    return items.toSorted((a, b) => compare(a, b) || b.id - a.id)
}

// The items whose title or channel holds each word of the search, in any order, without minding case
// or accents, or all of them for a search without words.
export function searchItems(items: readonly LibraryItem[], query: string): readonly LibraryItem[] {
    const words = plain(query).match(/\S+/g) ?? []
    if (words.length === 0) return items
    return items.filter(({ title, channel }) => {
        // A channel that is null is joined as nothing.
        const text = plain([title, channel].join('\n'))
        return words.every((word) => text.includes(word))
    })
}

// Text without accents and in capitals, which small letters that differ can share, like ß and ss, and
// with the forms of a letter that only look different, like the wide ones of Japanese, as the plain
// letter. A mark outside this range is no accent and makes another letter, like the one that tells ga
// from ka in Japanese.
function plain(text: string): string {
    return text.normalize('NFKD').replace(/[\u0300-\u036f]/g, '').toUpperCase()
}

export const PAGE_SIZE = 100

// The items of a page, counted from 0, or of the last one when there are fewer pages than that.
export function pageOf<T>(items: readonly T[], page: number): { items: T[]; page: number; pages: number } {
    const pages = Math.max(1, Math.ceil(items.length / PAGE_SIZE))
    const current = Math.min(page, pages - 1)
    return { items: items.slice(current * PAGE_SIZE, (current + 1) * PAGE_SIZE), page: current, pages }
}

// Which of the items a page has, like 1 to 100 of 1,234.
export function rangeOf(page: number, total: number, locale: string): string {
    const last = Math.min((page + 1) * PAGE_SIZE, total)
    return `${numberIn(page * PAGE_SIZE + 1, locale)} to ${numberIn(last, locale)} of ${numberIn(total, locale)}`
}

// How many of the items a search found, like 12 of 1,234 found.
export function foundOf(count: number, total: number, locale: string): string {
    return `${numberIn(count, locale)} of ${numberIn(total, locale)} found`
}

// A count the way the system's regional format writes it, with the digits 0 to 9.
function numberIn(count: number, locale: string): string {
    return new Intl.NumberFormat(locale, { numberingSystem: 'latn' }).format(count)
}

// Like 1080p, or nothing for a video whose height Media does not know.
export function qualityOf({ kind, height }: LibraryItem): string {
    if (kind === 'audio') return 'Audio'
    return height ? `${height}p` : ''
}

// The day of the download where the user is, in the system's regional format, with the digits 0 to 9.
export function dayOf({ downloadedAt }: LibraryItem, locale: string): string {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', numberingSystem: 'latn' }).format(new Date(downloadedAt))
}

// What the library holds, like 128 videos, 1 audio file, 84.2 GB. An item from before Media noted its
// kind counts as a video.
export function summaryOf(items: readonly LibraryItem[], locale: string): string {
    const audios = items.filter(({ kind }) => kind === 'audio').length
    const counted = (count: number, name: string) => (count === 0 ? [] : [`${numberIn(count, locale)} ${name}${count === 1 ? '' : 's'}`])
    const size = items.reduce((sum, item) => sum + item.size, 0)
    return [...counted(items.length - audios, 'video'), ...counted(audios, 'audio file'), sizeOf(size, locale)].join(', ')
}

// What to say of an item's file, unless it is in its place.
export type FileState = 'missing' | 'outOfReach' | 'unchecked' | undefined

// Tells of each item whether its file is gone, or out of reach, on its own or with the rest of its
// folder, or was not looked for yet, see LibraryFiles.
export function fileStates(files: LibraryFiles | undefined): (item: LibraryItem) => FileState {
    const missing = new Set(files?.missing)
    const unknown = new Set(files?.unknown)
    const folders = new Map(files?.folders.map(({ folder, state }) => [folder, state]))
    return ({ id, folder }) => {
        const state = folders.get(folder) ?? 'unchecked'
        if (state === 'unchecked') return state
        if (state !== 'there' || unknown.has(id)) return 'outOfReach'
        return missing.has(id) ? 'missing' : undefined
    }
}

export interface Notice {
    folder: string
    text: string
    // Whether it is of the folder chosen, which the user can change.
    isLibrary: boolean
}

// What to say of the folders whose items are out of reach.
export function noticesOf(files: LibraryFiles | undefined, items: readonly LibraryItem[], library: string, locale: string): Notice[] {
    if (!files) return []
    return files.folders.flatMap(({ folder, state }): Notice[] => {
        if (state === 'there' || state === 'unchecked') return []
        const count = items.filter((item) => item.folder === folder).length
        const one = count === 1
        const total = numberIn(count, locale)
        const itsItemsAre = one ? 'its only item is' : `its ${total} items are`
        const isLibrary = folder === library
        const sentences = {
            unreachable: [count === 0 ? `Media cannot reach ${folder}.` : `Media cannot reach ${folder}, so ${itsItemsAre} out of reach for now.`],
            emptied: [one ? `${folder} does not have its only item now.` : `${folder} has none of its ${total} items now.`, `${one ? 'It was' : 'They were'} moved or deleted, or another drive is in its place.`],
            unchosen: [`Media looks at ${folder} only once you choose it on this computer${count === 0 ? '' : `, so ${itsItemsAre} out of reach until then`}.`],
        }[state]
        if (count > 0) sentences.push(`${one ? 'It stays' : 'They stay'} in the library.`)
        if (isLibrary && state === 'unreachable') sentences.push('Connect its drive, or choose another folder.')
        if (isLibrary && state === 'unchosen') sentences.push('Choose it again, or another folder.')
        return [{ folder, isLibrary, text: sentences.join(' ') }]
    })
}
