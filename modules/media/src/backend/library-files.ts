// Looks for the files of the library's items in the background, when the page asks, so that neither
// the list nor a download waits for a drive. It reads each folder once, and asks only for the files
// that the folder does not list. A file is missing only when its folder is certainly the one it was
// in, which another of its items being there tells, see LibraryFiles.
import { readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, posix, win32 } from 'node:path'
import type { LibraryFiles } from '../library'

// Node does all the backend's work on files, also that of the downloads, on four threads, and a drive
// that does not answer holds one for as long as the system waits for it. Two at once leave the
// downloads the others.
const MAX_AT_ONCE = 2
// How long a folder may take to answer before its items count as out of reach.
const PATIENCE_MS = 10_000
// The errors by which the system says that there is nothing at a path. Any other says nothing of the
// file, like one that may not be read.
const GONE = new Set(['ENOENT', 'ENOTDIR'])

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
    isAppFolder(path: string): boolean
    // Whether Media may look at a folder, see computers.ts.
    mayLookAt(path: string): boolean
    // Hears what is known each time a folder answered, or Media gave up on one.
    emit(files: LibraryFiles): void
    // How the files are read, which the tests replace.
    list?(folder: string): Promise<readonly Listed[]>
    isFile?(path: string): Promise<boolean>
}

interface Folder {
    state: 'there' | LibraryFiles['folders'][number]['state']
    missing: number[]
}

export function createLibraryFiles(options: FilesOptions) {
    const list = options.list ?? ((folder: string) => readdir(folder, { withFileTypes: true }))
    const isFile = options.isFile ?? (async (path: string) => (await stat(path)).isFile())
    const turn = turns(MAX_AT_ONCE)
    // What the last check found of each folder, which stays until the next one finds otherwise.
    const known = new Map<string, Folder>()
    let appFolder: string | null = null
    // The folders that still owe an answer that Media gave up on, see ask.
    const silent = new Set<string>()
    let checking = false
    let again = false

    function found(): LibraryFiles {
        return {
            missing: [...known.values()].flatMap(({ missing }) => missing),
            folders: [...known].flatMap(([folder, { state }]) => (state === 'there' ? [] : [{ folder, state }])),
            appFolder,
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
        if (appFolder !== library) appFolder = null
        await Promise.all(
            [...folders].map(async ([folder, items]) => {
                const seen = await look(folder, items)
                known.set(folder, seen)
                // Following the links of a path waits on its drive too, so only of one that answers.
                const answers = seen.state === 'there' || seen.state === 'emptied'
                if (folder === library) appFolder = answers && options.isAppFolder(folder) ? folder : null
                options.emit(found())
            }),
        )
    }

    async function look(folder: string, items: readonly Placed[]): Promise<Folder> {
        const unreachable: Folder = { state: 'unreachable', missing: [] }
        // A path of another system, which imported data can bring, would be read from the folder that
        // the backend runs in.
        if (!isAbsolute(folder) || silent.has(folder)) return unreachable
        if (!options.mayLookAt(folder)) return { state: 'unchosen', missing: [] }
        const listed = await ask(folder, () => list(folder)).catch(() => undefined)
        if (!listed) return unreachable
        const files = new Set(listed.filter((entry) => entry.isFile()).map(({ name }) => name))
        const missing: number[] = []
        for (const { id, file } of items) {
            if (files.has(file)) continue
            const there = await ask(folder, () => isFile(join(folder, file))).catch((error: NodeJS.ErrnoException) => !GONE.has(error.code!))
            if (there === undefined) return unreachable
            if (!there) missing.push(id)
        }
        return items.length > 0 && missing.length === items.length ? { state: 'emptied', missing: [] } : { state: 'there', missing }
    }

    // What read answers, once its turn comes, or undefined when it takes longer than PATIENCE_MS.
    // Nothing can stop it then, so it keeps its turn, and its folder is not asked again, until it
    // ends, which has Media look once more, like at a drive that only took long to start.
    async function ask<T>(folder: string, read: () => Promise<T>): Promise<T | undefined> {
        const endTurn = await turn()
        let timer: NodeJS.Timeout | undefined
        const late = new Promise<undefined>((resolve) => {
            timer = setTimeout(() => {
                silent.add(folder)
                resolve(undefined)
            }, PATIENCE_MS)
        })
        const reading = read()
        const ended = () => {
            clearTimeout(timer)
            endTurn()
            if (silent.delete(folder)) check()
        }
        reading.then(ended, ended)
        return Promise.race([reading, late])
    }

    return { check }
}

// Gives a turn to at most max at once, and to the rest in the order they came, each of which ends
// its turn with the function it gets.
function turns(max: number): () => Promise<() => void> {
    let free = max
    const waiting: (() => void)[] = []
    const end = () => {
        const next = waiting.shift()
        if (next) next()
        else free++
    }
    return async () => {
        if (free > 0) free--
        else await new Promise<void>((resolve) => waiting.push(resolve))
        return end
    }
}

// The folder of a path and its file, by the rules of the system that wrote it, which for data
// imported from another computer may not be this one. Only a path of Windows starts with anything
// but a slash.
export function placeOf(path: string): { folder: string; file: string } {
    const { dirname, basename } = path.startsWith('/') ? posix : win32
    return { folder: dirname(path), file: basename(path) }
}
