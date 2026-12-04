import type { Theme } from './theme'

// What the main process tells the page about each installed module.
export interface ModuleInfo {
    id: string
    name: string
    description: string
    version: string
    // The URL of the module's code, which the page loads with import().
    entry: string
    // The URL of the module's stylesheet, which every module has.
    styles: string
    // The URL of the module's icon.svg, when it has one, which the sidebar paints in its text color.
    icon?: string
}

// A module that the list of modules offers, see src/main/catalog.mts, in the newest version that
// this app can run. The list leaves out the installed modules, unless it has a newer version.
export interface CatalogEntry {
    id: string
    name: string
    description: string
    version: string
    // Whether an older version of it is installed, which installing this one updates.
    isUpdate: boolean
    // The URL of its icon, when the list has one, which the page paints like an installed module's.
    icon?: string
}

// The functions the preload gives the page as window.rabbitdock.
export interface RabbitdockApi {
    // The system's regional format, see ModulePageProps.locale in module-contract.ts.
    systemLocale: string
    listModules(): Promise<ModuleInfo[]>
    // Runs a method of a module's backend, see BackendClient in module-contract.ts.
    callModule(moduleId: string, method: string, params?: unknown): Promise<unknown>
    // Listens to the events of every module's backend until the returned function is called.
    onModuleEvent(listener: (moduleId: string, event: string, data: unknown) => void): () => void
    // The theme chosen in the sidebar, which the main process keeps and applies.
    getTheme(): Promise<Theme>
    setTheme(theme: Theme): Promise<void>
    // Asks where to save the data of one installed module, or of all of the app with null, and
    // saves it there as a .rabbitdock file. Resolves with the file's path, or null when the save
    // was canceled.
    exportData(moduleId: string | null): Promise<string | null>
    // Asks for a .rabbitdock file and, after a confirmation, replaces the data of one installed
    // module, or of all of the app with null, with what the file holds, keeping a backup of what
    // it replaces. Resolves with null when the file or the confirmation was canceled.
    importData(moduleId: string | null): Promise<ImportResult | null>
    // Asks for a confirmation, then uninstalls the module, keeping its data or deleting it after a
    // backup, as the confirmation says. Resolves with whether it uninstalled, after which the page
    // reloads, since it keeps the code of the modules it loaded.
    uninstallModule(moduleId: string): Promise<boolean>
    // Downloads the list of modules, which each release publishes, and resolves with what it offers.
    listCatalog(): Promise<CatalogEntry[]>
    // Installs a module that the list offers, or updates it, after which the page reloads too.
    installModule(moduleId: string): Promise<void>
    // Asks for a folder, see ModulePageProps.pickFolder in module-contract.ts. Resolves with its path,
    // or null when the dialog was closed.
    pickFolder(options: { title?: string; defaultPath?: string }): Promise<string | null>
}

export interface ImportResult {
    // The file that was imported and the backup of what it replaced.
    file: string
    backup: string
    // The app's theme after the import, which all of the app's data brings with it.
    theme: Theme
}

export const LIST_MODULES_CHANNEL = 'modules:list'
export const CALL_MODULE_CHANNEL = 'modules:call'
export const MODULE_EVENT_CHANNEL = 'modules:event'
export const GET_THEME_CHANNEL = 'theme:get'
export const SET_THEME_CHANNEL = 'theme:set'
export const EXPORT_DATA_CHANNEL = 'data:export'
export const IMPORT_DATA_CHANNEL = 'data:import'
export const UNINSTALL_MODULE_CHANNEL = 'modules:uninstall'
export const LIST_CATALOG_CHANNEL = 'modules:catalog'
export const INSTALL_MODULE_CHANNEL = 'modules:install'
export const PICK_FOLDER_CHANNEL = 'dialogs:pickFolder'
