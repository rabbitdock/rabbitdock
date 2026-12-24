import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { FolderState, LibraryFiles } from '../library'
import { createLibraryFiles, placeOf, type FilesOptions, type Listed } from './library-files'

const folders: string[] = []

afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function folder(...files: string[]): string {
    const path = mkdtempSync(join(tmpdir(), 'rabbitdock-library-'))
    folders.push(path)
    for (const file of files) writeFileSync(join(path, file), file)
    return path
}

// The items by their files, with an id each in that order.
const itemsOf = (...files: [folder: string, file: string][]) => files.map(([place, file], index) => ({ id: index + 1, folder: place, file }))

// What was found, with each folder by its path, since they come in the order that they answered.
interface Found {
    folders: Record<string, FolderState>
    missing: number[]
    unknown: number[]
}
const byPath = ({ folders, missing, unknown }: LibraryFiles): Found => ({ folders: Object.fromEntries(folders.map(({ folder, state }) => [folder, state])), missing, unknown })
// Nothing is missing or unknown unless a test says so.
const seen = (folders: Found['folders'], ids: Partial<Found> = {}): Found => ({ folders, missing: [], unknown: [], ...ids })

// The files of a library as the backend sets them up, with what each check found, the last at the end.
function files(changes: Partial<FilesOptions> = {}) {
    const found: Found[] = []
    const options: FilesOptions = { items: () => [], library: () => null, isChosen: () => true, emit: (next) => found.push(byPath(next)), ...changes }
    const library = createLibraryFiles(options)
    return { found, options, check: () => byPath(library.check()) }
}

// A reading that ends when the test says so.
function held<T>() {
    let end!: (value: T) => void
    let fail!: (error: Error) => void
    const reading = new Promise<T>((resolve, reject) => {
        end = resolve
        fail = reject
    })
    return { reading, end, fail }
}

const listed = (...names: string[]): Listed[] => names.map((name) => ({ name, isFile: () => true }))
// What lstat says of a path.
const kind = (is: 'file' | 'link' | 'folder') => ({ isFile: () => is === 'file', isSymbolicLink: () => is === 'link' })

