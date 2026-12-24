// Looks for the files of the library's items in the background, when the page asks, so that neither
// the list nor a download waits for a drive. It reads each folder once, and asks only for the files
// that the folder does not list. A file is there only when the system says so, and missing only when
// it says that nothing is there and the folder is certainly the one it was in, which another of its
// items being there tells. Of any other the page says that it is out of reach, see LibraryFiles.
import type { Stats } from 'node:fs'
import { lstat, readdir } from 'node:fs/promises'
import { join, posix, win32 } from 'node:path'
import type { FolderState, LibraryFiles } from '../library'

// Node does all the backend's work on files, also that of the downloads, on four threads, and a drive
// that does not answer holds one for as long as the system waits for it. Two folders at once leave
// the downloads the others.
const MAX_AT_ONCE = 2
// How long each reading of a folder may take, first its list and then each file that this does not
// have, before the items of the folder count as out of reach.
const PATIENCE_MS = 10_000
// The errors by which the system says that there is nothing at a path. Any other says nothing of the
// file, like one that may not be read.
const GONE = new Set(['ENOENT', 'ENOTDIR'])

type FileState = 'there' | 'missing' | 'unknown'

// What a folder lists, like fs.Dirent, which says of a link only that it is one.
export interface Listed {
    name: string
    isFile(): boolean
}

interface Placed {
    id: number
    folder: string
    file: string
}

export interface FilesOptions {
    items(): readonly Placed[]
    // The folder chosen, which is checked also without items.
    library(): string | null
    // Whether the user chose a folder on this computer, which Media looks at no other than, see
    // chosen-folders.ts.
    isChosen(folder: string): boolean
    // Hears what is known each time a folder answered, or Media went on without its answer.
    emit(files: LibraryFiles): void
    // How the files are read, which the tests replace. Neither follows a link in the folder.
    list?(folder: string): Promise<readonly Listed[]>
    lstat?(path: string): Promise<Pick<Stats, 'isFile' | 'isSymbolicLink'>>
}

interface Folder {
    state: FolderState
    missing: number[]
    unknown: number[]
}

