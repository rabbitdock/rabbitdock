import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { buildArchive } from './data-archive'
import { beginImport, endImport, finishImport, holdsModule, IMPORT_JOURNAL, RecoveryError, recoverImport, rotateBackups } from './import-journal'

// The real rename and rm, which a test can make fail for one path, like a crash during the recovery
// or a journal that another program holds.
vi.mock(import('node:fs/promises'), async (importOriginal) => {
    const fs = await importOriginal()
    return { ...fs, rename: vi.fn(fs.rename), rm: vi.fn(fs.rm) }
})
const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')

const folders: string[] = []

afterEach(() => {
    vi.mocked(rename).mockImplementation(fs.rename)
    vi.mocked(rm).mockImplementation(fs.rm)
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

// What a recovery fails with, as it is thrown, so that a test can look at what it holds back.
async function failure(recovery: Promise<unknown>): Promise<RecoveryError> {
    const error = await recovery.then(() => undefined, (reason: unknown) => reason)
    expect(error).toBeInstanceOf(RecoveryError)
    return error as RecoveryError
}

// A profile whose finance and notes hold the data from before an import, with that data's backup.
async function profileWithBackup(preferences?: string) {
    const root = mkdtempSync(join(tmpdir(), 'rabbitdock-journal-'))
    folders.push(root)
    const moduleDataDir = join(root, 'module-data')
    const preferencesFile = join(root, 'preferences.json')
    for (const id of ['finance', 'notes']) {
        mkdirSync(join(moduleDataDir, id), { recursive: true })
        writeFileSync(join(moduleDataDir, id, 'note.txt'), `${id} before`)
    }
    if (preferences !== undefined) writeFileSync(preferencesFile, preferences)
    const backup = join(root, 'Before import.rabbitdock')
    const modules = [{ id: 'finance' }, { id: 'notes' }, { id: 'gone' }]
    // Like the backup before an import of all of the app's data, with the preferences when there are some.
    writeFileSync(backup, await buildArchive({ appVersion: '0.1.0', now: new Date(), moduleDataDir, modules, preferencesFile }))
    return { root, moduleDataDir, preferencesFile, backup, journalFile: join(root, IMPORT_JOURNAL) }
}

const note = (moduleDataDir: string, id: string) => readFileSync(join(moduleDataDir, id, 'note.txt'), 'utf8')

describe('beginImport and endImport', () => {
    it('writes the whole journal or none, and removes it, also when it is gone already', async () => {
        const { root, journalFile, backup } = await profileWithBackup()
        await beginImport(journalFile, { backup, modules: ['finance'], preferences: false })
        expect(JSON.parse(readFileSync(journalFile, 'utf8'))).toEqual({ backup, modules: ['finance'], preferences: false })
        expect(readdirSync(root).filter((name) => name.endsWith('.tmp'))).toEqual([])
        await endImport(journalFile)
        expect(existsSync(journalFile)).toBe(false)
        await endImport(journalFile)
    })

    it('removes a journal that another program holds for a moment, at a later try', async () => {
        const { journalFile, backup } = await profileWithBackup()
        await beginImport(journalFile, { backup, modules: ['finance'], preferences: false })
        failToRemove(journalFile, 'EBUSY', 2)
        await endImport(journalFile)
        expect(existsSync(journalFile)).toBe(false)
        expect(vi.mocked(rm).mock.calls.filter(([path]) => String(path) === journalFile)).toHaveLength(3)
    })

    it('refuses to write over the journal of an import whose data is not back yet', async () => {
        const { journalFile, backup } = await profileWithBackup()
        await beginImport(journalFile, { backup, modules: ['finance'], preferences: false })
        await expect(beginImport(journalFile, { backup: 'other', modules: ['notes'], preferences: true })).rejects.toThrow('An import that did not finish waits for its data to be put back')
        expect(JSON.parse(readFileSync(journalFile, 'utf8'))).toEqual({ backup, modules: ['finance'], preferences: false })
    })
})

// Makes removing the journal fail with this error, like a disk error for good, or a moment where
// another program holds it for only so many tries.
function failToRemove(journalFile: string, code: string, times = Infinity) {
    let failures = 0
    vi.mocked(rm).mockImplementation(async (path, options) =>
        String(path) === journalFile && failures++ < times ? Promise.reject(Object.assign(new Error(code), { code })) : fs.rm(path, options),
    )
}

describe('finishImport', () => {
    it('removes the journal of an import that is done, and holds nothing back', async () => {
        const { journalFile, backup } = await profileWithBackup()
        await beginImport(journalFile, { backup, modules: ['finance'], preferences: false })
        const hold = vi.fn()
        await finishImport(journalFile, ['finance'], hold)
        expect(existsSync(journalFile)).toBe(false)
        expect(hold).not.toHaveBeenCalled()
    })

    it('holds back the modules when the journal will not go, since the next start would put the data back', async () => {
        const { journalFile, backup } = await profileWithBackup()
        await beginImport(journalFile, { backup, modules: ['finance', 'notes'], preferences: true })
        failToRemove(journalFile, 'EIO')
        const hold = vi.fn()
        await expect(finishImport(journalFile, ['finance', 'notes'], hold)).rejects.toThrow(
            'Its journal could not be removed, EIO, so the next start puts back the data from before it, and the modules it touched stay closed until then',
        )
        expect(hold).toHaveBeenCalledExactlyOnceWith({ modules: ['finance', 'notes'] })
        expect(existsSync(journalFile)).toBe(true)
    })
})

describe('rotateBackups', () => {
    it('keeps every backup while an import waits for its data, and the newest ones otherwise', async () => {
        const { root, journalFile } = await profileWithBackup()
        const backups = join(root, 'backups')
        mkdirSync(backups)
        const names = ['Before import 2026-01-01 10-00-00.rabbitdock', 'Before uninstall 2026-01-02 10-00-00.rabbitdock', 'Before import 2026-01-03 10-00-00.rabbitdock']
        names.forEach((name, order) => {
            writeFileSync(join(backups, name), '')
            utimesSync(join(backups, name), 1_000 + order, 1_000 + order)
        })
        await beginImport(journalFile, { backup: join(backups, names[0]!), modules: ['finance'], preferences: false })
        await rotateBackups(journalFile, backups, 2)
        expect(readdirSync(backups).toSorted()).toEqual(names.toSorted())
        await endImport(journalFile)
        await rotateBackups(journalFile, backups, 2)
        expect(readdirSync(backups).toSorted()).toEqual(names.slice(1).toSorted())
    })
})

describe('holdsModule', () => {
    it('holds back the modules an import touched, or all of them, and none without one', () => {
        expect([holdsModule({ modules: ['finance'] }, 'finance'), holdsModule({ modules: ['finance'] }, 'notes')]).toEqual([true, false])
        expect(holdsModule({ modules: 'all' }, 'notes')).toBe(true)
        expect(holdsModule(undefined, 'finance')).toBe(false)
    })
})

describe('recoverImport', () => {
    it('does nothing when no import was stopped', async () => {
        const { moduleDataDir, preferencesFile, journalFile } = await profileWithBackup()
        expect(await recoverImport(journalFile, moduleDataDir, preferencesFile)).toBeUndefined()
        expect(note(moduleDataDir, 'finance')).toBe('finance before')
    })

    it('puts back every module of a stopped import from its backup, and its preferences', async () => {
        const { moduleDataDir, preferencesFile, backup, journalFile } = await profileWithBackup('{ "theme": "dark" }')
        // Stopped after finance took the imported data and a module that the backup lacks came in.
        writeFileSync(join(moduleDataDir, 'finance', 'note.txt'), 'finance imported')
        mkdirSync(join(moduleDataDir, 'gone'))
        writeFileSync(join(moduleDataDir, 'gone', 'note.txt'), 'gone imported')
        writeFileSync(preferencesFile, '{ "theme": "light" }')
        await beginImport(journalFile, { backup, modules: ['finance', 'notes', 'gone'], preferences: true })
        expect(await recoverImport(journalFile, moduleDataDir, preferencesFile)).toBe(backup)
        // The backup has gone with no data, as it was before the import.
        expect([note(moduleDataDir, 'finance'), note(moduleDataDir, 'notes'), readdirSync(join(moduleDataDir, 'gone'))]).toEqual(['finance before', 'notes before', []])
        expect(JSON.parse(readFileSync(preferencesFile, 'utf8'))).toEqual({ theme: 'dark' })
        expect(existsSync(journalFile)).toBe(false)
    })

    it('leaves the preferences and the other modules alone when the import did not touch them', async () => {
        const { moduleDataDir, preferencesFile, backup, journalFile } = await profileWithBackup()
        writeFileSync(join(moduleDataDir, 'finance', 'note.txt'), 'finance imported')
        writeFileSync(join(moduleDataDir, 'notes', 'note.txt'), 'notes changed later')
        writeFileSync(preferencesFile, '{ "theme": "light" }')
        await beginImport(journalFile, { backup, modules: ['finance'], preferences: false })
        await recoverImport(journalFile, moduleDataDir, preferencesFile)
        expect([note(moduleDataDir, 'finance'), note(moduleDataDir, 'notes')]).toEqual(['finance before', 'notes changed later'])
        expect(readFileSync(preferencesFile, 'utf8')).toBe('{ "theme": "light" }')
    })

    it('takes the default preferences back when there were none before the import', async () => {
        const { moduleDataDir, preferencesFile, backup, journalFile } = await profileWithBackup()
        writeFileSync(preferencesFile, '{ "theme": "light" }')
        await beginImport(journalFile, { backup, modules: [], preferences: true })
        await recoverImport(journalFile, moduleDataDir, preferencesFile)
        expect(JSON.parse(readFileSync(preferencesFile, 'utf8'))).toEqual({ theme: 'system' })
    })

    it('keeps the journal when it cannot put the data back, holds back the modules and says where the backup is', async () => {
        const { root, moduleDataDir, preferencesFile, journalFile } = await profileWithBackup()
        const missing = join(root, 'missing.rabbitdock')
        await beginImport(journalFile, { backup: missing, modules: ['finance'], preferences: false })
        const error = await failure(recoverImport(journalFile, moduleDataDir, preferencesFile))
        expect(error.message).toMatch(new RegExp(`^ENOENT.*\\. The data from before the import is in the backup ${missing.replaceAll('\\', '\\\\')}$`))
        expect(error.pending).toEqual({ modules: ['finance'] })
        expect(JSON.parse(readFileSync(journalFile, 'utf8'))).toEqual({ backup: missing, modules: ['finance'], preferences: false })
    })

    it('holds back the modules when the data came back but the journal will not go', async () => {
        const { moduleDataDir, preferencesFile, backup, journalFile } = await profileWithBackup()
        writeFileSync(join(moduleDataDir, 'finance', 'note.txt'), 'finance imported')
        await beginImport(journalFile, { backup, modules: ['finance'], preferences: false })
        failToRemove(journalFile, 'EIO')
        const error = await failure(recoverImport(journalFile, moduleDataDir, preferencesFile))
        expect(error.message).toBe('The data is as it was before the import, but its journal could not be removed, EIO')
        expect(error.pending).toEqual({ modules: ['finance'] })
        expect(note(moduleDataDir, 'finance')).toBe('finance before')
        expect(existsSync(journalFile)).toBe(true)
    })

    it('starts over at the next start after a crash in the middle of the recovery itself', async () => {
        const { moduleDataDir, preferencesFile, backup, journalFile } = await profileWithBackup('{ "theme": "dark" }')
        for (const id of ['finance', 'notes']) writeFileSync(join(moduleDataDir, id, 'note.txt'), `${id} imported`)
        writeFileSync(preferencesFile, '{ "theme": "light" }')
        await beginImport(journalFile, { backup, modules: ['finance', 'notes'], preferences: true })
        // Stopped after finance came back, before notes and the preferences did.
        vi.mocked(rename).mockImplementation(async (from, to) => (String(to).endsWith('.replaced-notes') ? Promise.reject(Object.assign(new Error('EIO'), { code: 'EIO' })) : fs.rename(from, to)))
        expect((await failure(recoverImport(journalFile, moduleDataDir, preferencesFile))).pending).toEqual({ modules: ['finance', 'notes'] })
        expect([note(moduleDataDir, 'finance'), note(moduleDataDir, 'notes'), readFileSync(preferencesFile, 'utf8')]).toEqual(['finance before', 'notes imported', '{ "theme": "light" }'])
        expect(existsSync(journalFile)).toBe(true)

        vi.mocked(rename).mockImplementation(fs.rename)
        expect(await recoverImport(journalFile, moduleDataDir, preferencesFile)).toBe(backup)
        expect([note(moduleDataDir, 'finance'), note(moduleDataDir, 'notes')]).toEqual(['finance before', 'notes before'])
        expect(JSON.parse(readFileSync(preferencesFile, 'utf8'))).toEqual({ theme: 'dark' })
        expect(existsSync(journalFile)).toBe(false)
    })

    it.each(['not JSON', 'null', '{}', '{ "backup": 5, "modules": [], "preferences": false }', '{ "backup": "", "modules": [], "preferences": false }', '{ "backup": "b", "modules": ["Bad"], "preferences": false }', '{ "backup": "b", "modules": {}, "preferences": false }', '{ "backup": "b", "modules": [], "preferences": "yes" }'])(
        'keeps the journal %j, which it cannot trust, and holds back every module',
        async (text) => {
            const { moduleDataDir, preferencesFile, journalFile } = await profileWithBackup()
            writeFileSync(journalFile, text)
            const error = await failure(recoverImport(journalFile, moduleDataDir, preferencesFile))
            expect(error.message).toBe('Its journal cannot be read, so which modules it touched is not known. The backups from before each import are in the backups folder of the profile')
            expect(error.pending).toEqual({ modules: 'all' })
            expect(readFileSync(journalFile, 'utf8')).toBe(text)
            expect(note(moduleDataDir, 'finance')).toBe('finance before')
        },
    )

    it('fails on a journal it cannot read for another reason than its absence', async () => {
        const { moduleDataDir, preferencesFile, journalFile } = await profileWithBackup()
        mkdirSync(journalFile)
        await expect(recoverImport(journalFile, moduleDataDir, preferencesFile)).rejects.toMatchObject({ code: 'EISDIR' })
    })
})
