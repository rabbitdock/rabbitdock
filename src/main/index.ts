import { app, BrowserWindow } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { CALL_MODULE_CHANNEL, LIST_MODULES_CHANNEL, MODULE_EVENT_CHANNEL, type ModuleInfo } from '../shared/modules'
import { SYSTEM_LOCALE_ARGUMENT } from '../shared/system-locale'
import { APP_URL, handleAppScheme, moduleEntryUrl, moduleIconUrl, moduleStylesUrl, registerAppScheme } from './app-protocol'
import { DEV_PROFILE_FOLDER } from './dev-profile.mts'
import { readInstalledModules } from './installed-modules'
import { handleFromApp } from './ipc'
import { lockDown } from './lockdown'
import { ModuleBackends } from './module-backends'
import { watchModules } from './module-watch'
import moduleHostPath from './module-host?modulePath'

// A backend method name, which the page sends and the backend looks up as a property.
const METHOD_NAME = /^[A-Za-z_$][\w$]*$/

// Outside a packaged app, which means `npm run dev` and `npm run preview`, the app keeps its data in
// a profile of its own. A --user-data-dir switch, which the smoke tests pass, still wins. setPath
// needs the folder to exist and has to run before anything reads userData.
if (!app.isPackaged && !app.commandLine.hasSwitch('user-data-dir')) {
    const devProfile = join(app.getPath('appData'), DEV_PROFILE_FOLDER)
    mkdirSync(devProfile, { recursive: true })
    app.setPath('userData', devProfile)
}

// In dev, electron-vite serves the renderer with HMR and passes its URL in this variable. An empty
// value counts as unset.
const devServerUrl = (app.isPackaged ? undefined : process.env['ELECTRON_RENDERER_URL']) || undefined
const devServerOrigin = devServerUrl ? new URL(devServerUrl).origin : undefined
const rendererUrl = devServerUrl ?? APP_URL

registerAppScheme(devServerOrigin)

// True for a URL on the renderer's own scheme and host, so reloads keep working.
function isAppUrl(url: string): boolean {
    try {
        const target = new URL(url)
        const own = new URL(rendererUrl)
        return target.protocol === own.protocol && target.host === own.host
    } catch {
        return false
    }
}

// The system locale follows the regional format on Windows, while the page's own language follows
// the system's language, so the preload gets it from here for the modules.
function createWindow(): void {
    const window = new BrowserWindow({
        width: 1200,
        height: 800,
        webPreferences: {
            preload: join(__dirname, '../preload/index.js'),
            additionalArguments: [`${SYSTEM_LOCALE_ARGUMENT}${app.getSystemLocale()}`],
        },
    })

    // Electron already logs a load that fails, so the returned promise is left alone.
    void window.loadURL(rendererUrl)
}

void app.whenReady().then(async () => {
    // Installing a module will put it in this folder. Until the app can install modules, the list
    // is read once at startup, and again with `npm run dev` when a module changes, see below.
    const modulesDir = join(app.getPath('userData'), 'modules')
    let modules = await readInstalledModules(modulesDir)
    handleAppScheme(join(__dirname, '../renderer'), (id) => modules.get(id)?.dir, devServerOrigin)
    lockDown(isAppUrl)
    handleFromApp(LIST_MODULES_CHANNEL, isAppUrl, (): ModuleInfo[] =>
        [...modules.values()]
            .map(({ manifest: { id, name, version }, hasIcon }) => ({
                id,
                name,
                version,
                entry: moduleEntryUrl(id),
                styles: moduleStylesUrl(id),
                ...(hasIcon && { icon: moduleIconUrl(id) }),
            }))
            .sort((a, b) => a.name.localeCompare(b.name)),
    )

    // Each module's data goes in module-data/<id>, apart from its code in modules/<id>, so that an
    // update can replace the code folder whole.
    const backends = new ModuleBackends(moduleHostPath, join(app.getPath('userData'), 'module-data'), (moduleId, event, data) => {
        for (const window of BrowserWindow.getAllWindows()) window.webContents.send(MODULE_EVENT_CHANNEL, moduleId, event, data)
    })
    handleFromApp(CALL_MODULE_CHANNEL, isAppUrl, (moduleId, method, params) => {
        const module = typeof moduleId === 'string' ? modules.get(moduleId) : undefined
        if (!module?.backend) throw new Error(`There is no backend for the module ${String(moduleId)}`)
        if (typeof method !== 'string' || !METHOD_NAME.test(method)) throw new Error(`${String(method)} is not a method name`)
        return backends.call(module.manifest.id, module.backend, method, params)
    })

    // With `npm run dev`, a module installed again, which `npm run install:module -- --watch` does
    // on every save, loads without a restart. Its backend stops, so that the next call starts the
    // new code, and the windows reload to load its new page.
    if (devServerUrl) {
        mkdirSync(modulesDir, { recursive: true })
        watchModules(modulesDir, async (ids) => {
            modules = await readInstalledModules(modulesDir)
            for (const id of ids) backends.stop(id, 'because its module was installed again')
            for (const window of BrowserWindow.getAllWindows()) window.webContents.reloadIgnoringCache()
        })
    }
    createWindow()
})
