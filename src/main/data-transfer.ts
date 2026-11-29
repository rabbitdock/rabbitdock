import { app, BrowserWindow, dialog, type MessageBoxOptions, type OpenDialogOptions, type SaveDialogOptions } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { strFromU8 } from 'fflate'
import { EXPORT_DATA_CHANNEL, IMPORT_DATA_CHANNEL, UNINSTALL_MODULE_CHANNEL, type ImportResult } from '../shared/modules'
import { canonicalLocale } from '../shared/system-locale'
import {
    ARCHIVE_EXTENSION,
    ArchiveError,
    databaseOf,
    archiveFileName,
    buildArchive,
    keepRecentBackups,
    moduleDataFolders,
    isSoundDatabase,
    readArchive,
    writeBackup,
    type ArchiveContents,
    type ArchivedModule,
} from './data-archive'
import { replaceFolder } from './folders'
import type { InstalledModule } from './installed-modules'
import { handleFromApp } from './ipc'
import type { ModuleBackends } from './module-backends'
import { isNewerVersion } from './module-manifest.mts'
import { parsePreferences, type Preferences } from './preferences'

export interface DataTransfer {
    isAppUrl(url: string): boolean
    // The profile's folders and files.
    userData: string
    modulesDir: string
    moduleDataDir: string
    preferencesFile: string
    modules(): Map<string, InstalledModule>
    // Reads the installed modules again, after one was uninstalled.
    reloadModules(): Promise<void>
    backends: ModuleBackends
    preferences(): Preferences
    // Applies and keeps the preferences that all of the app's data brings.
    setPreferences(preferences: Preferences): void
}

const FILTERS = [{ name: 'RabbitDock data', extensions: [ARCHIVE_EXTENSION] }]
// Each import keeps a backup of what it replaces, and the oldest go past this many.
const KEPT_BACKUPS = 10

