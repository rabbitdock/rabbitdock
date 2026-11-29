import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { strFromU8, strToU8, unzipSync, zipSync, type Zippable } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    ARCHIVE_INDEX,
    ArchiveError,
    archiveFileName,
    databaseOf,
    backupFileName,
    buildArchive,
    isSoundDatabase,
    keepRecentBackups,
    moduleDataFolders,
    readArchive,
    recoverModuleData,
    replaceModuleData,
    retrying,
    writeBackup,
    type ArchiveSource,
} from './data-archive'

// The real functions, which a test can make fail for one path, like Windows does for a file that
// another program holds.
vi.mock(import('node:fs/promises'), async (importOriginal) => {
    const fs = await importOriginal()
    return { ...fs, rename: vi.fn(fs.rename), rm: vi.fn(fs.rm), writeFile: vi.fn(fs.writeFile) }
})
const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')

function failure(code: string): Error {
    return Object.assign(new Error(code), { code })
}

const folders: string[] = []
const databases: DatabaseSync[] = []

afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(rename).mockImplementation(fs.rename)
    vi.mocked(rm).mockImplementation(fs.rm)
    vi.mocked(writeFile).mockImplementation(fs.writeFile)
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
            scope: 'module',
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

    it("copies only the module's database through SQLite's backup, and every other file as it is", async () => {
        const moduleDataDir = join(folder(), 'module-data')
        const dir = join(moduleDataDir, 'finance')
        mkdirSync(dir, { recursive: true })
        // As it is, this file still lacks the row that waits in other.sqlite-wal.
        const other = new DatabaseSync(join(dir, 'other.sqlite'))
        databases.push(other)
        other.exec('PRAGMA journal_mode = WAL; CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (1)')
        const files = unzipSync(await buildArchive(source(moduleDataDir)))
        expect(Buffer.from(files['module-data/finance/other.sqlite']!).equals(readFileSync(join(dir, 'other.sqlite')))).toBe(true)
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

    it('copies a database file that SQLite cannot read as it is, so a module left with one can still be exported', async () => {
        const moduleDataDir = join(folder(), 'module-data')
        mkdirSync(join(moduleDataDir, 'finance'), { recursive: true })
        writeFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'not a database '.repeat(100))
        const files = unzipSync(await buildArchive(source(moduleDataDir)))
        expect(strFromU8(files['module-data/finance/data.sqlite']!)).toBe('not a database '.repeat(100))
    })

    it('fails on a database that another connection holds, instead of copying it halfway', async () => {
        const moduleDataDir = join(folder(), 'module-data')
        mkdirSync(join(moduleDataDir, 'finance'), { recursive: true })
        const database = new DatabaseSync(join(moduleDataDir, 'finance', 'data.sqlite'))
        databases.push(database)
        database.exec('CREATE TABLE t (x INTEGER); BEGIN EXCLUSIVE; INSERT INTO t VALUES (1)')
        await expect(buildArchive(source(moduleDataDir))).rejects.toThrow()
        database.exec('ROLLBACK')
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
const index = { format: 1, app: '0.1.0', exportedAt: '2026-11-29T12:00:00.000Z', scope: 'all', modules: [{ id: 'finance', name: 'Finance', version: '0.1.0' }, { id: 'gone' }], preferences: true }

// A .rabbitdock file with this index, like the one above, and these other files.
function archive(files: Zippable, indexContent: unknown = index): Uint8Array {
    return zipSync({ [ARCHIVE_INDEX]: strToU8(JSON.stringify(indexContent)), ...files })
}

// The zip with the central directory's entry for name listed a second time, at the directory's end.
function listedTwice(zip: Uint8Array, name: string): Uint8Array {
    const view = Buffer.from(zip)
    const end = view.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
    let at = view.readUInt32LE(end + 16)
    while (view.toString('utf8', at + 46, at + 46 + view.readUInt16LE(at + 28)) !== name) {
        at += 46 + view.readUInt16LE(at + 28) + view.readUInt16LE(at + 30) + view.readUInt16LE(at + 32)
    }
    const entry = view.subarray(at, at + 46 + view.readUInt16LE(at + 28) + view.readUInt16LE(at + 30) + view.readUInt16LE(at + 32))
    const out = Buffer.concat([view.subarray(0, end), entry, view.subarray(end)])
    const record = end + entry.length
    out.writeUInt16LE(out.readUInt16LE(record + 8) + 1, record + 8)
    out.writeUInt16LE(out.readUInt16LE(record + 10) + 1, record + 10)
    out.writeUInt32LE(out.readUInt32LE(record + 12) + entry.length, record + 12)
    return new Uint8Array(out)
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
        expect(contents.index).toEqual({ format: 1, app: '0.1.0', exportedAt: '2026-11-29T12:00:00.000Z', scope: 'all', modules, preferences: true })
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
            { ...index, modules: [{ id: 'finance', name: 1 }] },
            { ...index, modules: [{ id: 'finance', version: 1 }] },
            { ...index, scope: undefined },
            { ...index, scope: 'everything' },
            { ...index, scope: 'everything', modules: [{ id: 'finance' }] },
            { ...index, scope: 'module' },
            { ...index, scope: 'module', modules: [] },
            { ...index, scope: 'module', modules: undefined },
        ]) {
            expect(refusal(archive({}, broken)), JSON.stringify(broken)).toBe(NOT_AN_ARCHIVE)
        }
    })

    it("takes a file with one module's data", () => {
        const contents = readArchive(archive({ 'module-data/finance/a.txt': strToU8('a') }, { ...index, scope: 'module', modules: [{ id: 'finance' }], preferences: false }))
        expect(contents.index.scope).toBe('module')
        expect([...contents.modules.keys()]).toEqual(['finance'])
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
        'module-data/finance/data.sqlite-journal',
        'module-data/finance/data.sqlite-wal',
        'module-data/finance/data.sqlite-shm',
        'module-data/finance/CON',
        'module-data/finance/nul.txt',
        'module-data/finance/sub/Aux',
        'module-data/finance/com1.log',
        'module-data/finance/LPT9',
    ])('refuses a file that holds %j', (name) => {
        expect(refusal(archive({ [name]: strToU8('') }))).toBe(`This file holds ${name}, which a RabbitDock data file does not have`)
    })

    it('takes names that only look like the ones it refuses', () => {
        const names = ['console.txt', 'xcon.txt', 'nullable', 'com10', 'data.sqlite-backup', 'sub/data.sqlite-wal', 'a.b/c', 'x', 'xy', 'x.y/z']
        const contents = readArchive(archive(Object.fromEntries(names.map((name) => [`module-data/finance/${name}`, strToU8('')]))))
        expect([...contents.modules.get('finance')!.keys()].toSorted()).toEqual(names.toSorted())
    })

    // Windows does not tell apart names that differ only in case.
    it.each([
        [['module-data/finance/a', 'module-data/finance/A/b']],
        [['module-data/finance/A/b', 'module-data/finance/a']],
        [['module-data/finance/x/a', 'module-data/finance/X/A/b']],
        [['module-data/finance/note.txt', 'module-data/finance/NOTE.txt']],
    ])('refuses names that would take the same place in a folder, like %j', (names) => {
        expect(refusal(archive(Object.fromEntries(names.map((name) => [name, strToU8('')]))))).toBe(`This file holds ${names[1]}, which a RabbitDock data file does not have`)
        // The same names in two modules' folders do not meet.
        const apart = { 'module-data/finance/a': strToU8(''), 'module-data/gone/A/b': strToU8('') }
        expect(readArchive(archive(apart)).modules.get('gone')!.has('A/b')).toBe(true)
    })

    it('counts the bytes that come out, whatever size the file declares, and stops past the limit', () => {
        const content = archive({ 'module-data/finance/a.txt': [new Uint8Array(1000), { level: 0 }] })
        // A stored file's declared size, in its local header and in the central directory, which
        // say 0 instead of 1000.
        const view = Buffer.from(content.buffer)
        for (let at = view.indexOf(Buffer.from('module-data/finance/a.txt')); at !== -1; at = view.indexOf(Buffer.from('module-data/finance/a.txt'), at + 1)) {
            const local = view.readUInt32LE(at - 30) === 0x04034b50
            view.writeUInt32LE(0, at - (local ? 30 : 46) + (local ? 22 : 24))
        }
        const size = JSON.stringify(index).length + 1000
        expect(refusal(content, size - 1)).toBe('This file is too large to import')
        expect(readArchive(content, size).modules.get('finance')!.get('a.txt')!.length).toBe(1000)
    })

    it('stops unpacking a file that would grow far past the limit long before it is done', () => {
        // 64 MiB of zeros, which deflate takes down to about 64 KiB.
        const content = archive({ 'module-data/finance/zeros': new Uint8Array(64 * 2 ** 20) })
        expect(refusal(content, 2 ** 20)).toBe('This file is too large to import')
    })

    it('reads a file in pieces that ends right where the last piece does', () => {
        const sized = (length: number) => archive({ 'module-data/finance/big': [new Uint8Array(length).fill(7), { level: 0 }] })
        const length = 2 * 65_536 - sized(0).length
        const content = sized(length)
        expect(content.length).toBe(2 * 65_536)
        expect(readArchive(content).modules.get('finance')!.get('big')).toEqual(new Uint8Array(length).fill(7))
    })

    it('refuses a zip whose central directory lists a file twice, or one the zip does not hold', () => {
        const content = archive({ 'module-data/finance/a.txt': strToU8('a') })
        expect(refusal(listedTwice(content, 'module-data/finance/a.txt'))).toBe(NOT_AN_ARCHIVE)
        // The name's second copy is in the central directory.
        const renamed = Buffer.from(content)
        const name = Buffer.from('module-data/finance/a.txt')
        renamed.write('module-data/finance/b.txt', renamed.indexOf(name, renamed.indexOf(name) + 1))
        expect(refusal(new Uint8Array(renamed))).toBe(NOT_AN_ARCHIVE)
    })

    it('refuses a file whose data breaks after its first pieces unpacked', () => {
        // Bytes that do not compress, so the file spans several pieces of the zip.
        let seed = 1
        const noise = new Uint8Array(200_000).map(() => (seed = (seed * 1_103_515_245 + 12_345) % 2 ** 31) & 0xff)
        const content = Buffer.from(archive({ 'module-data/finance/noise': [noise, { level: 1 }] }))
        // Breaks the data near its end, which the central directory follows.
        const directory = content.readUInt32LE(content.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) + 16)
        content.fill(0xff, directory - 2000, directory - 1000)
        expect(refusal(new Uint8Array(content))).toBe(NOT_AN_ARCHIVE)
    })

    it("finds the central directory's end before a comment, and refuses a zip without one", () => {
        const content = archive({ 'module-data/finance/a.txt': strToU8('a') })
        const comment = Buffer.from('a comment at the end of the zip')
        const commented = Buffer.concat([content, comment])
        commented.writeUInt16LE(comment.length, content.length - 2)
        expect(readArchive(new Uint8Array(commented)).modules.get('finance')!.has('a.txt')).toBe(true)
        // The longest comment a zip can have, and an end record one byte farther than that.
        const longest = Buffer.concat([content, Buffer.alloc(65_535)])
        longest.writeUInt16LE(65_535, content.length - 2)
        expect(readArchive(new Uint8Array(longest)).modules.get('finance')!.has('a.txt')).toBe(true)
        const far = Buffer.concat([content, Buffer.alloc(65_536)])
        expect(refusal(new Uint8Array(far))).toBe(NOT_AN_ARCHIVE)
    })

    it('reads a central directory whose entries also hold extra fields and comments', () => {
        const content = Buffer.from(archive({ 'module-data/finance/a.txt': strToU8('a') }))
        const record = content.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
        const directory = content.readUInt32LE(record + 16)
        // The first entry gets a 4-byte extra field and a 3-byte comment after its name.
        const nameEnd = directory + 46 + content.readUInt16LE(directory + 28)
        const added = Buffer.from([0x99, 0x99, 0x00, 0x00, 0x61, 0x62, 0x63])
        const changed = Buffer.concat([content.subarray(0, nameEnd), added, content.subarray(nameEnd)])
        changed.writeUInt16LE(4, directory + 30)
        changed.writeUInt16LE(3, directory + 32)
        changed.writeUInt32LE(changed.readUInt32LE(record + added.length + 12) + added.length, record + added.length + 12)
        expect(readArchive(new Uint8Array(changed)).modules.get('finance')!.has('a.txt')).toBe(true)
    })

    it('refuses a zip whose central directory claims more than the file holds', () => {
        const content = Buffer.from(archive({ 'module-data/finance/a.txt': strToU8('a') }))
        const record = content.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
        // A third entry, and a comment on the last one that would run past the end of the file.
        content.writeUInt16LE(3, record + 8)
        content.writeUInt16LE(3, record + 10)
        let entry = content.readUInt32LE(record + 16)
        entry += 46 + content.readUInt16LE(entry + 28)
        content.writeUInt16LE(65_535, entry + 32)
        expect(refusal(new Uint8Array(content))).toBe(NOT_AN_ARCHIVE)
    })

    it('refuses a zip that holds a file its central directory does not list', () => {
        const content = Buffer.from(archive({ 'module-data/finance/a.txt': strToU8('a') }))
        const record = content.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]))
        let entry = content.readUInt32LE(record + 16)
        while (content.toString('utf8', entry + 46, entry + 46 + content.readUInt16LE(entry + 28)) !== 'module-data/finance/a.txt') {
            entry += 46 + content.readUInt16LE(entry + 28)
        }
        const length = 46 + content.readUInt16LE(entry + 28)
        const unlisted = Buffer.concat([content.subarray(0, entry), content.subarray(entry + length)])
        const moved = record - length
        unlisted.writeUInt16LE(unlisted.readUInt16LE(moved + 8) - 1, moved + 8)
        unlisted.writeUInt16LE(unlisted.readUInt16LE(moved + 10) - 1, moved + 10)
        unlisted.writeUInt32LE(unlisted.readUInt32LE(moved + 12) - length, moved + 12)
        expect(refusal(new Uint8Array(unlisted))).toBe(NOT_AN_ARCHIVE)
    })

    it('refuses a zip whose central directory has an entry it cannot read', () => {
        const content = Buffer.from(archive({ 'module-data/finance/a.txt': strToU8('a') }))
        const directory = content.readUInt32LE(content.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])) + 16)
        content.writeUInt32LE(0, directory)
        expect(refusal(new Uint8Array(content))).toBe(NOT_AN_ARCHIVE)
    })

    it('refuses a file packed in a way it does not know', () => {
        const content = Buffer.from(archive({ 'module-data/finance/a.txt': strToU8('a'.repeat(100)) }))
        // The compression method in the file's local header, which starts 30 bytes before its name.
        content.writeUInt16LE(99, content.indexOf(Buffer.from('module-data/finance/a.txt')) - 30 + 8)
        expect(refusal(new Uint8Array(content))).toBe(NOT_AN_ARCHIVE)
    })

    it('refuses a file whose data does not unpack, or that ends before its last file does', () => {
        const content = archive({ 'module-data/finance/a.txt': strToU8('a'.repeat(1000)) })
        // Cut in its central directory, at its end or in the middle of its last file's header.
        for (const cut of [20, 60, 120, 200]) expect(refusal(content.subarray(0, content.length - cut)), String(cut)).toBe(NOT_AN_ARCHIVE)
        // The name's first copy is in the file's local header, which its data follows.
        const name = Buffer.from('module-data/finance/a.txt')
        const data = Buffer.from(content).indexOf(name) + name.length
        content.fill(0xff, data, data + 4)
        expect(refusal(content)).toBe(NOT_AN_ARCHIVE)
        expect(refusal(new Uint8Array())).toBe(NOT_AN_ARCHIVE)
    })
})