describe('createLibraryFiles', () => {
    it('says which items have their file gone from a folder that still has others of them', async () => {
        const place = folder('a.mp4', 'c.mp4')
        // A folder in the place of the file is not the file.
        mkdirSync(join(place, 'd.mp4'))
        const { check, found } = files({ items: () => itemsOf([place, 'a.mp4'], [place, 'b.mp4'], [place, 'c.mp4'], [place, 'd.mp4']) })
        // What was found before, which is nothing yet, while the check goes on in the background.
        expect(check()).toEqual(seen({}))
        await vi.waitFor(() => expect(found).toEqual([seen({ [place]: 'there' }, { missing: [2, 4] })]))
        expect(check()).toEqual(seen({ [place]: 'there' }, { missing: [2, 4] }))
    })

    it('says that the items of a folder that is not there are out of reach, and never that they are missing', async () => {
        const place = folder('a.mp4')
        const gone = join(place, 'gone')
        const { check, found } = files({ items: () => itemsOf([place, 'a.mp4'], [gone, 'b.mp4'], [gone, 'c.mp4'], [join(place, 'a.mp4'), 'd.mp4']) })
        check()
        await vi.waitFor(() => expect(found).toHaveLength(3))
        // Also with a file in the place of the folder.
        expect(found.at(-1)).toEqual(seen({ [place]: 'there', [gone]: 'unreachable', [join(place, 'a.mp4')]: 'unreachable' }))
    })

    it('takes a folder with none of its items for another one, like where no drive is mounted, or another drive is', async () => {
        const [bare, other] = [folder(), folder('another.mp4')]
        const { check, found } = files({ items: () => itemsOf([bare, 'a.mp4'], [other, 'b.mp4'], [other, 'c.mp4']) })
        check()
        await vi.waitFor(() => expect(found).toHaveLength(2))
        expect(found.at(-1)).toEqual(seen({ [bare]: 'emptied', [other]: 'emptied' }))
        // One of them back in its place tells that the folder is theirs, and the other is gone.
        renameSync(join(other, 'another.mp4'), join(other, 'c.mp4'))
        check()
        await vi.waitFor(() => expect(found).toHaveLength(4))
        expect(found.at(-1)).toEqual(seen({ [bare]: 'emptied', [other]: 'there' }, { missing: [2] }))
    })

    it('asks for a file that the folder does not list as one, like a name in another case, or what is no link after all', async () => {
        const place = folder()
        // Node lists every reparse point of Windows as a link, also one that lstat then calls a file.
        const list = async () => [...listed('a.mp4', 'B.MP4'), { name: 'c.mp4', isFile: () => false }]
        const lstat = vi.fn(async (path: string) => kind(path === join(place, 'd.mp4') ? 'folder' : 'file'))
        const { check, found } = files({ items: () => itemsOf([place, 'a.mp4'], [place, 'b.mp4'], [place, 'c.mp4'], [place, 'd.mp4']), list, lstat })
        check()
        await vi.waitFor(() => expect(found).toEqual([seen({ [place]: 'there' }, { missing: [4] })]))
        expect(lstat.mock.calls).toEqual([[join(place, 'b.mp4')], [join(place, 'c.mp4')], [join(place, 'd.mp4')]])
    })

    it('calls a file neither there nor gone when the system fails to read it', async () => {
        const place = folder()
        const errors: Record<string, string | undefined> = { 'b.mp4': 'ENOENT', 'c.mp4': 'EACCES', 'd.mp4': 'ENOTDIR', 'e.mp4': 'EIO', 'f.mp4': undefined }
        const lstat = async (path: string) => Promise.reject(Object.assign(new Error('no'), { code: errors[path.slice(-5)] }))
        const { check, found } = files({ items: () => itemsOf(...['a.mp4', ...Object.keys(errors)].map((file): [string, string] => [place, file])), list: async () => listed('a.mp4'), lstat })
        check()
        await vi.waitFor(() => expect(found).toEqual([seen({ [place]: 'there' }, { missing: [2, 4], unknown: [3, 5, 6] })]))
        expect(check()).toEqual(found[0])
    })

    it('follows no link in the place of a file, which can lead to another computer', async () => {
        const place = folder('a.mp4')
        // Junctions on Windows, where only some may make links to files, the last of them to nothing.
        symlinkSync(folder(), join(place, 'b.mp4'), 'junction')
        symlinkSync(join(place, 'gone'), join(place, 'c.mp4'), 'junction')
        const { check, found } = files({ items: () => itemsOf([place, 'a.mp4'], [place, 'b.mp4'], [place, 'c.mp4'], [place, 'd.mp4']) })
        check()
        await vi.waitFor(() => expect(found).toEqual([seen({ [place]: 'there' }, { missing: [4], unknown: [2, 3] })]))
    })

    it('calls no item of a folder missing when it finds none of them there and cannot tell of one', async () => {
        const place = folder()
        const lstat = async (path: string) => (path.endsWith('b.mp4') ? kind('link') : kind('folder'))
        const { check, found } = files({ items: () => itemsOf([place, 'a.mp4'], [place, 'b.mp4'], [place, 'c.mp4']), lstat })
        check()
        await vi.waitFor(() => expect(found).toEqual([seen({ [place]: 'there' }, { unknown: [1, 2, 3] })]))
    })


    it('checks the library also without items, and nothing before one is chosen', async () => {
        const { check, found, options } = files()
        check()
        await vi.waitFor(() => expect(check()).toEqual(seen({})))
        expect(found).toEqual([])
        const place = folder()
        options.library = () => place
        check()
        await vi.waitFor(() => expect(found).toEqual([seen({ [place]: 'there' })]))
        options.library = () => join(place, 'gone')
        check()
        await vi.waitFor(() => expect(found.at(-1)).toEqual(seen({ [join(place, 'gone')]: 'unreachable' })))
    })


    it('looks at no folder before the user chooses it on this computer, also at none of its files', async () => {
        const [place, other] = ['place', 'other'].map((name) => join(tmpdir(), name)) as [string, string]
        const list = vi.fn(async (_place: string) => listed('a.mp4'))
        const lstat = vi.fn(async (_path: string) => kind('folder'))
        const chosen = new Set([place])
        const { check, found } = files({ items: () => itemsOf([place, 'a.mp4'], [other, 'a.mp4'], [other, 'b.mp4']), library: () => other, isChosen: (path) => chosen.has(path), list, lstat })
        check()
        await vi.waitFor(() => expect(found).toHaveLength(2))
        expect(found.at(-1)).toEqual(seen({ [place]: 'there', [other]: 'unchosen' }))
        expect(list.mock.calls).toEqual([[place]])
        expect(lstat).not.toHaveBeenCalled()
        chosen.add(other)
        check()
        await vi.waitFor(() => expect(found).toHaveLength(4))
        expect(found.at(-1)).toEqual(seen({ [place]: 'there', [other]: 'there' }, { missing: [3] }))
    })

    it('reads two folders at once at most, each of them to its end, and one file of a folder at a time', async () => {
        const names = ['/one', '/two', '/three', '/four'].map((name) => join(tmpdir(), name))
        const readings = new Map<string, ReturnType<typeof held<Listed[]>>>()
        let reading = 0
        let most = 0
        const counted = async <T>(read: () => Promise<T>): Promise<T> => {
            most = Math.max(most, ++reading)
            try {
                return await read()
            } finally {
                reading--
            }
        }
        const list = (place: string) =>
            counted(() => {
                readings.set(place, held())
                return readings.get(place)!.reading
            })
        const lstat = vi.fn((_path: string) => counted(async () => kind('file')))
        const { check, found } = files({ items: () => itemsOf(...names.flatMap((name): [string, string][] => [[name, 'a.mp4'], [name, 'b.mp4'], [name, 'c.mp4']])), list, lstat })
        check()
        await vi.waitFor(() => expect([...readings.keys()]).toEqual(names.slice(0, 2)))
        // The one that ends gives its turn to the next, once it has an answer for each of its files, so
        // that one after it that does not answer cannot leave it half read.
        readings.get(names[1]!)!.end(listed('a.mp4'))
        await vi.waitFor(() => expect([...readings.keys()]).toEqual(names.slice(0, 3)))
        expect(lstat.mock.calls).toEqual([[join(names[1]!, 'b.mp4')], [join(names[1]!, 'c.mp4')]])
        readings.get(names[0]!)!.end(listed('a.mp4'))
        await vi.waitFor(() => expect(readings.size).toBe(4))
        readings.get(names[2]!)!.end(listed('a.mp4'))
        readings.get(names[3]!)!.fail(new Error('gone'))
        await vi.waitFor(() => expect(found).toHaveLength(4))
        expect(found.at(-1)).toEqual(seen(Object.fromEntries(names.map((name, index) => [name, index < 3 ? 'there' : 'unreachable']))))
        expect(most).toBe(2)
        expect(reading).toBe(0)
        // The next check has every turn again.
        readings.clear()
        check()
        await vi.waitFor(() => expect(readings.size).toBe(2))
    })

    it('gives up on a folder that does not answer in ten seconds, tells of the others meanwhile, and looks again once it answers', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const [slow, fast, last] = ['slow', 'fast', 'last'].map((name) => join(tmpdir(), name)) as [string, string, string]
        const first = held<Listed[]>()
        const list = vi.fn(async (place: string) => (place === slow && list.mock.calls.filter(([name]) => name === slow).length === 1 ? first.reading : listed('a.mp4')))
        const { check, found } = files({ items: () => itemsOf([slow, 'a.mp4'], [fast, 'a.mp4'], [last, 'a.mp4']), list })
        check()
        await vi.advanceTimersByTimeAsync(9_999)
        // The others go one after the other in the turn that is left.
        expect(found).toEqual([seen({ [fast]: 'there' }), seen({ [fast]: 'there', [last]: 'there' })])
        await vi.advanceTimersByTimeAsync(1)
        expect(found.at(-1)).toEqual(seen({ [fast]: 'there', [last]: 'there', [slow]: 'unreachable' }))
        // A check in the meantime starts no other reading of it.
        check()
        await vi.advanceTimersByTimeAsync(0)
        expect(found.at(-1)).toEqual(seen({ [fast]: 'there', [last]: 'there', [slow]: 'unreachable' }))
        expect(list.mock.calls.map(([place]) => place)).toEqual([slow, fast, last, fast, last])
        // It was only slow, like a drive that had to start turning.
        first.end(listed('a.mp4'))
        await vi.advanceTimersByTimeAsync(0)
        expect(found.at(-1)).toEqual(seen({ [fast]: 'there', [last]: 'there', [slow]: 'there' }))
        expect(list.mock.calls.filter(([place]) => place === slow)).toHaveLength(2)
        // Nothing is left that would wake the backend later.
        expect(vi.getTimerCount()).toBe(0)
    })

    it('has the folders in line wait while only one does not answer, and gives them its turn too should it end', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const names = ['one', 'two', 'three', 'four', 'five'].map((name) => join(tmpdir(), name)) as [string, string, string, string, string]
        const [one, two, three, four, five] = names
        const readings = new Map(names.map((name) => [name, held<Listed[]>()]))
        const list = vi.fn((place: string) => readings.get(place)!.reading)
        const end = async (place: string) => {
            readings.get(place)!.end(listed('a.mp4'))
            await vi.advanceTimersByTimeAsync(0)
        }
        const { check, found } = files({ items: () => itemsOf(...names.map((name): [string, string] => [name, 'a.mp4'])), list })
        check()
        await vi.advanceTimersByTimeAsync(5_000)
        await end(two)
        // The first took too long by now, and the third did not, since it started later.
        await vi.advanceTimersByTimeAsync(5_000)
        expect(found.at(-1)).toEqual(seen({ [one]: 'unreachable', [two]: 'there' }))
        expect(list.mock.calls).toEqual([[one], [two], [three]])
        await end(three)
        expect(list.mock.calls.slice(3)).toEqual([[four]])
        await end(one)
        expect(list.mock.calls.slice(4)).toEqual([[five]])
        await end(four)
        await end(five)
        // With the check that follows an answer that came late.
        expect(found.at(-1)).toEqual(seen(Object.fromEntries(names.map((name) => [name, 'there']))))
        expect(list).toHaveBeenCalledTimes(10)
    })

    it('leaves a folder unchecked while two that do not answer have every turn, however often the page asks, and reads it once one of them ends', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const [one, two, three] = ['one', 'two', 'three'].map((name) => join(tmpdir(), name)) as [string, string, string]
        const stuck = new Map([one, two].map((name) => [name, held<Listed[]>()]))
        const list = vi.fn(async (place: string) => stuck.get(place)?.reading ?? listed('a.mp4'))
        const items = vi.fn(() => itemsOf([one, 'a.mp4'], [two, 'a.mp4'], [three, 'a.mp4']))
        const { check, found } = files({ items, list })
        check()
        await vi.advanceTimersByTimeAsync(9_999)
        expect(found).toEqual([])
        await vi.advanceTimersByTimeAsync(1)
        const waiting = seen({ [one]: 'unreachable', [two]: 'unreachable', [three]: 'unchecked' })
        expect(found.at(-1)).toEqual(waiting)
        // Fifty requests, some of them at once, start no other reading, and leave nothing waiting.
        for (let asked = 1; asked <= 50; asked++) {
            check()
            if (asked % 3 === 0) await vi.advanceTimersByTimeAsync(0)
        }
        await vi.advanceTimersByTimeAsync(60_000)
        expect(found.at(-1)).toEqual(waiting)
        expect(list.mock.calls).toEqual([[one], [two]])
        expect(vi.getTimerCount()).toBe(0)
        // One of them ends, and a single check reads what waited, before that one, which may not answer
        // again.
        items.mockClear()
        const answer = stuck.get(one)!
        stuck.delete(one)
        answer.end(listed('a.mp4'))
        await vi.advanceTimersByTimeAsync(0)
        expect(items).toHaveBeenCalledOnce()
        expect(list.mock.calls.slice(2)).toEqual([[three], [one]])
        expect(found.at(-1)).toEqual(seen({ [one]: 'there', [two]: 'unreachable', [three]: 'there' }))
        // What a check found before does not stand for one that had no turn since.
        stuck.set(one, held())
        check()
        await vi.advanceTimersByTimeAsync(9_999)
        expect(found.at(-1)).toEqual(seen({ [one]: 'there', [two]: 'unreachable', [three]: 'there' }))
        await vi.advanceTimersByTimeAsync(1)
        expect(found.at(-1)).toEqual(waiting)
    })

    it('gives up on a folder whose file does not answer, without asking for the rest of them', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const place = join(tmpdir(), 'half')
        const stuck = held<ReturnType<typeof kind>>()
        const lstat = vi.fn(() => stuck.reading)
        const { check, found } = files({ items: () => itemsOf([place, 'a.mp4'], [place, 'b.mp4'], [place, 'c.mp4']), list: async () => listed('a.mp4'), lstat })
        check()
        await vi.advanceTimersByTimeAsync(10_000)
        expect(found).toEqual([seen({ [place]: 'unreachable' })])
        expect(lstat).toHaveBeenCalledOnce()
        lstat.mockResolvedValue(kind('folder'))
        stuck.fail(new Error('late'))
        await vi.advanceTimersByTimeAsync(0)
        expect(found.at(-1)).toEqual(seen({ [place]: 'there' }, { missing: [2, 3] }))
    })

    it('checks once more for all that ask while it checks, with the items of then', async () => {
        const place = folder('a.mp4')
        const first = held<Listed[]>()
        const list = vi.fn(async () => (list.mock.calls.length === 1 ? first.reading : listed('a.mp4')))
        let items = itemsOf([place, 'a.mp4'])
        const { check, found } = files({ items: () => items, list })
        check()
        check()
        check()
        items = itemsOf([place, 'a.mp4'], [place, 'b.mp4'])
        first.end(listed('a.mp4'))
        await vi.waitFor(() => expect(found.at(-1)).toEqual(seen({ [place]: 'there' }, { missing: [2] })))
        expect(list).toHaveBeenCalledTimes(2)
    })

    it('forgets a folder that has no items left, and what a check that fails would leave running', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const place = folder('a.mp4')
        const gone = join(place, 'gone')
        const { check, found, options } = files({ items: () => itemsOf([place, 'a.mp4'], [gone, 'b.mp4']) })
        check()
        await vi.waitFor(() => expect(found).toHaveLength(2))
        expect(check()).toEqual(seen({ [place]: 'there', [gone]: 'unreachable' }))
        await vi.waitFor(() => expect(found).toHaveLength(4))
        options.items = vi.fn(() => itemsOf([place, 'a.mp4'])).mockImplementationOnce(() => {
            throw new Error('database is locked')
        })
        check()
        // The one asked for meanwhile still comes after it.
        check()
        await vi.waitFor(() => expect(found.at(-1)).toEqual(seen({ [place]: 'there' })))
        expect(warn).toHaveBeenCalledExactlyOnceWith('Media could not look for the files of the library', expect.objectContaining({ message: 'database is locked' }))
    })
})

describe('placeOf', () => {
    it('tells the folder of a path from its file, also in the way of another system', () => {
        expect(placeOf('E:\\Videos\\Me at the zoo [jNQXAC9IVRw] 240p.mp4')).toEqual({ folder: 'E:\\Videos', file: 'Me at the zoo [jNQXAC9IVRw] 240p.mp4' })
        expect(placeOf('E:\\a.mp4')).toEqual({ folder: 'E:\\', file: 'a.mp4' })
        expect(placeOf('\\\\nas\\videos\\a.mp4')).toEqual({ folder: '\\\\nas\\videos\\', file: 'a.mp4' })
        expect(placeOf('/home/me/Videos/a\\b.mp4')).toEqual({ folder: '/home/me/Videos', file: 'a\\b.mp4' })
    })
})
