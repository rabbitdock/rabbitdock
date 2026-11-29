import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { mkdir, mkdtemp, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { crc32 } from 'node:zlib'
import { strFromU8, strToU8, Unzip, UnzipInflate, zipSync, type Zippable } from 'fflate'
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

// A file holds all of the app's data, or one module's.
export type ArchiveScope = 'all' | 'module'

export interface ArchiveIndex {
    format: number
    // The version of the app that made the file.
    app: string
    exportedAt: string
    scope: ArchiveScope
    modules: ArchivedModule[]
    preferences: boolean
}

export interface ArchiveSource {
    appVersion: string
    now: Date
    // The profile's module-data folder.
    moduleDataDir: string
    modules: ArchivedModule[]
    // The app's preferences.json, which only a file with all of the app's data holds.
    preferencesFile?: string
}

// Builds a .rabbitdock file. Each module's database is copied through SQLite's backup, which gives a
// consistent copy while its backend keeps writing, and every other regular file in its folder is
// read as it is. A module that never stored anything has no folder and comes out empty. Nothing
// goes in that readArchive would refuse, so that every file it builds, its backups included, can
// be imported again.
export async function buildArchive(source: ArchiveSource): Promise<Uint8Array> {
    const files: Zippable = {}
    for (const module of source.modules) {
        const dir = join(source.moduleDataDir, module.id)
        const paths = await moduleDataPaths(dir)
        checkArchivablePaths(module, paths)
        for (const path of paths) files[`module-data/${module.id}/${path}`] = path === DATABASE ? await copyDatabase(join(dir, path)) : await readFile(join(dir, path))
    }
    // Preferences that are not JSON are what the app runs without, on its defaults, see
    // preferences.ts, and the file leaves them out, so it imports those defaults.
    const read = source.preferencesFile ? await readIfThere(source.preferencesFile) : undefined
    const preferences = parseJson(read) === NOT_JSON ? undefined : read
    if (preferences) files['preferences.json'] = preferences
    const index: ArchiveIndex = {
        format: ARCHIVE_FORMAT,
        app: source.appVersion,
        exportedAt: source.now.toISOString(),
        scope: source.preferencesFile ? 'all' : 'module',
        modules: source.modules,
        preferences: preferences !== undefined,
    }
    files[ARCHIVE_INDEX] = strToU8(`${JSON.stringify(index, null, 4)}\n`)
    return zipSync(files)
}

// Throws unless readArchive would take these paths of a module's data folder. Another system can
// write a name that Windows does not allow, like one with a colon, or two that differ only in case.
export function checkArchivablePaths(module: ArchivedModule, paths: string[]): void {
    const taken = { files: new Set<string>(), folders: new Set<string>() }
    for (const path of paths) {
        if (!isSafePath(path) || !take(taken, path)) throw new ArchiveError(`The data of ${module.name ?? module.id} holds ${path}, which a RabbitDock data file cannot hold`)
    }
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

// The files in a module's data folder, by their path inside it with forward slashes, without the
// files SQLite keeps beside the database, which the copy of the database already holds.
async function moduleDataPaths(dir: string): Promise<string[]> {
    try {
        return (await listFiles(dir, '')).filter((path) => !DATABASE_SIDE_FILES.has(path))
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
    }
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

// SQLite's code for a file that is not a database. A damaged one still copies, since the backup
// copies its pages without reading them.
const SQLITE_NOTADB = 26

// Opened for writing, so that SQLite can finish a transaction that a crash left halfway, as the
// backend would, before it copies. A file SQLite cannot read as a database, like one a bad import
// left, is copied as it is, so that exporting it, and the backup that comes before an import that
// replaces it, still work. Any other failure, like a database another program holds, stops.
async function copyDatabase(file: string): Promise<Uint8Array> {
    // The prefix only names the temporary folder, which works the same with any prefix.
    // Stryker disable next-line StringLiteral
    const folder = await mkdtemp(join(tmpdir(), 'rabbitdock-export-'))
    try {
        // A commit of the backend locks the database for a moment, which the copy waits for, like
        // the backend's own connection does, see module-database.ts, instead of failing at once.
        const database = new DatabaseSync(file, { timeout: 5000 })
        try {
            await backup(database, join(folder, DATABASE))
            return await readFile(join(folder, DATABASE))
        } finally {
            database.close()
        }
    } catch (error) {
        if ((error as { errcode?: number }).errcode !== SQLITE_NOTADB) throw error
        return await readFile(file)
    } finally {
        // A temporary folder that another program holds a little too long is left behind, and
        // takes nothing away from the copy or from what made it fail.
        await rm(folder, { recursive: true, maxRetries: 5, retryDelay: 100 }).catch((error: unknown) => console.warn(`Could not remove ${folder}:`, error))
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

// Up to 2 GiB unpacked, counted as the bytes come out, so that a file that would fill the memory
// is refused whatever sizes it declares.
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
    // What each module's folder already has, by its path in lowercase, since Windows does not tell
    // apart names that differ only in case, so a file and a folder cannot take the same name.
    const taken = new Map(index.modules.map((module) => [module.id, { files: new Set<string>(), folders: new Set<string>() }]))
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
        if (!folder || !isSafePath(match![2]!) || !take(taken.get(match![1]!)!, match![2]!)) {
            throw new ArchiveError(`This file holds ${name}, which a RabbitDock data file does not have`)
        }
        folder.set(match![2]!, data)
    }
    return { index, modules, preferences }
}

// What a backup comes before, an import or an uninstall that deletes a module's data.
export type BackupReason = 'import' | 'uninstall'

// The name of a backup, like "Before import 2026-11-29 07-31-05.rabbitdock", with a number after the
// time for another backup made in the same second.
export function backupFileName(reason: BackupReason, now: Date, number = 1): string {
    const [date, time] = [
        [now.getFullYear(), now.getMonth() + 1, now.getDate()],
        [now.getHours(), now.getMinutes(), now.getSeconds()],
    ].map((parts) => parts.map((part) => String(part).padStart(2, '0')).join('-'))
    return `Before ${reason} ${date} ${time}${number > 1 ? ` (${number})` : ''}.${ARCHIVE_EXTENSION}`
}

// Writes a backup in dir under backupFileName, or with a number after it when an earlier backup in
// the same second already took that name, and returns its path.
export async function writeBackup(dir: string, reason: BackupReason, now: Date, data: Uint8Array): Promise<string> {
    await mkdir(dir, { recursive: true })
    for (let number = 1; ; number++) {
        const path = join(dir, backupFileName(reason, now, number))
        try {
            await writeFile(path, data, { flag: 'wx' })
            return path
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        }
    }
}

// How many backups an import or an uninstall leaves, see keepRecentBackups.
export const KEPT_BACKUPS = 10

// Deletes all but the most recent backups in dir, of either reason together, by when they were
// written, and nothing else there.
export async function keepRecentBackups(dir: string, count: number): Promise<void> {
    const backups = []
    for (const name of await readdir(dir)) {
        if (/^Before (import|uninstall) .*\.rabbitdock$/.test(name)) backups.push({ name, written: (await stat(join(dir, name))).mtimeMs })
    }
    backups.sort((a, b) => a.written - b.written)
    for (const { name } of backups.slice(0, -count)) await rm(join(dir, name))
}

// Notes a file's path in what its folder already has, and says whether it fits there.
function take(taken: { files: Set<string>; folders: Set<string> }, path: string): boolean {
    // Upper or lower case, either folds the names the same way.
    // Stryker disable next-line MethodExpression
    const parts = path.toLowerCase().split('/')
    for (let depth = 1; depth < parts.length; depth++) {
        const folder = parts.slice(0, depth).join('/')
        if (taken.files.has(folder)) return false
        taken.folders.add(folder)
    }
    const file = parts.join('/')
    if (taken.files.has(file) || taken.folders.has(file)) return false
    taken.files.add(file)
    return true
}

// How much of the zip goes in at a time, which bounds what one step can unpack, as a compressed
// byte unpacks to about a thousand at most.
const CHUNK_SIZE = 65_536

// The files in a zip, by their full path, read as a stream so that the bytes that come out are
// counted as they come, and the reading stops once they pass maxSize. The files the stream finds
// must be the ones the zip's central directory lists, each with the CRC-32 listed there, which
// fflate does not check. So a zip that was cut short, that lists a file twice or one it does not
// hold, or whose data does not unpack or came out changed, is refused.
function unpack(content: Uint8Array, maxSize: number): Record<string, Uint8Array> {
    const files = new Map<string, Uint8Array[]>()
    let size = 0
    const unzip = new Unzip((file) => {
        const parts: Uint8Array[] = []
        files.set(file.name, parts)
        file.ondata = (error, data) => {
            // Without this the null data would throw, which the catch below would also refuse.
            // Stryker disable next-line ConditionalExpression
            if (error) return
            size += data.length
            parts.push(data)
        }
        file.start()
    })
    unzip.register(UnzipInflate)
    try {
        // One more piece at the end would be empty and push nothing.
        // Stryker disable next-line EqualityOperator
        for (let at = 0; at < content.length; at += CHUNK_SIZE) {
            unzip.push(content.subarray(at, at + CHUNK_SIZE))
            if (size > maxSize) throw new ArchiveError('This file is too large to import')
        }
    } catch (error) {
        // Any other error, like a file packed in a way it does not know, leaves that file short.
        if (error instanceof ArchiveError) throw error
    }
    const listed = centralDirectory(content)
    const unpacked = new Map([...files].map(([name, parts]) => [name, joined(parts)]))
    if (!listed || listed.size !== unpacked.size || [...listed].some(([name, crc]) => !unpacked.has(name) || crc32(unpacked.get(name)!) !== crc)) {
        throw new ArchiveError(NOT_AN_ARCHIVE)
    }
    return Object.fromEntries(unpacked)
}

// The files a zip's central directory lists, with the CRC-32 of each, or undefined for a zip whose
// directory cannot be read or lists a file twice. The directory's end record closes the zip,
// followed only by a comment of up to 65,535 bytes.
function centralDirectory(content: Uint8Array): Map<string, number> | undefined {
    const view = new DataView(content.buffer, content.byteOffset, content.byteLength)
    const listed = new Map<string, number>()
    try {
        let end = content.length - 22
        while (view.getUint32(end, true) !== 0x06054b50) {
            if (--end < content.length - 22 - 65_535) return undefined
        }
        let at = view.getUint32(end + 16, true)
        for (let count = view.getUint16(end + 10, true); count > 0; count--) {
            if (view.getUint32(at, true) !== 0x02014b50) return undefined
            const nameLength = view.getUint16(at + 28, true)
            const name = strFromU8(content.subarray(at + 46, at + 46 + nameLength))
            if (listed.has(name)) return undefined
            listed.set(name, view.getUint32(at + 16, true))
            at += 46 + nameLength + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
        }
    } catch {
        // An offset past the end, from a zip that was cut short or lists more than it holds.
        return undefined
    }
    return listed
}
function joined(parts: Uint8Array[]): Uint8Array {
    const whole = new Uint8Array(parts.reduce((length, part) => length + part.length, 0))
    let at = 0
    for (const part of parts) {
        whole.set(part, at)
        at += part.length
    }
    return whole
}

// Whether these bytes hold a SQLite database that opens and passes SQLite's quick check, which
// reads all of it, so an import never puts a damaged database in place of a module's own.
export function isSoundDatabase(data: Uint8Array): boolean {
    // Its first row says ok, or the first problem it found.
    return readDatabaseCopy(data, (database) => database.prepare('PRAGMA quick_check').get()!['quick_check'] === 'ok') ?? false
}

// How many migrations a module's database ran, which module-database.ts keeps as its user_version,
// from its bytes in a .rabbitdock file, or undefined for bytes that are not a database.
export function databaseMigrations(data: Uint8Array): number | undefined {
    return readDatabaseCopy(data, migrationsOf)
}

// The same for a module's database in moduleDataDir, read where it is, or undefined when the module
// has none or it does not open.
export function installedDatabaseMigrations(moduleDataDir: string, id: string): number | undefined {
    try {
        // Read only, so that a module without a database does not get an empty one.
        const database = new DatabaseSync(join(moduleDataDir, id, DATABASE), { readOnly: true })
        try {
            return migrationsOf(database)
        } finally {
            database.close()
        }
    } catch {
        // There is none, or it does not open.
    }
    return undefined
}

function migrationsOf(database: DatabaseSync): number {
    return database.prepare('PRAGMA user_version').get()!['user_version'] as number
}

// Opens a copy of these bytes as a database in a temporary folder, and returns what read gives, or
// undefined when they do not open or read fails.
function readDatabaseCopy<T>(data: Uint8Array, read: (database: DatabaseSync) => T): T | undefined {
    // The prefix only names the temporary folder, which works the same with any prefix.
    // Stryker disable next-line StringLiteral
    const folder = mkdtempSync(join(tmpdir(), 'rabbitdock-import-'))
    try {
        writeFileSync(join(folder, DATABASE), data)
        const database = new DatabaseSync(join(folder, DATABASE))
        try {
            return read(database)
        } finally {
            database.close()
        }
    } catch {
        // The bytes are not a database, or reading them failed.
    } finally {
        // Like in copyDatabase, a folder that will not go takes nothing away from the answer.
        try {
            rmSync(folder, { recursive: true, maxRetries: 5, retryDelay: 100 })
        } catch (error) {
            console.warn(`Could not remove ${folder}:`, error)
        }
    }
    return undefined
}

// The database of a module in a .rabbitdock file, which isSoundDatabase checks.
export function databaseOf(files: Map<string, Uint8Array> | undefined): Uint8Array | undefined {
    return files?.get(DATABASE)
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
        (index.scope === 'all' || (index.scope === 'module' && modules?.length === 1)) &&
        Array.isArray(modules) &&
        modules.every((module) => {
            const { id, name, version } = (module ?? {}) as unknown as Record<string, unknown>
            return isModuleId(id) && ['undefined', 'string'].includes(typeof name) && ['undefined', 'string'].includes(typeof version)
        }) &&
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

// Names Windows keeps for devices, also with an extension, which a file cannot have there.
const WINDOWS_DEVICE = /^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³])(\.|$)/i

// A path inside a module's folder that can only name a file there, on Windows and on Linux. No part
// may be empty, hold a character Windows does not allow or take a device's name, and none may end
// with a dot, which also rules out . and .., or a space, which Windows drops. The files SQLite keeps
// beside a database are left out too, since an export never writes them and SQLite would apply a
// journal to the database it imports. Windows does not tell names apart by case, so those count in
// any case, and so does the database, which would otherwise come in as Data.sqlite past the check
// that it is not damaged.
function isSafePath(path: string): boolean {
    const folded = path.toLowerCase()
    return (
        !DATABASE_SIDE_FILES.has(folded) &&
        (folded !== DATABASE || path === DATABASE) &&
        path.split('/').every((part) => part !== '' && !/[\\:*?"<>|\p{Cc}]/u.test(part) && !/[. ]$/.test(part) && !WINDOWS_DEVICE.test(part))
    )
}