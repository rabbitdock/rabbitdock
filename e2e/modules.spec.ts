import { expect, test } from '@playwright/test'
import { existsSync } from 'node:fs'
import { cp, mkdir, open, readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { unzipSync } from 'fflate'
import { launchApp, userDataDir } from './app'
import { answerDialogs, dialogsShown } from './dialogs'

// The finance module from modules/, which `npm run test:smoke` builds, in the throwaway profile.
function installFinance() {
    return cp(join('out', 'modules', 'finance'), join(userDataDir(), 'modules', 'finance'), { recursive: true })
}

test("the settings uninstall a module, keeping its data or deleting it after a backup", async () => {
    await installFinance()
    let app = await launchApp()
    try {
        const window = await app.firstWindow()
        const nav = window.getByRole('navigation', { name: 'Modules' })
        await nav.getByRole('button', { name: 'Finance' }).click()
        await window.getByRole('combobox', { name: 'Currency' }).click()
        await window.getByRole('option', { name: 'Brazilian Real (BRL)' }).click()
        const form = window.getByRole('dialog')
        await window.getByRole('button', { name: 'Add expense' }).click()
        await form.getByLabel('Name').fill('Rent')
        await form.getByLabel('Amount').fill('1800')
        await form.getByRole('button', { name: 'Save' }).click()
        await expect(form).toBeHidden()

        // The settings list the module, and canceling the confirmation changes nothing.
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        const modules = window.getByRole('dialog', { name: 'Settings' }).getByRole('region', { name: 'Modules' })
        await expect(modules.getByRole('listitem')).toHaveText([/^Finance\d+\.\d+\.\d+Uninstall/])
        await answerDialogs(app, { message: [2, 0] })
        await modules.getByRole('button', { name: 'Uninstall Finance' }).click()
        await expect.poll(async () => (await dialogsShown(app)).message).toBe(1)
        await expect(modules.getByRole('listitem')).toHaveText([/^Finance/])
        expect(existsSync(join(userDataDir(), 'modules', 'finance'))).toBe(true)

        // Uninstalling reloads the page without the module, whose data stays.
        await modules.getByRole('button', { name: 'Uninstall Finance' }).click()
        await expect(window.getByRole('heading', { name: 'Welcome to RabbitDock' })).toBeVisible()
        expect(existsSync(join(userDataDir(), 'modules', 'finance'))).toBe(false)
        expect(existsSync(join(userDataDir(), 'module-data', 'finance', 'data.sqlite'))).toBe(true)
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }

    // Installed again, the module finds its data.
    await installFinance()
    app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        await expect(window.getByRole('button', { name: 'Edit Rent' })).toBeVisible()

        // Deleting the data as well keeps a backup of it first.
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await answerDialogs(app, { message: [1] })
        await window.getByRole('button', { name: 'Uninstall Finance' }).click()
        await expect(window.getByRole('heading', { name: 'Welcome to RabbitDock' })).toBeVisible()
        expect(existsSync(join(userDataDir(), 'module-data', 'finance'))).toBe(false)
        const backups = await readdir(join(userDataDir(), 'backups'))
        expect(backups).toEqual([expect.stringMatching(/^Before uninstall \d{4}-\d{2}-\d{2} \d{2}-\d{2}-\d{2}\.rabbitdock$/)])
        const backup = unzipSync(await readFile(join(userDataDir(), 'backups', backups[0]!)))
        const copy = test.info().outputPath('backup.sqlite')
        await writeFile(copy, backup['module-data/finance/data.sqlite']!)
        const database = new DatabaseSync(copy)
        try {
            expect(database.prepare('SELECT name FROM entries').all().map((row) => row['name'])).toEqual(['Rent'])
        } finally {
            database.close()
        }
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})
test('an uninstall whose data cannot be deleted still uninstalls, and says that the data stayed', async () => {
    test.skip(process.platform !== 'win32', 'Only Windows keeps a folder with a file open in it from moving')
    await installFinance()
    // A file in the module's data that another program holds open, like an antivirus would.
    const data = join(userDataDir(), 'module-data', 'finance')
    await mkdir(data, { recursive: true })
    await writeFile(join(data, 'note.txt'), 'held')
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        const held = await open(join(data, 'note.txt'), 'r')
        try {
            await window.getByRole('button', { name: 'Settings', exact: true }).click()
            await answerDialogs(app, { message: [1, 0] })
            await window.getByRole('button', { name: 'Uninstall Finance' }).click()
            await expect(window.getByRole('heading', { name: 'Welcome to RabbitDock' })).toBeVisible()
        } finally {
            await held.close()
        }
        expect((await dialogsShown(app)).messages).toEqual(['Uninstall Finance?', 'Finance is uninstalled, but its data could not be deleted'])
        expect(existsSync(join(userDataDir(), 'modules', 'finance'))).toBe(false)
        expect(await readFile(join(data, 'note.txt'), 'utf8')).toBe('held')
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})