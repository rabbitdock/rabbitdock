import { app } from 'electron'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { strFromU8 } from 'fflate'
import { EXPORT_DATA_CHANNEL, IMPORT_DATA_CHANNEL, type ImportResult } from '../shared/modules'
import { canonicalLocale } from '../shared/system-locale'
import {
    ARCHIVE_EXTENSION,
    ArchiveError,
    databaseMigrations,
    databaseOf,
    archiveFileName,
    buildArchive,
    KEPT_BACKUPS,
    moduleDataFolders,
    installedDatabaseMigrations,
    isSoundDatabase,
    readArchive,
    writeBackup,
    type ArchiveContents,
    type ArchivedModule,
} from './data-archive'
import { showMessageBox, showOpenDialog, showSaveDialog } from './dialogs'
import { replaceFolder, retrying } from './folders'
import { beginImport, finishImport, holdsModule, rotateBackups, type PendingImport } from './import-journal'
import type { InstalledModule } from './installed-modules'
import { handleFromApp } from './ipc'
import type { ModuleBackends } from './module-backends'
import { isNewerVersion } from './module-manifest.mts'
import { parsePreferences, type Preferences } from './preferences'
import type { TaskQueue } from './task-queue'

export interface DataTransfer {
    isAppUrl(url: string): boolean
    // The profile's folders and files.
    userData: string
    moduleDataDir: string
    preferencesFile: string
    // Where an import notes what it does, see import-journal.ts, and what one that did not finish
    // holds back, which an import whose data could not come back adds.
    journalFile: string
    pendingImport(): PendingImport | undefined
    holdImport(pending: PendingImport): void
    modules(): Map<string, InstalledModule>
    backends: ModuleBackends
    oneAtATime: TaskQueue
    preferences(): Preferences
    // Applies and keeps the preferences that all of the app's data brings.
    setPreferences(preferences: Preferences): void
}

const FILTERS = [{ name: 'RabbitDock data', extensions: [ARCHIVE_EXTENSION] }]

// Exports and imports .rabbitdock files, see data-archive.ts, for all of the app's data or for one
// installed module's. The page only says which module, and the system's dialogs pick the files. All
// of the app's data holds every module that is installed or has a data folder, and the preferences.
export function handleDataTransfer(transfer: DataTransfer): void {
    const { oneAtATime } = transfer
    const installed = (moduleId: unknown): InstalledModule | undefined => {
        if (moduleId === null) return undefined
        const module = typeof moduleId === 'string' ? transfer.modules().get(moduleId) : undefined
        if (!module) throw new Error(`${String(moduleId)} is not an installed module`)
        return module
    }
    const describe = (id: string): ArchivedModule => {
        const manifest = transfer.modules().get(id)?.manifest
        return manifest ? { id, name: manifest.name, version: manifest.version } : { id }
    }
    const allModuleIds = async () => [...new Set([...transfer.modules().keys(), ...(await moduleDataFolders(transfer.moduleDataDir))])]
    const archive = (ids: string[], now: Date, withPreferences: boolean) =>
        buildArchive({ appVersion: app.getVersion(), now, moduleDataDir: transfer.moduleDataDir, modules: ids.map(describe), ...(withPreferences && { preferencesFile: transfer.preferencesFile }) })

    handleFromApp(EXPORT_DATA_CHANNEL, transfer.isAppUrl, (moduleId) => oneAtATime(async () => {
        const module = installed(moduleId)
        // Data that waits to be put back from before an import that did not finish may be partly
        // imported, which a file would hand on as if it were whole. The modules that the import
        // did not touch export as usual.
        const pending = transfer.pendingImport()
        if (module ? holdsModule(pending, module.manifest.id) : pending) {
            throw new ArchiveError(
                module
                    ? `The data of ${module.manifest.name} waits to be put back from before an import that did not finish, so it cannot be exported until then`
                    : 'Some of the data waits to be put back from before an import that did not finish, so all of it cannot be exported until then',
            )
        }
        const now = new Date()
        const { canceled, filePath } = await showSaveDialog({
            defaultPath: join(app.getPath('documents'), archiveFileName(module?.manifest.name ?? 'RabbitDock', now)),
            filters: FILTERS,
        })
        if (canceled || !filePath) return null
        const content = await archive(module ? [module.manifest.id] : (await allModuleIds()).sort(), now, !module)
        // Written beside the chosen file, in the same folder, and renamed over it, so that a write
        // or a rename that fails, like on a full disk, leaves a file that was there as it was.
        const temporary = `${filePath}.${randomUUID()}.tmp`
        try {
            await writeFile(temporary, content)
            await retrying(() => rename(temporary, filePath))
        } catch (error) {
            await rm(temporary, { force: true }).catch((failure: unknown) => console.warn(`Could not remove ${temporary}:`, failure))
            throw error
        }
        return filePath
    }))

    // Everything in the file is checked before the confirmation, and the backup is written before
    // anything is replaced. The modules stay stopped meanwhile, so no backend writes to a folder
    // while it moves, and their next call starts them on the new data. Should any module fail to
    // move in, those already replaced get their data back from the backup, so an import changes
    // everything or nothing, and the error says where the backup is.
    handleFromApp(IMPORT_DATA_CHANNEL, transfer.isAppUrl, (moduleId) => oneAtATime(async (): Promise<ImportResult | null> => {
        const module = installed(moduleId)
        // Also with a journal that this run of the app does not know of, which beginImport refuses.
        if (transfer.pendingImport() || existsSync(transfer.journalFile)) {
            throw new ArchiveError('An import that did not finish waits for its data to be put back, so no other import starts until the next start puts it back')
        }
        const opened = await showOpenDialog({ defaultPath: app.getPath('documents'), filters: FILTERS, properties: ['openFile'] })
        const file = opened.filePaths[0]
        if (opened.canceled || !file) return null
        const contents = readArchive(await readFile(file))
        if (module && !contents.modules.has(module.manifest.id)) throw new ArchiveError(`This file has no data of ${module.manifest.name}`)
        checkImport(contents, module?.manifest.id, transfer.modules(), transfer.moduleDataDir)

        const exportedOn = new Date(contents.index.exportedAt).toLocaleString(canonicalLocale(app.getSystemLocale(), 'en-US'))
        const { response } = await showMessageBox({
            type: 'warning',
            title: 'Import data',
            message: module ? `Replace the data of ${module.manifest.name}?` : "Replace all of the app's data?",
            detail: `The file was exported on ${exportedOn}. ${module ? '' : 'Modules that are not in it lose their data, and the settings change to its own. '}A backup of what it replaces is kept first.`,
            buttons: ['Replace', 'Cancel'],
            defaultId: 1,
            cancelId: 1,
            noLink: true,
        })
        if (response !== 0) return null

        const ids = module ? [module.manifest.id] : [...new Set([...(await allModuleIds()), ...contents.modules.keys()])].sort()
        const now = new Date()
        const backupsDir = join(transfer.userData, 'backups')
        let backup = ''
        await transfer.backends.whileStopped(ids, 'because its data was imported', async () => {
            const before = await archive(ids, now, !module)
            backup = await writeBackup(backupsDir, 'import', now, before)
            await beginImport(transfer.journalFile, { backup, modules: ids, preferences: !module })
            const replaced: string[] = []
            try {
                for (const id of ids) {
                    await replaceFolder(transfer.moduleDataDir, id, contents.modules.get(id) ?? null)
                    replaced.push(id)
                }
                if (!module) transfer.setPreferences(contents.preferences ? parsePreferences(strFromU8(contents.preferences)) : { theme: 'system' })
            } catch (error) {
                // A swap that failed and could not move the old folder back either left the module
                // without a folder, its data in .replaced-<id>, so it comes back from the backup too.
                // Any other failed swap left the folder as it was.
                const failed = ids[replaced.length]
                const stranded = failed !== undefined && !existsSync(join(transfer.moduleDataDir, failed))
                const reason = error instanceof Error ? error.message : String(error)
                // When the data cannot come back now, the journal stays, so the next start puts it
                // back from the backup, and the modules stay held back until then.
                if (!(await putBack(transfer.moduleDataDir, before, stranded ? [...replaced, failed] : replaced))) {
                    transfer.holdImport({ modules: ids })
                    throw new Error(`${reason}. Putting the data back failed too, so the next start puts it back from the backup in ${backup}, and the modules it touched stay closed until then`)
                }
                const back = `${reason}. The data is as it was, and a backup of it is in ${backup}`
                await finishImport(transfer.journalFile, ids, transfer.holdImport).catch((failure: unknown) => {
                    throw new Error(`${back}. ${(failure as Error).message}`)
                })
                throw new Error(back)
            }
            await finishImport(transfer.journalFile, ids, transfer.holdImport).catch((failure: unknown) => {
                throw new Error(`The import is done. ${(failure as Error).message}`)
            })
            // The import is done by now, and the oldest backups go at the next one.
            await rotateBackups(transfer.journalFile, backupsDir, KEPT_BACKUPS).catch((error: unknown) => console.warn('Could not remove the oldest backups:', error))
        })
        return { file, backup, theme: transfer.preferences().theme }
    }))
}