describe('isSoundDatabase', () => {
    it('leaves nothing behind in the temporary folder', () => {
        const left = () => readdirSync(tmpdir()).filter((name) => name.startsWith('rabbitdock-import-')).length
        const before = left()
        isSoundDatabase(strToU8('not a database'))
        expect(left()).toBe(before)
    })

    it('takes a database that opens and passes the quick check, and nothing else', () => {
        const path = join(folder(), 'data.sqlite')
        const database = new DatabaseSync(path)
        database.exec(`CREATE TABLE t (x TEXT); INSERT INTO t VALUES ('${'a'.repeat(5000)}')`)
        database.close()
        const sound = readFileSync(path)
        expect(isSoundDatabase(sound)).toBe(true)
        expect(isSoundDatabase(strToU8('not a database '.repeat(100)))).toBe(false)
        // A page past the header with its bytes broken.
        const damaged = Uint8Array.from(sound)
        damaged.fill(0xff, 4096 + 8, 4096 + 200)
        expect(isSoundDatabase(damaged)).toBe(false)
        expect(databaseOf(new Map([['data.sqlite', sound], ['other', strToU8('')]]))).toBe(sound)
        expect(databaseOf(new Map([['other', strToU8('')]]))).toBeUndefined()
        expect(databaseOf(undefined)).toBeUndefined()
    })
})

