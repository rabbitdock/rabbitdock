import { lazy, type ComponentType, type LazyExoticComponent } from 'react'
import type { ModuleInfo, RabbitdockApi } from '../../shared/modules'

declare global {
    interface Window {
        // Set by src/preload/index.ts.
        rabbitdock: RabbitdockApi
    }
}

// The main process reads the installed modules once at startup, so the list is asked for once.
export const installedModules: Promise<ModuleInfo[]> = window.rabbitdock.listModules()

const pages = new Map<string, LazyExoticComponent<ComponentType>>()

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

// Returns the module's page, which loads the module's stylesheet and code the first time it renders
// and only shows once both arrived, so it never appears unstyled. The page is kept, so coming back to
// a module loads nothing again.
export function modulePage(module: ModuleInfo): LazyExoticComponent<ComponentType> {
    let page = pages.get(module.id)
    if (!page) {
        page = lazy(async () => {
            const [, code] = await Promise.all([loadStylesheet(module.styles), import(/* @vite-ignore */ module.entry)])
            const { default: exported } = code as { default?: unknown }
            // A page is a function component or one of the objects that memo and forwardRef return.
            // An object that only looks like one makes React throw on render, which the boundary catches.
            const isPage = typeof exported === 'function' || (typeof exported === 'object' && exported !== null && '$$typeof' in exported)
            if (!isPage) throw new Error(`The module ${module.id} does not export a page`)
            return { default: exported as ComponentType }
        })
        pages.set(module.id, page)
    }
    return page
}
