import type { Backend } from '@rabbitdock/contract'
import { statSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import type { LibrarySettings } from '../library'
import { createTools, defaultDependencies } from './tools'

// Only ever appended, see BackendContext.database in the module contract. The settings are one row,
// which does not exist until the library is chosen.
const MIGRATIONS = [
    `CREATE TABLE settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        library TEXT NOT NULL CHECK (library <> '')
    ) STRICT`,
]

const backend: Backend = async ({ database, cacheDir, emit, isAppFolder }) => {
    const db = database(MIGRATIONS)
    const readSettings = db.prepare('SELECT library FROM settings WHERE id = 1')
    const writeLibrary = db.prepare('INSERT INTO settings (id, library) VALUES (1, ?) ON CONFLICT (id) DO UPDATE SET library = excluded.library')

    function settings(): LibrarySettings {
        const library = (readSettings.get()?.['library'] as string | undefined) ?? null
        if (library === null) return { library, problem: null }
        return { library, problem: isAppFolder(library) ? 'appFolder' : isFolder(library) ? null : 'missing' }
    }

    const tools = await createTools(cacheDir, (state) => emit('tools', state), defaultDependencies())

    return {
        settings,
        // Takes the whole path of the folder. Only the setting changes, so the videos in the folder
        // chosen before stay where they are.
        setLibrary(params): LibrarySettings {
            if (typeof params !== 'string' || !isAbsolute(params)) throw new Error('The library must be the whole path of a folder')
            const path = resolve(params)
            if (isAppFolder(path)) throw new Error(`${path} is in the folder where RabbitDock keeps its own files, so choose a folder outside it`)
            if (!isFolder(path)) throw new Error(`There is no folder at ${path}`)
            writeLibrary.run(path)
            return settings()
        },
        // The tools' versions, and whether one is being updated, see tools.ts.
        tools: () => tools.state(),
        updateTools: () => tools.update(),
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
// Stryker restore BlockStatement

export default backend