describe('replaceModuleData', () => {
    const tree = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).toSorted() : [])
    const withOldData = () => {
        const moduleDataDir = join(folder(), 'module-data')
        mkdirSync(join(moduleDataDir, 'finance'), { recursive: true })
        writeFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'old')
        return moduleDataDir
    }

    it('replaces a folder whole, leaving nothing of the old one or of the work beside it', async () => {
        const moduleDataDir = withOldData()
        mkdirSync(join(moduleDataDir, 'finance', 'old'))
        writeFileSync(join(moduleDataDir, 'finance', 'old', 'gone.txt'), 'old')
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

    it('moves the old folder back when the new one cannot move in, after trying again', async () => {
        const moduleDataDir = withOldData()
        vi.mocked(rename).mockImplementation(async (from, to) => (String(from).endsWith('.importing-finance') ? Promise.reject(failure('EPERM')) : fs.rename(from, to)))
        await expect(replaceModuleData(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')]]))).rejects.toMatchObject({ code: 'EPERM' })
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('old')
        expect(existsSync(join(moduleDataDir, '.replaced-finance'))).toBe(false)
        expect(vi.mocked(rename).mock.calls.filter(([from]) => String(from).endsWith('.importing-finance'))).toHaveLength(5)
    })

    it('passes on the failure when the new folder of a module that had none cannot move in', async () => {
        const moduleDataDir = join(folder(), 'module-data')
        vi.mocked(rename).mockImplementation(async (from, to) => (String(from).endsWith('.importing-finance') ? Promise.reject(failure('EPERM')) : fs.rename(from, to)))
        await expect(replaceModuleData(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')]]))).rejects.toMatchObject({ code: 'EPERM' })
        expect(existsSync(join(moduleDataDir, 'finance'))).toBe(false)
    })

    it('gets past a file that another program holds for a moment', async () => {
        const moduleDataDir = withOldData()
        vi.mocked(rename).mockRejectedValueOnce(failure('EBUSY'))
        await replaceModuleData(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')]]))
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('new')
    })

    it('keeps the new data when the old folder will not go away, with a warning', async () => {
        const moduleDataDir = withOldData()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        vi.mocked(rm).mockImplementation(async (path, options) => (String(path).endsWith('.replaced-finance') && existsSync(path) ? Promise.reject(failure('EBUSY')) : fs.rm(path, options)))
        await replaceModuleData(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')]]))
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('new')
        expect(warn).toHaveBeenCalledOnce()
        expect(warn.mock.calls[0]![0]).toBe(`Could not remove ${join(moduleDataDir, '.replaced-finance')}, which the next import or start removes:`)
    })

    // A folder with a file open in it, which Windows does not let move, like one the antivirus reads.
    it.runIf(process.platform === 'win32')('keeps the old folder when it cannot be moved aside', async () => {
        const moduleDataDir = withOldData()
        const handle = openSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'r')
        try {
            await expect(replaceModuleData(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')]]))).rejects.toMatchObject({ code: 'EPERM' })
        } finally {
            closeSync(handle)
        }
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('old')
    })
})

describe('recoverModuleData', () => {
    it('moves back the old folder of a module left without one, and removes the rest an import left', async () => {
        const moduleDataDir = join(folder(), 'module-data')
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const names = ['.replaced-finance', '.replaced-hello', 'hello', '.importing-hello', '.importing-gone', '.replaced-Bad', 'other', 'old.replaced-other']
        for (const name of names) mkdirSync(join(moduleDataDir, name), { recursive: true })
        writeFileSync(join(moduleDataDir, '.replaced-finance', 'data.sqlite'), 'old')
        await recoverModuleData(moduleDataDir)
        expect(readdirSync(moduleDataDir).toSorted()).toEqual(['finance', 'hello', 'old.replaced-other', 'other'])
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('old')
        expect(warn.mock.calls.map(([message]) => message)).toEqual(['Putting back the data of finance, which an import left in .replaced-finance'])
    })

    it('does nothing before the first module stores anything, and fails on a folder it cannot read', async () => {
        const root = folder()
        await recoverModuleData(join(root, 'module-data'))
        writeFileSync(join(root, 'module-data'), '')
        await expect(recoverModuleData(join(root, 'module-data'))).rejects.toMatchObject({ code: 'ENOTDIR' })
    })
})

describe('retrying', () => {
    it('tries an action again on the errors of a file that is busy, a few times, a little later each time', async () => {
        let calls = 0
        const busyTwice = async () => (++calls <= 2 ? Promise.reject(failure(['EPERM', 'EACCES'][calls - 1]!)) : 'done')
        expect(await retrying(busyTwice, 3, 1)).toBe('done')
        expect(calls).toBe(3)
        calls = 0
        const busy = async () => {
            calls++
            throw failure('EBUSY')
        }
        await expect(retrying(busy, 3, 1)).rejects.toMatchObject({ code: 'EBUSY' })
        expect(calls).toBe(3)
    })

    it('gives up at once on any other error, and waits longer after each try', async () => {
        let calls = 0
        const missing = async () => {
            calls++
            throw failure('ENOENT')
        }
        await expect(retrying(missing, 5, 1)).rejects.toMatchObject({ code: 'ENOENT' })
        expect(calls).toBe(1)
        const started = Date.now()
        await expect(retrying(async () => Promise.reject(failure('EBUSY')), 3, 50)).rejects.toThrow()
        // 50 and then 100 ms.
        expect(Date.now() - started).toBeGreaterThanOrEqual(140)
    })
})

describe('backups', () => {
    it('names a backup after when it was made', () => {
        expect(backupFileName(new Date(2026, 0, 5, 7, 3, 9))).toBe('Before import 2026-01-05 07-03-09.rabbitdock')
        expect(backupFileName(new Date(2026, 0, 5, 7, 3, 9), 1)).toBe('Before import 2026-01-05 07-03-09.rabbitdock')
        expect(backupFileName(new Date(2026, 0, 5, 7, 3, 9), 2)).toBe('Before import 2026-01-05 07-03-09 (2).rabbitdock')
    })

    it('numbers a backup made in the same second as another, instead of writing over it', async () => {
        const dir = join(folder(), 'backups')
        const now = new Date(2026, 0, 5, 7, 3, 9)
        const paths = [await writeBackup(dir, now, strToU8('1')), await writeBackup(dir, now, strToU8('2')), await writeBackup(dir, now, strToU8('3'))]
        expect(paths).toEqual(['', ' (2)', ' (3)'].map((number) => join(dir, `Before import 2026-01-05 07-03-09${number}.rabbitdock`)))
        expect(paths.map((path) => readFileSync(path, 'utf8'))).toEqual(['1', '2', '3'])
        vi.mocked(writeFile).mockRejectedValueOnce(failure('EACCES'))
        await expect(writeBackup(dir, now, strToU8('4'))).rejects.toMatchObject({ code: 'EACCES' })
    })

    it('keeps the backups written last and touches nothing else', async () => {
        const dir = folder()
        const others = ['notes.txt', 'Before import 2026-01-01 09-00-00.txt', 'Old Before import 2026-01-01 09-00-00.rabbitdock', 'Before import 2026-01-01 09-00-00.rabbitdock.bak']
        // Written in another order than their names sort in.
        const backups = ['Before import 2026-01-03 10-00-00.rabbitdock', 'Before import 2026-01-01 10-00-00 (2).rabbitdock', 'Before import 2026-01-01 10-00-00.rabbitdock']
        for (const name of [...backups, ...others]) writeFileSync(join(dir, name), '')
        backups.forEach((name, order) => utimesSync(join(dir, name), 1_000 + order, 1_000 + order))
        await keepRecentBackups(dir, 2)
        expect(readdirSync(dir).toSorted()).toEqual([...backups.slice(1), ...others].toSorted())
    })
})