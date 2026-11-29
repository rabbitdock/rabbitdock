import { expect, test, type ElectronApplication } from '@playwright/test'
import { cp, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { strFromU8, unzipSync } from 'fflate'
import { launchApp, userDataDir } from './app'

// Makes the main process's save dialogs answer on their own, since a test cannot click a dialog of
// the system. Each one answers with the next path, or as canceled for undefined, and counts itself.
async function answerSaveDialogs(app: ElectronApplication, paths: (string | undefined)[]) {
    await app.evaluate(({ dialog }, answers) => {
        const state = globalThis as { saveDialogs?: number }
        state.saveDialogs = 0
        Object.assign(dialog, {
            showSaveDialog: async () => {
                const filePath = answers[state.saveDialogs!++]
                return { canceled: filePath === null, filePath: filePath ?? '' }
            },
        })
    }, paths.map((path) => path ?? null))
}

function saveDialogsShown(app: ElectronApplication): Promise<number> {
    return app.evaluate(() => (globalThis as { saveDialogs?: number }).saveDialogs ?? 0)
}

function indexOf(files: Record<string, Uint8Array>): unknown {
    return JSON.parse(strFromU8(files['rabbitdock-export.json']!))
}

// The names of the entries in a copy of the finance module's database.
async function entryNames(database: Uint8Array): Promise<unknown[]> {
    const path = test.info().outputPath(`copy-${Date.now()}.sqlite`)
    await writeFile(path, database)
    const connection = new DatabaseSync(path)
    try {
        return connection.prepare('SELECT name FROM entries ORDER BY id').all().map((row) => row['name'])
    } finally {
        connection.close()
    }
}

test("the settings export one module's data or all of the app's into .rabbitdock files", async () => {
    await cp(join('out', 'modules', 'finance'), join(userDataDir(), 'modules', 'finance'), { recursive: true })
    const appVersion = JSON.parse(await readFile('package.json', 'utf8')).version
    const financeVersion = JSON.parse(await readFile(join('modules', 'finance', 'manifest.json'), 'utf8')).version
    const app = await launchApp()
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
        await settings.getByRole('radio', { name: 'Dark' }).click()
        const status = settings.getByRole('status')
        const financeFile = test.info().outputPath('finance.rabbitdock')
        const allFile = test.info().outputPath('all.rabbitdock')
        await answerSaveDialogs(app, [undefined, financeFile, allFile])

        // A canceled save writes nothing and says nothing.
        await settings.getByRole('button', { name: 'Export Finance' }).click()
        await expect.poll(() => saveDialogsShown(app)).toBe(1)
        await expect(status).toBeEmpty()

        // One module's file holds its data and an index, and not the app's preferences.
        await settings.getByRole('button', { name: 'Export Finance' }).click()
        await expect(status).toHaveText(`Exported Finance to ${financeFile}`)
        const finance = unzipSync(await readFile(financeFile))
        expect(Object.keys(finance).toSorted()).toEqual(['module-data/finance/data.sqlite', 'rabbitdock-export.json'])
        expect(indexOf(finance)).toMatchObject({ format: 1, app: appVersion, modules: [{ id: 'finance', name: 'Finance', version: financeVersion }], preferences: false })
        expect(await entryNames(finance['module-data/finance/data.sqlite']!)).toEqual(['Rent'])

        // All of the app's data also holds the preferences, with the theme chosen above.
        await settings.getByRole('button', { name: 'Export all data' }).click()
        await expect(status).toHaveText(`Exported all data to ${allFile}`)
        const all = unzipSync(await readFile(allFile))
        expect(Object.keys(all).toSorted()).toEqual(['module-data/finance/data.sqlite', 'preferences.json', 'rabbitdock-export.json'])
        expect(JSON.parse(strFromU8(all['preferences.json']!))).toEqual({ theme: 'dark' })
        expect(indexOf(all)).toMatchObject({ modules: [{ id: 'finance', name: 'Finance', version: financeVersion }], preferences: true })
        expect(await entryNames(all['module-data/finance/data.sqlite']!)).toEqual(['Rent'])

        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})
