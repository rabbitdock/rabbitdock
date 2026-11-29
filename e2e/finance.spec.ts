import { expect, test, type Page } from '@playwright/test'
import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { launchApp, userDataDir } from './app'

// The finance module from modules/, which `npm run test:smoke` builds, in a throwaway profile.
async function installFinance() {
    await cp(join('out', 'modules', 'finance'), join(userDataDir(), 'modules', 'finance'), { recursive: true })
}

// Chooses the currency and the format in the settings, by the labels of their choices.
async function choose(window: Page, currency: string, format: string) {
    await window.getByRole('button', { name: /^Settings \(/ }).click()
    const settings = window.getByRole('dialog', { name: 'Settings' })
    await settings.getByRole('combobox', { name: 'Currency' }).click()
    await window.getByRole('option', { name: currency, exact: true }).click()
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