// Exports and imports .rabbitdock files, see data-archive.ts, for all of the app's data or for one
// installed module's. The page only says which module, and the system's dialogs pick the files. All
// of the app's data holds every module that is installed or has a data folder, and the preferences.
export function handleDataTransfer(transfer: DataTransfer): void {
    // One export or import at a time, so an export never reads a folder that an import moves.
    let working: Promise<unknown> = Promise.resolve()
    const oneAtATime = <T>(task: () => Promise<T>): Promise<T> => {
        const run = working.then(task, task)
        working = run.catch(() => {})
        return run
    }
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
        const now = new Date()
        const { canceled, filePath } = await showSaveDialog({
            defaultPath: join(app.getPath('documents'), archiveFileName(module?.manifest.name ?? 'RabbitDock', now)),
            filters: FILTERS,
        })
        if (canceled || !filePath) return null
        await writeFile(filePath, await archive(module ? [module.manifest.id] : (await allModuleIds()).sort(), now, !module))
        return filePath
    }))

    // Everything in the file is checked before the confirmation, and the backup is written before
    // anything is replaced. The modules stay stopped meanwhile, so no backend writes to a folder
    // while it moves, and their next call starts them on the new data. Should any module fail to
    // move in, those already replaced get their data back from the backup, so an import changes
    // everything or nothing, and the error says where the backup is.
    handleFromApp(IMPORT_DATA_CHANNEL, transfer.isAppUrl, (moduleId) => oneAtATime(async (): Promise<ImportResult | null> => {
        const module = installed(moduleId)
        const opened = await showOpenDialog({ defaultPath: app.getPath('documents'), filters: FILTERS, properties: ['openFile'] })
        const file = opened.filePaths[0]
        if (opened.canceled || !file) return null
        const contents = readArchive(await readFile(file))
        if (module && !contents.modules.has(module.manifest.id)) throw new ArchiveError(`This file has no data of ${module.manifest.name}`)
        checkImport(contents, module?.manifest.id, transfer.modules())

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
            backup = await writeBackup(backupsDir, now, before)
            const replaced: string[] = []
            try {
                for (const id of ids) {
                    await replaceFolder(transfer.moduleDataDir, id, contents.modules.get(id) ?? null)
                    replaced.push(id)
                }
                if (!module) transfer.setPreferences(contents.preferences ? parsePreferences(strFromU8(contents.preferences)) : { theme: 'system' })
            } catch (error) {
                throw await putBack(transfer.moduleDataDir, before, replaced, error, backup)
            }
            // The import is done by now, and the oldest backups go at the next one.
            await keepRecentBackups(backupsDir, KEPT_BACKUPS).catch((error: unknown) => console.warn('Could not remove the oldest backups:', error))
        })
        return { file, backup, theme: transfer.preferences().theme }
    }))

    // Uninstalling takes its turn with the exports and imports, since deleting the data touches it
    // too. The code goes first, so a module whose data cannot be deleted is still uninstalled, and
    // the error says its data stayed.
    handleFromApp(UNINSTALL_MODULE_CHANNEL, transfer.isAppUrl, (moduleId) => oneAtATime(async () => {
        const module = moduleId === null ? undefined : installed(moduleId)
        if (!module) throw new Error('Which module to uninstall was not said')
        const { id, name } = module.manifest
        const { response } = await showMessageBox({
            type: 'warning',
            title: 'Uninstall module',
            message: `Uninstall ${name}?`,
            detail: 'Its data stays, so installing it again brings it back. To delete the data as well, a backup of it is kept first.',
            buttons: ['Uninstall', 'Uninstall and delete data', 'Cancel'],
            defaultId: 2,
            cancelId: 2,
            noLink: true,
        })
        if (response !== 0 && response !== 1) return false
        const deleteData = response === 1
        await transfer.backends.whileStopped([id], 'because its module was uninstalled', async () => {
            const now = new Date()
            const backupsDir = join(transfer.userData, 'backups')
            const backup = deleteData ? await writeBackup(backupsDir, now, await archive([id], now, false)) : ''
            await replaceFolder(transfer.modulesDir, id, null)
            await transfer.reloadModules()
            if (!deleteData) return
            try {
                await replaceFolder(transfer.moduleDataDir, id, null)
            } catch (error) {
                throw new Error(`${error instanceof Error ? error.message : String(error)}. ${name} is uninstalled, and its data stays, with a backup of it in ${backup}`)
            }
            await keepRecentBackups(backupsDir, KEPT_BACKUPS).catch((error: unknown) => console.warn('Could not remove the oldest backups:', error))
        })
        return true
    }))
}

// Gives the modules an import already replaced their data from before it, which the backup also
// holds, and returns the error to report, which says what became of the data.
async function putBack(moduleDataDir: string, before: Uint8Array, replaced: string[], error: unknown, backup: string): Promise<Error> {
    const reason = error instanceof Error ? error.message : String(error)
    try {
        const earlier = readArchive(before)
        for (const id of replaced) await replaceFolder(moduleDataDir, id, earlier.modules.get(id) ?? null)
    } catch (failure) {
        console.error('Could not put the data back after a failed import:', failure)
        return new Error(`${reason}. Putting the data back failed too, so import the backup in ${backup} to have it back`)
    }
    return new Error(`${reason}. The data is as it was, and a backup of it is in ${backup}`)
}

// The system's dialogs belong to the window that asked, when it has the focus.
function showSaveDialog(options: SaveDialogOptions) {
    const window = BrowserWindow.getFocusedWindow()
    return window ? dialog.showSaveDialog(window, options) : dialog.showSaveDialog(options)
}

function showOpenDialog(options: OpenDialogOptions) {
    const window = BrowserWindow.getFocusedWindow()
    return window ? dialog.showOpenDialog(window, options) : dialog.showOpenDialog(options)
}

function showMessageBox(options: MessageBoxOptions) {
    const window = BrowserWindow.getFocusedWindow()
    return window ? dialog.showMessageBox(window, options) : dialog.showMessageBox(options)
}

// What an import checks against the installed modules, besides what readArchive checks in the file.
// All of the data cannot come from a file with one module's, whose import would empty the others,
// and a module's data cannot come from a newer version of it, which the installed one cannot open,
// or hold a damaged database.
function checkImport(contents: ArchiveContents, moduleId: string | undefined, modules: Map<string, InstalledModule>): void {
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
    }
}
