import { _electron as electron, test } from '@playwright/test'

// A throwaway profile under test-results, so the tests never touch the real one.
export function userDataDir(): string {
    return test.info().outputPath('user-data')
}

// Opens the built app from out/, so run `npm run build` first. With RABBITDOCK_EXECUTABLE set to a
// packaged app, such as dist/win-unpacked/RabbitDock.exe, it opens that app instead. Playwright
// drives Electron through --inspect, so turning off the EnableNodeCliInspectArguments fuse would
// break this mode.
export const packagedApp = process.env['RABBITDOCK_EXECUTABLE']

// Where the app downloads the list of modules from, and the public key that signed it, see
// src/main/module-store.ts. Unless a test serves a list of its own, the list is at a port where
// nothing answers, so that no test reaches the real one.
export interface TestCatalog {
    url: string
    key?: string
}
const NO_CATALOG: TestCatalog = { url: 'http://127.0.0.1:9/catalog.json' }

// The arguments and environment of the app, which launchApp gives Playwright, and which a test can
// start the app with by itself, as a person would a second time.
// A test can add to the environment, like RABBITDOCK_GITHUB_API for Media's tools.
export function appCommand({ catalog = NO_CATALOG, env = {} }: { catalog?: TestCatalog; env?: Record<string, string> } = {}) {
    return {
        args: [...(packagedApp ? [] : ['.']), `--user-data-dir=${userDataDir()}`],
        // The app loads ELECTRON_RENDERER_URL when it is set, so clear it to test the built files.
        // An empty key counts as unset, so the app's own key checks the list. The message the app shows
        // as it starts waits for answerDialogs, which a packaged app could otherwise show first, see
        // dialogs.ts.
        env: { ...process.env, ELECTRON_RENDERER_URL: '', RABBITDOCK_CATALOG: catalog.url, RABBITDOCK_CATALOG_KEY: catalog.key ?? '', RABBITDOCK_HOLD_NOTICES: '1', ...env } as Record<string, string>,
    }
}

export function launchApp(options: { catalog?: TestCatalog; env?: Record<string, string> } = {}) {
    return electron.launch({
        ...(packagedApp ? { executablePath: packagedApp } : {}),
        ...appCommand(options),
        // On Linux, Playwright starts Electron with --no-sandbox unless chromiumSandbox is set.
        // The app runs with the sandbox on, so the tests do too.
        chromiumSandbox: true,
        // Playwright pretends the system is in light mode unless told otherwise, which would hide
        // the theme the app applies itself.
        colorScheme: null,
    })
}
