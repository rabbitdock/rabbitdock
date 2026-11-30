import { expect, test } from '@playwright/test'
import { generateKeyPairSync } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { join } from 'node:path'
import { catalogEntry, signCatalog } from '../src/main/catalog.mts'
import { packageFileName, packModule } from '../src/main/module-package.mts'
import { launchApp, userDataDir } from './app'

// A key of the tests' own, whose public half the app gets in place of the project's.
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
const key = publicKey.export({ format: 'jwk' }).x!

// Packs a module that `npm run test:smoke` builds in out/modules, at another version when given,
// and gives the package with its entry in a list of modules.
async function pack(id: string, version?: string) {
    let dir = join('out', 'modules', id)
    if (version) {
        const copy = test.info().outputPath(`${id}-${version}`)
        await cp(dir, copy, { recursive: true })
        const manifest = JSON.parse(await readFile(join(copy, 'manifest.json'), 'utf8')) as Record<string, unknown>
        await writeFile(join(copy, 'manifest.json'), JSON.stringify({ ...manifest, version }))
        dir = copy
    }
    const { manifest, content } = await packModule(dir)
    const file = packageFileName(manifest)
    return { entry: catalogEntry(manifest, content, file), file, content }
}

// Serves the files to the app from a port of its own, each after its delay in milliseconds, if it
// has one. A test can change both while the app runs.
async function serve(files: Map<string, string | Uint8Array>, delays = new Map<string, number>()) {
    const server = createServer((request, response) => {
        const name = new URL(request.url ?? '/', 'http://localhost').pathname.slice(1)
        setTimeout(() => {
            const file = files.get(name)
            if (file === undefined) response.writeHead(404).end()
            else response.writeHead(200).end(file)
        }, delays.get(name) ?? 0)
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    return {
        url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/catalog.json`,
        close: () => {
            server.closeAllConnections()
            return new Promise<void>((resolve) => server.close(() => resolve()))
        },
    }
}

test('the first window offers the modules of the list, and the settings the rest', async () => {
    const finance = await pack('finance')
    const hello = await pack('hello')
    const server = await serve(
        new Map<string, string | Uint8Array>([
            ['catalog.json', signCatalog({ format: 1, modules: [hello.entry, finance.entry] }, privateKey)],
            [finance.file, finance.content],
            [hello.file, hello.content],
        ]),
    )
    const app = await launchApp({ catalog: { url: server.url, key } })
    try {
        const window = await app.firstWindow()
        const welcome = window.getByRole('region', { name: 'Welcome to RabbitDock' })
        await expect(welcome.getByRole('listitem')).toHaveText(['FinanceManage income, recurring expenses and investments.Install', 'HelloAn example module that the smoke tests load.Install'])
        // Each icon comes from the list, which the app serves under its own origin.
        await expect(welcome.getByRole('listitem').locator('[data-icon="module"]')).toHaveCount(2)
        await expect(welcome.getByRole('listitem').first().locator('[data-icon="module"]')).toHaveCSS('mask-image', /rabbitdock:\/\/app\/catalog-icons\/finance\.svg/)
        const loads = (url: string) =>
            window.evaluate(`new Promise((resolve) => { const image = new Image(); image.onload = () => resolve(true); image.onerror = () => resolve(false); image.src = '${url}' })`)
        expect([await loads('rabbitdock://app/catalog-icons/finance.svg'), await loads('rabbitdock://app/catalog-icons/notes.svg')]).toEqual([true, false])
        await welcome.getByRole('button', { name: 'Install Finance' }).click()

        // The page reloads on the module it installed.
        const nav = window.getByRole('navigation', { name: 'Modules' })
        await expect(nav.getByRole('button', { name: 'Finance' })).toHaveAttribute('aria-current', 'page')
        await expect(window.getByRole('combobox', { name: 'Currency' })).toBeVisible()
        expect(existsSync(join(userDataDir(), 'modules', 'finance', 'backend.cjs'))).toBe(true)

        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        const modules = window.getByRole('dialog', { name: 'Settings' }).getByRole('region', { name: 'Modules' })
        await expect(modules.getByRole('region', { name: 'Available' }).getByRole('listitem')).toHaveText(['HelloAn example module that the smoke tests load.Install'])
        await expect(modules.getByRole('button', { name: /^Update/ })).toHaveCount(0)
        await modules.getByRole('button', { name: 'Install Hello' }).click()
        await expect(nav.getByRole('button')).toHaveText(['Finance', 'Hello'])
        await expect(nav.getByRole('button', { name: 'Hello' })).toHaveAttribute('aria-current', 'page')
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
        await server.close()
    }
})

test('the settings update a module to the newer version in the list, which keeps its data', async () => {
    await cp(join('out', 'modules', 'finance'), join(userDataDir(), 'modules', 'finance'), { recursive: true })
    const newer = await pack('finance', '9.0.0')
    const server = await serve(
        new Map<string, string | Uint8Array>([
            ['catalog.json', signCatalog({ format: 1, modules: [newer.entry] }, privateKey)],
            [newer.file, newer.content],
        ]),
    )
    const app = await launchApp({ catalog: { url: server.url, key } })
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        await window.getByRole('combobox', { name: 'Currency' }).click()
        await window.getByRole('option', { name: 'Brazilian Real (BRL)' }).click()
        const form = window.getByRole('dialog')
        await window.getByRole('button', { name: 'Add expense' }).click()
        await form.getByLabel('Name').fill('Rent')
        await form.getByLabel('Amount').fill('1800')
        await form.getByRole('button', { name: 'Save' }).click()
        await expect(form).toBeHidden()

        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        const settings = window.getByRole('dialog', { name: 'Settings' })
        await expect(settings.getByRole('region', { name: 'Available' })).toHaveCount(0)
        await settings.getByRole('button', { name: 'Update to 9.0.0 (Finance)' }).click()
        await expect(settings.getByRole('status')).toHaveText('Updating Finance…')

        // The page reloads on the same module, with the same data.
        await expect(settings).toBeHidden()
        await expect(window.getByRole('button', { name: 'Edit Rent' })).toBeVisible()
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await expect(settings.getByRole('region', { name: 'Modules' }).getByRole('listitem')).toHaveText([/^Finance9\.0\.0Uninstall/])
        const manifest = JSON.parse(await readFile(join(userDataDir(), 'modules', 'finance', 'manifest.json'), 'utf8')) as { version: string }
        expect(manifest.version).toBe('9.0.0')
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
        await server.close()
    }
})

test('the app refuses a list that its key did not sign, and a package that is not the one in the list', async () => {
    const finance = await pack('finance')
    const changed = finance.content.slice()
    changed[100]! ^= 1
    const files = new Map<string, string | Uint8Array>([
        ['catalog.json', signCatalog({ format: 1, modules: [finance.entry] }, generateKeyPairSync('ed25519').privateKey)],
        [finance.file, changed],
    ])
    const delays = new Map<string, number>()
    const server = await serve(files, delays)
    const app = await launchApp({ catalog: { url: server.url, key } })
    try {
        const window = await app.firstWindow()
        const welcome = window.getByRole('region', { name: 'Welcome to RabbitDock' })
        await expect(welcome).toContainText('Could not get the list of modules: The list of modules is not signed by RabbitDock')

        files.set('catalog.json', signCatalog({ format: 1, modules: [finance.entry] }, privateKey))
        await welcome.getByRole('button', { name: 'Try again' }).click()
        // While the package comes, the button and the status say that it installs.
        delays.set(finance.file, 1500)
        await welcome.getByRole('button', { name: 'Install Finance' }).click()
        await expect(welcome.getByRole('status')).toHaveText('Installing Finance…')
        await expect(welcome.getByRole('button', { name: 'Installing Finance' })).toBeDisabled()
        await expect(welcome.getByRole('status')).toHaveText('Could not install Finance: The package of Finance is not the one the list of modules gives')
        delays.clear()
        expect(existsSync(join(userDataDir(), 'modules', 'finance'))).toBe(false)

        // A failed install leaves nothing behind, so the right package installs at the next try.
        files.set(finance.file, finance.content)
        await welcome.getByRole('button', { name: 'Install Finance' }).click()
        await expect(window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' })).toBeVisible()
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
        await server.close()
    }
})