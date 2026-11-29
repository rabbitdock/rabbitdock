import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { strToU8, zipSync, type Zippable } from 'fflate'

// A .rabbitdock file is a zip with this index at its root, the data folder of each module it holds
// under module-data/<id>/, like in the profile, and the app's preferences.json when it holds all of
// the app's data. An import checks the format before it reads anything else.
export const ARCHIVE_FORMAT = 1
export const ARCHIVE_INDEX = 'rabbitdock-export.json'
export const ARCHIVE_EXTENSION = 'rabbitdock'

// The database a module's backend opens in its folder, see BackendContext.database, and the files
// SQLite keeps beside it while it writes, which the copy of the database already includes.
const DATABASE = 'data.sqlite'
const DATABASE_SIDE_FILES = new Set([`${DATABASE}-journal`, `${DATABASE}-wal`, `${DATABASE}-shm`])

// A module whose data the file holds. The name and the version are those of the module installed
// when the file was made, and a folder left by a module that is no longer installed has neither.
export interface ArchivedModule {
    id: string
    name?: string
    version?: string
}

export interface ArchiveIndex {
    format: number
    // The version of the app that made the file.
    app: string
    exportedAt: string
    modules: ArchivedModule[]
    preferences: boolean
}

export interface ArchiveSource {
    appVersion: string
    now: Date
    // The profile's module-data folder.
    moduleDataDir: string
    modules: ArchivedModule[]
    // The app's preferences.json, for a file with all of the app's data.
    preferencesFile?: string
}

// Builds a .rabbitdock file. Each module's database is copied through SQLite's backup, which gives a
// consistent copy while its backend keeps writing, and every other regular file in its folder is
// read as it is. A module that never stored anything has no folder and comes out empty.
export async function buildArchive(source: ArchiveSource): Promise<Uint8Array> {
    const files: Zippable = {}
    for (const module of source.modules) {
        for (const [path, content] of await readModuleData(join(source.moduleDataDir, module.id))) {
            files[`module-data/${module.id}/${path}`] = content
        }
    }
    const preferences = source.preferencesFile ? await readIfThere(source.preferencesFile) : undefined
    if (preferences) files['preferences.json'] = preferences
    const index: ArchiveIndex = {
        format: ARCHIVE_FORMAT,
        app: source.appVersion,
        exportedAt: source.now.toISOString(),
        modules: source.modules,
        preferences: preferences !== undefined,
    }
    files[ARCHIVE_INDEX] = strToU8(`${JSON.stringify(index, null, 4)}\n`)
    return zipSync(files)
}

// The ids of the modules that have a data folder, installed or not, so that all of the app's data
// also holds what a module that is no longer installed left behind.
export async function moduleDataFolders(moduleDataDir: string): Promise<string[]> {
    try {
        return (await readdir(moduleDataDir, { withFileTypes: true })).filter((entry) => entry.isDirectory()).map((entry) => entry.name)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
    }
}

// The name the save dialog suggests, like "Finance data 2026-11-29.rabbitdock", with the local date
// and without the characters Windows does not allow in a name.
export function archiveFileName(name: string, now: Date): string {
    const date = [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-')
    return `${name.replace(/[\\/:*?"<>|]/g, '')} data ${date}.${ARCHIVE_EXTENSION}`
}

// The files in a module's data folder, by their path inside it with forward slashes.
async function readModuleData(dir: string): Promise<[string, Uint8Array][]> {
    let paths
    try {
        paths = await listFiles(dir, '')
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
    }
    const files: [string, Uint8Array][] = []
    for (const path of paths.filter((item) => !DATABASE_SIDE_FILES.has(item))) {
        const file = join(dir, path)
        files.push([path, path === DATABASE ? await copyDatabase(file) : await readFile(file)])
    }
    return files
}

// The regular files under folder within dir. It goes down into real folders only, because Node's
// recursive readdir also goes through links, so a link the backend left in its folder would bring
// files from outside it.
async function listFiles(dir: string, folder: string): Promise<string[]> {
    const paths: string[] = []
    for (const entry of await readdir(join(dir, folder), { withFileTypes: true })) {
        const path = folder ? `${folder}/${entry.name}` : entry.name
        if (entry.isDirectory()) paths.push(...(await listFiles(dir, path)))
        else if (entry.isFile()) paths.push(path)
    }
    return paths
}

// Opened for writing, so that SQLite can finish a transaction that a crash left halfway, as the
// backend would, before it copies.
async function copyDatabase(file: string): Promise<Uint8Array> {
    // The prefix only names the temporary folder, which works the same with any prefix.
    // Stryker disable next-line StringLiteral
    const folder = await mkdtemp(join(tmpdir(), 'rabbitdock-export-'))
    const database = new DatabaseSync(file)
    try {
        await backup(database, join(folder, DATABASE))
        return await readFile(join(folder, DATABASE))
    } finally {
        database.close()
        await rm(folder, { recursive: true })
    }
}

async function readIfThere(file: string): Promise<Uint8Array | undefined> {
    try {
        return await readFile(file)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
    }
}
