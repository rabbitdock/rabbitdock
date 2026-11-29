import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SqlValue } from '@rabbitdock/contract'
import { afterEach, describe, expect, it } from 'vitest'
import { openModuleDatabase, type ModuleDatabase } from '../../../../src/main/module-database'
import { MAX_AMOUNT, type Entry, type EntryFields, type Kind } from '../entries'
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

const netflix: EntryFields & { kind: Kind } = { kind: 'expense', name: 'Netflix', amount: 449_000, months: 1 }
const salary: EntryFields & { kind: Kind } = { kind: 'income', name: 'Salary', amount: 50_000_000, months: 1 }

describe('the finance backend', () => {
    it('creates income and expenses, lists them and still has them after a restart', async () => {
        const { folder, call } = await start()
        const created = (await call('create', { ...netflix, name: '  Netflix ' })) as Entry
        expect(created).toEqual({ id: 1, ...netflix, excluded: false })
        await call('create', salary)
        const again = await start(folder)
        expect(await again.call('list')).toEqual([
            { id: 1, ...netflix, excluded: false },
            { id: 2, ...salary, excluded: false },
        ])
    })

    it('updates an entry, which keeps its kind', async () => {
        const { call } = await start()
        const { id } = (await call('create', netflix)) as Entry
        const changed = { name: 'Netflix Premium', amount: 599_000, months: 3 }
        expect(await call('update', { id, ...changed, kind: 'income' })).toEqual({ id, kind: 'expense', ...changed, excluded: false })
        expect(await call('list')).toEqual([{ id, kind: 'expense', ...changed, excluded: false }])
    })

    it('leaves an entry out of the totals and counts it again, which an update keeps', async () => {
        const { folder, call } = await start()
        const { id } = (await call('create', netflix)) as Entry
        expect(await call('setExcluded', { id, excluded: true })).toEqual({ id, ...netflix, excluded: true })
        expect(await call('update', { id, ...netflix, amount: 599_000 })).toEqual({ id, ...netflix, amount: 599_000, excluded: true })
        const again = await start(folder)
        expect(await again.call('list')).toEqual([{ id, ...netflix, amount: 599_000, excluded: true }])
        expect(await again.call('setExcluded', { id, excluded: false })).toEqual({ id, ...netflix, amount: 599_000, excluded: false })
    })

    it('refuses to leave out an entry that does not exist, or without true or false', async () => {
        const { call } = await start()
        const { id } = (await call('create', netflix)) as Entry
        await expect(call('setExcluded', { id: 7, excluded: true })).rejects.toThrow('There is no entry 7')
        await expect(call('setExcluded', null)).rejects.toThrow('whole number above zero')
        for (const excluded of [undefined, 1, 'true', null]) {
            await expect(call('setExcluded', { id, excluded })).rejects.toThrow('Excluded must be true or false')
        }
        expect(await call('list')).toEqual([{ id, ...netflix, excluded: false }])
    })

    it('removes an entry', async () => {
        const { call } = await start()
        const { id } = (await call('create', netflix)) as Entry
        await call('remove', id)
        expect(await call('list')).toEqual([])
    })

    it('refuses an id that does not exist or is not one', async () => {
        const { call } = await start()
        await expect(call('update', { id: 7, ...netflix })).rejects.toThrow('There is no entry 7')
        await expect(call('remove', 7)).rejects.toThrow('There is no entry 7')
        await expect(call('remove', '7')).rejects.toThrow('whole number above zero')
        await expect(call('remove', 0)).rejects.toThrow('whole number above zero')
        await expect(call('update', null)).rejects.toThrow('whole number above zero')
    })

    it('refuses an entry that is not an object', async () => {
        const { call } = await start()
        await expect(call('create', 'Netflix')).rejects.toThrow('must be an object')
        await expect(call('create', null)).rejects.toThrow('must be an object')
    })

    it('refuses to create an entry that is neither income nor an expense', async () => {
        const { call } = await start()
        for (const kind of [undefined, 'salary', '', 1]) {
            await expect(call('create', { ...salary, kind })).rejects.toThrow('The kind must be income or expense')
        }
        expect(await call('list')).toEqual([])
    })

    it('takes the largest amount and the longest period it allows', async () => {
        const { call } = await start()
        expect(await call('create', { ...netflix, amount: MAX_AMOUNT, months: 120 })).toMatchObject({ amount: MAX_AMOUNT, months: 120 })
    })

    // Each case checks the message, because the database refuses some of them too, with a message
    // meant for no one.
    it.each([
        ['no name', { ...netflix, name: undefined }, 'needs a name'],
        ['a blank name', { ...netflix, name: '   ' }, 'needs a name'],
        ['an amount of zero', { ...netflix, amount: 0 }, 'The amount must be'],
        ['an amount above the limit', { ...netflix, amount: MAX_AMOUNT + 1 }, 'The amount must be'],
        ['an amount with a fraction of a cent', { ...netflix, amount: 44.9 }, 'The amount must be'],
        ['an amount as text', { ...netflix, amount: '4490' }, 'The amount must be'],
        ['a period of no months', { ...netflix, months: 0 }, 'The period must be'],
        ['a period above ten years', { ...netflix, months: 121 }, 'The period must be'],
        ['a period with a fraction of a month', { ...netflix, months: 1.5 }, 'The period must be'],
        ['a period as text', { ...netflix, months: '3' }, 'The period must be'],
    ])('refuses to create or update an entry with %s', async (_name, fields, message) => {
        const { call } = await start()
        await expect(call('create', fields)).rejects.toThrow(message)
        const { id } = (await call('create', netflix)) as Entry
        await expect(call('update', { ...fields, id })).rejects.toThrow(message)
        expect(await call('list')).toEqual([{ id, ...netflix, excluded: false }])
    })

    it('has a database that refuses the same rows, in case something else writes to it', async () => {
        await start()
        const insert = opened[0]!.prepare('INSERT INTO entries (kind, name, amount, months) VALUES (?, ?, ?, ?)')
        const valid: SqlValue[] = ['expense', 'Netflix', 449_000, 1]
        const broken: [number, SqlValue][] = [
            [0, 'salary'],
            [0, ''],
            [1, ' '],
            [2, 0],
            [2, MAX_AMOUNT + 1],
            [3, 0],
            [3, 121],
        ]
        for (const [column, value] of broken) {
            const row = valid.with(column, value)
            expect(() => insert.run(...row), JSON.stringify(row)).toThrow('CHECK constraint failed')
        }
        expect(insert.run(...valid).changes).toBe(1)
        expect(insert.run(...valid.with(0, 'income')).changes).toBe(1)
        const withExcluded = opened[0]!.prepare("INSERT INTO entries (kind, name, amount, months, excluded) VALUES ('expense', 'Netflix', 449000, 1, ?)")
        expect(() => withExcluded.run(2)).toThrow('CHECK constraint failed')
        expect(withExcluded.run(1).changes).toBe(1)
    })

    it('never gives the id of a deleted entry to a new one', async () => {
        const { call } = await start()
        await call('create', netflix)
        const { id } = (await call('create', netflix)) as Entry
        await call('remove', id)
        expect(((await call('create', netflix)) as Entry).id).toBe(id + 1)
    })

    it('has no settings until the currency is chosen, and keeps them after a restart', async () => {
        const { folder, call } = await start()
        expect(await call('settings')).toEqual({ currency: null, locale: null })
        expect(await call('saveSettings', { currency: 'BRL', locale: null })).toEqual({ currency: 'BRL', locale: null })
        expect(await call('settings')).toEqual({ currency: 'BRL', locale: null })
        expect(await call('saveSettings', { currency: 'JPY', locale: 'pt-BR' })).toEqual({ currency: 'JPY', locale: 'pt-BR' })
        const again = await start(folder)
        expect(await again.call('settings')).toEqual({ currency: 'JPY', locale: 'pt-BR' })
    })

    it('refuses settings without a currency in use or with a format it does not offer', async () => {
        const { call } = await start()
        for (const params of [null, 'BRL', {}, { currency: 'brl', locale: null }, { currency: 'ZZZ', locale: null }, { currency: 1, locale: null }]) {
            await expect(call('saveSettings', params)).rejects.toThrow('The currency must be the code of one in use')
        }
        for (const locale of [undefined, '', 'xx-YY', 'system']) {
            await expect(call('saveSettings', { currency: 'BRL', locale })).rejects.toThrow("The locale must be null for the system's or one of en-US, pt-BR")
        }
        expect(await call('settings')).toEqual({ currency: null, locale: null })
    })

    it('has a settings row that refuses the same values, in case something else writes to it', async () => {
        await start()
        const insert = opened[0]!.prepare('INSERT INTO settings (id, currency, locale) VALUES (?, ?, ?)')
        for (const row of [[2, 'BRL', null], [1, 'brl', null], [1, 'BRLX', null], [1, 'BR', null], [1, 'BRL', '']] as SqlValue[][]) {
            expect(() => insert.run(...row), JSON.stringify(row)).toThrow('CHECK constraint failed')
        }
        expect(insert.run(1, 'BRL', 'pt-BR').changes).toBe(1)
    })
})