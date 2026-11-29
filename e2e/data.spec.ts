import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { cp, mkdir, open, readdir, readFile, utimes, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { readArchive } from '../src/main/data-archive'
import { launchApp, userDataDir } from './app'
import { answerDialogs, dialogsShown } from './dialogs'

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

// Opens the finance module in a throwaway profile, with the currency chosen and one expense.
async function openFinanceWithRent(): Promise<{ app: ElectronApplication; window: Page }> {
    await cp(join('out', 'modules', 'finance'), join(userDataDir(), 'modules', 'finance'), { recursive: true })
    const app = await launchApp()
    const window = await app.firstWindow()
    await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
    await window.getByRole('combobox', { name: 'Currency' }).click()
    await window.getByRole('option', { name: 'Brazilian Real (BRL)' }).click()
    await addExpense(window, 'Rent')
    return { app, window }
}

async function addExpense(window: Page, name: string) {
    const form = window.getByRole('dialog')
    await window.getByRole('button', { name: 'Add expense' }).click()
    await form.getByLabel('Name').fill(name)
    await form.getByLabel('Amount').fill('100')
    await form.getByRole('button', { name: 'Save' }).click()
    await expect(form).toBeHidden()
}

test("the settings export one module's data or all of the app's into .rabbitdock files", async () => {
    const appVersion = JSON.parse(await readFile('package.json', 'utf8')).version
    const financeVersion = JSON.parse(await readFile(join('modules', 'finance', 'manifest.json'), 'utf8')).version
    const { app, window } = await openFinanceWithRent()
    try {
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        const settings = window.getByRole('dialog', { name: 'Settings' })
        await settings.getByRole('radio', { name: 'Dark' }).click()
        const status = settings.getByRole('status')
        const financeFile = test.info().outputPath('finance.rabbitdock')
        const allFile = test.info().outputPath('all.rabbitdock')
        await answerDialogs(app, { save: [null, financeFile, allFile] })

        // A canceled save writes nothing and says nothing.
        await settings.getByRole('button', { name: 'Export Finance' }).click()
        await expect.poll(async () => (await dialogsShown(app)).save).toBe(1)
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

test("the settings import one module's data or all of the app's, after a confirmation and a backup", async () => {
    const { app, window } = await openFinanceWithRent()
    try {
        const settings = window.getByRole('dialog', { name: 'Settings' })
        const status = settings.getByRole('status')
        const names = window.getByRole('region', { name: 'Recurring expenses' }).getByRole('button', { name: /^Edit / })
        const financeFile = test.info().outputPath('finance.rabbitdock')
        const allFile = test.info().outputPath('all.rabbitdock')
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await settings.getByRole('radio', { name: 'Dark' }).click()
        await answerDialogs(app, { save: [financeFile, allFile] })
        await settings.getByRole('button', { name: 'Export Finance' }).click()
        await expect(status).toHaveText(/^Exported Finance/)
        await settings.getByRole('button', { name: 'Export all data' }).click()
        await expect(status).toHaveText(/^Exported all data/)

        // What changes after the export, which the imports replace.
        await settings.getByRole('radio', { name: 'Light' }).click()
        await settings.getByRole('button', { name: 'Done' }).click()
        await addExpense(window, 'Gym')
        await expect(names).toHaveText(['Gym', 'Rent'])

        // Canceling the confirmation, or the file, changes nothing.
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await answerDialogs(app, { open: [financeFile, null], message: [1] })
        await settings.getByRole('button', { name: 'Import Finance' }).click()
        await expect.poll(async () => (await dialogsShown(app)).message).toBe(1)
        await settings.getByRole('button', { name: 'Import Finance' }).click()
        await expect.poll(async () => (await dialogsShown(app)).open).toBe(2)
        await expect(status).toBeEmpty()

        // A module's import replaces its data, keeps a backup of what it replaced and starts the
        // module's page again on the new data.
        await answerDialogs(app, { open: [financeFile], message: [0] })
        await settings.getByRole('button', { name: 'Import Finance' }).click()
        await expect(status).toHaveText(new RegExp(`^Imported Finance from ${RegExp.escape(financeFile)}\\. What it replaced is in .+Before import [-\\d ]+\\.rabbitdock$`))
        const backup = (await status.textContent())!.replace(/^.* What it replaced is in /, '')
        expect(backup.startsWith(join(userDataDir(), 'backups'))).toBe(true)
        expect(await entryNames(unzipSync(await readFile(backup))['module-data/finance/data.sqlite']!)).toEqual(['Rent', 'Gym'])
        await settings.getByRole('button', { name: 'Done' }).click()
        await expect(names).toHaveText(['Rent'])

        // All of the app's data also brings the theme it was exported with.
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await answerDialogs(app, { open: [allFile], message: [0] })
        await settings.getByRole('button', { name: 'Import all data' }).click()
        await expect(status).toHaveText(/^Imported all data from /)
        await expect(settings.getByRole('radio', { name: 'Dark' })).toBeChecked()
        await expect(window.locator('body')).toHaveCSS('background-color', 'rgb(27, 31, 36)')

        // A file that is not a RabbitDock data file, or that has no data of the module, changes nothing.
        const notAnArchive = test.info().outputPath('not.rabbitdock')
        const otherModule = test.info().outputPath('other.rabbitdock')
        await writeFile(notAnArchive, 'not a zip')
        const index = { format: 1, app: '0.1.0', exportedAt: new Date().toISOString(), scope: 'module', modules: [{ id: 'other' }], preferences: false }
        await writeFile(otherModule, zipSync({ 'rabbitdock-export.json': strToU8(JSON.stringify(index)) }))
        await answerDialogs(app, { open: [notAnArchive, otherModule, financeFile] })
        await settings.getByRole('button', { name: 'Import Finance' }).click()
        await expect(status).toHaveText('Could not import Finance: This is not a RabbitDock data file')
        await settings.getByRole('button', { name: 'Import Finance' }).click()
        await expect(status).toHaveText('Could not import Finance: This file has no data of Finance')
        // A file with one module's data would empty the other modules as all of the data.
        await settings.getByRole('button', { name: 'Import all data' }).click()
        await expect(status).toHaveText('Could not import all data: This file holds only the data of Finance, which its own row in the settings imports')
        expect((await dialogsShown(app)).message).toBe(0)
        await settings.getByRole('button', { name: 'Done' }).click()
        await expect(names).toHaveText(['Rent'])

        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('an import refuses data without a version that a newer version of the module wrote', async () => {
    const financeVersion = JSON.parse(await readFile(join('modules', 'finance', 'manifest.json'), 'utf8')).version
    const { app, window } = await openFinanceWithRent()
    try {
        // Data that Finance left behind once uninstalled, after a newer version ran more migrations.
        const path = test.info().outputPath('newer.sqlite')
        const database = new DatabaseSync(path)
        database.exec('PRAGMA user_version = 99')
        database.close()
        const index = { format: 1, app: '0.1.0', exportedAt: new Date().toISOString(), scope: 'module', modules: [{ id: 'finance' }], preferences: false }
        const file = test.info().outputPath('newer.rabbitdock')
        await writeFile(file, zipSync({ 'rabbitdock-export.json': strToU8(JSON.stringify(index)), 'module-data/finance/data.sqlite': await readFile(path) }))

        const settings = window.getByRole('dialog', { name: 'Settings' })
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await answerDialogs(app, { open: [file] })
        await settings.getByRole('button', { name: 'Import Finance' }).click()
        await expect(settings.getByRole('status')).toHaveText(`Could not import Finance: This file holds the data of Finance from a version newer than the installed ${financeVersion}, which cannot open it`)
        expect((await dialogsShown(app)).message).toBe(0)
        await settings.getByRole('button', { name: 'Done' }).click()
        await expect(window.getByRole('button', { name: 'Edit Rent' })).toBeVisible()
    } finally {
        await app.close()
    }
})

test('a start after a crash in the middle of an import puts the data back as it was before it', async () => {
    const before = test.info().outputPath('before.rabbitdock')
    const opened = await openFinanceWithRent()
    try {
        const settings = opened.window.getByRole('dialog', { name: 'Settings' })
        await opened.window.getByRole('button', { name: 'Settings', exact: true }).click()
        await answerDialogs(opened.app, { save: [before] })
        await settings.getByRole('button', { name: 'Export all data' }).click()
        await expect(settings.getByRole('status')).toHaveText(/^Exported all data/)
        await settings.getByRole('button', { name: 'Done' }).click()
        await addExpense(opened.window, 'Gym')
    } finally {
        await opened.app.close()
    }
    // What a crash halfway through an import leaves, its journal next to data it already replaced.
    const journal = join(userDataDir(), 'import-journal.json')
    await writeFile(journal, JSON.stringify({ backup: before, modules: ['finance'], preferences: true }))

    const app = await launchApp()
    try {
        // Before the page loads, which is when the message shows.
        await answerDialogs(app, { message: [0] })
        const window = await app.firstWindow()
        await expect.poll(async () => (await dialogsShown(app)).messages).toEqual(['An import did not finish'])
        expect(existsSync(journal)).toBe(false)
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        await expect(window.getByRole('region', { name: 'Recurring expenses' }).getByRole('button', { name: /^Edit / })).toHaveText(['Rent'])
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('a start that cannot put the data back keeps the journal and holds the modules back, until the data is left as it is', async () => {
    const opened = await openFinanceWithRent()
    await opened.app.close()
    await cp(join('out', 'modules', 'hello'), join(userDataDir(), 'modules', 'hello'), { recursive: true })
    // The journal of an import whose backup is gone, so that its data cannot come back.
    const journal = join(userDataDir(), 'import-journal.json')
    const contents = JSON.stringify({ backup: join(userDataDir(), 'backups', 'gone.rabbitdock'), modules: ['finance'], preferences: false })
    await writeFile(journal, contents)
    const helloFile = test.info().outputPath('hello.rabbitdock')

    let app = await launchApp()
    try {
        await answerDialogs(app, { message: [0], save: [helloFile] })
        const window = await app.firstWindow()
        await expect.poll(async () => (await dialogsShown(app)).messages).toEqual(['An import did not finish'])
        // Nothing changes Finance's data while it waits: not its backend, another import or an uninstall.
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        await expect(window.getByRole('alert')).toHaveText(
            'Could not load the income and expenses: The data of Finance waits to be put back from before an import that did not finish, which the next start tries again',
        )
        const settings = window.getByRole('dialog', { name: 'Settings' })
        const status = settings.getByRole('status')
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await settings.getByRole('button', { name: 'Import all data' }).click()
        await expect(status).toHaveText('Could not import all data: An import that did not finish waits for its data to be put back, so no other import starts until the next start puts it back')
        await settings.getByRole('button', { name: 'Uninstall Finance' }).click()
        await expect(status).toHaveText('Could not uninstall Finance: The data of Finance waits to be put back from before an import that did not finish, so it cannot be uninstalled until then')
        // Nor does a file take Finance's data as if it were whole, while Hello, which the import
        // did not touch, still exports.
        await settings.getByRole('button', { name: 'Export Finance' }).click()
        await expect(status).toHaveText('Could not export Finance: The data of Finance waits to be put back from before an import that did not finish, so it cannot be exported until then')
        await settings.getByRole('button', { name: 'Export all data' }).click()
        await expect(status).toHaveText('Could not export all data: Some of the data waits to be put back from before an import that did not finish, so all of it cannot be exported until then')
        await settings.getByRole('button', { name: 'Export Hello' }).click()
        await expect(status).toHaveText(`Exported Hello to ${helloFile}`)
        expect(readArchive(await readFile(helloFile)).index.modules).toEqual([{ id: 'hello', name: 'Hello', version: '0.1.0' }])
        expect((await dialogsShown(app)).messages).toEqual(['An import did not finish'])
        expect(await readFile(journal, 'utf8')).toBe(contents)
    } finally {
        await app.close()
    }

    // The next start tries again, and leaving the data as it is opens Finance as it is now.
    app = await launchApp()
    try {
        await answerDialogs(app, { message: [1] })
        const window = await app.firstWindow()
        await expect.poll(() => existsSync(journal)).toBe(false)
        // The page loads again once the journal is gone.
        await expect(async () => {
            await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
            await expect(window.getByRole('button', { name: 'Edit Rent' })).toBeVisible({ timeout: 1000 })
        }).toPass()
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('the backup of an import that did not finish stays while other modules are uninstalled', async () => {
    const opened = await openFinanceWithRent()
    await opened.app.close()
    await cp(join('out', 'modules', 'hello'), join(userDataDir(), 'modules', 'hello'), { recursive: true })
    // As many backups as the folder keeps, the oldest that of an import whose data cannot come back
    // from it, since it is damaged, so that its journal stays.
    const backups = join(userDataDir(), 'backups')
    await mkdir(backups, { recursive: true })
    const names = Array.from({ length: 10 }, (_, day) => `Before import 2026-01-${String(day + 1).padStart(2, '0')} 10-00-00.rabbitdock`)
    for (const [order, name] of names.entries()) {
        await writeFile(join(backups, name), 'damaged')
        await utimes(join(backups, name), 1_000 + order, 1_000 + order)
    }
    const journal = join(userDataDir(), 'import-journal.json')
    await writeFile(journal, JSON.stringify({ backup: join(backups, names[0]!), modules: ['finance'], preferences: false }))

    const app = await launchApp()
    try {
        // The message at the start, then the confirmation that deletes Hello's data, after a backup.
        await answerDialogs(app, { message: [0, 1] })
        const window = await app.firstWindow()
        await expect.poll(async () => (await dialogsShown(app)).messages).toEqual(['An import did not finish'])
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await window.getByRole('button', { name: 'Uninstall Hello' }).click()
        await expect(window.getByRole('navigation', { name: 'Modules' }).getByRole('button')).toHaveText(['Finance'])
        const left = await readdir(backups)
        expect(left).toHaveLength(11)
        expect(left).toContain(names[0])
        expect(existsSync(journal)).toBe(true)
    } finally {
        await app.close()
    }
})

test('an export that fails leaves the file it would replace as it was', async () => {
    const { app, window } = await openFinanceWithRent()
    try {
        const file = test.info().outputPath('finance.rabbitdock')
        await writeFile(file, 'an earlier export')
        const temporaries = async () => (await readdir(dirname(file))).filter((name) => name.endsWith('.tmp'))
        const settings = window.getByRole('dialog', { name: 'Settings' })
        const status = settings.getByRole('status')
        await answerDialogs(app, { save: [file, file] })
        await window.getByRole('button', { name: 'Settings', exact: true }).click()

        // A write that stops halfway, like on a full disk.
        await app.evaluate(() => {
            const fs = process.getBuiltinModule('node:fs/promises')
            const write = fs.writeFile
            Object.assign(globalThis, { realWriteFile: write })
            Object.assign(fs, {
                writeFile: async (path: string, data: Uint8Array, ...rest: never[]) => {
                    if (!String(path).includes('finance.rabbitdock')) return write(path, data, ...rest)
                    await write(path, data.subarray(0, 10))
                    throw Object.assign(new Error('ENOSPC: no space left on device'), { code: 'ENOSPC' })
                },
            })
        })
        await settings.getByRole('button', { name: 'Export Finance' }).click()
        await expect(status).toHaveText('Could not export Finance: ENOSPC: no space left on device')
        expect(await readFile(file, 'utf8')).toBe('an earlier export')
        expect(await temporaries()).toEqual([])

        // A rename over the file that fails, once the write went through.
        await app.evaluate(() => {
            const fs = process.getBuiltinModule('node:fs/promises')
            const move = fs.rename
            Object.assign(fs, {
                writeFile: (globalThis as unknown as { realWriteFile: typeof fs.writeFile }).realWriteFile,
                rename: async (from: string, to: string) => (String(to).endsWith('finance.rabbitdock') ? Promise.reject(Object.assign(new Error('EIO: i/o error, rename'), { code: 'EIO' })) : move(from, to)),
            })
        })
        await settings.getByRole('button', { name: 'Export Finance' }).click()
        await expect(status).toHaveText('Could not export Finance: EIO: i/o error, rename')
        expect(await readFile(file, 'utf8')).toBe('an earlier export')
        expect(await temporaries()).toEqual([])
    } finally {
        await app.close()
    }
})

test('the theme follows an import that applied it, also when the import failed afterwards', async () => {
    const { app, window } = await openFinanceWithRent()
    try {
        const allFile = test.info().outputPath('dark.rabbitdock')
        const settings = window.getByRole('dialog', { name: 'Settings' })
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await settings.getByRole('radio', { name: 'Dark' }).click()
        await answerDialogs(app, { save: [allFile], open: [allFile], message: [0] })
        await settings.getByRole('button', { name: 'Export all data' }).click()
        await expect(settings.getByRole('status')).toHaveText(/^Exported all data/)
        await settings.getByRole('radio', { name: 'Light' }).click()

        // An import that replaces the data and the theme, and then cannot remove its journal.
        await app.evaluate(() => {
            const fs = process.getBuiltinModule('node:fs/promises')
            const remove = fs.rm
            Object.assign(fs, {
                rm: async (path: string, options: object) => (String(path).endsWith('import-journal.json') ? Promise.reject(Object.assign(new Error('EIO: i/o error, unlink'), { code: 'EIO' })) : remove(path, options)),
            })
        })
        await settings.getByRole('button', { name: 'Import all data' }).click()
        await expect(settings.getByRole('status')).toHaveText(/^Could not import all data: The import is done\. Its journal could not be removed, EIO/)
        await expect(settings.getByRole('radio', { name: 'Dark' })).toBeChecked()
    } finally {
        await app.close()
    }
})

test('an import never writes over the journal of one that did not finish', async () => {
    const { app, window } = await openFinanceWithRent()
    try {
        // A journal this run of the app does not know of, like one left by another run.
        const journal = join(userDataDir(), 'import-journal.json')
        const contents = JSON.stringify({ backup: 'elsewhere.rabbitdock', modules: ['finance'], preferences: false })
        await writeFile(journal, contents)
        const settings = window.getByRole('dialog', { name: 'Settings' })
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await settings.getByRole('button', { name: 'Import Finance' }).click()
        await expect(settings.getByRole('status')).toHaveText('Could not import Finance: An import that did not finish waits for its data to be put back, so no other import starts until the next start puts it back')
        expect(await readFile(journal, 'utf8')).toBe(contents)
    } finally {
        await app.close()
    }
})

test('quitting during an import lets it end first', async () => {
    const { app, window } = await openFinanceWithRent()
    const settings = window.getByRole('dialog', { name: 'Settings' })
    const allFile = test.info().outputPath('all.rabbitdock')
    await window.getByRole('button', { name: 'Settings', exact: true }).click()
    await answerDialogs(app, { save: [allFile] })
    await settings.getByRole('button', { name: 'Export all data' }).click()
    await expect(settings.getByRole('status')).toHaveText(/^Exported all data/)
    await settings.getByRole('button', { name: 'Done' }).click()
    await addExpense(window, 'Gym')

    // The confirmation answers a moment later, while the app is asked to quit.
    await app.evaluate(({ dialog }, file) => {
        Object.assign(dialog, {
            showOpenDialog: async () => ({ canceled: false, filePaths: [file] }),
            showMessageBox: () => new Promise((resolve) => setTimeout(() => resolve({ response: 0, checkboxChecked: false }), 1500)),
        })
    }, allFile)
    await window.getByRole('button', { name: 'Settings', exact: true }).click()
    await settings.getByRole('button', { name: 'Import all data' }).click()
    const exited = new Promise((resolve) => app.process().once('exit', resolve))
    // The process may end before the answer comes back.
    await app.evaluate(({ app: electronApp }) => setTimeout(() => electronApp.quit(), 100)).catch(() => {})
    await exited

    expect((await readdir(join(userDataDir(), 'backups'))).filter((name) => name.startsWith('Before import'))).toHaveLength(1)
    expect(await entryNames(await readFile(join(userDataDir(), 'module-data', 'finance', 'data.sqlite')))).toEqual(['Rent'])
})

test('an import that fails partway puts back the data it already replaced', async () => {
    test.skip(process.platform !== 'win32', 'Only Windows keeps a folder with a file open in it from moving')
    const { app, window } = await openFinanceWithRent()
    try {
        const settings = window.getByRole('dialog', { name: 'Settings' })
        const status = settings.getByRole('status')
        const names = window.getByRole('region', { name: 'Recurring expenses' }).getByRole('button', { name: /^Edit / })
        const allFile = test.info().outputPath('all.rabbitdock')
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await answerDialogs(app, { save: [allFile] })
        await settings.getByRole('button', { name: 'Export all data' }).click()
        await expect(status).toHaveText(/^Exported all data/)
        await settings.getByRole('button', { name: 'Done' }).click()
        await addExpense(window, 'Gym')

        // The folder of a module that is no longer installed, which the file does not hold, so the
        // import removes it after it replaced Finance's, with a file in it that another program
        // holds open, like an antivirus would.
        const gone = join(userDataDir(), 'module-data', 'gone')
        await mkdir(gone, { recursive: true })
        await writeFile(join(gone, 'note.txt'), 'held')
        const held = await open(join(gone, 'note.txt'), 'r')
        try {
            await window.getByRole('button', { name: 'Settings', exact: true }).click()
            await answerDialogs(app, { open: [allFile], message: [0] })
            await settings.getByRole('button', { name: 'Import all data' }).click()
            await expect(status).toHaveText(/^Could not import all data: EPERM.*\. The data is as it was, and a backup of it is in .+Before import [-\d ]+\.rabbitdock$/)
        } finally {
            await held.close()
        }
        await settings.getByRole('button', { name: 'Done' }).click()
        await expect(names).toHaveText(['Gym', 'Rent'])
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})
