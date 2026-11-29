import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { buildArchive } from './data-archive'
import { beginImport, endImport, IMPORT_JOURNAL, recoverImport } from './import-journal'

const folders: string[] = []

afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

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

    it('says where the backup is when it cannot put the data back, and tries no more', async () => {
        const { root, moduleDataDir, preferencesFile, journalFile } = await profileWithBackup()
        const missing = join(root, 'missing.rabbitdock')
        await beginImport(journalFile, { backup: missing, modules: ['finance'], preferences: false })
        await expect(recoverImport(journalFile, moduleDataDir, preferencesFile)).rejects.toThrow(new RegExp(`^ENOENT.*\\. Import the backup in ${missing.replaceAll('\\', '\\\\')} to have the data from before the import$`))
        expect(existsSync(journalFile)).toBe(false)
        expect(note(moduleDataDir, 'finance')).toBe('finance before')
    })

    it.each(['not JSON', 'null', '{}', '{ "backup": 5, "modules": [], "preferences": false }', '{ "backup": "", "modules": [], "preferences": false }', '{ "backup": "b", "modules": ["Bad"], "preferences": false }', '{ "backup": "b", "modules": {}, "preferences": false }', '{ "backup": "b", "modules": [], "preferences": "yes" }'])(
        'refuses the journal %j, which it cannot trust, and removes it',
        async (text) => {
            const { moduleDataDir, preferencesFile, journalFile } = await profileWithBackup()
            writeFileSync(journalFile, text)
            await expect(recoverImport(journalFile, moduleDataDir, preferencesFile)).rejects.toThrow(
                'Its journal cannot be read, so the data may be partly imported. The backups before each import are in the backups folder of the profile',
            )
            expect(existsSync(journalFile)).toBe(false)
        },
    )

    it('fails on a journal it cannot read for another reason than its absence', async () => {
        const { moduleDataDir, preferencesFile, journalFile } = await profileWithBackup()
        mkdirSync(journalFile)
        await expect(recoverImport(journalFile, moduleDataDir, preferencesFile)).rejects.toMatchObject({ code: 'EISDIR' })
    })
})
