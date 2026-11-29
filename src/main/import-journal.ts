import { existsSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { strFromU8 } from 'fflate'
import { keepRecentBackups, readArchive } from './data-archive'
import { replaceFolder, retrying } from './folders'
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

// What an import that did not finish holds back while its data waits to be put back, the modules
// it touched, or all of them when its journal cannot be read. Their backends take no calls, no
// other import starts and none of them can be uninstalled, so nothing changes the data that the
// next try puts back.
export interface PendingImport {
    modules: string[] | 'all'
}

export function holdsModule(pending: PendingImport | undefined, id: string): boolean {
    return pending !== undefined && (pending.modules === 'all' || pending.modules.includes(id))
}

// A recovery that failed, with what it holds back, since its journal stays for the next start.
export class RecoveryError extends Error {
    pending: PendingImport

    constructor(message: string, pending: PendingImport) {
        super(message)
        this.pending = pending
    }
}

// Written beside the journal and renamed over it, so that a crash leaves either the whole journal
// or none. A journal that is there already belongs to an import whose data is not back yet, which
// a new one must not write over.
export async function beginImport(file: string, journal: ImportJournal): Promise<void> {
    if (existsSync(file)) throw new Error('An import that did not finish waits for its data to be put back')
    await writeFile(`${file}.tmp`, JSON.stringify(journal))
    await rename(`${file}.tmp`, file)
}

// A file that another program holds for a moment is tried again, see retrying, since rm only does
// that by itself for a folder.
export async function endImport(file: string): Promise<void> {
    await retrying(() => rm(file, { force: true }))
}

// Removes the journal of an import that is done, or whose data came back after it failed. A journal
// that will not go has the next start put back the data from before the import, over whatever
// changes it meanwhile, so the modules stay held back, through hold, and it fails with the reason.
export async function finishImport(file: string, modules: string[], hold: (pending: PendingImport) => void): Promise<void> {
    try {
        await endImport(file)
    } catch (error) {
        hold({ modules })
        throw new Error(
            `Its journal could not be removed, ${error instanceof Error ? error.message : String(error)}, so the next start puts back the data from before it, and the modules it touched stay closed until then`,
        )
    }
}

// Removes the oldest backups, see keepRecentBackups, unless an import waits for its data to be put
// back, since its journal points to one of them, which has to stay until the data is back.
export async function rotateBackups(file: string, backupsDir: string, count: number): Promise<void> {
    if (!existsSync(file)) await keepRecentBackups(backupsDir, count)
}

// Puts back, from its backup, what an import left halfway when the app stopped in the middle of
// it, like on a crash or a power cut, so that it changes nothing instead of some of it. Taking the
// data back to before the import works whether or not the imported file is still there. Returns
// the backup's path after an import like that, and undefined after none. The journal goes only
// once everything is back, so a recovery that fails, or that another crash stops halfway, starts
// over at the next start, which putting back the same backup again allows. It fails with a
// RecoveryError, which says what stays held back meanwhile.
export async function recoverImport(file: string, moduleDataDir: string, preferencesFile: string): Promise<string | undefined> {
    let data
    try {
        data = await readFile(file)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
    }
    const journal = parseJournal(strFromU8(data))
    if (!journal) throw new RecoveryError('Its journal cannot be read, so which modules it touched is not known. The backups from before each import are in the backups folder of the profile', { modules: 'all' })
    try {
        const contents = readArchive(await readFile(journal.backup))
        for (const id of journal.modules) await replaceFolder(moduleDataDir, id, contents.modules.get(id) ?? null)
        if (journal.preferences) writePreferences(preferencesFile, contents.preferences ? parsePreferences(strFromU8(contents.preferences)) : { theme: 'system' })
    } catch (error) {
        throw new RecoveryError(`${error instanceof Error ? error.message : String(error)}. The data from before the import is in the backup ${journal.backup}`, { modules: journal.modules })
    }
    // The data is back, but a journal that stays has the next start put it back again, over
    // whatever changes it meanwhile, so the modules stay held back all the same.
    try {
        await endImport(file)
    } catch (error) {
        throw new RecoveryError(`The data is as it was before the import, but its journal could not be removed, ${error instanceof Error ? error.message : String(error)}`, { modules: journal.modules })
    }
    return journal.backup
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
