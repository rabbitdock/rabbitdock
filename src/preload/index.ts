import { contextBridge, ipcRenderer, type IpcRendererEvent } from 'electron'
import { CALL_MODULE_CHANNEL, LIST_MODULES_CHANNEL, MODULE_EVENT_CHANNEL, type RabbitdockApi } from '../shared/modules'

// The page reaches the main process only through these functions, each of which uses one fixed
// channel, so the page cannot pick the channel or reach ipcRenderer itself. The event listener gets
// the values only, never the IPC event object.
const api: RabbitdockApi = {
    listModules: () => ipcRenderer.invoke(LIST_MODULES_CHANNEL),
    callModule: (moduleId, method, params) => ipcRenderer.invoke(CALL_MODULE_CHANNEL, moduleId, method, params),
    onModuleEvent: (listener) => {
        const forward = (_event: IpcRendererEvent, moduleId: string, event: string, data: unknown) => listener(moduleId, event, data)
        ipcRenderer.on(MODULE_EVENT_CHANNEL, forward)
        return () => {
            ipcRenderer.removeListener(MODULE_EVENT_CHANNEL, forward)
        }
    },
}

contextBridge.exposeInMainWorld('rabbitdock', api)
