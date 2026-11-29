import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { strFromU8, unzipSync } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { ARCHIVE_INDEX, archiveFileName, buildArchive, moduleDataFolders, type ArchiveSource } from './data-archive'

const folders: string[] = []
const databases: DatabaseSync[] = []

afterEach(() => {
    for (const database of databases.splice(0)) database.close()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function folder(): string {
    const path = mkdtempSync(join(tmpdir(), 'rabbitdock-archive-'))
    folders.push(path)
    return path
}

function source(moduleDataDir: string, extra: Partial<ArchiveSource> = {}): ArchiveSource {
    return { appVersion: '0.1.0', now: new Date('2026-11-29T12:00:00Z'), moduleDataDir, modules: [{ id: 'finance', name: 'Finance', version: '0.1.0' }], ...extra }
}

// The rows of the table in a database that an archive holds.
function rowsIn(content: Uint8Array): unknown[] {
    const path = join(folder(), 'copy.sqlite')
    writeFileSync(path, content)
    const database = new DatabaseSync(path)
    databases.push(database)
    return database.prepare('SELECT x FROM t').all().map((row) => row['x'])
}

describe('buildArchive', () => {
    it("holds each module's folder with a copy of its database that has what was committed, and an index", async () => {
        const moduleDataDir = join(folder(), 'module-data')
        const dir = join(moduleDataDir, 'finance')
        mkdirSync(join(dir, 'files'), { recursive: true })
        writeFileSync(join(dir, 'files', 'note.txt'), 'kept')
        // In WAL mode a committed row stays in data.sqlite-wal, so only SQLite's backup brings it.
        const database = new DatabaseSync(join(dir, 'data.sqlite'))
        databases.push(database)
        database.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (42); BEGIN; INSERT INTO t VALUES (7)')

        const files = unzipSync(await buildArchive(source(moduleDataDir)))
        database.exec('ROLLBACK')
        expect(Object.keys(files).toSorted()).toEqual(['module-data/finance/data.sqlite', 'module-data/finance/files/note.txt', ARCHIVE_INDEX])
        expect(rowsIn(files['module-data/finance/data.sqlite']!)).toEqual([42])
        expect(strFromU8(files['module-data/finance/files/note.txt']!)).toBe('kept')
        expect(JSON.parse(strFromU8(files[ARCHIVE_INDEX]!))).toEqual({
            format: 1,
            app: '0.1.0',
            exportedAt: '2026-11-29T12:00:00.000Z',
            modules: [{ id: 'finance', name: 'Finance', version: '0.1.0' }],
            preferences: false,
        })
    })

    it('leaves out the files SQLite keeps beside a database and anything that is not a regular file', async () => {
        const moduleDataDir = join(folder(), 'module-data')
        const dir = join(moduleDataDir, 'finance')
        mkdirSync(dir, { recursive: true })
        for (const name of ['data.sqlite-journal', 'data.sqlite-wal', 'data.sqlite-shm', 'keep.txt']) writeFileSync(join(dir, name), name)
        const outside = folder()
        writeFileSync(join(outside, 'secret.txt'), 'outside the module')
        symlinkSync(outside, join(dir, 'link'), 'junction')
        const files = unzipSync(await buildArchive(source(moduleDataDir)))
        expect(Object.keys(files).toSorted()).toEqual(['module-data/finance/keep.txt', ARCHIVE_INDEX])
    })

    it('holds the preferences when asked for them and they exist, and an empty module without a folder', async () => {
        const root = folder()
        const preferencesFile = join(root, 'preferences.json')
        const modules = [{ id: 'finance', name: 'Finance', version: '0.1.0' }, { id: 'gone' }]
        const without = unzipSync(await buildArchive(source(join(root, 'module-data'), { modules, preferencesFile })))
        expect(Object.keys(without)).toEqual([ARCHIVE_INDEX])
        expect(JSON.parse(strFromU8(without[ARCHIVE_INDEX]!))).toMatchObject({ modules, preferences: false })

        writeFileSync(preferencesFile, '{ "theme": "dark" }')
        const withPreferences = unzipSync(await buildArchive(source(join(root, 'module-data'), { modules, preferencesFile })))
        expect(strFromU8(withPreferences['preferences.json']!)).toBe('{ "theme": "dark" }')
        expect(JSON.parse(strFromU8(withPreferences[ARCHIVE_INDEX]!))).toMatchObject({ preferences: true })
    })

    it('fails on a data folder or a preferences file it cannot read, instead of leaving them out', async () => {
        const root = folder()
        mkdirSync(join(root, 'module-data'))
        writeFileSync(join(root, 'module-data', 'finance'), 'a file where the folder should be')
        await expect(buildArchive(source(join(root, 'module-data')))).rejects.toMatchObject({ code: 'ENOTDIR' })
        await expect(buildArchive(source(join(root, 'nothing'), { preferencesFile: root }))).rejects.toMatchObject({ code: 'EISDIR' })
    })
})

describe('moduleDataFolders', () => {
    it('lists the folders in module-data, and nothing before the first module stores anything', async () => {
        const root = folder()
        expect(await moduleDataFolders(join(root, 'module-data'))).toEqual([])
        mkdirSync(join(root, 'module-data', 'finance'), { recursive: true })
        mkdirSync(join(root, 'module-data', 'gone'))
        writeFileSync(join(root, 'module-data', 'stray.txt'), '')
        expect((await moduleDataFolders(join(root, 'module-data'))).toSorted()).toEqual(['finance', 'gone'])
        await expect(moduleDataFolders(join(root, 'module-data', 'stray.txt'))).rejects.toMatchObject({ code: 'ENOTDIR' })
    })
})

describe('archiveFileName', () => {
    it('names the file after what it holds and the local date, without characters a name cannot have', () => {
        expect(archiveFileName('Finance', new Date(2026, 0, 5))).toBe('Finance data 2026-01-05.rabbitdock')
        expect(archiveFileName('A/B:C*?"<>|\\D', new Date(2026, 10, 29))).toBe('ABCD data 2026-11-29.rabbitdock')
    })
})
