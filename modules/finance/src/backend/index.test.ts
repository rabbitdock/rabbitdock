import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SqlValue } from '@rabbitdock/contract'
import { afterEach, describe, expect, it } from 'vitest'
import { openModuleDatabase, type ModuleDatabase } from '../../../../src/main/module-database'
import type { Expense, ExpenseFields } from '../expenses'
import backend from './index'

const folders = new Set<string>()
const opened: ModuleDatabase[] = []

// Windows does not delete a file that is still open, so every database gets closed first.
afterEach(() => {
    for (const db of opened.splice(0)) db.close()
    for (const folder of folders) rmSync(folder, { recursive: true, force: true })
    folders.clear()
})

// Starts the backend the way the app's module host does, with its database in the given folder.
async function start(folder = mkdtempSync(join(tmpdir(), 'rabbitdock-finance-'))) {
    folders.add(folder)
    const methods = await backend({
        dataDir: folder,
        emit: () => {},
        database: (migrations) => {
            const db = openModuleDatabase(join(folder, 'data.sqlite'), migrations)
            opened.push(db)
            return db
        },
    })
    // Async like the host, which answers a method that throws with a rejected call.
    const call = async (method: string, params?: unknown) => methods[method]!.call(methods, params)
    return { folder, call }
}

const netflix: ExpenseFields = { name: 'Netflix', amount: 4490, months: 1 }

describe('the finance backend', () => {
    it('creates expenses, lists them and still has them after a restart', async () => {
        const { folder, call } = await start()
        const created = (await call('create', { ...netflix, name: '  Netflix ' })) as Expense
        expect(created).toEqual({ id: 1, ...netflix })
        await call('create', { name: 'Domain', amount: 6000, months: 12 })
        const again = await start(folder)
        expect(await again.call('list')).toEqual([
            { id: 1, ...netflix },
            { id: 2, name: 'Domain', amount: 6000, months: 12 },
        ])
    })

    it('updates an expense', async () => {
        const { call } = await start()
        const { id } = (await call('create', netflix)) as Expense
        const changed = { name: 'Netflix Premium', amount: 5990, months: 3 }
        expect(await call('update', { id, ...changed })).toEqual({ id, ...changed })
        expect(await call('list')).toEqual([{ id, ...changed }])
    })

    it('removes an expense', async () => {
        const { call } = await start()
        const { id } = (await call('create', netflix)) as Expense
        await call('remove', id)
        expect(await call('list')).toEqual([])
    })

    it('refuses an id that does not exist or is not one', async () => {
        const { call } = await start()
        await expect(call('update', { id: 7, ...netflix })).rejects.toThrow('There is no expense 7')
        await expect(call('remove', 7)).rejects.toThrow('There is no expense 7')
        await expect(call('remove', '7')).rejects.toThrow('whole number above zero')
        await expect(call('remove', 0)).rejects.toThrow('whole number above zero')
        await expect(call('update', null)).rejects.toThrow('whole number above zero')
    })

    it('refuses an expense that is not an object', async () => {
        const { call } = await start()
        await expect(call('create', 'Netflix')).rejects.toThrow('must be an object')
        await expect(call('create', null)).rejects.toThrow('must be an object')
    })

    it('takes the largest amount and the longest period it allows', async () => {
        const { call } = await start()
        expect(await call('create', { ...netflix, amount: 1_000_000_000, months: 120 })).toMatchObject({ amount: 1_000_000_000, months: 120 })
    })

    // Each case checks the message, because the database refuses some of them too, with a message
    // meant for no one.
    it.each([
        ['no name', { ...netflix, name: undefined }, 'needs a name'],
        ['a blank name', { ...netflix, name: '   ' }, 'needs a name'],
        ['an amount of zero', { ...netflix, amount: 0 }, 'The amount must be'],
        ['an amount above the limit', { ...netflix, amount: 1_000_000_001 }, 'The amount must be'],
        ['an amount with a fraction of a cent', { ...netflix, amount: 44.9 }, 'The amount must be'],
        ['an amount as text', { ...netflix, amount: '4490' }, 'The amount must be'],
        ['a period of no months', { ...netflix, months: 0 }, 'The period must be'],
        ['a period above ten years', { ...netflix, months: 121 }, 'The period must be'],
        ['a period with a fraction of a month', { ...netflix, months: 1.5 }, 'The period must be'],
        ['a period as text', { ...netflix, months: '3' }, 'The period must be'],
    ])('refuses to create or update an expense with %s', async (_name, fields, message) => {
        const { call } = await start()
        await expect(call('create', fields)).rejects.toThrow(message)
        const { id } = (await call('create', netflix)) as Expense
        await expect(call('update', { ...fields, id })).rejects.toThrow(message)
        expect(await call('list')).toEqual([{ id, ...netflix }])
    })

    it('has a database that refuses the same rows, in case something else writes to it', async () => {
        await start()
        const insert = opened[0]!.prepare('INSERT INTO expenses (name, amount, months) VALUES (?, ?, ?)')
        const valid: SqlValue[] = ['Netflix', 4490, 1]
        const broken: [number, SqlValue][] = [
            [0, ' '],
            [1, 0],
            [1, 1_000_000_001],
            [2, 0],
            [2, 121],
        ]
        for (const [column, value] of broken) {
            const row = valid.with(column, value)
            expect(() => insert.run(...row), JSON.stringify(row)).toThrow('CHECK constraint failed')
        }
        expect(insert.run(...valid).changes).toBe(1)
    })

    it('never gives the id of a deleted expense to a new one', async () => {
        const { call } = await start()
        await call('create', netflix)
        const { id } = (await call('create', netflix)) as Expense
        await call('remove', id)
        expect(((await call('create', netflix)) as Expense).id).toBe(id + 1)
    })
})