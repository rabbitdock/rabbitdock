import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SqlValue } from '@rabbitdock/contract'
import { afterEach, describe, expect, it } from 'vitest'
import { openModuleDatabase, type ModuleDatabase } from '../../../../src/main/module-database'
import { MAX_AMOUNT, type Entry, type EntryFields, type Kind } from '../entries'
import { today, type Balance, type Investment, type Movement } from '../investments'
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
        cacheDir: join(folder, 'cache'),
        isAppFolder: () => false,
        spawn: () => Promise.reject(new Error('Finance starts no process')),
        moveNew: () => Promise.reject(new Error('Finance moves no file')),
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
        await expect(call('remove', '7')).rejects.toThrow('An entry id must be a whole number above zero')
        await expect(call('remove', 0)).rejects.toThrow('An entry id must be a whole number above zero')
        await expect(call('update', null)).rejects.toThrow('An entry id must be a whole number above zero')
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
// A day before today, which a balance can have.
function daysAgo(days: number): string {
    const date = new Date()
    date.setDate(date.getDate() - days)
    return today(date)
}

describe('the investments of the finance backend', () => {
    it('creates investments, lists them with their balances by date and still has them after a restart', async () => {
        const { folder, call } = await start()
        const cdb = (await call('createInvestment', { name: '  CDB ' })) as Investment
        expect(cdb).toEqual({ id: 1, name: 'CDB', balances: [], movements: [] })
        const other = (await call('createInvestment', { name: 'Tesouro' })) as Investment
        await call('setBalance', { investmentId: cdb.id, date: daysAgo(1), amount: 100_050_000 })
        await call('setBalance', { investmentId: cdb.id, date: daysAgo(3), amount: 100_000_000 })
        await call('setBalance', { investmentId: other.id, date: daysAgo(2), amount: 50_000_000 })
        const again = await start(folder)
        expect(await again.call('investments')).toEqual([
            {
                ...cdb,
                balances: [
                    { id: 2, date: daysAgo(3), amount: 100_000_000 },
                    { id: 1, date: daysAgo(1), amount: 100_050_000 },
                ],
            },
            { ...other, balances: [{ id: 3, date: daysAgo(2), amount: 50_000_000 }] },
        ])
    })

    it('renames an investment and deletes it with its balances, never giving its id to a new one', async () => {
        const { call } = await start()
        const { id } = (await call('createInvestment', { name: 'CDB' })) as Investment
        await call('setBalance', { investmentId: id, date: daysAgo(1), amount: 1 })
        expect(await call('renameInvestment', { id, name: ' CDB ' })).toEqual({ id, name: 'CDB' })
        await call('deleteInvestment', id)
        expect(await call('investments')).toEqual([])
        expect(opened[0]!.prepare('SELECT count(*) AS balances FROM balances').get()).toEqual({ balances: 0 })
        expect(((await call('createInvestment', { name: 'CDB' })) as Investment).id).toBe(id + 1)
    })

    it('refuses an investment without a name, and one that does not exist', async () => {
        const { call } = await start()
        for (const params of [null, {}, { name: '   ' }, { name: 5 }]) await expect(call('createInvestment', params)).rejects.toThrow('An investment needs a name')
        const { id } = (await call('createInvestment', { name: 'CDB' })) as Investment
        await expect(call('renameInvestment', { id, name: '' })).rejects.toThrow('An investment needs a name')
        await expect(call('renameInvestment', { id: id + 1, name: 'Other' })).rejects.toThrow(`There is no investment ${id + 1}`)
        await expect(call('deleteInvestment', id + 1)).rejects.toThrow(`There is no investment ${id + 1}`)
        for (const bad of [0, 1.5, '1', null]) {
            await expect(call('renameInvestment', { id: bad, name: 'Other' })).rejects.toThrow('An investment id must be a whole number above zero')
            await expect(call('deleteInvestment', bad)).rejects.toThrow('An investment id must be a whole number above zero')
            await expect(call('setBalance', { investmentId: bad, date: daysAgo(1), amount: 1 })).rejects.toThrow('An investment id must be a whole number above zero')
        }
        await expect(call('renameInvestment', null)).rejects.toThrow('An investment id must be')
        await expect(call('setBalance', null)).rejects.toThrow('An investment id must be')
        expect(await call('investments')).toEqual([{ id, name: 'CDB', balances: [], movements: [] }])
    })

    it('keeps one balance a day, which a new one for the same day replaces', async () => {
        const { call } = await start()
        const { id } = (await call('createInvestment', { name: 'CDB' })) as Investment
        const first = (await call('setBalance', { investmentId: id, date: today(), amount: 100_000_000 })) as Balance
        expect(first).toEqual({ id: 1, date: today(), amount: 100_000_000 })
        expect(await call('setBalance', { investmentId: id, date: today(), amount: 100_050_000 })).toEqual({ ...first, amount: 100_050_000 })
        expect(((await call('investments')) as Investment[])[0]!.balances).toEqual([{ ...first, amount: 100_050_000 }])
    })

    it('takes a balance of zero, of the largest amount, and of any day up to today', async () => {
        const { call } = await start()
        const { id } = (await call('createInvestment', { name: 'CDB' })) as Investment
        expect(await call('setBalance', { investmentId: id, date: '2000-02-29', amount: 0 })).toMatchObject({ amount: 0 })
        expect(await call('setBalance', { investmentId: id, date: today(), amount: MAX_AMOUNT })).toMatchObject({ amount: MAX_AMOUNT })
    })

    it.each([
        ['no date', { amount: 1 }, 'The date must be a day that exists'],
        ['a day that does not exist', { date: '2026-02-30', amount: 1 }, 'The date must be a day that exists'],
        ['a date written another way', { date: '30/11/2026', amount: 1 }, 'The date must be a day that exists'],
        ['a day after today', { date: daysAgo(-1), amount: 1 }, 'up to today'],
        ['no amount', { date: daysAgo(1) }, 'The balance must be a whole number'],
        ['a negative amount', { date: daysAgo(1), amount: -1 }, 'The balance must be a whole number'],
        ['an amount above the limit', { date: daysAgo(1), amount: MAX_AMOUNT + 1 }, 'from zero up to'],
        ['an amount with a fraction', { date: daysAgo(1), amount: 1.5 }, 'The balance must be a whole number'],
        ['an amount as text', { date: daysAgo(1), amount: '1' }, 'The balance must be a whole number'],
    ])('refuses to set or update a balance with %s', async (_name, fields, message) => {
        const { call } = await start()
        const { id } = (await call('createInvestment', { name: 'CDB' })) as Investment
        await expect(call('setBalance', { ...fields, investmentId: id })).rejects.toThrow(message)
        const balance = (await call('setBalance', { investmentId: id, date: daysAgo(1), amount: 1 })) as Balance
        await expect(call('updateBalance', { ...fields, id: balance.id })).rejects.toThrow(message)
        expect(((await call('investments')) as Investment[])[0]!.balances).toEqual([balance])
    })

    it('refuses a balance for an investment that does not exist', async () => {
        const { call } = await start()
        await expect(call('setBalance', { investmentId: 7, date: daysAgo(1), amount: 1 })).rejects.toThrow('There is no investment 7')
    })

    it('moves a balance to another day and changes its amount, unless that day has a balance already', async () => {
        const { call } = await start()
        const { id } = (await call('createInvestment', { name: 'CDB' })) as Investment
        const other = (await call('createInvestment', { name: 'Other' })) as Investment
        const older = (await call('setBalance', { investmentId: id, date: daysAgo(3), amount: 1 })) as Balance
        const newer = (await call('setBalance', { investmentId: id, date: daysAgo(1), amount: 2 })) as Balance
        // The same day in another investment is no obstacle, nor is the balance's own day.
        await call('setBalance', { investmentId: other.id, date: daysAgo(2), amount: 9 })
        expect(await call('updateBalance', { id: older.id, date: daysAgo(2), amount: 3 })).toEqual({ id: older.id, date: daysAgo(2), amount: 3 })
        expect(await call('updateBalance', { id: older.id, date: daysAgo(2), amount: 4 })).toEqual({ id: older.id, date: daysAgo(2), amount: 4 })
        await expect(call('updateBalance', { id: older.id, date: newer.date, amount: 5 })).rejects.toThrow(`There is already a balance on ${newer.date}`)
        await expect(call('updateBalance', { id: 99, date: daysAgo(5), amount: 5 })).rejects.toThrow('There is no balance 99')
        for (const bad of [0, 1.5, '1']) await expect(call('updateBalance', { id: bad, date: daysAgo(5), amount: 5 })).rejects.toThrow('A balance id must be a whole number above zero')
        await expect(call('updateBalance', null)).rejects.toThrow('A balance id must be')
        expect(((await call('investments')) as Investment[])[0]!.balances).toEqual([
            { id: older.id, date: daysAgo(2), amount: 4 },
            newer,
        ])
    })

    it('deletes a balance', async () => {
        const { call } = await start()
        const { id } = (await call('createInvestment', { name: 'CDB' })) as Investment
        const balance = (await call('setBalance', { investmentId: id, date: daysAgo(1), amount: 1 })) as Balance
        await call('deleteBalance', balance.id)
        expect(((await call('investments')) as Investment[])[0]!.balances).toEqual([])
        await expect(call('deleteBalance', balance.id)).rejects.toThrow(`There is no balance ${balance.id}`)
        await expect(call('deleteBalance', 'one')).rejects.toThrow('A balance id must be a whole number above zero')
    })

    it('has tables that refuse the same rows, in case something else writes to them', async () => {
        await start()
        const db = opened[0]!
        expect(() => db.prepare("INSERT INTO investments (name) VALUES (' ')").run()).toThrow('CHECK constraint failed')
        db.prepare("INSERT INTO investments (name) VALUES ('CDB')").run()
        const balance = db.prepare('INSERT INTO balances (investment_id, date, amount) VALUES (?, ?, ?)')
        for (const row of [[1, '2026-02-30', 1], [1, '2026-13-01', 1], [1, '2026-1-01', 1], [1, '2026-11-29 10:00', 1], [1, '2026-11-29', -1], [1, '2026-11-29', MAX_AMOUNT + 1]] as SqlValue[][]) {
            expect(() => balance.run(...row), JSON.stringify(row)).toThrow('CHECK constraint failed')
        }
        expect(() => balance.run(2, '2026-11-29', 1)).toThrow('FOREIGN KEY constraint failed')
        expect(balance.run(1, '2026-11-29', 0).changes).toBe(1)
        expect(() => balance.run(1, '2026-11-29', 5)).toThrow('UNIQUE constraint failed')
        const movement = db.prepare('INSERT INTO movements (investment_id, date, kind, amount) VALUES (?, ?, ?, ?)')
        for (const row of [[1, '2026-02-30', 'contribution', 1], [1, '2026-11-29', 'deposit', 1], [1, '2026-11-29', 'withdrawal', 0], [1, '2026-11-29', 'withdrawal', MAX_AMOUNT + 1]] as SqlValue[][]) {
            expect(() => movement.run(...row), JSON.stringify(row)).toThrow('CHECK constraint failed')
        }
        expect(() => movement.run(2, '2026-11-29', 'contribution', 1)).toThrow('FOREIGN KEY constraint failed')
        expect(movement.run(1, '2026-11-29', 'contribution', 1).changes).toBe(1)
        expect(movement.run(1, '2026-11-29', 'withdrawal', MAX_AMOUNT).changes).toBe(1)
    })

    it('adds contributions and withdrawals, changes and deletes them, and keeps them by date', async () => {
        const { folder, call } = await start()
        const { id } = (await call('createInvestment', { name: 'CDB' })) as Investment
        const contribution = (await call('addMovement', { investmentId: id, date: daysAgo(1), kind: 'contribution', amount: 5_000_000 })) as Movement
        expect(contribution).toEqual({ id: 1, date: daysAgo(1), kind: 'contribution', amount: 5_000_000 })
        const withdrawal = (await call('addMovement', { investmentId: id, date: daysAgo(3), kind: 'withdrawal', amount: 1 })) as Movement
        // Two on the same day are two movements.
        const same = (await call('addMovement', { investmentId: id, date: daysAgo(1), kind: 'contribution', amount: MAX_AMOUNT })) as Movement
        expect(await call('updateMovement', { id: withdrawal.id, date: today(), kind: 'contribution', amount: 2 })).toEqual({ id: withdrawal.id, date: today(), kind: 'contribution', amount: 2 })
        await call('deleteMovement', same.id)
        const again = await start(folder)
        expect(((await again.call('investments')) as Investment[])[0]!.movements).toEqual([contribution, { id: withdrawal.id, date: today(), kind: 'contribution', amount: 2 }])
    })

    it.each([
        ['no kind', { date: daysAgo(1), amount: 1 }, 'The kind must be contribution or withdrawal'],
        ['another kind', { date: daysAgo(1), kind: 'deposit', amount: 1 }, 'The kind must be contribution or withdrawal'],
        ['no date', { kind: 'contribution', amount: 1 }, 'The date must be a day that exists'],
        ['a day after today', { date: daysAgo(-1), kind: 'contribution', amount: 1 }, 'up to today'],
        ['an amount of zero', { date: daysAgo(1), kind: 'withdrawal', amount: 0 }, 'The amount must be a whole number of ten-thousandths of the currency, above zero and up to'],
        ['an amount above the limit', { date: daysAgo(1), kind: 'withdrawal', amount: MAX_AMOUNT + 1 }, 'The amount must be a whole number'],
        ['an amount with a fraction', { date: daysAgo(1), kind: 'withdrawal', amount: 1.5 }, 'The amount must be a whole number'],
        ['an amount as text', { date: daysAgo(1), kind: 'withdrawal', amount: '1' }, 'The amount must be a whole number'],
    ])('refuses to add or change a movement with %s', async (_name, fields, message) => {
        const { call } = await start()
        const { id } = (await call('createInvestment', { name: 'CDB' })) as Investment
        await expect(call('addMovement', { ...fields, investmentId: id })).rejects.toThrow(message)
        const movement = (await call('addMovement', { investmentId: id, date: daysAgo(1), kind: 'contribution', amount: 1 })) as Movement
        await expect(call('updateMovement', { ...fields, id: movement.id })).rejects.toThrow(message)
        expect(((await call('investments')) as Investment[])[0]!.movements).toEqual([movement])
    })

    it('refuses a movement of an investment, or a movement, that does not exist', async () => {
        const { call } = await start()
        const fields = { date: daysAgo(1), kind: 'contribution', amount: 1 }
        await expect(call('addMovement', { ...fields, investmentId: 7 })).rejects.toThrow('There is no investment 7')
        await expect(call('updateMovement', { ...fields, id: 7 })).rejects.toThrow('There is no movement 7')
        await expect(call('deleteMovement', 7)).rejects.toThrow('There is no movement 7')
        for (const bad of [0, 1.5, '1']) {
            await expect(call('addMovement', { ...fields, investmentId: bad })).rejects.toThrow('An investment id must be a whole number above zero')
            await expect(call('updateMovement', { ...fields, id: bad })).rejects.toThrow('A movement id must be a whole number above zero')
            await expect(call('deleteMovement', bad)).rejects.toThrow('A movement id must be a whole number above zero')
        }
        await expect(call('addMovement', null)).rejects.toThrow('An investment id must be')
        await expect(call('updateMovement', null)).rejects.toThrow('A movement id must be')
    })

    it('lists the movements of each investment by date, and deletes them with it', async () => {
        const { call } = await start()
        const { id } = (await call('createInvestment', { name: 'CDB' })) as Investment
        const other = (await call('createInvestment', { name: 'Other' })) as Investment
        const insert = opened[0]!.prepare('INSERT INTO movements (investment_id, date, kind, amount) VALUES (?, ?, ?, ?)')
        insert.run(id, '2026-11-28', 'withdrawal', 10)
        insert.run(id, '2026-11-27', 'contribution', 20)
        insert.run(other.id, '2026-11-26', 'contribution', 30)
        const [cdb, second] = (await call('investments')) as Investment[]
        expect(cdb!.movements).toEqual([
            { id: 2, date: '2026-11-27', kind: 'contribution', amount: 20 },
            { id: 1, date: '2026-11-28', kind: 'withdrawal', amount: 10 },
        ])
        expect(second!.movements).toEqual([{ id: 3, date: '2026-11-26', kind: 'contribution', amount: 30 }])
        await call('deleteInvestment', id)
        expect(opened[0]!.prepare('SELECT count(*) AS movements FROM movements').get()).toEqual({ movements: 1 })
    })
})