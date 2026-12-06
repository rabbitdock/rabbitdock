import { expect, test, type Page } from '@playwright/test'
import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { launchApp, userDataDir } from './app'

// The finance module from modules/, which `npm run test:smoke` builds, in a throwaway profile.
async function installFinance() {
    await cp(join('out', 'modules', 'finance'), join(userDataDir(), 'modules', 'finance'), { recursive: true })
}

// Chooses the format in the settings, and the currency when given, by the labels of their choices.
async function choose(window: Page, currency: string | undefined, format: string) {
    await window.getByRole('button', { name: /^Settings \(/ }).click()
    const settings = window.getByRole('dialog', { name: 'Settings' })
    if (currency !== undefined) {
        await settings.getByRole('combobox', { name: 'Currency' }).click()
        await window.getByRole('option', { name: currency, exact: true }).click()
    }
    await settings.getByRole('combobox', { name: 'Number format' }).click()
    await window.getByRole('option', { name: format, exact: true }).click()
    await settings.getByRole('button', { name: 'Done' }).click()
    await expect(settings).toBeHidden()
}

// Chooses the currency that the first visit asks for, and then the format.
async function chooseFirst(window: Page, currency: string, format: string) {
    await window.getByRole('combobox', { name: 'Currency' }).click()
    await window.getByRole('option', { name: currency, exact: true }).click()
    await choose(window, currency, format)
}

// Checks one of the summary's sums, with what it shows for a month and for a year.
async function expectSum(window: Page, label: string, monthly: string, yearly: string) {
    const sum = window.getByRole('group', { name: label, exact: true })
    await expect(sum).toContainText(`${monthly} per month`)
    await expect(sum).toContainText(`${yearly} per year`)
}

// Finance's database in the profile, which the tests read and lock.
const financeDatabase = () => join(userDataDir(), 'module-data', 'finance', 'data.sqlite')

// Takes the lock that writes to Finance's database need, so that the backend answers a save only
// once release is called, or fails it once it waited five seconds, see module-database.ts.
function holdWrites(): () => void {
    const database = new DatabaseSync(financeDatabase(), { timeout: 5000 })
    database.exec('BEGIN IMMEDIATE')
    return () => {
        database.exec('ROLLBACK')
        database.close()
    }
}

// The first value of the first row that sql selects from Finance's database.
function readValue(sql: string): unknown {
    const database = new DatabaseSync(financeDatabase(), { readOnly: true, timeout: 5000 })
    try {
        return Object.values(database.prepare(sql).get() ?? {})[0]
    } finally {
        database.close()
    }
}

test('the forms write in a format as soon as it is chosen, and no format that comes or goes changes an amount', async () => {
    await installFinance()
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        // The dinar has three decimals, so that 1.234 in one format is a thousand times 1,234 in the
        // other, as each of them reads it.
        await chooseFirst(window, 'Kuwaiti Dinar (KWD)', 'KWD 1,234,567.890')
        const dialog = window.getByRole('dialog')
        const amount = dialog.getByLabel('Amount')
        await window.getByRole('button', { name: 'Add expense' }).click()
        await dialog.getByLabel('Name').fill('Rent')
        await amount.fill('1.234')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog).toBeHidden()
        const rent = () => readValue("SELECT amount FROM entries WHERE name = 'Rent'")
        expect(rent()).toBe(12_340)

        // A format that the backend has not saved yet already writes the amounts and the mistakes.
        let release = holdWrites()
        await choose(window, undefined, 'KWD 1.234.567,890')
        await window.getByRole('button', { name: 'Add expense' }).click()
        await expect(amount).toHaveAttribute('placeholder', '44,900')
        await amount.fill('abc')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(amount).toHaveAccessibleDescription('Write an amount, like 44,900.')
        await window.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        release()
        await expect.poll(() => readValue('SELECT locale FROM settings')).toBe('pt-BR')

        // A format that the backend cannot save goes, also from a form that is open, whose amount,
        // left as it was, stays the amount that was saved.
        release = holdWrites()
        await choose(window, undefined, 'KWD 1,234,567.890')
        await window.getByRole('button', { name: 'Edit Rent' }).click()
        await expect(amount).toHaveValue('1.234')
        await expect(amount).toHaveValue('1,234', { timeout: 15_000 })
        release()
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog).toBeHidden()
        expect(rent()).toBe(12_340)
        expect(readValue('SELECT locale FROM settings')).toBe('pt-BR')
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('the finance module adds, edits and deletes income and expenses and sums them up', async () => {
    await installFinance()
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()

        // Nothing shows until the currency is chosen, and the format follows the system's until
        // another is chosen in the settings.
        await expect(window.getByRole('heading', { name: 'Which currency are your amounts in?' })).toBeVisible()
        await expect(window.getByRole('button', { name: 'Add expense' })).toBeHidden()
        await window.getByRole('combobox', { name: 'Currency' }).click()
        await window.getByRole('option', { name: 'Brazilian Real (BRL)' }).click()
        await expect(window.getByRole('heading', { name: 'Which currency are your amounts in?' })).toBeHidden()
        // The choice took its control away, so the focus goes to the button that says the currency.
        await expect(window.getByRole('button', { name: 'Settings (BRL)' })).toBeFocused()
        await window.getByRole('button', { name: 'Settings (BRL)' }).click()
        const settings = window.getByRole('dialog', { name: 'Settings' })
        await expect(settings.getByRole('combobox', { name: 'Number format' })).toHaveText(/^System \(.*1.*234.*567.*89/)
        await settings.getByRole('button', { name: 'Done' }).click()
        await expect(window.getByRole('button', { name: 'Settings (BRL)' })).toBeFocused()
        await choose(window, 'Brazilian Real (BRL)', 'R$ 1.234.567,89')
        await expect(window.getByText('No income yet.')).toBeVisible()
        await expect(window.getByText('No recurring expenses yet.')).toBeVisible()
        await expect(window.getByRole('region', { name: 'Summary' })).toBeHidden()
        const add = window.getByRole('button', { name: 'Add expense' })
        const dialog = window.getByRole('dialog')
        const netflix = window.getByRole('row', { name: /Netflix/ })

        // Mistakes show next to their fields, which a screen reader hears with them, and the first
        // one gets the focus.
        await add.click()
        await expect(dialog.getByRole('heading', { name: 'Add a recurring expense' })).toBeVisible()
        const name = dialog.getByLabel('Name')
        await dialog.getByLabel('Amount').fill('abc')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(name).toBeFocused()
        await expect(name).toHaveAttribute('aria-invalid', 'true')
        await expect(name).toHaveAccessibleDescription('Give it a name.')
        await expect(dialog.getByLabel('Amount')).toHaveAccessibleDescription('Write an amount, like 44,90.')

        // A click outside keeps the dialog and what was typed, and Enter saves.
        await window.mouse.click(5, 5)
        await expect(dialog).toBeVisible()
        await name.fill('Netflix')
        await dialog.getByLabel('Amount').fill('44,90')
        await dialog.getByLabel('Amount').press('Enter')
        await expect(dialog).toBeHidden()
        await expect(add).toBeFocused()
        await expect(netflix).toHaveText('NetflixR$ 44,90MonthlyR$ 44,90R$ 538,80')
        await expectSum(window, 'Income', 'R$ 0,00', 'R$ 0,00')
        await expectSum(window, 'Expenses', 'R$ 44,90', 'R$ 538,80')
        await expectSum(window, 'Remaining', '-R$ 44,90', '-R$ 538,80')
        // Without income, there is nothing for the expenses to take a share of.
        const allocation = window.getByRole('group', { name: 'Income allocation' })
        await expect(allocation).toHaveCount(0)

        // Income goes in its own list, and what remains is what it leaves after the expenses.
        const addIncome = window.getByRole('button', { name: 'Add income' })
        await addIncome.click()
        await expect(dialog.getByRole('heading', { name: 'Add income' })).toBeVisible()
        await name.fill('Salary')
        await dialog.getByLabel('Amount').fill('5.000,00')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog).toBeHidden()
        await expect(addIncome).toBeFocused()
        await expect(window.getByRole('region', { name: 'Income' }).getByRole('row', { name: /Salary/ })).toHaveText('SalaryR$ 5.000,00MonthlyR$ 5.000,00R$ 60.000,00')
        await expect(window.getByRole('region', { name: 'Recurring expenses' }).getByRole('row', { name: /Salary/ })).toHaveCount(0)
        await expectSum(window, 'Income', 'R$ 5.000,00', 'R$ 60.000,00')
        await expectSum(window, 'Remaining', 'R$ 4.955,10', 'R$ 59.461,20')
        // How much of the month's income the expenses take, in the percents of the chosen format.
        await expect(allocation).toHaveText('Income allocationCommitted · 0,9%R$ 44,90Remaining · 99,1%R$ 4.955,10')

        // The eye leaves an entry out of the sums, greyed out in its list, until it is clicked again.
        const leaveOut = window.getByRole('button', { name: 'Leave Netflix out of the totals' })
        await expect(leaveOut).toHaveAttribute('aria-pressed', 'false')
        await leaveOut.click()
        await expect(leaveOut).toHaveAttribute('aria-pressed', 'true')
        await expect(leaveOut).toBeFocused()
        await expect(netflix).toHaveClass(/fin:text-muted-foreground/)
        await expectSum(window, 'Expenses', 'R$ 0,00', 'R$ 0,00')
        await expectSum(window, 'Remaining', 'R$ 5.000,00', 'R$ 60.000,00')
        await expect(allocation).toHaveText('Income allocationCommitted · 0,0%R$ 0,00Remaining · 100,0%R$ 5.000,00')
        await leaveOut.click()
        await expect(leaveOut).toHaveAttribute('aria-pressed', 'false')
        await expect(netflix).not.toHaveClass(/fin:text-muted-foreground/)
        await expectSum(window, 'Remaining', 'R$ 4.955,10', 'R$ 59.461,20')

        // Editing starts from what was saved. The period can be any whole number of months, and the
        // sums spread the amount over them.
        const edit = window.getByRole('button', { name: 'Edit Netflix' })
        await edit.click()
        await expect(dialog.getByLabel('Amount')).toHaveValue('44,90')
        await dialog.getByRole('combobox', { name: 'Period' }).click()
        await window.getByRole('option', { name: 'Other' }).click()
        const months = dialog.getByRole('textbox', { name: 'Months between charges' })
        await months.fill('0')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(months).toHaveAccessibleDescription('Write a whole number of months, from 1 to 120.')
        await months.fill('3')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog).toBeHidden()
        await expect(edit).toBeFocused()
        await expect(netflix).toHaveText('NetflixR$ 44,90Every 3 monthsR$ 14,97R$ 179,60')
        // The pencil at the end of the row, there without the pointer over it, opens the same
        // dialog, whose closing gives the focus back to the name, and the keyboard goes from the
        // name to what comes after the row, one stop for the one action.
        await netflix.getByTitle('Edit or delete').click()
        await expect(dialog).toHaveAccessibleName('Edit Netflix')
        await window.keyboard.press('Escape')
        await expect(edit).toBeFocused()
        await window.keyboard.press('Tab')
        await expect(netflix.getByTitle('Edit or delete')).not.toBeFocused()
        await expect(edit).not.toBeFocused()
        await expectSum(window, 'Expenses', 'R$ 14,97', 'R$ 179,60')
        await expectSum(window, 'Remaining', 'R$ 4.985,03', 'R$ 59.820,40')

        // Escape closes without saving.
        await edit.click()
        await name.fill('Changed')
        await window.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        await expect(edit).toBeFocused()
        await expect(netflix).toBeVisible()

        // Deleting asks first, with the focus on the safe answer, and the focus ends on the add
        // button of the list once the row is gone.
        await edit.click()
        await dialog.getByRole('button', { name: 'Delete' }).click()
        await expect(dialog.getByRole('button', { name: 'Keep it' })).toBeFocused()
        await dialog.getByRole('button', { name: 'Keep it' }).click()
        await expect(dialog.getByRole('button', { name: 'Delete' })).toBeFocused()
        await dialog.getByRole('button', { name: 'Delete' }).click()
        await dialog.getByRole('button', { name: 'Delete' }).click()
        await expect(dialog).toBeHidden()
        await expect(window.getByText('No recurring expenses yet.')).toBeVisible()
        await expect(add).toBeFocused()
        await expectSum(window, 'Remaining', 'R$ 5.000,00', 'R$ 60.000,00')

        // Another currency keeps the amounts as they are, and the choice outlasts a reload.
        await choose(window, 'US Dollar (USD)', 'R$ 1.234.567,89'.replace('R$', 'US$'))
        await expect(window.getByRole('row', { name: /Salary/ })).toHaveText('SalaryUS$ 5.000,00MonthlyUS$ 5.000,00US$ 60.000,00')
        await expectSum(window, 'Income', 'US$ 5.000,00', 'US$ 60.000,00')
        await window.reload()
        await expect(window.getByRole('button', { name: 'Settings (USD)' })).toBeVisible()
        await expect(window.getByRole('row', { name: /Salary/ })).toHaveText('SalaryUS$ 5.000,00MonthlyUS$ 5.000,00US$ 60.000,00')

        const errors = (await window.consoleMessages()).filter((message) => message.type() === 'error')
        expect(errors.map((message) => message.text())).toEqual([])
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('editing an entry keeps its amount while its field stays as it was, also in a currency with fewer decimals', async () => {
    await installFinance()
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        await chooseFirst(window, 'US Dollar (USD)', '$1,234,567.89')
        const dialog = window.getByRole('dialog')
        await window.getByRole('button', { name: 'Add expense' }).click()
        await dialog.getByLabel('Name').fill('Rent')
        await dialog.getByLabel('Amount').fill('44.90')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog).toBeHidden()

        // The yen has no decimals, so the field shows 45, and only the name changes.
        await choose(window, 'Japanese Yen (JPY)', '¥1,234,568')
        await window.getByRole('button', { name: 'Edit Rent' }).click()
        await expect(dialog.getByLabel('Amount')).toHaveValue('45')
        await dialog.getByLabel('Name').fill('House')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog).toBeHidden()
        await expect(window.getByRole('row', { name: /House/ })).toHaveText('House¥45Monthly¥45¥539')

        await choose(window, 'US Dollar (USD)', '$1,234,567.89')
        await expect(window.getByRole('row', { name: /House/ })).toHaveText('House$44.90Monthly$44.90$538.80')
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

// A day before today, as a date field takes it, and as the page writes it in Brazil.
function daysAgo(days: number): string {
    const date = new Date()
    date.setDate(date.getDate() - days)
    return [date.getFullYear(), date.getMonth() + 1, date.getDate()].map((part) => String(part).padStart(2, '0')).join('-')
}
function inBrazil(date: string): string {
    return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeZone: 'UTC' }).format(Date.parse(date))
}
// The stretch between two days, as the page writes it in Brazil.
function spanInBrazil(from: string, to: string): string {
    return new Intl.DateTimeFormat('pt-BR', { dateStyle: 'medium', timeZone: 'UTC' }).formatRange(Date.parse(from), Date.parse(to))
}

