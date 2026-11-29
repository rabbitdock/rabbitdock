import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import { isModuleId } from './module-manifest.mts'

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
// also holds what a module that is no longer installed left behind. Folders whose name no module
// can have, like those an import works in, are left out.
export async function moduleDataFolders(moduleDataDir: string): Promise<string[]> {
    try {
        return (await readdir(moduleDataDir, { withFileTypes: true })).filter((entry) => entry.isDirectory() && isModuleId(entry.name)).map((entry) => entry.name)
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

// A file that cannot be imported, with a message for the person who chose it.
export class ArchiveError extends Error {}

const NOT_AN_ARCHIVE = 'This is not a RabbitDock data file'

// Up to 2 GiB unpacked, which the sizes in the zip say before anything is unpacked, so a file that
// would fill the memory is refused first.
const MAX_UNPACKED_SIZE = 2 ** 31

// What a .rabbitdock file holds, with each module's files by their path in its data folder.
export interface ArchiveContents {
    index: ArchiveIndex
    modules: Map<string, Map<string, Uint8Array>>
    preferences: Uint8Array | undefined
}

// Reads a .rabbitdock file and checks everything in it before an import touches the profile. Every
// module the index lists gets its files, none for a module that had no data, and a file holds
// nothing else, so no path in it can leave the folder it goes to.
export function readArchive(content: Uint8Array, maxSize = MAX_UNPACKED_SIZE): ArchiveContents {
    const files = unpack(content, maxSize)
    const index = parseIndex(files[ARCHIVE_INDEX])
    const modules = new Map(index.modules.map((module) => [module.id, new Map<string, Uint8Array>()]))
    let preferences: Uint8Array | undefined
    for (const [name, data] of Object.entries(files)) {
        if (name === ARCHIVE_INDEX) continue
        if (name === 'preferences.json') {
            if (parseJson(data) === NOT_JSON) throw new ArchiveError(NOT_AN_ARCHIVE)
            preferences = data
            continue
        }
        const match = /^module-data\/([^/]+)\/(.*)$/.exec(name)
        const folder = modules.get(match?.[1] as string)
        // Other zip programs also write a folder as an entry of its own, which brings nothing.
        if (folder && name.endsWith('/')) continue
        if (!folder || !isSafePath(match![2]!)) throw new ArchiveError(`This file holds ${name}, which a RabbitDock data file does not have`)
        folder.set(match![2]!, data)
    }
    return { index, modules, preferences }
}

// Replaces a module's data folder with these files, or removes it for null. The new folder is
// written beside the old one first and swapped in with renames, which leaves either folder whole.
// A crash between the renames leaves the old data in .replaced-<id>, until the next import there,
// and the backup that comes before every import also holds it. A folder that cannot move, like one
// with a file open in it on Windows, stops the import with the old folder in place.
export async function replaceModuleData(moduleDataDir: string, id: string, files: Map<string, Uint8Array> | null): Promise<void> {
    const target = join(moduleDataDir, id)
    const incoming = join(moduleDataDir, `.importing-${id}`)
    const outgoing = join(moduleDataDir, `.replaced-${id}`)
    await rm(incoming, { recursive: true, force: true })
    await rm(outgoing, { recursive: true, force: true })
    if (files) {
        // A module without files still gets its folder, as an empty one.
        await mkdir(incoming, { recursive: true })
        for (const [path, data] of files) {
            await mkdir(dirname(join(incoming, path)), { recursive: true })
            await writeFile(join(incoming, path), data)
        }
    }
    if (existsSync(target)) await rename(target, outgoing)
    if (files) await rename(incoming, target)
    await rm(outgoing, { recursive: true, force: true })
}

// The name of the backup an import makes, like "Before import 2026-11-29 07-31-05.rabbitdock",
// which sorts by when it was made.
export function backupFileName(now: Date): string {
    const [date, time] = [
        [now.getFullYear(), now.getMonth() + 1, now.getDate()],
        [now.getHours(), now.getMinutes(), now.getSeconds()],
    ].map((parts) => parts.map((part) => String(part).padStart(2, '0')).join('-'))
    return `Before import ${date} ${time}.${ARCHIVE_EXTENSION}`
}

// Deletes all but the most recent backups an import made in dir, and nothing else there.
export async function keepRecentBackups(dir: string, count: number): Promise<void> {
    const backups = (await readdir(dir)).filter((name) => /^Before import .*\.rabbitdock$/.test(name))
    // NTFS, where Stryker runs, already lists names in order, unlike ext4 on Linux.
    // Stryker disable next-line CallExpression,MethodExpression
    backups.sort()
    for (const name of backups.slice(0, -count)) await rm(join(dir, name))
}

// The files in a zip, by their full path. The sizes the zip declares are read first, without
// unpacking anything, so a file too large to unpack is refused before it is.
function unpack(content: Uint8Array, maxSize: number): Record<string, Uint8Array> {
    let size = 0
    let files: Record<string, Uint8Array> | undefined
    try {
        unzipSync(content, {
            filter: (file) => {
                size += file.originalSize
                return false
            },
        })
        files = size <= maxSize ? unzipSync(content) : undefined
    } catch {
        throw new ArchiveError(NOT_AN_ARCHIVE)
    }
    if (!files) throw new ArchiveError('This file is too large to import')
    return files
}

function parseIndex(content: Uint8Array | undefined): ArchiveIndex {
    // Not JSON, null or anything but an object has none of these properties.
    const index = parseJson(content) as Partial<ArchiveIndex> | null
    if (typeof index?.format === 'number' && index.format > ARCHIVE_FORMAT) {
        throw new ArchiveError('This file comes from a newer version of RabbitDock, which this one cannot read')
    }
    const modules = index?.modules
    const valid =
        index?.format === ARCHIVE_FORMAT &&
        typeof index.app === 'string' &&
        typeof index.exportedAt === 'string' &&
        !Number.isNaN(Date.parse(index.exportedAt)) &&
        typeof index.preferences === 'boolean' &&
        Array.isArray(modules) &&
        modules.every((module) => isModuleId((module as { id?: unknown } | null)?.id)) &&
        new Set(modules.map((module) => module.id)).size === modules.length
    if (!valid) throw new ArchiveError(NOT_AN_ARCHIVE)
    return index as ArchiveIndex
}

// What parseJson returns for data that is not JSON, which no JSON text can stand for.
const NOT_JSON = Symbol('not JSON')

function parseJson(data: Uint8Array | undefined): unknown {
    try {
        return JSON.parse(strFromU8(data!))
    } catch {
        return NOT_JSON
    }
}

// A path inside a module's folder that can only name a file there, on Windows and on Linux. No part
// may be empty or hold a character Windows does not allow, and none may end with a dot, which also
// rules out . and .., or a space, which Windows drops.
function isSafePath(path: string): boolean {
    return path.split('/').every((part) => part !== '' && !/[\\:*?"<>|\p{Cc}]/u.test(part) && !/[. ]$/.test(part))
}