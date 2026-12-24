import { mkdirSync, mkdtempSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { LibraryFiles } from '../library'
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

// The files of a library as the backend sets them up, with what each check found, the last at the end.
function files(changes: Partial<FilesOptions> = {}) {
    const found: LibraryFiles[] = []
    const options: FilesOptions = { items: () => [], library: () => null, isAppFolder: () => false, mayLookAt: () => true, emit: (next) => found.push(next), ...changes }
    return { found, options, library: createLibraryFiles(options) }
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

const nothing: LibraryFiles = { missing: [], unknown: [], folders: [], appFolder: null }
const listed = (...names: string[]): Listed[] => names.map((name) => ({ name, isFile: () => true }))
// What lstat says of a path.
const kind = (is: 'file' | 'link' | 'folder') => ({ isFile: () => is === 'file', isSymbolicLink: () => is === 'link' })

describe('createLibraryFiles', () => {
    it('says which items have their file gone from a folder that still has others of them', async () => {
        const place = folder('a.mp4', 'c.mp4')
        // A folder in the place of the file is not the file.
        mkdirSync(join(place, 'd.mp4'))
        const { library, found } = files({ items: () => itemsOf([place, 'a.mp4'], [place, 'b.mp4'], [place, 'c.mp4'], [place, 'd.mp4']) })
        // What was found before, which is nothing yet, while the check goes on in the background.
        expect(library.check()).toEqual(nothing)
        await vi.waitFor(() => expect(found).toEqual([{ ...nothing, missing: [2, 4] }]))
        expect(library.check()).toEqual({ ...nothing, missing: [2, 4] })
    })

    it('says that the items of a folder that is not there are out of reach, and never that they are missing', async () => {
        const place = folder('a.mp4')
        const gone = join(place, 'gone')
        const { library, found } = files({ items: () => itemsOf([place, 'a.mp4'], [gone, 'b.mp4'], [gone, 'c.mp4'], [join(place, 'a.mp4'), 'd.mp4']) })
        library.check()
        await vi.waitFor(() => expect(found).toHaveLength(3))
        expect(found.at(-1)!.missing).toEqual([])
        // Also a file in the place of the folder.
        expect(found.at(-1)!.folders.toSorted((a, b) => b.folder.localeCompare(a.folder))).toEqual([
            { folder: gone, state: 'unreachable' },
            { folder: join(place, 'a.mp4'), state: 'unreachable' },
        ])
    })

    it('takes a folder with none of its items for another one, like where no drive is mounted, or another drive is', async () => {
        const [bare, other] = [folder(), folder('another.mp4')]
        const { library, found } = files({ items: () => itemsOf([bare, 'a.mp4'], [other, 'b.mp4'], [other, 'c.mp4']) })
        library.check()
        await vi.waitFor(() => expect(found).toHaveLength(2))
        expect(found.at(-1)).toEqual({ ...nothing, folders: expect.arrayContaining([{ folder: bare, state: 'emptied' }, { folder: other, state: 'emptied' }]) })
        expect(found.at(-1)!.folders).toHaveLength(2)
        // One of them back in its place tells that the folder is theirs, and the other is gone.
        renameSync(join(other, 'another.mp4'), join(other, 'c.mp4'))
        library.check()
        await vi.waitFor(() => expect(found).toHaveLength(4))
        expect(found.at(-1)).toEqual({ ...nothing, missing: [2], folders: [{ folder: bare, state: 'emptied' }] })
    })

    it('asks for a file that the folder does not list as one, like a name in another case, or what is no link after all', async () => {
        const place = folder()
        // Node lists every reparse point of Windows as a link, also one that lstat then calls a file.
        const list = async () => [...listed('a.mp4', 'B.MP4'), { name: 'c.mp4', isFile: () => false }]
        const lstat = vi.fn(async (path: string) => kind(path === join(place, 'd.mp4') ? 'folder' : 'file'))
        const { library, found } = files({ items: () => itemsOf([place, 'a.mp4'], [place, 'b.mp4'], [place, 'c.mp4'], [place, 'd.mp4']), list, lstat })
        library.check()
        await vi.waitFor(() => expect(found).toEqual([{ ...nothing, missing: [4] }]))
        expect(lstat.mock.calls).toEqual([[join(place, 'b.mp4')], [join(place, 'c.mp4')], [join(place, 'd.mp4')]])
    })

    it('calls a file neither there nor gone when the system fails to read it', async () => {
        const place = folder()
        const errors: Record<string, string | undefined> = { 'b.mp4': 'ENOENT', 'c.mp4': 'EACCES', 'd.mp4': 'ENOTDIR', 'e.mp4': 'EIO', 'f.mp4': undefined }
        const lstat = async (path: string) => Promise.reject(Object.assign(new Error('no'), { code: errors[path.slice(-5)] }))
        const { library, found } = files({ items: () => itemsOf(...['a.mp4', ...Object.keys(errors)].map((file): [string, string] => [place, file])), list: async () => listed('a.mp4'), lstat })
        library.check()
        await vi.waitFor(() => expect(found).toEqual([{ ...nothing, missing: [2, 4], unknown: [3, 5, 6] }]))
        expect(library.check()).toEqual({ ...nothing, missing: [2, 4], unknown: [3, 5, 6] })
    })

    it('follows no link in the place of a file, which can lead to another computer', async () => {
        const place = folder('a.mp4')
        // Junctions on Windows, where only some may make links to files, the last of them to nothing.
        symlinkSync(folder(), join(place, 'b.mp4'), 'junction')
        symlinkSync(join(place, 'gone'), join(place, 'c.mp4'), 'junction')
        const { library, found } = files({ items: () => itemsOf([place, 'a.mp4'], [place, 'b.mp4'], [place, 'c.mp4'], [place, 'd.mp4']) })
        library.check()
        await vi.waitFor(() => expect(found).toEqual([{ ...nothing, missing: [4], unknown: [2, 3] }]))
    })

    it('calls no item of a folder missing when it finds none of them there and cannot tell of one', async () => {
        const place = folder()
        const lstat = async (path: string) => (path.endsWith('b.mp4') ? kind('link') : kind('folder'))
        const { library, found } = files({ items: () => itemsOf([place, 'a.mp4'], [place, 'b.mp4'], [place, 'c.mp4']), lstat })
        library.check()
        await vi.waitFor(() => expect(found).toEqual([{ ...nothing, unknown: [1, 2, 3] }]))
    })

    it('looks for no folder that this system has no such path for, like one from data of another', async () => {
        const list = vi.fn(async () => listed('a.mp4'))
        const foreign = process.platform === 'win32' ? 'videos' : 'E:\\Videos'
        const { library, found } = files({ items: () => itemsOf([foreign, 'a.mp4']), list })
        library.check()
        await vi.waitFor(() => expect(found).toEqual([{ ...nothing, folders: [{ folder: foreign, state: 'unreachable' }] }]))
        expect(list).not.toHaveBeenCalled()
    })

    it('checks the library also without items, and nothing before one is chosen', async () => {
        const { library, found, options } = files()
        library.check()
        await vi.waitFor(() => expect(library.check()).toEqual(nothing))
        expect(found).toEqual([])
        const place = folder()
        options.library = () => place
        library.check()
        await vi.waitFor(() => expect(found).toEqual([nothing]))
        options.library = () => join(place, 'gone')
        library.check()
        await vi.waitFor(() => expect(found.at(-1)).toEqual({ ...nothing, folders: [{ folder: join(place, 'gone'), state: 'unreachable' }] }))
    })

    it('says that the library is among the app’s folders, until another one is chosen', async () => {
        const [place, other] = [folder('a.mp4'), folder('b.mp4')]
        const isAppFolder = vi.fn(() => true)
        const { library, found, options } = files({ items: () => itemsOf([place, 'a.mp4'], [other, 'b.mp4']), library: () => place, isAppFolder })
        library.check()
        await vi.waitFor(() => expect(found).toHaveLength(2))
        expect(found.at(-1)).toEqual({ ...nothing, appFolder: place })
        // Only the library takes new files, so it asks of no other folder.
        expect(isAppFolder).toHaveBeenCalledExactlyOnceWith(place)
        // It still says so while it looks again.
        expect(library.check()).toEqual({ ...nothing, appFolder: place })
        await vi.waitFor(() => expect(found).toHaveLength(4))
        // One that does not answer is not asked about more, since that would wait on it too.
        const gone = join(place, 'gone')
        options.library = () => gone
        expect(library.check()).toEqual(nothing)
        await vi.waitFor(() => expect(found).toHaveLength(7))
        expect(found.at(-1)).toEqual({ ...nothing, folders: [{ folder: gone, state: 'unreachable' }] })
        expect(isAppFolder).toHaveBeenCalledTimes(2)
        // One that answers is, also with none of its items.
        const bare = folder()
        options.items = () => itemsOf([bare, 'a.mp4'])
        options.library = () => bare
        library.check()
        await vi.waitFor(() => expect(found.at(-1)).toEqual({ ...nothing, folders: [{ folder: bare, state: 'emptied' }], appFolder: bare }))
    })

    it('does not look at a folder on another computer before the user chooses one there', async () => {
        const place = folder('a.mp4')
        const [list, isAppFolder] = [vi.fn(async () => listed('a.mp4')), vi.fn(() => true)]
        const mayLookAt = vi.fn(() => false)
        const { library, found, options } = files({ items: () => itemsOf([place, 'a.mp4'], [place, 'b.mp4']), library: () => place, isAppFolder, mayLookAt, list })
        library.check()
        await vi.waitFor(() => expect(found).toEqual([{ ...nothing, folders: [{ folder: place, state: 'unchosen' }] }]))
        expect(mayLookAt).toHaveBeenCalledExactlyOnceWith(place)
        expect(list).not.toHaveBeenCalled()
        expect(isAppFolder).not.toHaveBeenCalled()
        options.mayLookAt = () => true
        library.check()
        await vi.waitFor(() => expect(found.at(-1)).toEqual({ ...nothing, missing: [2], appFolder: place }))
    })

    it('reads two folders at once at most, and one file of a folder at a time', async () => {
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
        const lstat = () => counted(async () => kind('file'))
        const { library, found } = files({ items: () => itemsOf(...names.flatMap((name): [string, string][] => [[name, 'a.mp4'], [name, 'b.mp4'], [name, 'c.mp4']])), list, lstat })
        library.check()
        await vi.waitFor(() => expect([...readings.keys()]).toEqual(names.slice(0, 2)))
        // The one that ends gives its turn to the next.
        readings.get(names[1]!)!.end(listed('a.mp4'))
        await vi.waitFor(() => expect([...readings.keys()]).toEqual(names.slice(0, 3)))
        readings.get(names[0]!)!.end(listed('a.mp4'))
        await vi.waitFor(() => expect(readings.size).toBe(4))
        readings.get(names[2]!)!.end(listed('a.mp4'))
        readings.get(names[3]!)!.fail(new Error('gone'))
        await vi.waitFor(() => expect(found).toHaveLength(4))
        expect(found.at(-1)).toEqual({ ...nothing, folders: [{ folder: names[3], state: 'unreachable' }] })
        expect(most).toBe(2)
        expect(reading).toBe(0)
    })

    it('gives up on a folder that does not answer in ten seconds, tells of the others meanwhile, and looks again once it answers', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const [slow, fast] = ['slow', 'fast'].map((name) => join(tmpdir(), name))
        const first = held<Listed[]>()
        const list = vi.fn(async (place: string) => (place === slow && list.mock.calls.filter(([name]) => name === slow).length === 1 ? first.reading : listed('a.mp4')))
        const { library, found } = files({ items: () => itemsOf([slow!, 'a.mp4'], [fast!, 'a.mp4']), list })
        library.check()
        await vi.advanceTimersByTimeAsync(9_999)
        expect(found).toEqual([nothing])
        await vi.advanceTimersByTimeAsync(1)
        expect(found.at(-1)).toEqual({ ...nothing, folders: [{ folder: slow, state: 'unreachable' }] })
        // A check in the meantime starts no other reading of it.
        library.check()
        await vi.advanceTimersByTimeAsync(0)
        expect(found.at(-1)).toEqual({ ...nothing, folders: [{ folder: slow, state: 'unreachable' }] })
        expect(list.mock.calls.map(([place]) => place)).toEqual([slow, fast, fast])
        // It was only slow, like a drive that had to start turning.
        first.end(listed('a.mp4'))
        await vi.advanceTimersByTimeAsync(0)
        expect(found.at(-1)).toEqual(nothing)
        expect(list.mock.calls.filter(([place]) => place === slow)).toHaveLength(2)
        // Nothing is left that would wake the backend later.
        expect(vi.getTimerCount()).toBe(0)
    })

    it('gives up on a folder whose file does not answer, without asking for the rest of them', async () => {
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
        const place = join(tmpdir(), 'half')
        const stuck = held<ReturnType<typeof kind>>()
        const lstat = vi.fn(() => stuck.reading)
        const { library, found } = files({ items: () => itemsOf([place, 'a.mp4'], [place, 'b.mp4'], [place, 'c.mp4']), list: async () => listed('a.mp4'), lstat })
        library.check()
        await vi.advanceTimersByTimeAsync(10_000)
        expect(found).toEqual([{ ...nothing, folders: [{ folder: place, state: 'unreachable' }] }])
        expect(lstat).toHaveBeenCalledOnce()
        lstat.mockResolvedValue(kind('folder'))
        stuck.fail(new Error('late'))
        await vi.advanceTimersByTimeAsync(0)
        expect(found.at(-1)).toEqual({ ...nothing, missing: [2, 3] })
    })

    it('checks once more for all that ask while it checks, with the items of then', async () => {
        const place = folder('a.mp4')
        const first = held<Listed[]>()
        const list = vi.fn(async () => (list.mock.calls.length === 1 ? first.reading : listed('a.mp4')))
        let items = itemsOf([place, 'a.mp4'])
        const { library, found } = files({ items: () => items, list })
        library.check()
        library.check()
        library.check()
        items = itemsOf([place, 'a.mp4'], [place, 'b.mp4'])
        first.end(listed('a.mp4'))
        await vi.waitFor(() => expect(found.at(-1)).toEqual({ ...nothing, missing: [2] }))
        expect(list).toHaveBeenCalledTimes(2)
    })

    it('forgets a folder that has no items left, and what a check that fails would leave running', async () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const place = folder('a.mp4')
        const gone = join(place, 'gone')
        const { library, found, options } = files({ items: () => itemsOf([place, 'a.mp4'], [gone, 'b.mp4']) })
        library.check()
        await vi.waitFor(() => expect(found).toHaveLength(2))
        expect(library.check().folders).toEqual([{ folder: gone, state: 'unreachable' }])
        await vi.waitFor(() => expect(found).toHaveLength(4))
        options.items = vi.fn(() => itemsOf([place, 'a.mp4'])).mockImplementationOnce(() => {
            throw new Error('database is locked')
        })
        library.check()
        // The one asked for meanwhile still comes after it.
        library.check()
        await vi.waitFor(() => expect(found.at(-1)).toEqual(nothing))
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
