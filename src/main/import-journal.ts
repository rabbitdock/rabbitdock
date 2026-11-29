import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { strFromU8 } from 'fflate'
import { readArchive } from './data-archive'
import { replaceFolder } from './folders'
import { isModuleId } from './module-manifest.mts'
import { parsePreferences, writePreferences } from './preferences'

// The journal's name in the profile's folder.
export const IMPORT_JOURNAL = 'import-journal.json'

// What an import notes once its backup is written and before it replaces anything, see
// recoverImport, and removes once it is done.
export interface ImportJournal {
    // The backup of what the import replaces.
    backup: string
    // The modules whose data it replaces.
    modules: string[]
    // Whether it replaces the preferences too, which an import of all of the app's data does.
    preferences: boolean
}

// Written beside the journal and renamed over it, so that a crash leaves either the whole journal
// or none.
export async function beginImport(file: string, journal: ImportJournal): Promise<void> {
    await writeFile(`${file}.tmp`, JSON.stringify(journal))
    await rename(`${file}.tmp`, file)
}

export async function endImport(file: string): Promise<void> {
    await rm(file, { force: true })
}

// Puts back, from its backup, what an import left halfway when the app stopped in the middle of
// it, like on a crash or a power cut, so that it changes nothing instead of some of it. Taking the
// data back to before the import works always, since the backup is there, while the imported file
// may be gone. Returns the backup's path after an import like that, and undefined after none. The
// journal goes either way, and a failure says where the backup is, so that the next start shows it
// once and tries nothing again.
export async function recoverImport(file: string, moduleDataDir: string, preferencesFile: string): Promise<string | undefined> {
    let data
    try {
        data = await readFile(file)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
    }
    try {
        const journal = parseJournal(strFromU8(data))
        if (!journal) throw new Error('Its journal cannot be read, so the data may be partly imported. The backups before each import are in the backups folder of the profile')
        try {
            const contents = readArchive(await readFile(journal.backup))
            for (const id of journal.modules) await replaceFolder(moduleDataDir, id, contents.modules.get(id) ?? null)
            if (journal.preferences) writePreferences(preferencesFile, contents.preferences ? parsePreferences(strFromU8(contents.preferences)) : { theme: 'system' })
        } catch (error) {
            throw new Error(`${error instanceof Error ? error.message : String(error)}. Import the backup in ${journal.backup} to have the data from before the import`)
        }
        return journal.backup
    } finally {
        await endImport(file)
    }
}

// The journal in this text, or undefined for text that is not one, like what a disk error left.
function parseJournal(text: string): ImportJournal | undefined {
    let value: unknown
    try {
        value = JSON.parse(text)
    } catch {
        // Text that is not JSON is no journal either.
    }
    const { backup, modules, preferences } = (value ?? {}) as Record<string, unknown>
    if (typeof backup !== 'string' || backup === '' || !Array.isArray(modules) || !modules.every(isModuleId) || typeof preferences !== 'boolean') return undefined
    return { backup, modules, preferences }
}
