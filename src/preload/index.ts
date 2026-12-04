import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import {
    CALL_MODULE_CHANNEL,
    EXPORT_DATA_CHANNEL,
    GET_THEME_CHANNEL,
    IMPORT_DATA_CHANNEL,
    INSTALL_MODULE_CHANNEL,
    LIST_CATALOG_CHANNEL,
    LIST_MODULES_CHANNEL,
    MODULE_EVENT_CHANNEL,
    PICK_FOLDER_CHANNEL,
    SET_THEME_CHANNEL,
    UNINSTALL_MODULE_CHANNEL,
    type RabbitdockApi,
} from '../shared/modules'
import { systemLocaleFrom } from '../shared/system-locale'

// The page reaches the main process only through these functions, each of which uses one fixed
// channel, so the page cannot pick the channel or reach ipcRenderer itself. The event listener gets
// the values only, never the IPC event object. The page's own language, which follows the system's
// language instead of its regional format, stands in for a locale the main process did not pass.
const api: RabbitdockApi = {
    systemLocale: systemLocaleFrom(process.argv, navigator.language),
    listModules: () => ipcRenderer.invoke(LIST_MODULES_CHANNEL),
    callModule: (moduleId, method, params) => ipcRenderer.invoke(CALL_MODULE_CHANNEL, moduleId, method, params),
    onModuleEvent: (listener) => {
        const forward = (_event: IpcRendererEvent, moduleId: string, event: string, data: unknown) => listener(moduleId, event, data)
        ipcRenderer.on(MODULE_EVENT_CHANNEL, forward)
        return () => {
            ipcRenderer.removeListener(MODULE_EVENT_CHANNEL, forward)
        }
    },
    getTheme: () => ipcRenderer.invoke(GET_THEME_CHANNEL),
    setTheme: (theme) => ipcRenderer.invoke(SET_THEME_CHANNEL, theme),
    exportData: (moduleId) => ipcRenderer.invoke(EXPORT_DATA_CHANNEL, moduleId),
    importData: (moduleId) => ipcRenderer.invoke(IMPORT_DATA_CHANNEL, moduleId),
    uninstallModule: (moduleId) => ipcRenderer.invoke(UNINSTALL_MODULE_CHANNEL, moduleId),
    listCatalog: () => ipcRenderer.invoke(LIST_CATALOG_CHANNEL),
    installModule: (moduleId) => ipcRenderer.invoke(INSTALL_MODULE_CHANNEL, moduleId),
    pickFolder: (options) => ipcRenderer.invoke(PICK_FOLDER_CHANNEL, options),
}

contextBridge.exposeInMainWorld('rabbitdock', api)