test('the finance module follows investments from the balance of each day, typed in', async () => {
    await installFinance()
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        await chooseFirst(window, 'Brazilian Real (BRL)', 'R$ 1.234.567,89')

        // Two tabs, which the arrows move between, and the chosen one outlasts a reload.
        const budget = window.getByRole('tab', { name: 'Budget' })
        const investmentsTab = window.getByRole('tab', { name: 'Investments' })
        await expect(budget).toHaveAttribute('aria-selected', 'true')
        await budget.focus()
        await window.keyboard.press('ArrowRight')
        await expect(investmentsTab).toBeFocused()
        await expect(investmentsTab).toHaveAttribute('aria-selected', 'true')
        await expect(window.getByRole('tabpanel', { name: 'Investments' })).toContainText('No investments yet.')
        await window.reload()
        await expect(window.getByRole('tab', { name: 'Investments' })).toHaveAttribute('aria-selected', 'true')

        const dialog = window.getByRole('dialog')
        await window.getByRole('button', { name: 'Add investment' }).click()
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog.getByLabel('Name')).toHaveAccessibleDescription('Give it a name.')
        await dialog.getByLabel('Name').fill('CDB')
        await dialog.getByLabel('Name').press('Enter')
        await expect(dialog).toBeHidden()
        const row = window.getByRole('row', { name: /CDB/ })
        await expect(row).toHaveText('CDBNoneNo balance yetNoneNoneNoneUpdate balance')

        // Updating the balance starts with the amount and today's date, and Enter saves.
        const update = window.getByRole('button', { name: 'Update balance of CDB' })
        await update.click()
        await expect(dialog.getByLabel('Balance')).toBeFocused()
        await expect(dialog.getByLabel('Day')).toHaveValue(daysAgo(0))
        await expect(dialog).toContainText("The balance in the bank's app, with that day's contributions and withdrawals already in it.")
        await dialog.getByLabel('Day').fill(daysAgo(-1))
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog.getByLabel('Balance')).toHaveAccessibleDescription('Write the balance, like 10000,00.')
        await expect(dialog.getByLabel('Day')).toHaveAccessibleDescription('The day cannot come after today.')
        await dialog.getByLabel('Balance').fill('10.000,00')
        await dialog.getByLabel('Day').fill(daysAgo(3))
        await dialog.getByLabel('Balance').press('Enter')
        await expect(dialog).toBeHidden()
        await expect(update).toBeFocused()
        await expect(row).toHaveText(`CDBR$ 10.000,00${inBrazil(daysAgo(3))}NoneNoneNoneUpdate balance`)

        // The first balance is where it starts, and the days skipped go to the next balance.
        await update.click()
        await dialog.getByLabel('Balance').fill('10.005,00')
        await dialog.getByLabel('Balance').press('Enter')
        // Each return with its percent under it, and the month's with the days it measures when
        // they start in the month before.
        const monthStart = daysAgo(3).slice(0, 7) === daysAgo(0).slice(0, 7) ? '' : spanInBrazil(daysAgo(3), daysAgo(0))
        await expect(row).toHaveText(`CDBR$ 10.005,00${inBrazil(daysAgo(0))}+R$ 5,00 in 3 days(+0,05%)+R$ 5,00(+0,05%)${monthStart}+R$ 5,00(+0,05%)Update balance`)

        // Another balance for the same day replaces it, which the dialog says.
        await update.click()
        await expect(dialog).toContainText('It replaces the balance of R$ 10.005,00 that this day has.')
        await dialog.getByLabel('Balance').fill('10.006,00')
        await dialog.getByLabel('Balance').press('Enter')
        await expect(row).toHaveText(`CDBR$ 10.006,00${inBrazil(daysAgo(0))}+R$ 6,00 in 3 days(+0,06%)+R$ 6,00(+0,06%)${monthStart}+R$ 6,00(+0,06%)Update balance`)

        // Its own page lists its balances, newest first, which open for editing. The chevron after
        // the name says that it opens a page.
        await expect(window.getByRole('button', { name: 'CDB', exact: true }).locator('svg')).toBeVisible()
        await window.getByRole('button', { name: 'CDB', exact: true }).click()
        await expect(window.getByRole('heading', { name: 'CDB' })).toBeFocused()
        const balances = window.getByRole('region', { name: 'Balances' }).getByRole('row')
        await expect(balances).toHaveText(['DayBalanceReturn', `${inBrazil(daysAgo(0))}R$ 10.006,00+R$ 6,00 in 3 days`, `${inBrazil(daysAgo(3))}R$ 10.000,00Start`])
        await expect(window.getByRole('group', { name: 'Total return' })).toContainText(`+R$ 6,00+0,06%${spanInBrazil(daysAgo(3), daysAgo(0))}`)
        await window.getByRole('button', { name: `Edit the balance of ${inBrazil(daysAgo(3))}` }).click()
        await expect(dialog.getByLabel('Balance')).toHaveValue('10000,00')
        await dialog.getByLabel('Day').fill(daysAgo(0))
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog.getByRole('alert')).toHaveText(`There is already a balance on ${daysAgo(0)}`)
        await dialog.getByLabel('Day').fill(daysAgo(2))
        await dialog.getByLabel('Balance').fill('9.990,00')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog).toBeHidden()
        await expect(balances).toHaveText(['DayBalanceReturn', `${inBrazil(daysAgo(0))}R$ 10.006,00+R$ 16,00 in 2 days`, `${inBrazil(daysAgo(2))}R$ 9.990,00Start`])
        // The pencil at the end of its row opens it too, and deleting still asks first.
        await window.getByRole('region', { name: 'Balances' }).getByRole('row').nth(1).getByTitle('Edit or delete').click()
        await expect(dialog).toHaveAccessibleName(`Edit the balance of ${inBrazil(daysAgo(0))}`)
        await dialog.getByRole('button', { name: 'Delete' }).click()
        await expect(dialog).toContainText('Delete this balance for good?')
        await dialog.getByRole('button', { name: 'Delete' }).click()
        await expect(dialog).toBeHidden()
        await expect(balances).toHaveText(['DayBalanceReturn', `${inBrazil(daysAgo(2))}R$ 9.990,00Start`])

        // Renamed, and then deleted with its balances, which goes back to the list.
        await window.getByRole('button', { name: 'Edit', exact: true }).click()
        await dialog.getByLabel('Name').fill('CDB 2027')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(window.getByRole('heading', { name: 'CDB 2027' })).toBeVisible()
        await window.getByRole('button', { name: 'Edit', exact: true }).click()
        await dialog.getByRole('button', { name: 'Delete' }).click()
        await expect(dialog).toContainText('Delete it with all of its balances?')
        await dialog.getByRole('button', { name: 'Delete' }).click()
        await expect(dialog).toBeHidden()
        await expect(window.getByText('No investments yet.')).toBeVisible()
        await expect(window.getByRole('button', { name: 'Add investment' })).toBeFocused()

        // In a narrow window the list scrolls on its own, and the page does not.
        await window.getByRole('button', { name: 'Add investment' }).click()
        await dialog.getByLabel('Name').fill('A long name for an investment, to fill its column')
        await dialog.getByLabel('Name').press('Enter')
        await expect(dialog).toBeHidden()
        // From a balance of zero it gained money but has no percent, which says why.
        for (const [days, amount] of [[1, '0'], [0, '5,00']] as const) {
            await window.getByRole('button', { name: 'Update balance of A long name' }).click()
            await dialog.getByLabel('Balance').fill(amount)
            await dialog.getByLabel('Day').fill(daysAgo(days))
            await dialog.getByLabel('Balance').press('Enter')
            await expect(dialog).toBeHidden()
        }
        await expect(window.getByRole('row', { name: /^A long name/ }).getByRole('cell').nth(5)).toHaveText('+R$ 5,00(no capital)')
        await expect(window.getByRole('group', { name: 'Total return' })).toContainText('+R$ 5,00No percent without capital above zero')
        await window.setViewportSize({ width: 700, height: 900 })
        expect(await window.evaluate('document.querySelector("main").scrollWidth <= document.querySelector("main").clientWidth')).toBe(true)
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('the finance module leaves contributions and withdrawals out of what an investment gains', async () => {
    await installFinance()
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        await chooseFirst(window, 'Brazilian Real (BRL)', 'R$ 1.234.567,89')
        // The settings say that another currency converts nothing.
        await window.getByRole('button', { name: 'Settings (BRL)' }).click()
        await expect(window.getByRole('dialog', { name: 'Settings' })).toHaveAccessibleDescription(
            'Changing the currency keeps every amount as it was typed, without converting it, in the budget and in the investments.',
        )
        await window.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Done' }).click()

        await window.getByRole('tab', { name: 'Investments' }).click()
        const dialog = window.getByRole('dialog')
        await window.getByRole('button', { name: 'Add investment' }).click()
        await dialog.getByLabel('Name').fill('CDB')
        await dialog.getByLabel('Name').press('Enter')
        await window.getByRole('button', { name: 'Update balance of CDB' }).click()
        await dialog.getByLabel('Balance').fill('10.000,00')
        await dialog.getByLabel('Day').fill(daysAgo(3))
        await dialog.getByLabel('Balance').press('Enter')
        await expect(dialog).toBeHidden()
        await window.getByRole('button', { name: 'CDB', exact: true }).click()
        const lastReturn = window.getByRole('group', { name: 'Last return' })
        const movements = window.getByRole('region', { name: 'Contributions and withdrawals' })
        await expect(movements).toContainText('No contributions or withdrawals yet.')

        // A contribution of R$ 500 between two balances leaves the R$ 5 that the investment gained.
        await window.getByRole('button', { name: 'Add movement' }).click()
        await expect(dialog.getByRole('combobox', { name: 'Kind' })).toHaveText('Contribution')
        await dialog.getByLabel('Amount').fill('500')
        await dialog.getByLabel('Day').fill(daysAgo(1))
        await expect(dialog).not.toContainText('already has a balance')
        await expect(dialog).toContainText(`No balance includes this contribution yet, so the returns leave it out until you update the balance of ${inBrazil(daysAgo(1))} or of a later day.`)
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog).toBeHidden()
        // Until then the page says so.
        const pending = window.getByText(/after the last balance/)
        await expect(pending).toHaveText(`A movement after the last balance, of ${inBrazil(daysAgo(3))}, is not in the returns yet. Update the balance to include it.`)
        await window.getByRole('button', { name: 'Update balance' }).click()
        await dialog.getByLabel('Balance').fill('10.505,00')
        await dialog.getByLabel('Balance').press('Enter')
        await expect(lastReturn).toContainText('+R$ 5,00')
        await expect(pending).toHaveCount(0)
        await expect(window.getByRole('group', { name: 'This month' })).toContainText('+R$ 5,00')

        // A withdrawal on a day that has a balance asks for that balance to include it, and until
        // it does, what the investment gained looks larger.
        await window.getByRole('button', { name: 'Add movement' }).click()
        await dialog.getByRole('combobox', { name: 'Kind' }).click()
        await window.getByRole('option', { name: 'Withdrawal' }).click()
        await dialog.getByLabel('Amount').fill('1.000,00')
        await expect(dialog).toContainText(`${inBrazil(daysAgo(0))} already has a balance of R$ 10.505,00, which should include this withdrawal. If it does not, update that balance as well.`)
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog).toBeHidden()
        await expect(lastReturn).toContainText('+R$ 1.005,00')
        await window.getByRole('button', { name: 'Update balance' }).click()
        await dialog.getByLabel('Balance').fill('9.505,00')
        await dialog.getByLabel('Balance').press('Enter')
        await expect(lastReturn).toContainText('+R$ 5,00')
        await expect(movements.getByRole('row')).toHaveText(['DayKindAmount', `${inBrazil(daysAgo(0))}WithdrawalR$ 1.000,00`, `${inBrazil(daysAgo(1))}ContributionR$ 500,00`])

        // Changed or deleted, a movement changes what the investment gained, a loss in red.
        await window.getByRole('button', { name: `Edit the contribution of ${inBrazil(daysAgo(1))}` }).click()
        await expect(dialog.getByLabel('Amount')).toHaveValue('500,00')
        await dialog.getByLabel('Amount').fill('600')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(lastReturn).toContainText('-R$ 95,00')
        await expect(lastReturn.getByText('-R$ 95,00')).toHaveClass(/fin:text-destructive/)
        await movements.getByRole('row').nth(2).getByTitle('Edit or delete').click()
        await expect(dialog).toHaveAccessibleName(`Edit the contribution of ${inBrazil(daysAgo(1))}`)
        await dialog.getByRole('button', { name: 'Delete' }).click()
        await expect(dialog).toContainText('Delete this contribution for good?')
        await dialog.getByRole('button', { name: 'Delete' }).click()
        await expect(dialog).toBeHidden()
        await expect(lastReturn).toContainText('+R$ 505,00')
        await expect(movements.getByRole('row')).toHaveText(['DayKindAmount', `${inBrazil(daysAgo(0))}WithdrawalR$ 1.000,00`])
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('the finance module draws the balance of an investment at the real distance between its days', async () => {
    await installFinance()
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        await chooseFirst(window, 'Brazilian Real (BRL)', 'R$ 1.234.567,89')
        await window.getByRole('tab', { name: 'Investments' }).click()
        const dialog = window.getByRole('dialog')
        await window.getByRole('button', { name: 'Add investment' }).click()
        await dialog.getByLabel('Name').fill('CDB')
        await dialog.getByLabel('Name').press('Enter')
        await expect(dialog).toBeHidden()
        await window.getByRole('button', { name: 'CDB', exact: true }).click()
        const addBalance = async (days: number, amount: string) => {
            await window.getByRole('button', { name: 'Update balance' }).click()
            await dialog.getByLabel('Balance').fill(amount)
            await dialog.getByLabel('Day').fill(daysAgo(days))
            await dialog.getByLabel('Balance').press('Enter')
            await expect(dialog).toBeHidden()
        }

        // One balance is no line yet, and no return for the month it is in.
        const thisMonth = window.getByRole('group', { name: 'This month' })
        await expect(thisMonth).toContainText('No balance this month yet')
        await addBalance(3, '10.000,00')
        await expect(window.getByRole('region', { name: 'Balance over time' })).toHaveCount(0)
        await expect(thisMonth).toContainText(daysAgo(3).slice(0, 7) === daysAgo(0).slice(0, 7) ? 'Needs two balances' : 'No balance this month yet')
        await addBalance(2, '10.002,00')
        await addBalance(0, '10.012,00')
        const chart = window.getByRole('region', { name: 'Balance over time' }).getByRole('img')
        await expect(chart).toHaveAccessibleName(`Balance from R$ 10.000,00 on ${inBrazil(daysAgo(3))} to R$ 10.012,00 on ${inBrazil(daysAgo(0))}. The arrow keys go through the balances.`)
        // The day without a balance has its place on the axis.
        const tick = (days: number) => new Intl.DateTimeFormat('pt-BR', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(Date.parse(daysAgo(days)))
        await expect(chart).toHaveText([3, 2, 1, 0].map(tick).join(''))

        // Pointing at 70% of the way shows today's balance, which is closer there than the one of two
        // days ago at a third of the way, though it would not be if the balances were evenly apart.
        const box = (await chart.boundingBox())!
        const pointAt = (fraction: number) => window.mouse.move(box.x + 8 + (box.width - 16) * fraction, box.y + 80)
        await pointAt(0.7)
        await expect(chart).toContainText(`R$ 10.012,00${inBrazil(daysAgo(0))}+R$ 10,00 in 2 days`)
        await pointAt(0.45)
        await expect(chart).toContainText(`R$ 10.002,00${inBrazil(daysAgo(2))}+R$ 2,00`)
        await window.mouse.move(0, 0)
        await expect(chart).not.toContainText('R$')

        // The arrow keys go through the balances, which a screen reader hears, starting with the
        // latest one when the chart gets the focus. Keys with a modifier stay the browser's.
        await chart.focus()
        await expect(chart).toContainText(`R$ 10.012,00${inBrazil(daysAgo(0))}`)
        await expect(window.getByText(`R$ 10.012,00 on ${inBrazil(daysAgo(0))}, +R$ 10,00 in 2 days`, { exact: true })).toBeAttached()
        await window.keyboard.press('Shift+Home')
        await expect(chart).toContainText(`R$ 10.012,00${inBrazil(daysAgo(0))}`)
        await window.keyboard.press('Home')
        await expect(chart).toContainText(`R$ 10.000,00${inBrazil(daysAgo(3))}Start`)
        await expect(window.getByText(`R$ 10.000,00 on ${inBrazil(daysAgo(3))}, Start`, { exact: true })).toBeAttached()
        await window.keyboard.press('ArrowLeft')
        await window.keyboard.press('ArrowRight')
        await expect(window.getByText(`R$ 10.002,00 on ${inBrazil(daysAgo(2))}, +R$ 2,00`, { exact: true })).toBeAttached()
        await window.keyboard.press('End')
        await window.keyboard.press('ArrowRight')
        await expect(window.getByText(`R$ 10.012,00 on ${inBrazil(daysAgo(0))}, +R$ 10,00 in 2 days`, { exact: true })).toBeAttached()
        await window.getByRole('button', { name: 'Update balance' }).focus()
        await expect(chart).not.toContainText('R$')

        // Narrowed and measured in the same task, before the chart can learn its new width, the chart
        // still keeps inside its card, so that it never widens the page.
        const keptInside = await chart.evaluate((element) => {
            const card = element.closest('section')!
            card.style.width = '320px'
            const inside = card.scrollWidth <= card.clientWidth
            card.style.width = ''
            return inside
        })
        expect(keptInside).toBe(true)

        // In a narrow window the chart fits, with every other day on the axis, back from the latest.
        await window.setViewportSize({ width: 700, height: 900 })
        await expect(chart).toHaveText([2, 0].map(tick).join(''))
        expect(await window.evaluate('document.querySelector("main").scrollWidth <= document.querySelector("main").clientWidth')).toBe(true)
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('the finance module sums up all the investments, and charts their balance together', async () => {
    await installFinance()
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        await chooseFirst(window, 'Brazilian Real (BRL)', 'R$ 1.234.567,89')
        await window.getByRole('tab', { name: 'Investments' }).click()
        await expect(window.getByRole('heading', { name: 'Summary' })).toHaveCount(0)
        const dialog = window.getByRole('dialog')
        const plan = [
            ['CDB', [[40, '1.000,00'], [0, '1.010,00']]],
            ['LCI', [[10, '2.000,00'], [3, '2.006,00']]],
            ['Tesouro', [[1, '3.000,00']]],
        ] as const
        for (const [name, balances] of plan) {
            await window.getByRole('button', { name: 'Add investment' }).click()
            await dialog.getByLabel('Name').fill(name)
            await dialog.getByLabel('Name').press('Enter')
            await expect(dialog).toBeHidden()
            for (const [days, amount] of balances) {
                await window.getByRole('button', { name: `Update balance of ${name}` }).click()
                await dialog.getByLabel('Balance').fill(amount)
                await dialog.getByLabel('Day').fill(daysAgo(days))
                await dialog.getByLabel('Balance').press('Enter')
                await expect(dialog).toBeHidden()
            }
        }

        // The balance counts every investment, and the return only those with two balances, which
        // were last updated on different days, so that its percent is estimated. The CDB had 1.000
        // for 40 days and the LCI 2.000 for 7, 1.350 on average, which the 16 they gained are 1,19% of.
        await expect(window.getByRole('group', { name: 'Total balance' })).toHaveText(`Total balanceR$ 6.016,003 investments, updated ${spanInBrazil(daysAgo(3), daysAgo(0))}`)
        await expect(window.getByRole('group', { name: 'Total return' })).toHaveText(`Total return+R$ 16,00+1,19%Estimated · updated on different days${spanInBrazil(daysAgo(40), daysAgo(0))}, 2 of 3 investments`)
        // This month has the CDB's last period, which started in the month before, and the LCI's
        // when it ended this month. The list says which days the CDB's measures.
        const lciThisMonth = daysAgo(3).slice(0, 7) === daysAgo(0).slice(0, 7)
        await expect(window.getByRole('group', { name: 'This month' })).toHaveText(
            lciThisMonth
                ? `This month+R$ 16,00+1,19%Estimated · updated on different days${spanInBrazil(daysAgo(40), daysAgo(0))}, 2 of 3 investments`
                : `This month+R$ 10,00+1,00%${spanInBrazil(daysAgo(40), daysAgo(0))}, 1 of 3 investments`,
        )
        await expect(window.getByRole('row', { name: /^CDB/ }).getByRole('cell').nth(4)).toHaveText(`+R$ 10,00(+1,00%)${spanInBrazil(daysAgo(40), daysAgo(0))}`)
        await expect(window.getByRole('row').first()).toHaveText('NameBalanceLast updateLast returnThis monthTotal returnUpdate')
        await expect(window.getByRole('row', { name: /^LCI/ }).getByRole('cell').nth(5)).toHaveText('+R$ 6,00(+0,30%)')
        await expect(window.getByRole('row', { name: /^Tesouro/ }).getByRole('cell').nth(5)).toHaveText('None')

        // The chart adds up the balances of each day with the last known ones of the others, which
        // it says apart.
        const chart = window.getByRole('region', { name: 'Balance over time' }).getByRole('img')
        await expect(chart).toHaveAccessibleName(`Total balance from R$ 1.000,00 on ${inBrazil(daysAgo(40))} to R$ 6.016,00 on ${inBrazil(daysAgo(0))}. The arrow keys go through the balances.`)
        await chart.focus()
        await expect(window.getByText(`R$ 6.016,00 on ${inBrazil(daysAgo(0))}, With the last known balances of LCI, from ${inBrazil(daysAgo(3))}; Tesouro, from ${inBrazil(daysAgo(1))}`, { exact: true })).toBeAttached()
        await window.keyboard.press('Home')
        await expect(window.getByText(`R$ 1.000,00 on ${inBrazil(daysAgo(40))}, Every balance from this day`, { exact: true })).toBeAttached()

        // A month leaves out the balance of 40 days ago, and the choice outlasts a reload.
        await window.getByRole('button', { name: '1M (last month)' }).click()
        await expect(window.getByRole('button', { name: '1M (last month)' })).toHaveAttribute('aria-pressed', 'true')
        await expect(chart).toHaveAccessibleName(`Total balance from R$ 3.000,00 on ${inBrazil(daysAgo(10))} to R$ 6.016,00 on ${inBrazil(daysAgo(0))}. The arrow keys go through the balances.`)
        await window.reload()
        await expect(window.getByRole('button', { name: '1M (last month)' })).toHaveAttribute('aria-pressed', 'true')

        // In a narrow window the list scrolls on its own, and nothing widens the page.
        await window.setViewportSize({ width: 700, height: 900 })
        await expect(window.getByRole('region', { name: 'Balance over time' }).getByRole('img')).toBeVisible()
        expect(await window.evaluate('document.documentElement.scrollWidth <= document.documentElement.clientWidth')).toBe(true)
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('the finance module sorts the expenses by the column whose header is clicked', async () => {
    await installFinance()
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        await chooseFirst(window, 'Brazilian Real (BRL)', 'R$ 1.234.567,89')
        const dialog = window.getByRole('dialog')
        async function add(name: string, amount: string, period: string) {
            await window.getByRole('button', { name: 'Add expense' }).click()
            await dialog.getByLabel('Name').fill(name)
            await dialog.getByLabel('Amount').fill(amount)
            await dialog.getByRole('combobox', { name: 'Period' }).click()
            await window.getByRole('option', { name: period, exact: true }).click()
            await dialog.getByRole('button', { name: 'Save' }).click()
            await expect(dialog).toBeHidden()
        }
        await add('Netflix', '44,90', 'Monthly')
        await add('Domain', '40,00', 'Yearly')
        await add('Bike checkup', '150,00', 'Every 6 months')

        const list = window.getByRole('region', { name: 'Recurring expenses' })
        const names = list.getByRole('button', { name: /^Edit / })
        const header = (name: string) => list.getByRole('columnheader', { name, exact: true })
        const sortBy = (name: string) => header(name).getByRole('button')

        // The list starts by name, which only the header of that column says.
        await expect(names).toHaveText(['Bike checkup', 'Domain', 'Netflix'])
        await expect(header('Name')).toHaveAttribute('aria-sort', 'ascending')
        await expect(header('Amount')).not.toHaveAttribute('aria-sort')

        // The labels on the right, whose arrow comes first, sit at the same height as the others.
        const tops = await list.getByRole('columnheader').getByRole('button').evaluateAll((buttons) => buttons.map((button) => button.getBoundingClientRect().top))
        expect(new Set(tops).size, JSON.stringify(tops)).toBe(1)

        // Amount starts from the most expensive, and a second click, here from the keyboard, turns
        // it around.
        await sortBy('Amount').click()
        await expect(names).toHaveText(['Bike checkup', 'Netflix', 'Domain'])
        await expect(header('Amount')).toHaveAttribute('aria-sort', 'descending')
        await expect(header('Name')).not.toHaveAttribute('aria-sort')
        await sortBy('Amount').press('Enter')
        await expect(names).toHaveText(['Domain', 'Netflix', 'Bike checkup'])
        await expect(header('Amount')).toHaveAttribute('aria-sort', 'ascending')
        await expect(sortBy('Amount')).toBeFocused()

        await sortBy('Period').click()
        await expect(names).toHaveText(['Domain', 'Bike checkup', 'Netflix'])
        await expect(header('Period')).toHaveAttribute('aria-sort', 'descending')

        // What each one comes to in a month puts the monthly Netflix first, and a year sorts alike.
        await expect(list.getByRole('row', { name: /Bike checkup/ })).toHaveText('Bike checkupR$ 150,00Every 6 monthsR$ 25,00R$ 300,00')
        await sortBy('Per month').click()
        await expect(names).toHaveText(['Netflix', 'Bike checkup', 'Domain'])
        await expect(header('Per month')).toHaveAttribute('aria-sort', 'descending')
        await sortBy('Per year').click()
        await expect(names).toHaveText(['Netflix', 'Bike checkup', 'Domain'])
        await sortBy('Per year').click()
        await expect(names).toHaveText(['Domain', 'Bike checkup', 'Netflix'])
        await expect(header('Per year')).toHaveAttribute('aria-sort', 'ascending')

        await sortBy('Name').click()
        await expect(names).toHaveText(['Bike checkup', 'Domain', 'Netflix'])
        await sortBy('Name').click()
        await expect(names).toHaveText(['Netflix', 'Domain', 'Bike checkup'])
        await expect(header('Name')).toHaveAttribute('aria-sort', 'descending')

        // In a narrow window the list scrolls on its own, and the page does not.
        await window.setViewportSize({ width: 700, height: 900 })
        expect(await list.evaluate((section) => [...section.querySelectorAll('div')].some((box) => box.scrollWidth > box.clientWidth))).toBe(true)
        expect(await window.evaluate('document.querySelector("main").scrollWidth <= document.querySelector("main").clientWidth')).toBe(true)

        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})
