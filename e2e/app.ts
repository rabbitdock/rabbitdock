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

export function launchApp() {
    return electron.launch({
        ...(packagedApp ? { executablePath: packagedApp } : {}),
        args: [...(packagedApp ? [] : ['.']), `--user-data-dir=${userDataDir()}`],
        // The app loads ELECTRON_RENDERER_URL when it is set, so clear it to test the built files.
        env: { ...process.env, ELECTRON_RENDERER_URL: '' } as Record<string, string>,
        // On Linux, Playwright starts Electron with --no-sandbox unless chromiumSandbox is set.
        // The app runs with the sandbox on, so the tests do too.
        chromiumSandbox: true,
        // Playwright pretends the system is in light mode unless told otherwise, which would hide
        // the theme the app applies itself.
        colorScheme: null,
    })
}
