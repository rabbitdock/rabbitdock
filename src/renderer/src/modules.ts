import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import type { BackendClient, ModulePageProps } from '../../shared/module-contract'
import type { ModuleInfo, RabbitdockApi } from '../../shared/modules'

declare global {
    interface Window {
        // Set by src/preload/index.ts.
        rabbitdock: RabbitdockApi
    }
}

// The main process reads the installed modules again after each install and uninstall, which
// reload the page, so the list is asked for once per page.
export const installedModules: Promise<ModuleInfo[]> = window.rabbitdock.listModules()

// The chosen module survives a reload of the window, which installing a module and `npm run dev`
// do, see src/main/index.ts. The storage lasts as long as the window.
export const SELECTED_MODULE = 'rabbitdock.selected-module'

export interface LoadedModule {
    Page: LazyExoticComponent<ComponentType<ModulePageProps>>
    backend: BackendClient
}

const loaded = new Map<string, LoadedModule>()

// The module's stylesheet goes after the app's, because a module's classes override the classes of
// the app's components only by coming later. A stylesheet that fails to load fails the module.
function loadStylesheet(url: string): Promise<void> {
    return new Promise((resolve, reject) => {
        const link = document.createElement('link')
        link.rel = 'stylesheet'
        link.href = url
        link.onload = () => resolve()
        link.onerror = () => reject(new Error(`Could not load ${url}`))
        document.head.append(link)
    })
}

// One listener for the events of every backend, which hands each to the listeners of its module,
// instead of one IPC listener per call to on().
type EventListener = (moduleId: string, event: string, data: unknown) => void
const eventListeners = new Set<EventListener>()
let listening = false

function onModuleEvent(listener: EventListener): () => void {
    if (!listening) {
        window.rabbitdock.onModuleEvent((moduleId, event, data) => {
            for (const forward of eventListeners) forward(moduleId, event, data)
        })
        listening = true
    }
    eventListeners.add(listener)
    return () => {
        eventListeners.delete(listener)
    }
}

// Electron rejects a failed invoke with this before the message of the error thrown in the main
// process. Without it, a page can show the backend's message as it is.
const INVOKE_PREFIX = /^Error invoking remote method '[^']*': (?:Error: )?/

// The message of an error thrown in the main process, as it was thrown.
export function invokeErrorMessage(error: unknown): string {
    return error instanceof Error ? error.message.replace(INVOKE_PREFIX, '') : String(error)
}

function backendClient(moduleId: string): BackendClient {
    return {
        call: (method, params) =>
            window.rabbitdock.callModule(moduleId, method, params).catch((error: unknown) => {
                throw new Error(invokeErrorMessage(error))
            }),
        on: (event, listener) =>
            onModuleEvent((source, name, data) => {
                if (source === moduleId && name === event) listener(data)
            }),
    }
}

// Returns the module's page and the client for its backend. The page loads the module's stylesheet
// and code the first time it renders and only shows once both arrived, so it never appears
// unstyled. Both are kept, so coming back to a module loads nothing again.
export function loadModule(module: ModuleInfo): LoadedModule {
    let entry = loaded.get(module.id)
    if (!entry) {
        const Page = lazy(async () => {
            const [, code] = await Promise.all([loadStylesheet(module.styles), import(/* @vite-ignore */ module.entry)])
            const { default: exported } = code as { default?: unknown }
            // A page is a function component or one of the objects that memo and forwardRef return.
            // An object that only looks like one makes React throw on render, which the boundary catches.
            const isPage = typeof exported === 'function' || (typeof exported === 'object' && exported !== null && '$$typeof' in exported)
            if (!isPage) throw new Error(`The module ${module.id} does not export a page`)
            return { default: exported as ComponentType<ModulePageProps> }
        })
        entry = { Page, backend: backendClient(module.id) }
        loaded.set(module.id, entry)
    }
    return entry
}
