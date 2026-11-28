import { expect, test } from '@playwright/test'
import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { launchApp, userDataDir } from './app'

// The finance module from modules/, which `npm run test:smoke` builds, in a throwaway profile.
async function installFinance() {
    await cp(join('out', 'modules', 'finance'), join(userDataDir(), 'modules', 'finance'), { recursive: true })
}

// Dates the way the module stores them and shows them, counted from the day the test runs, because
// the list compares every date with today.
function day(offset: number): string {
    const date = new Date()
    date.setDate(date.getDate() + offset)
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function shown(date: string): string {
    const [year, month, dayOfMonth] = date.split('-').map(Number)
    return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' }).format(new Date(year!, month! - 1, dayOfMonth!))
}

test('the finance module adds, edits, cancels and deletes subscriptions', async () => {
    await installFinance()
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        await expect(window.getByText('No subscriptions yet.')).toBeVisible()
        const add = window.getByRole('button', { name: 'Add subscription' })
        const dialog = window.getByRole('dialog')
        const netflix = window.getByRole('row', { name: /Netflix/ })
        const next = day(10)

        // Mistakes show next to their fields, which a screen reader hears with them, and the first
        // one gets the focus.
        await add.click()
        const name = dialog.getByLabel('Name')
        await dialog.getByLabel('Amount').fill('abc')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(name).toBeFocused()
        await expect(name).toHaveAttribute('aria-invalid', 'true')
        await expect(name).toHaveAccessibleDescription('Give it a name.')
        await expect(dialog.getByLabel('Amount')).toHaveAccessibleDescription('Write an amount in reais, like 44,90.')

        // A click outside keeps the dialog and what was typed, and Enter saves.
        await window.mouse.click(5, 5)
        await expect(dialog).toBeVisible()
        await name.fill('Netflix')
        await dialog.getByLabel('Amount').fill('44,90')
        await dialog.getByLabel('Next charge').fill(next)
        await dialog.getByLabel('Payment method').fill('Nubank')
        await dialog.getByLabel('Payment method').press('Enter')
        await expect(dialog).toBeHidden()
        await expect(add).toBeFocused()
        await expect(netflix).toHaveText(['Netflix', 'R$ 44,90', 'Monthly', shown(next), 'Nubank'].join(''))

        // Editing starts from what was saved. A cancellation runs until the charge it no longer
        // makes, and it cannot be half typed or later than today.
        const edit = window.getByRole('button', { name: 'Edit Netflix' })
        await edit.click()
        await expect(dialog.getByLabel('Amount')).toHaveValue('44,90')
        await expect(dialog.getByLabel('Next charge')).toHaveValue(next)
        const canceled = dialog.getByLabel('Canceled on')
        await canceled.click()
        await canceled.press('1')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(canceled).toHaveAccessibleDescription('Pick a whole date, or clear it.')
        await canceled.fill(day(1))
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(canceled).toHaveAccessibleDescription('Pick the day you canceled it, today or earlier.')
        await canceled.fill(day(0))
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog).toBeHidden()
        await expect(edit).toBeFocused()
        await expect(netflix).toContainText(`Ends on ${shown(next)}`)

        // Clearing the cancellation makes it active again.
        await edit.click()
        await expect(canceled).toHaveAccessibleDescription(`It runs until ${shown(next)}, without that charge.`)
        await canceled.fill('')
        await dialog.getByRole('button', { name: 'Save' }).click()
        await expect(dialog).toBeHidden()
        await expect(netflix).toContainText(shown(next))
        await expect(netflix).not.toContainText('Ends on')

        // Escape closes without saving.
        await edit.click()
        await name.fill('Changed')
        await window.keyboard.press('Escape')
        await expect(dialog).toBeHidden()
        await expect(edit).toBeFocused()
        await expect(netflix).toBeVisible()

        // Deleting asks first, with the focus on the safe answer, and the focus ends on the add
        // button once the row is gone.
        await edit.click()
        await dialog.getByRole('button', { name: 'Delete' }).click()
        await expect(dialog.getByRole('button', { name: 'Keep it' })).toBeFocused()
        await dialog.getByRole('button', { name: 'Keep it' }).click()
        await expect(dialog.getByRole('button', { name: 'Delete' })).toBeFocused()
        await dialog.getByRole('button', { name: 'Delete' }).click()
        await dialog.getByRole('button', { name: 'Delete' }).click()
        await expect(dialog).toBeHidden()
        await expect(window.getByText('No subscriptions yet.')).toBeVisible()
        await expect(add).toBeFocused()

        const errors = (await window.consoleMessages()).filter((message) => message.type() === 'error')
        expect(errors.map((message) => message.text())).toEqual([])
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})
