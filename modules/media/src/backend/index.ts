import type { Backend } from '@rabbitdock/contract'
import { accessSync, constants, statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { Inspected } from '../formats'
import type { LibraryItem, LibrarySettings } from '../library'
import { createChosenFolders } from './chosen-folders'
import { createDownloads, DETAILS_MIGRATION, DOWNLOADS_MIGRATION } from './downloads'
import { checkUrl, inspect, runWith } from './inspect'
import { createLibraryFiles, placeOf } from './library-files'
import { createTools, defaultDependencies } from './tools'

// Only ever appended, see BackendContext.database in the module contract. The settings are one row,
// which does not exist until the library is chosen.
const MIGRATIONS = [
    `CREATE TABLE settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        library TEXT NOT NULL CHECK (library <> '')
    ) STRICT`,
    DOWNLOADS_MIGRATION,
    DETAILS_MIGRATION,
]

// The URLs checked that Media keeps, by their tokens, enough for a few pages open at once.
const MAX_INSPECTED = 10

const backend: Backend = async ({ database, cacheDir, emit, isAppFolder, spawn, moveNew }) => {
    const db = database(MIGRATIONS)
    const readSettings = db.prepare('SELECT library FROM settings WHERE id = 1')
    const writeLibrary = db.prepare('INSERT INTO settings (id, library) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET library = excluded.library')

    const chosen = createChosenFolders(cacheDir)

    const settings = (): LibrarySettings => ({ library: (readSettings.get()?.['library'] as string | undefined) ?? null })

    // The library, checked again before each download and before a file goes in it, or why it
    // cannot take one. These looks at the disk keep the whole backend waiting until the system answers,
    // which for a computer that does not took 21 seconds where that was measured. Windows guarantees no
    // such limit, so one can also pass the 30 after which the app gives up on a call and stops the
    // backend, see docs/media-library.md.
    function library(): string {
        const { library } = settings()
        if (library === null) throw new Error('Choose a folder for the library first')
        if (!chosen.has(library)) throw new Error(`Media looks at ${library} only once you choose it on this computer, so choose the library again`)
        if (isAppFolder(library)) throw new Error(`${library} is in the folder where RabbitDock keeps its own files, so choose another folder for the library`)
        if (!isFolder(library)) throw new Error(`There is no folder at ${library}, so connect its drive or choose the library again`)
        if (!writable(library)) throw new Error(`Media cannot write in ${library}`)
        return library
    }

    // Every download that reached the library, whichever folder that was then, by the names that
    // LibraryItem gives what the database has of it.
    const readItems = db.prepare('SELECT id, title, channel, kind, duration, height, size, downloaded_at AS downloadedAt, path FROM downloads ORDER BY id')
    const items = () => readItems.all().map(({ path, ...item }) => ({ ...item, ...placeOf(path as string) }) as LibraryItem)
    const files = createLibraryFiles({ items, library: () => settings().library, isChosen: chosen.has, emit: (found) => emit('files', found) })

    // Each URL checked gets a token, by which a download takes the format from what yt-dlp said of
    // that URL, see Inspected. Only the last few are kept.
    const inspected = new Map<number, Inspected>()
    let nextToken = 1
    let inspecting = 0
    // No update of the tools while yt-dlp runs, which it would swap out from under it.
    const tools = await createTools(cacheDir, (state) => emit('tools', state), defaultDependencies(spawn), () => {
        if (inspecting > 0) return 'Media is checking a URL with the tools, so update them once it is done'
        if (downloads.busy()) return 'Media is downloading a video with the tools, so update them once it is done'
        if (downloads.stuck()) return 'A yt-dlp that Media stopped did not end, so update the tools once the app starts again'
        return undefined
    })
    const run = runWith(spawn)
    const downloads = createDownloads({ cacheDir, database: db, emit: (state) => emit('downloads', state), saved: () => emit('items'), spawn, moveNew, toolPaths: () => tools.paths(), library })

    return {
        settings,
        // Takes the whole path of the folder. Only the setting changes, so the videos in the folder
        // chosen before stay where they are. One among the app's own folders, which an uninstall or an
        // import may delete, never counts as chosen, so that nothing else has to ask that of a folder
        // but library, before a file goes in it, since a link in its path can change.
        setLibrary(params): LibrarySettings {
            if (typeof params !== 'string' || !isAbsolute(params)) throw new Error('The library must be the whole path of a folder')
            const path = resolve(params)
            if (isAppFolder(path)) throw new Error(`${path} is in the folder where RabbitDock keeps its own files, so choose a folder outside it`)
            if (!isFolder(path)) throw new Error(`There is no folder at ${path}`)
            chosen.add(path)
            writeLibrary.run(path)
            // The same folder chosen again may be within reach only now.
            files.check()
            return settings()
        },
        // The items of the library, whose event of the same name says that there is another.
        items,
        // Looks for the files of the items in the background, see library-files.ts, and answers with
        // what is known of them already. The page hears the rest as it comes.
        checkFiles: () => files.check(),
        // The tools' versions, and whether one is being updated, see tools.ts.
        tools: () => tools.state(),
        updateTools: () => tools.update(),
        // Takes a URL, and asks yt-dlp about the video there, which no update of the tools may
        // interrupt.
        async inspect(params): Promise<Inspected> {
            const url = checkUrl(params)
            const paths = tools.paths()
            inspecting++
            try {
                const result: Inspected = { token: nextToken++, url, ...(await inspect(paths, url, run)) }
                inspected.set(result.token, result)
                for (const token of inspected.keys()) if (inspected.size > MAX_INSPECTED) inspected.delete(token)
                return result
            } finally {
                inspecting--
            }
        },
        // The downloads, see downloads.ts, which the page also hears of as they change.
        downloads: () => downloads.state(),
        // Takes the token of a URL checked and the id of one of its formats.
        startDownload(params) {
            const { token, format } = (params ?? {}) as { token?: unknown; format?: unknown }
            const checked = inspected.get(token as number)
            if (!checked) throw new Error('Check the address again, since Media no longer has what yt-dlp said of it')
            return downloads.start(checked, format)
        },
        cancelDownload: (id) => downloads.cancel(id),
        retryDownload: (id) => downloads.retry(id),
        discardDownload: (id) => downloads.discard(id),
    }
}

// A catch that returned nothing would read as false too.
// Stryker disable BlockStatement
function isFolder(path: string): boolean {
    try {
        return statSync(path).isDirectory()
    } catch {
        return false
    }
}

function writable(path: string): boolean {
    try {
        accessSync(path, constants.W_OK)
        return true
    } catch {
        return false
    }
}
// Stryker restore BlockStatement

export default backend
