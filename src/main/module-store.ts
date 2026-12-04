import { app, net } from 'electron'
import { join } from 'node:path'
import { INSTALL_MODULE_CHANNEL, LIST_CATALOG_CHANNEL, UNINSTALL_MODULE_CHANNEL, type CatalogEntry } from '../shared/modules'
import { CATALOG_KEY, CATALOG_URL, catalogKey, fetchCatalog, fetchPackage, modulesFor, type CatalogModule, type Fetch } from './catalog.mts'
import { catalogIconUrl } from './app-protocol'
import { buildArchive, KEPT_BACKUPS, writeBackup } from './data-archive'
import { showMessageBox } from './dialogs'
import { replaceFolder } from './folders'
import { holdsModule, rotateBackups, type PendingImport } from './import-journal'
import type { InstalledModule } from './installed-modules'
import { handleFromApp } from './ipc'
import type { ModuleBackends } from './module-backends'
import { isNewerVersion } from './module-manifest.mts'
import type { TaskQueue } from './task-queue'

export interface ModuleStore {
    isAppUrl(url: string): boolean
    // The profile's folders.
    userData: string
    modulesDir: string
    moduleDataDir: string
    moduleCacheDir: string
    modules(): Map<string, InstalledModule>
    // Reads the installed modules again, after one was installed or uninstalled.
    reloadModules(): Promise<void>
    backends: ModuleBackends
    oneAtATime: TaskQueue
    // What an import that did not finish holds back, and its journal, see import-journal.ts.
    pendingImport(): PendingImport | undefined
    journalFile: string
}

// The page gets the modules of the list that it can install, and asks for one of them by its id.
// The main process downloads and checks the package itself, so the page never says where from.
// RABBITDOCK_CATALOG and RABBITDOCK_CATALOG_KEY, which the end-to-end tests set, take the place of
// the list and the public key in catalog.mts. That trusts nothing the app did not trust before,
// since whoever can set the app's environment can as well put a module in its modules folder,
// which the app loads as it is.
// Returns where the app protocol finds the icons of the modules in the list, see app-protocol.ts.
export function handleModuleStore(store: ModuleStore): { catalogIcon(id: string): string | undefined } {
    const catalogUrl = process.env['RABBITDOCK_CATALOG'] || CATALOG_URL
    const key = catalogKey(process.env['RABBITDOCK_CATALOG_KEY'] || CATALOG_KEY)
    // Electron's fetch follows the system's proxy settings, which Node's does not.
    const fetch: Fetch = (url, init) => net.fetch(url, init)
    // The modules of the last list read, which installing uses, and the reading under way, which a
    // second request, like the one React's strict mode makes in development, joins.
    let available: CatalogModule[] | undefined
    let reading: Promise<CatalogModule[]> | undefined
    const readCatalog = () => {
        reading ??= fetchCatalog(fetch, catalogUrl, key)
            .then((catalog) => (available = modulesFor(catalog)))
            .finally(() => (reading = undefined))
        return reading
    }

    // A module in the list is left out when the same version, or a newer one, is installed.
    handleFromApp(LIST_CATALOG_CHANNEL, store.isAppUrl, async (): Promise<CatalogEntry[]> => {
        const modules = await readCatalog()
        return modules.flatMap(({ id, name, description, version, icon }) => {
            const installed = store.modules().get(id)?.manifest.version
            if (installed && !isNewerVersion(version, installed)) return []
            return [{ id, name, description, version, isUpdate: installed !== undefined, ...(icon !== undefined && { icon: catalogIconUrl(id) }) }]
        })
    })

    // Installs a module from the list, or its newer version over the installed one. An update
    // leaves the module's data where it is, and the new version's backend brings it up to date at
    // its first call. The module stays stopped meanwhile, so no backend runs code that is moving.
    handleFromApp(INSTALL_MODULE_CHANNEL, store.isAppUrl, (moduleId) => store.oneAtATime(async () => {
        const module = (available ?? (await readCatalog())).find((entry) => entry.id === moduleId)
        if (!module) throw new Error(`${String(moduleId)} is not in the list of modules`)
        const installed = store.modules().get(module.id)?.manifest
        if (installed && !isNewerVersion(module.version, installed.version)) throw new Error(`${installed.name} ${installed.version} is installed already`)
        const { manifest, files } = await fetchPackage(fetch, module, catalogUrl)
        const owner = [...store.modules().values()].find((other) => other.manifest.id !== manifest.id && other.manifest.cssPrefix === manifest.cssPrefix)
        if (owner) throw new Error(`${manifest.name} uses the cssPrefix of ${owner.manifest.name}, so the two cannot be installed together`)
        await store.backends.whileStopped([manifest.id], 'because its module was updated', async () => {
            await replaceFolder(store.modulesDir, manifest.id, files)
            await store.reloadModules()
        })
    }))

    // The code goes first, so a module whose data cannot be deleted is still uninstalled, and the
    // page reloads without it, while a message says that its data stayed.
    handleFromApp(UNINSTALL_MODULE_CHANNEL, store.isAppUrl, (moduleId) => store.oneAtATime(async () => {
        const module = typeof moduleId === 'string' ? store.modules().get(moduleId) : undefined
        if (!module) throw new Error(`${String(moduleId)} is not an installed module`)
        const { id, name, version } = module.manifest
        if (holdsModule(store.pendingImport(), id)) throw new Error(`The data of ${name} waits to be put back from before an import that did not finish, so it cannot be uninstalled until then`)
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
        let dataStayed: string | undefined
        await store.backends.whileStopped([id], 'because its module was uninstalled', async () => {
            const now = new Date()
            const backupsDir = join(store.userData, 'backups')
            const backup = deleteData
                ? await writeBackup(backupsDir, 'uninstall', now, await buildArchive({ appVersion: app.getVersion(), now, moduleDataDir: store.moduleDataDir, modules: [{ id, name, version }] }))
                : ''
            await replaceFolder(store.modulesDir, id, null)
            await store.reloadModules()
            // What the module can download or make again goes with it, data or not. A failure leaves
            // the folder for the next uninstall or start to remove, like the code's.
            await replaceFolder(store.moduleCacheDir, id, null).catch((error: unknown) => console.warn(`Could not remove the cache of ${id}:`, error))
            if (!deleteData) return
            try {
                await replaceFolder(store.moduleDataDir, id, null)
            } catch (error) {
                dataStayed = `${error instanceof Error ? error.message : String(error)}. The data stays in its folder, with a backup of it in ${backup}, and installing ${name} again brings it back.`
            }
            await rotateBackups(store.journalFile, backupsDir, KEPT_BACKUPS).catch((error: unknown) => console.warn('Could not remove the oldest backups:', error))
        })
        // After the pause, so that the module's calls do not wait on the message.
        if (dataStayed) await showMessageBox({ type: 'warning', title: 'Uninstall module', message: `${name} is uninstalled, but its data could not be deleted`, detail: dataStayed, noLink: true })
        return true
    }))

    return { catalogIcon: (id) => available?.find((module) => module.id === id)?.icon }
}
