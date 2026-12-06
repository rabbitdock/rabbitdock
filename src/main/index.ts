import { app, BrowserWindow, dialog, nativeTheme, type MessageBoxOptions } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { CALL_MODULE_CHANNEL, GET_THEME_CHANNEL, LIST_MODULES_CHANNEL, MODULE_EVENT_CHANNEL, PICK_FOLDER_CHANNEL, SET_THEME_CHANNEL, type ModuleInfo } from '../shared/modules'
import { SYSTEM_LOCALE_ARGUMENT } from '../shared/system-locale'
import { isTheme } from '../shared/theme'
import { handleDataTransfer } from './data-transfer'
import { isAppFolder, recoverFolders } from './folders'
import { endImport, holdsModule, IMPORT_JOURNAL, RecoveryError, recoverImport, type PendingImport } from './import-journal'
import { APP_URL, handleAppScheme, moduleEntryUrl, moduleIconUrl, moduleStylesUrl, registerAppScheme } from './app-protocol'
import { endAllLeftovers } from './backend-containment'
import { DEV_PROFILE_FOLDER } from './dev-profile.mts'
import { readInstalledModules } from './installed-modules'
import { handleFromApp } from './ipc'
import { lockDown } from './lockdown'
import { ModuleBackends } from './module-backends'
import { PROCESS_TIMEOUT_MS } from './module-process'
import { handleModuleStore } from './module-store'
import { watchModules } from './module-watch'
import { readPreferences, writePreferences } from './preferences'
import { taskQueue } from './task-queue'
import moduleHostPath from './module-host?modulePath'
import { showOpenDialog } from './dialogs'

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

