import { existsSync, mkdirSync, mkdtempSync, openSync, closeSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import { afterEach, describe, expect, it } from 'vitest'
import { ARCHIVE_INDEX, ArchiveError, archiveFileName, backupFileName, buildArchive, keepRecentBackups, moduleDataFolders, readArchive, replaceModuleData, type ArchiveSource } from './data-archive'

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
        mkdirSync(join(root, 'module-data', '.importing-finance'))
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

const NOT_AN_ARCHIVE = 'This is not a RabbitDock data file'
const index = { format: 1, app: '0.1.0', exportedAt: '2026-11-29T12:00:00.000Z', modules: [{ id: 'finance', name: 'Finance', version: '0.1.0' }, { id: 'gone' }], preferences: true }

// A .rabbitdock file with this index, like the one above, and these other files.
function archive(files: Zippable, indexContent: unknown = index): Uint8Array {
    return zipSync({ [ARCHIVE_INDEX]: strToU8(JSON.stringify(indexContent)), ...files })
}

function refusal(content: Uint8Array, maxSize?: number): string {
    try {
        readArchive(content, maxSize)
    } catch (error) {
        expect(error).toBeInstanceOf(ArchiveError)
        return (error as Error).message
    }
    throw new Error('the file was accepted')
}

describe('readArchive', () => {
    it("reads back what buildArchive writes, with each module's files by their path in its folder", async () => {
        const root = folder()
        const dir = join(root, 'module-data', 'finance')
        mkdirSync(join(dir, 'files'), { recursive: true })
        writeFileSync(join(dir, 'files', 'note.txt'), 'kept')
        writeFileSync(join(root, 'preferences.json'), '{ "theme": "dark" }')
        const modules = [{ id: 'finance', name: 'Finance', version: '0.1.0' }, { id: 'gone' }]
        const contents = readArchive(await buildArchive(source(join(root, 'module-data'), { modules, preferencesFile: join(root, 'preferences.json') })))
        expect(contents.index).toEqual({ format: 1, app: '0.1.0', exportedAt: '2026-11-29T12:00:00.000Z', modules, preferences: true })
        expect([...contents.modules.keys()]).toEqual(['finance', 'gone'])
        expect([...contents.modules.get('finance')!].map(([path, data]) => [path, strFromU8(data)])).toEqual([['files/note.txt', 'kept']])
        expect(contents.modules.get('gone')!.size).toBe(0)
        expect(strFromU8(contents.preferences!)).toBe('{ "theme": "dark" }')
        expect(readArchive(archive({})).preferences).toBeUndefined()
    })

    it('skips the entries other zip programs write for folders of the modules it holds', () => {
        const contents = readArchive(archive({ 'module-data/finance/': new Uint8Array(), 'module-data/finance/sub/': new Uint8Array(), 'module-data/finance/sub/a.txt': strToU8('a') }))
        expect([...contents.modules.get('finance')!.keys()]).toEqual(['sub/a.txt'])
    })

    it('refuses what is not a RabbitDock data file', () => {
        expect(refusal(strToU8('not a zip'))).toBe(NOT_AN_ARCHIVE)
        expect(refusal(zipSync({ 'other.txt': strToU8('') }))).toBe(NOT_AN_ARCHIVE)
        expect(refusal(zipSync({ [ARCHIVE_INDEX]: strToU8('not json') }))).toBe(NOT_AN_ARCHIVE)
        expect(refusal(archive({ 'preferences.json': strToU8('not json') }))).toBe(NOT_AN_ARCHIVE)
        for (const broken of [
            null,
            'index',
            { ...index, format: 0 },
            { ...index, format: '1' },
            { ...index, format: '2' },
            { ...index, app: 1 },
            { ...index, exportedAt: undefined },
            { ...index, exportedAt: 'yesterday' },
            { ...index, exportedAt: 123 },
            { ...index, modules: [{ id: 'finance' }, { id: 'Other' }] },
            { ...index, preferences: 'yes' },
            { ...index, modules: 'finance' },
            { ...index, modules: [{ id: 'Finance' }] },
            { ...index, modules: [null] },
            { ...index, modules: [{ id: 'finance' }, { id: 'finance' }] },
        ]) {
            expect(refusal(archive({}, broken)), JSON.stringify(broken)).toBe(NOT_AN_ARCHIVE)
        }
    })

    it('refuses a file from a newer version of the app', () => {
        expect(refusal(archive({}, { ...index, format: 2 }))).toBe('This file comes from a newer version of RabbitDock, which this one cannot read')
    })

    it.each([
        'evil.txt',
        'module-data/other/a.txt',
        'module-data/other/',
        'module-data/finance',
        'module-data/finance/../a.txt',
        'module-data/finance/./a.txt',
        'module-data/finance//a.txt',
        'module-data/finance/a\\b.txt',
        'module-data/finance/C:a.txt',
        'module-data/finance/a?.txt',
        'module-data/finance/a\u0001.txt',
        'module-data/finance/a.txt.',
        'module-data/finance/a.txt ',
        'module-data/finance/a\nb.txt',
        'x/module-data/finance/a.txt',
    ])('refuses a file that holds %j', (name) => {
        expect(refusal(archive({ [name]: strToU8('') }))).toBe(`This file holds ${name}, which a RabbitDock data file does not have`)
    })

    it('refuses a file that would unpack to more than it may, from the sizes it declares', () => {
        const content = archive({ 'module-data/finance/a.txt': new Uint8Array(100) })
        const size = JSON.stringify(index).length + 100
        expect(refusal(content, size - 1)).toBe('This file is too large to import')
        expect(readArchive(content, size).modules.get('finance')!.get('a.txt')!.length).toBe(100)
    })

    // Unpacking a file whose data is broken fails, so a refusal for its size shows that the sizes
    // were read without unpacking anything.
    it('reads the sizes without unpacking, and refuses data that does not unpack', () => {
        const content = archive({ 'module-data/finance/a.txt': new Uint8Array(100) })
        // The name's first copy is in the file's local header, which its data follows.
        const name = Buffer.from('module-data/finance/a.txt')
        const data = Buffer.from(content).indexOf(name) + name.length
        content.fill(0xff, data, data + 4)
        const size = JSON.stringify(index).length + 100
        expect(refusal(content, size - 1)).toBe('This file is too large to import')
        expect(refusal(content, size)).toBe(NOT_AN_ARCHIVE)
    })
})

describe('replaceModuleData', () => {
    const tree = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).toSorted() : [])

    it('replaces a folder whole, leaving nothing of the old one or of the work beside it', async () => {
        const moduleDataDir = join(folder(), 'module-data')
        mkdirSync(join(moduleDataDir, 'finance', 'old'), { recursive: true })
        writeFileSync(join(moduleDataDir, 'finance', 'old', 'gone.txt'), 'old')
        writeFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'old')
        // What a crash during an earlier import would leave.
        mkdirSync(join(moduleDataDir, '.importing-finance', 'half'), { recursive: true })
        mkdirSync(join(moduleDataDir, '.replaced-finance', 'old'), { recursive: true })
        await replaceModuleData(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')], ['files/note.txt', strToU8('note')]]))
        expect(tree(moduleDataDir)).toEqual(['finance', join('finance', 'data.sqlite'), join('finance', 'files'), join('finance', 'files', 'note.txt')])
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('new')
    })

    it('creates the folder of a module that had none, an empty one for no files, and removes it for null', async () => {
        const moduleDataDir = join(folder(), 'module-data')
        await replaceModuleData(moduleDataDir, 'finance', new Map())
        expect(tree(moduleDataDir)).toEqual(['finance'])
        await replaceModuleData(moduleDataDir, 'finance', null)
        expect(tree(moduleDataDir)).toEqual([])
        await replaceModuleData(moduleDataDir, 'gone', null)
        expect(tree(moduleDataDir)).toEqual([])
    })

    // A folder with a file open in it, which Windows does not let move, like one the antivirus reads.
    it.runIf(process.platform === 'win32')('keeps the old folder when it cannot be moved aside', async () => {
        const moduleDataDir = join(folder(), 'module-data')
        mkdirSync(join(moduleDataDir, 'finance'), { recursive: true })
        writeFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'old')
        const handle = openSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'r')
        try {
            await expect(replaceModuleData(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')]]))).rejects.toMatchObject({ code: 'EPERM' })
        } finally {
            closeSync(handle)
        }
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('old')
    })
})

describe('backups', () => {
    it('names a backup after when it was made, in an order that sorts', () => {
        expect(backupFileName(new Date(2026, 0, 5, 7, 3, 9))).toBe('Before import 2026-01-05 07-03-09.rabbitdock')
    })

    it('keeps the most recent backups and touches nothing else', async () => {
        const dir = folder()
        const others = ['notes.txt', 'Before import 2026-01-01 09-00-00.txt', 'Old Before import 2026-01-01 09-00-00.rabbitdock', 'Before import 2026-01-01 09-00-00.rabbitdock.bak']
        const names = ['Before import 2026-01-01 10-00-00.rabbitdock', 'Before import 2026-01-02 10-00-00.rabbitdock', 'Before import 2026-01-03 10-00-00.rabbitdock', ...others]
        for (const name of names) writeFileSync(join(dir, name), '')
        await keepRecentBackups(dir, 2)
        expect(readdirSync(dir).toSorted()).toEqual(['Before import 2026-01-02 10-00-00.rabbitdock', 'Before import 2026-01-03 10-00-00.rabbitdock', ...others].toSorted())
    })
})