// Gives the modules an import already replaced their data from before it, which the backup also
// holds, and says whether it could.
async function putBack(moduleDataDir: string, before: Uint8Array, replaced: string[]): Promise<boolean> {
    try {
        const earlier = readArchive(before)
        for (const id of replaced) await replaceFolder(moduleDataDir, id, earlier.modules.get(id) ?? null)
        return true
    } catch (failure) {
        console.error('Could not put the data back after a failed import:', failure)
        return false
    }
}

// What an import checks against the installed modules, besides what readArchive checks in the file.
// All of the data cannot come from a file with one module's, whose import would empty the others,
// and a module's data cannot come from a newer version of it, which the installed one cannot open,
// or hold a damaged database.
function checkImport(contents: ArchiveContents, moduleId: string | undefined, modules: Map<string, InstalledModule>, moduleDataDir: string): void {
    const { index } = contents
    const title = (id: string) => modules.get(id)?.manifest.name ?? index.modules.find((module) => module.id === id)?.name ?? id
    if (moduleId === undefined && index.scope === 'module') {
        throw new ArchiveError(`This file holds only the data of ${title(index.modules[0]!.id)}, which its own row in the settings imports`)
    }
    for (const id of moduleId === undefined ? contents.modules.keys() : [moduleId]) {
        const installed = modules.get(id)?.manifest.version
        const version = index.modules.find((module) => module.id === id)?.version
        if (installed && version && isNewerVersion(version, installed)) {
            throw new ArchiveError(`This file holds the data of ${title(id)} ${version}, which the installed ${installed} cannot open`)
        }
        const database = databaseOf(contents.modules.get(id))
        if (database && !isSoundDatabase(database)) throw new ArchiveError(`The data of ${title(id)} in this file is damaged`)
        // Data that a module left behind once it was uninstalled comes without a version. Its
        // database still says how many migrations it ran, and so does the installed version's own
        // data, when there is some, so data from a newer version shows anyway.
        if (installed && !version && database) {
            const current = installedDatabaseMigrations(moduleDataDir, id)
            const archived = databaseMigrations(database)
            if (current !== undefined && archived !== undefined && archived > current) {
                throw new ArchiveError(`This file holds the data of ${title(id)} from a version newer than the installed ${installed}, which cannot open it`)
            }
        }
    }
}
