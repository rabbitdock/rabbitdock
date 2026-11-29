// What the main process tells the page about each installed module.
export interface ModuleInfo {
    id: string
    name: string
    version: string
    // The URL of the module's code, which the page loads with import().
    entry: string
    // The URL of the module's stylesheet, which every module has.
    styles: string
    // The URL of the module's icon.svg, when it has one, which the sidebar paints in its text color.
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
}

export const LIST_MODULES_CHANNEL = 'modules:list'
export const CALL_MODULE_CHANNEL = 'modules:call'
export const MODULE_EVENT_CHANNEL = 'modules:event'
