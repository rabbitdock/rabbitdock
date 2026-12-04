import { expect, test } from '@playwright/test'
import { spawn } from 'node:child_process'
import { existsSync } from 'node:fs'
import { cp, mkdir, symlink, writeFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { SYSTEM_LOCALE_ARGUMENT, systemLocaleFrom } from '../src/shared/system-locale'
import { appCommand, launchApp, packagedApp, userDataDir } from './app'

const APP_URL = 'rabbitdock://app/index.html'

// Puts modules where the app looks for installed ones. The example module from e2e/fixtures is
// built by `npm run test:smoke`, and the other four are broken on purpose.
async function installTestModules() {
    const modulesDir = join(userDataDir(), 'modules')
    await cp(join('out', 'modules', 'hello'), join(modulesDir, 'hello'), { recursive: true })
    const fake = async (folder: string, manifest: object, code: string) => {
        await mkdir(join(modulesDir, folder), { recursive: true })
        await writeFile(join(modulesDir, folder, 'manifest.json'), JSON.stringify(manifest))
        await writeFile(join(modulesDir, folder, 'index.js'), code)
    }
    const manifest = (id: string, name: string, contract = 1, cssPrefix = id) => ({ id, name, description: `The ${name} module.`, version: '0.1.0', contract, cssPrefix })
    await fake('broken', manifest('broken', 'Broken'), 'throw new Error("broken on purpose")')
    await fake('future', manifest('future', 'Future', 3), 'export default () => null')
    await fake('misnamed', manifest('other', 'Misnamed'), 'export default () => null')
    // The folder name sorts after hello, so this is the second module with the hello prefix.
    await fake('twin', manifest('twin', 'Twin', 1, 'hello'), 'export default () => null')

    // A link inside a module's folder that points outside of it.
    const outside = test.info().outputPath('outside')
    await mkdir(outside, { recursive: true })
    await writeFile(join(outside, 'secret.txt'), 'not part of any module')
    await symlink(outside, join(modulesDir, 'hello', 'link'), 'junction')

    // A real file two levels above a module's folder, so a refusal to serve it comes from the
    // protocol's checks and not from the file being missing.
    await writeFile(join(userDataDir(), 'outside.txt'), 'not part of any module')
}

test('the app opens its window and renders the shell', async () => {
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await expect(window).toHaveURL(APP_URL)
        await expect(window).toHaveTitle('RabbitDock')
        await expect(window.getByRole('heading', { name: 'RabbitDock', exact: true })).toBeVisible()
        // The app starts without modules, so it offers the list of them, which no test reaches here.
        const welcome = window.getByRole('region', { name: 'Welcome to RabbitDock' })
        await expect(welcome).toContainText('Could not get the list of modules: ')
        // The symbol next to the name is an image, which the Content-Security-Policy lets load.
        await expect.poll(() => window.evaluate('document.querySelector("aside img").naturalWidth')).toBeGreaterThan(0)

        // Without the stylesheet the sidebar would sit above the content instead of beside it.
        const sidebar = await window.getByRole('complementary').boundingBox()
        const content = await window.getByRole('main').boundingBox()
        expect(sidebar).not.toBeNull()
        expect(content).not.toBeNull()
        expect(sidebar!.x + sidebar!.width).toBeLessThanOrEqual(content!.x)

        // A resource the Content-Security-Policy blocks only shows up as a console error.
        const errors = (await window.consoleMessages()).filter((message) => message.type() === 'error')
        expect(errors.map((message) => message.text())).toEqual([])
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('a second start with the same profile brings the first window forward and quits', async () => {
    const app = await launchApp()
    try {
        await app.firstWindow()
        // Counts the calls to focus the window, which the first instance makes when a second one
        // starts, since a minimized window cannot be checked on a Linux runner without a window
        // manager.
        await app.evaluate(({ BrowserWindow }) => {
            const window = BrowserWindow.getAllWindows()[0]!
            const focus = window.focus.bind(window)
            Object.assign(globalThis, { focusCalls: 0 })
            window.focus = () => {
                Object.assign(globalThis, { focusCalls: (globalThis as unknown as { focusCalls: number }).focusCalls + 1 })
                focus()
            }
        })
        // The electron package's main module is the path to its binary.
        const executable = packagedApp ?? (createRequire(join(process.cwd(), 'package.json'))('electron') as string)
        const { args, env } = appCommand()
        const second = spawn(executable, args, { env, stdio: 'ignore' })
        expect(await new Promise((resolve) => second.on('exit', resolve))).toBe(0)
        await expect.poll(() => app.evaluate(() => (globalThis as unknown as { focusCalls: number }).focusCalls)).toBe(1)
        expect(app.windows()).toHaveLength(1)
    } finally {
        await app.close()
    }
})

test('a start that fails says why instead of hiding without a window', async () => {
    // A file where the folder of modules goes, which the start cannot read.
    await mkdir(userDataDir(), { recursive: true })
    await writeFile(join(userDataDir(), 'modules'), '')
    const executable = packagedApp ?? (createRequire(join(process.cwd(), 'package.json'))('electron') as string)
    const { args, env } = appCommand()
    const start = spawn(executable, args, { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let output = ''
    for (const stream of [start.stdout, start.stderr]) stream.on('data', (chunk: Buffer) => (output += chunk.toString()))
    try {
        // The error box that follows waits for a person, so the test ends the process instead.
        await expect.poll(() => output, { timeout: 20_000 }).toContain('RabbitDock could not start')
        expect(output).not.toContain('UnhandledPromiseRejection')
    } finally {
        start.kill()
    }
})

test('the theme follows the choice in the settings and outlasts a restart', async () => {
    const dark = 'rgb(27, 31, 36)'
    let app = await launchApp()
    try {
        const window = await app.firstWindow()
        // The theme is in the app's settings, at the foot of the sidebar.
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        const theme = window.getByRole('dialog', { name: 'Settings' }).getByRole('radiogroup', { name: 'Theme' })
        await expect(theme.getByRole('radio', { name: 'System' })).toBeChecked()
        await theme.getByRole('radio', { name: 'Dark' }).click()
        await expect(theme.getByRole('radio', { name: 'Dark' })).toBeChecked()
        await expect(window.locator('body')).toHaveCSS('background-color', dark)
        expect(await window.evaluate('matchMedia("(prefers-color-scheme: dark)").matches')).toBe(true)
        // The arrow keys move the choice, like in any group of radio buttons.
        await window.keyboard.press('ArrowLeft')
        await expect(theme.getByRole('radio', { name: 'Light' })).toBeChecked()
        await expect(window.locator('body')).toHaveCSS('background-color', 'rgb(255, 255, 255)')
        await window.keyboard.press('ArrowRight')
        await expect(theme.getByRole('radio', { name: 'Dark' })).toBeChecked()
        // The main process applies the theme and saves it in one go, so this waits for the file.
        await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('dark')
    } finally {
        await app.close()
    }

    app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        const theme = window.getByRole('dialog', { name: 'Settings' }).getByRole('radiogroup', { name: 'Theme' })
        await expect(theme.getByRole('radio', { name: 'Dark' })).toBeChecked()
        await expect(window.locator('body')).toHaveCSS('background-color', dark)
        await theme.getByRole('radio', { name: 'System' }).click()
        await expect.poll(() => app.evaluate(({ nativeTheme }) => nativeTheme.themeSource)).toBe('system')
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

// The checks run inside the page, so they are passed as strings rather than typed as Node code.
test('the page cannot leave the app or reach the system', async () => {
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await expect(window).toHaveURL(APP_URL)
        // The shell renders once the main process sends the list of modules.
        await expect(window.getByRole('heading', { name: 'RabbitDock', exact: true })).toBeVisible()

        expect(await window.evaluate('typeof process')).toBe('undefined')
        expect(await window.evaluate('window.open("https://example.com/") === null')).toBe(true)
        expect(await window.evaluate('import("data:text/javascript,").then(() => "loaded", () => "blocked")')).toBe('blocked')
        expect(await window.evaluate('navigator.permissions.query({ name: "geolocation" }).then((s) => s.state)')).toBe('denied')
        expect(await window.evaluate('Notification.requestPermission()')).toBe('denied')

        // The protocol refuses a path that leaves out/renderer. The slash is encoded so the URL keeps
        // it on Windows and on Linux.
        const escaped = await app.evaluate(({ net }) =>
            net.fetch('rabbitdock://app/..%2F..%2Fpackage.json').then(() => 'served', () => 'refused'),
        )
        expect(escaped).toBe('refused')

        // Another host on the app's own scheme is refused too, and it answers without the network.
        // The navigation starts in the page, and the main process reads where it ended.
        const landed = await app.evaluate(({ BrowserWindow }) => {
            const contents = BrowserWindow.getAllWindows()[0]!.webContents
            const stopped = new Promise<string>((resolve) => contents.once('did-stop-loading', () => resolve(contents.getURL())))
            contents.executeJavaScript('location.href = "rabbitdock://other/index.html"').catch(() => {})
            return stopped
        })
        expect(landed).toBe(APP_URL)
        expect(await window.evaluate('document.querySelector("h1")?.textContent')).toBe('RabbitDock')
    } finally {
        await app.close()
    }
})

test('installed modules show up in the sidebar and load their pages', async () => {
    await installTestModules()
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        const nav = window.getByRole('navigation', { name: 'Modules' })

        // Left out are the modules with the wrong contract, with an id that does not match the folder
        // and with a cssPrefix that another module already uses.
        await expect(nav.getByRole('button')).toHaveText(['Broken', 'Hello'])
        await expect(window.getByText('Choose a module in the sidebar.')).toBeVisible()
        const sidebarPadding = 'getComputedStyle([...document.querySelectorAll("nav button")].find((b) => b.textContent === "Hello")).paddingLeft'
        const sidebarPaddingBefore = await window.evaluate(sidebarPadding)

        // A module's icon.svg gives the shape of its icon in the sidebar, which the
        // Content-Security-Policy lets load, and a module without one gets a generic icon.
        await expect(nav.getByRole('button', { name: 'Hello' }).locator('[data-icon="module"]')).toHaveCSS('mask-image', /rabbitdock:\/\/app\/modules\/hello\/icon\.svg/)
        await expect(nav.getByRole('button', { name: 'Broken' }).locator('[data-icon="generic"]')).toBeVisible()
        const loadIcon = 'new Promise((resolve) => { const image = new Image(); image.onload = () => resolve("loaded"); image.onerror = () => resolve("blocked"); image.src = "rabbitdock://app/modules/hello/icon.svg" })'
        expect(await window.evaluate(loadIcon)).toBe('loaded')
        // In high contrast mode the shape takes the text's color, instead of the page's that the
        // system gives backgrounds there.
        await window.emulateMedia({ forcedColors: 'active' })
        const iconColor = await window.evaluate('getComputedStyle(document.querySelector("nav [data-icon=module]")).backgroundColor')
        expect(iconColor).not.toBe(await window.evaluate('getComputedStyle(document.body).backgroundColor'))
        await window.emulateMedia({ forcedColors: 'none' })
        // The counter uses a hook, which only works when the module and the app share one React.
        await nav.getByRole('button', { name: 'Hello' }).click()
        await expect(window.getByRole('heading', { name: 'Hello from a module' })).toBeVisible()

        // The page gets the system's regional format, as the main process reads it.
        const systemLocale = await app.evaluate(({ app }) => app.getSystemLocale())
        const fallback = await window.evaluate<string>('navigator.language')
        await expect(window.getByText(/^Formats for /)).toHaveText(`Formats for ${systemLocaleFrom([`${SYSTEM_LOCALE_ARGUMENT}${systemLocale}`], fallback)}`)

        // The module's stylesheet styles its prefixed classes, and the hello:border-border it passes to
        // the app's Button wins over the Button's own transparent border. A sidebar button keeps its
        // padding, while the build's checks guard the rest of the app, see scripts/module-css.mts.
        expect(await window.evaluate('getComputedStyle(document.querySelector("main h2")).fontSize')).toBe('18px')
        expect(await window.evaluate('getComputedStyle(document.querySelector("main button")).borderTopColor')).toBe(
            await window.evaluate('getComputedStyle(document.querySelector("aside")).borderRightColor'),
        )
        expect(await window.evaluate(sidebarPadding)).toBe(sidebarPaddingBefore)
        const counter = window.getByRole('button', { name: /^Clicked/ })
        await counter.click()
        await counter.click()
        await expect(counter).toHaveText('Clicked 2 times')

        // The app's dialog and the select's list render outside the module's page, through portals,
        // and still get the app's styles within the Content-Security-Policy. Filling the dialog in
        // and closing it with Escape checks that Base UI's focus handling works from a module.
        const background = await window.evaluate<string>('getComputedStyle(document.body).backgroundColor')
        const open = window.getByRole('button', { name: 'Open a dialog' })
        await open.click()
        const dialog = window.getByRole('dialog', { name: 'A dialog from the app' })
        await expect(dialog).toHaveCSS('background-color', background)
        await dialog.getByLabel('Name').fill('Ada')
        const color = dialog.getByRole('combobox', { name: 'Color' })
        await expect(color).toHaveText('Pick a color')
        await color.click()
        await expect(window.locator('[data-slot="select-content"]')).toHaveCSS('background-color', background)
        await window.getByRole('option', { name: 'Blue' }).click()
        await expect(color).toHaveText('Blue')
        await window.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        await expect(open).toBeFocused()
        const errors = (await window.consoleMessages()).filter((message) => message.type() === 'error')
        expect(errors.map((message) => message.text())).toEqual([])

        // A module that fails only replaces its own page, and the others keep working.
        await nav.getByRole('button', { name: 'Broken' }).click()
        await expect(window.getByRole('alert')).toHaveText('Broken failed to load.')
        await nav.getByRole('button', { name: 'Hello' }).click()
        await expect(window.getByRole('heading', { name: 'Hello from a module' })).toBeVisible()

        // The chosen module comes back after a reload, which `npm run dev` does when a module is
        // installed again.
        await window.reload()
        await expect(window.getByRole('heading', { name: 'Hello from a module' })).toBeVisible()
        await expect(nav.getByRole('button', { name: 'Hello' })).toHaveAttribute('aria-current', 'page')
    } finally {
        await app.close()
    }
})

test('a module backend runs in a process of its own and keeps its data', async () => {
    await installTestModules()
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Hello' }).click()
        const reply = window.getByRole('status')
        const ask = window.getByRole('button', { name: 'Ask the backend' })
        const replyPid = async () => Number(/process (\d+)/.exec((await reply.textContent()) ?? '')?.[1])

        // The reply comes from a process other than the app's, which keeps the module's database in
        // the module's data folder.
        await ask.click()
        await expect(reply).toHaveText(/^Hello, page from process \d+, greeting 1$/)
        const firstPid = await replyPid()
        expect(firstPid).not.toBe(await app.evaluate(() => process.pid))
        await expect(window.getByText('Events received: 1')).toBeVisible()
        expect(existsSync(join(userDataDir(), 'module-data', 'hello', 'data.sqlite'))).toBe(true)

        // A crash fails only the call in flight, with the main process's message and nothing of
        // Electron's around it, and the next call starts the backend again, which still has the
        // greeting from before.
        await window.getByRole('button', { name: 'Crash the backend' }).click()
        await expect(reply).toHaveText(/^Failed: The backend of hello stopped with code \d+$/)
        await ask.click()
        await expect(reply).toHaveText(/^Hello, page from process \d+, greeting 2$/)
        expect(await replyPid()).not.toBe(firstPid)

        // The page reaches only the backend's own methods, and only for a module that has a backend.
        const call = (moduleId: string, method: string) =>
            window.evaluate(`window.rabbitdock.callModule(${JSON.stringify(moduleId)}, ${JSON.stringify(method)}).then(() => "called", (error) => error.message)`)
        expect(await call('hello', 'toString')).toMatch(/has no method toString/)
        expect(await call('broken', 'greet')).toMatch(/no backend for the module broken/)
    } finally {
        await app.close()
    }
})

test('the protocol serves nothing outside an installed module', async () => {
    await installTestModules()
    const app = await launchApp()
    try {
        await app.firstWindow()
        const urls = [
            'rabbitdock://app/modules/hello/index.js',
            // Not installed, because its contract is not supported.
            'rabbitdock://app/modules/future/index.js',
            // Encoded separators that would climb out of the module's folder to a file that exists.
            // Only Windows reads the backslash as a separator.
            'rabbitdock://app/modules/hello/..%2F..%2Foutside.txt',
            'rabbitdock://app/modules/hello/..%5C..%5Coutside.txt',
            // A link inside the module's folder that points outside of it.
            'rabbitdock://app/modules/hello/link/secret.txt',
        ]
        const results = await app.evaluate(
            ({ net }, urls) => Promise.all(urls.map((url) => net.fetch(url).then(() => 'served', () => 'refused'))),
            urls,
        )
        expect(results).toEqual(['served', 'refused', 'refused', 'refused', 'refused'])
    } finally {
        await app.close()
    }
})
