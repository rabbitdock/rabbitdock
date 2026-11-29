import { app, BrowserWindow, dialog, type MessageBoxOptions, type OpenDialogOptions, type SaveDialogOptions } from 'electron'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { strFromU8 } from 'fflate'
import { EXPORT_DATA_CHANNEL, IMPORT_DATA_CHANNEL, type ImportResult } from '../shared/modules'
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
    replaceModuleData,
    writeBackup,
    type ArchiveContents,
    type ArchivedModule,
} from './data-archive'
import type { InstalledModule } from './installed-modules'
import { handleFromApp } from './ipc'
import type { ModuleBackends } from './module-backends'
import { isNewerVersion } from './module-manifest.mts'
import { parsePreferences, type Preferences } from './preferences'

export interface DataTransfer {
    isAppUrl(url: string): boolean
    // The profile's folders and files.
    userData: string
    moduleDataDir: string
    preferencesFile: string
    modules(): Map<string, InstalledModule>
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

    handleFromApp(EXPORT_DATA_CHANNEL, transfer.isAppUrl, async (moduleId) => {
        const module = installed(moduleId)
        const now = new Date()
        const { canceled, filePath } = await showSaveDialog({
            defaultPath: join(app.getPath('documents'), archiveFileName(module?.manifest.name ?? 'RabbitDock', now)),
            filters: FILTERS,
        })
        if (canceled || !filePath) return null
        await writeFile(filePath, await archive(module ? [module.manifest.id] : (await allModuleIds()).sort(), now, !module))
        return filePath
    })

    // Everything in the file is checked before the confirmation, and the backup is written before
    // anything is replaced. The modules stay stopped meanwhile, so no backend writes to a folder
    // while it moves, and their next call starts them on the new data.
    handleFromApp(IMPORT_DATA_CHANNEL, transfer.isAppUrl, async (moduleId): Promise<ImportResult | null> => {
        const module = installed(moduleId)
        const opened = await showOpenDialog({ defaultPath: app.getPath('documents'), filters: FILTERS, properties: ['openFile'] })
        const file = opened.filePaths[0]
        if (opened.canceled || !file) return null
        const contents = readArchive(await readFile(file))
        if (module && !contents.modules.has(module.manifest.id)) throw new ArchiveError(`This file has no data of ${module.manifest.name}`)
        checkImport(contents, module?.manifest.id, transfer.modules())

        const exportedOn = new Date(contents.index.exportedAt).toLocaleString(app.getSystemLocale())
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
            backup = await writeBackup(backupsDir, now, await archive(ids, now, !module))
            for (const id of ids) await replaceModuleData(transfer.moduleDataDir, id, contents.modules.get(id) ?? null)
            if (!module) transfer.setPreferences(contents.preferences ? parsePreferences(strFromU8(contents.preferences)) : { theme: 'system' })
            await keepRecentBackups(backupsDir, KEPT_BACKUPS)
        })
        return { file, backup, theme: transfer.preferences().theme }
    })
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