// One instance per profile. A second one would open the same databases and move the same folders
// as the first, while the queue in task-queue.ts only orders the work of one instance. So a second
// start quits, and the first window comes to the front. Electron keeps the lock per userData
// folder, so it comes after the folder is set above, and the development profile and the smoke
// tests' profiles each have their own.
const isFirstInstance = app.requestSingleInstanceLock()
if (isFirstInstance) {
    app.on('second-instance', () => {
        const window = BrowserWindow.getAllWindows()[0]
        if (!window) return
        if (window.isMinimized()) window.restore()
        window.focus()
    })
} else {
    app.quit()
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
function createWindow(): BrowserWindow {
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
    return window
}

// The end-to-end tests answer the dialogs in place of a person, which they can only start to do once
// the app runs, so with RABBITDOCK_HOLD_NOTICES set the message the app shows as it starts waits
// until they say they do, see answerDialogs in e2e/dialogs.ts. It is set up here, before the tests
// can reach the app, and it only delays a dialog, like the other variables the tests set, and runs
// no code of theirs.
const noticesHeld = process.env['RABBITDOCK_HOLD_NOTICES'] ? new Promise((resolve) => Object.assign(globalThis, { releaseNotices: resolve })) : Promise.resolve()

void app.whenReady().then(async () => {
    if (!isFirstInstance) return
    // Each module's data goes in module-data/<id>, apart from its code in modules/<id>, so that an
    // update can replace the code folder whole. Before any backend opens its data and before the
    // preferences are read, a swap or an import that a crash stopped halfway is finished or undone,
    // see folders.ts and import-journal.ts.
    const moduleDataDir = join(app.getPath('userData'), 'module-data')
    // What modules can download or make again, apart from their data so that no backup holds it, see
    // BackendContext.cacheDir in module-contract.ts.
    const moduleCacheDir = join(app.getPath('userData'), 'module-cache')
    const journalFile = join(app.getPath('userData'), IMPORT_JOURNAL)
    // The notes of the processes that backends start, see process-records.ts. What a crash left
    // running ends first, see endAllLeftovers, and when that cannot be confirmed, the app does not
    // start, so that nothing below touches files that one of those may still use.
    const moduleProcessDir = join(app.getPath('userData'), 'module-processes')
    await endAllLeftovers(moduleProcessDir, PROCESS_TIMEOUT_MS)
    await recoverFolders(moduleDataDir)
    await recoverFolders(moduleCacheDir)
    // An import whose data could not come back holds back the modules it touched until a start puts
    // it back, unless the user leaves the data as it is.
    let pendingImport: PendingImport | undefined
    let importNotice: MessageBoxOptions | undefined
    try {
        const backup = await recoverImport(journalFile, moduleDataDir, join(app.getPath('userData'), 'preferences.json'))
        if (backup) {
            importNotice = { message: 'An import did not finish', detail: `The app stopped in the middle of an import, so the data is as it was before it. A backup of it is in ${backup}.` }
        }
    } catch (error) {
        // Anything else, like a journal that is a folder, fails the start, which says why.
        if (!(error instanceof RecoveryError)) throw error
        pendingImport = error.pending
        const held = error.pending.modules === 'all' ? 'Every module stays' : 'The modules it touched stay'
        importNotice = {
            message: 'An import did not finish',
            detail: `The app stopped in the middle of an import, and putting back the data from before it failed. ${error.message}. ${held} closed, and the next start tries again. To open them as they are now, which may be partly imported, leave the data as it is.`,
            buttons: ['OK', 'Leave the data as it is'],
            defaultId: 0,
            cancelId: 0,
        }
    }
    // The theme applies before the window shows, so it never opens in the wrong one. A theme that
    // cannot be saved still applies until the app closes, and the page hears of the failure.
    const preferencesFile = join(app.getPath('userData'), 'preferences.json')
    let preferences = readPreferences(preferencesFile)
    nativeTheme.themeSource = preferences.theme
    handleFromApp(GET_THEME_CHANNEL, isAppUrl, () => preferences.theme)
    handleFromApp(SET_THEME_CHANNEL, isAppUrl, (theme) => {
        if (!isTheme(theme)) throw new Error(`${String(theme)} is not a theme`)
        preferences = { ...preferences, theme }
        nativeTheme.themeSource = theme
        writePreferences(preferencesFile, preferences)
    })

    // The installed modules, each in a folder of its own. The list is read at startup, after each
    // install and uninstall, and with `npm run dev` when a module changes, see below.
    const modulesDir = join(app.getPath('userData'), 'modules')
    // Before the list is read, in case a crash stopped an install or an uninstall halfway.
    await recoverFolders(modulesDir)
    let modules = await readInstalledModules(modulesDir)
    lockDown(isAppUrl)
    handleFromApp(LIST_MODULES_CHANNEL, isAppUrl, (): ModuleInfo[] =>
        [...modules.values()]
            .map(({ manifest: { id, name, description, version }, hasIcon }) => ({
                id,
                name,
                description,
                version,
                entry: moduleEntryUrl(id),
                styles: moduleStylesUrl(id),
                ...(hasIcon && { icon: moduleIconUrl(id) }),
            }))
            .sort((a, b) => a.name.localeCompare(b.name)),
    )


    const backends = new ModuleBackends(moduleHostPath, app.getPath('userData'), moduleDataDir, moduleCacheDir, moduleProcessDir, (moduleId, event, data) => {
        for (const window of BrowserWindow.getAllWindows()) window.webContents.send(MODULE_EVENT_CHANNEL, moduleId, event, data)
    })
    handleFromApp(CALL_MODULE_CHANNEL, isAppUrl, (moduleId, method, params) => {
        const module = typeof moduleId === 'string' ? modules.get(moduleId) : undefined
        if (!module?.backend) throw new Error(`There is no backend for the module ${String(moduleId)}`)
        if (holdsModule(pendingImport, module.manifest.id)) {
            throw new Error(`The data of ${module.manifest.name} waits to be put back from before an import that did not finish, which the next start tries again`)
        }
        if (typeof method !== 'string' || !METHOD_NAME.test(method)) throw new Error(`${String(method)} is not a method name`)
        return backends.call(module.manifest.id, module.backend, method, params)
    })

    // A module's page asks for a folder, see ModulePageProps.pickFolder. The options come from the
    // page, so only text of a sensible length goes to the dialog. A folder in the app's profile, also
    // through a link, is refused, since an uninstall, an import or a module's update replaces or
    // deletes folders there, along with whatever a module kept in them, like Media's videos.
    handleFromApp(PICK_FOLDER_CHANNEL, isAppUrl, async (options) => {
        const { title, defaultPath } = (typeof options === 'object' && options !== null ? options : {}) as Record<string, unknown>
        const text = (value: unknown) => (typeof value === 'string' && value.length > 0 && value.length <= 1000 ? value : undefined)
        const result = await showOpenDialog({ title: text(title), defaultPath: text(defaultPath), properties: ['openDirectory', 'createDirectory'] })
        const chosen = result.canceled ? undefined : result.filePaths[0]
        if (chosen === undefined) return null
        const profile = app.getPath('userData')
        if (isAppFolder(chosen, profile)) {
            throw new Error(`${chosen} is in the folder where RabbitDock keeps its own files, ${profile}, so choose a folder outside it`)
        }
        return chosen
    })

    const oneAtATime = taskQueue()
    // An import, an install or an uninstall that closing the window would cut short goes on to its
    // end first, since stopping between two of its steps would leave the data neither as it was
    // nor as it should be. A crash in the middle still can, short of a journal of the steps. Then
    // every backend stops, and the app waits until their processes and what those started are
    // gone, see stopAll, which takes at most twenty seconds, and closes after that also when they
    // are not confirmed gone, with a warning. Asking to close again in the meantime starts nothing
    // new.
    let closing: Promise<void> | undefined
    let closed = false
    app.on('before-quit', (event) => {
        if (closed) return
        event.preventDefault()
        closing ??= (async () => {
            await oneAtATime.idle()
            await backends.stopAll('because the app is closing').catch((error: unknown) => console.warn(error))
            closed = true
            app.quit()
        })()
    })
    const { catalogIcon } = handleModuleStore({
        isAppUrl,
        userData: app.getPath('userData'),
        modulesDir,
        moduleDataDir,
        moduleCacheDir,
        modules: () => modules,
        reloadModules: async () => {
            modules = await readInstalledModules(modulesDir)
        },
        backends,
        oneAtATime,
        pendingImport: () => pendingImport,
        journalFile,
    })
    handleAppScheme(join(__dirname, '../renderer'), (id) => modules.get(id)?.dir, catalogIcon, devServerOrigin)
    handleDataTransfer({
        isAppUrl,
        userData: app.getPath('userData'),
        moduleDataDir,
        preferencesFile,
        journalFile,
        pendingImport: () => pendingImport,
        holdImport: (pending) => {
            pendingImport = pending
        },
        modules: () => modules,
        backends,
        oneAtATime,
        preferences: () => preferences,
        // Kept first, so preferences that cannot be saved change nothing.
        setPreferences: (next) => {
            writePreferences(preferencesFile, next)
            preferences = next
            nativeTheme.themeSource = next.theme
        },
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
    const window = createWindow()
    // Once the page shows, so that the message has the window to belong to, and the tests can answer
    // it, see noticesHeld. Leaving the data as it is drops the journal, and the page loads again with
    // the modules open.
    if (importNotice) {
        const notice = importNotice
        window.webContents.once('did-finish-load', async () => {
            await noticesHeld
            void dialog.showMessageBox(window, { type: 'warning', title: 'Import data', noLink: true, ...notice }).then(async ({ response }) => {
                if (response !== 1) return
                try {
                    await endImport(journalFile)
                } catch (error) {
                    // The modules stay held back, since the next start would still put the data back.
                    const detail = `${error instanceof Error ? error.message : String(error)}. The modules stay closed, and the next start tries to put the data back again.`
                    await dialog.showMessageBox(window, { type: 'error', title: 'Import data', message: 'Could not leave the data as it is', detail, noLink: true })
                    return
                }
                pendingImport = undefined
                window.webContents.reload()
            })
        })
    }
}).catch((error: unknown) => {
    // A start that fails before the window, like on a folder of the profile that cannot be read,
    // would leave a process without a window that keeps the lock above, so every later start would
    // only bring that missing window forward. It says why and quits instead.
    console.error('RabbitDock could not start:', error)
    dialog.showErrorBox('RabbitDock could not start', error instanceof Error ? error.message : String(error))
    app.exit(1)
})