export function createLibraryFiles(options: FilesOptions) {
    const list = options.list ?? ((folder: string) => readdir(folder, { withFileTypes: true }))
    const kindOf = options.lstat ?? lstat
    // What the last check found of each folder, which stays until the next one finds otherwise.
    const known = new Map<string, Folder>()
    let checking = false
    let again = false
    // The folders being read, MAX_AT_ONCE at most, and those that wait for one of them to end, each of
    // which hears whether its turn came.
    let reading = 0
    const line: ((mayRead: boolean) => void)[] = []
    // Of the folders being read, those with a reading that takes longer than PATIENCE_MS. Nothing can
    // stop it, so each keeps its turn, and is not read again, until it ends.
    const silent = new Set<string>()

    function found(): LibraryFiles {
        return {
            missing: [...known.values()].flatMap(({ missing }) => missing),
            unknown: [...known.values()].flatMap(({ unknown }) => unknown),
            folders: [...known].map(([folder, { state }]) => ({ folder, state })),
        }
    }

    // Starts a check, or has another one follow the one that goes on, since what that one read may
    // have changed, and says what is known until then.
    function check(): LibraryFiles {
        if (checking) again = true
        else void run()
        return found()
    }

    async function run(): Promise<void> {
        checking = true
        try {
            await checkAll()
        } catch (error) {
            console.warn('Media could not look for the files of the library', error)
        }
        checking = false
        if (!again) return
        again = false
        void run()
    }

    async function checkAll(): Promise<void> {
        const library = options.library()
        const folders = new Map<string, Placed[]>(library === null ? [] : [[library, []]])
        for (const item of options.items()) {
            const items = folders.get(item.folder)
            if (items) items.push(item)
            else folders.set(item.folder, [item])
        }
        for (const folder of known.keys()) if (!folders.has(folder)) known.delete(folder)
        // Those that did not answer the last time come last, so that they keep none of the others from
        // its turn, should they not answer again.
        const unanswered = ([folder]: [string, unknown]) => Number(known.get(folder)?.state === 'unreachable')
        const order = [...folders].toSorted((a, b) => unanswered(a) - unanswered(b))
        await Promise.all(
            order.map(async ([folder, items]) => {
                known.set(folder, await look(folder, items))
                options.emit(found())
            }),
        )
    }

    async function look(folder: string, items: readonly Placed[]): Promise<Folder> {
        if (!options.isChosen(folder)) return allOf('unchosen')
        if (silent.has(folder)) return allOf('unreachable')
        if (!(await takeTurn())) return allOf('unchecked')
        try {
            return await read(folder, items)
        } finally {
            // A silent folder has its turn until its reading ends, see patiently.
            if (!silent.has(folder)) endTurn()
        }
    }

    async function read(folder: string, items: readonly Placed[]): Promise<Folder> {
        const listed = await patiently(folder, list(folder).catch(() => undefined))
        if (!listed) return allOf('unreachable')
        const files = new Set(listed.filter((entry) => entry.isFile()).map(({ name }) => name))
        const ids: Record<FileState, number[]> = { there: [], missing: [], unknown: [] }
        for (const { id, file } of items) {
            const state = files.has(file) ? 'there' : await patiently(folder, stateOf(join(folder, file)))
            if (!state) return allOf('unreachable')
            ids[state].push(id)
        }
        const { there, missing, unknown } = ids
        if (there.length > 0 || items.length === 0) return { state: 'there', missing, unknown }
        // Nothing tells that this is still the folder that they went to, so none of them is missing.
        if (unknown.length === 0) return allOf('emptied')
        return { state: 'there', missing: [], unknown: items.map(({ id }) => id) }
    }

    // What became of the file at a path. A link in its place can lead anywhere, also to another
    // computer, so it is not followed, and says nothing of the file. Anything else there, like a
    // folder, took the place of a file that is gone.
    async function stateOf(path: string): Promise<FileState> {
        try {
            const kind = await kindOf(path)
            if (kind.isFile()) return 'there'
            return kind.isSymbolicLink() ? 'unknown' : 'missing'
        } catch (error) {
            return GONE.has((error as NodeJS.ErrnoException).code!) ? 'missing' : 'unknown'
        }
    }

    // Whether a folder may be read, once its turn comes, in the order they came. None may while silent
    // ones hold every turn, which can last for as long as the app runs, so none waits for them.
    async function takeTurn(): Promise<boolean> {
        if (silent.size === MAX_AT_ONCE) return false
        if (reading === MAX_AT_ONCE) return new Promise((resolve) => line.push(resolve))
        reading++
        return true
    }

    function endTurn(): void {
        const next = line.shift()
        if (next) next(true)
        else reading--
    }

    // What a reading of a folder answers, which never rejects, or undefined when it takes longer than
    // PATIENCE_MS. When it ends after all, the folder gives up its turn, and Media checks once more,
    // both for the folder, whose drive may only have taken long to start, and for those that had no
    // turn.
    function patiently<T>(folder: string, answer: Promise<T>): Promise<T | undefined> {
        const late = new Promise<undefined>((resolve) => {
            const timer = setTimeout(() => {
                silent.add(folder)
                if (silent.size === MAX_AT_ONCE) for (const next of line.splice(0)) next(false)
                resolve(undefined)
            }, PATIENCE_MS)
            void answer.then(() => {
                clearTimeout(timer)
                if (!silent.delete(folder)) return
                endTurn()
                check()
            })
        })
        return Promise.race([answer, late])
    }

    return { check }
}

// A folder that says the same of each of its items.
function allOf(state: FolderState): Folder {
    return { state, missing: [], unknown: [] }
}

// The folder of a path and its file, by the rules of the system that wrote it, which for data
// imported from another computer may not be this one. Only a path of Windows starts with anything
// but a slash.
export function placeOf(path: string): { folder: string; file: string } {
    const { dirname, basename } = path.startsWith('/') ? posix : win32
    return { folder: dirname(path), file: basename(path) }
}
