import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { SqlValue } from '@rabbitdock/contract'
import { afterEach, describe, expect, it } from 'vitest'
import { openModuleDatabase, type ModuleDatabase } from '../../../../src/main/module-database'
import type { Subscription, SubscriptionFields } from '../subscriptions'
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

const netflix: SubscriptionFields = {
    name: 'Netflix',
    amount: 4490,
    period: 'monthly',
    chargeDate: '2026-12-05',
    paymentMethod: 'Nubank',
    canceledOn: null,
}

describe('the finance backend', () => {
    it('creates subscriptions, lists them and still has them after a restart', async () => {
        const { folder, call } = await start()
        const created = (await call('create', { ...netflix, name: '  Netflix ', paymentMethod: ' Nubank  ' })) as Subscription
        expect(created).toEqual({ id: 1, ...netflix })
        await call('create', { ...netflix, name: 'Domain', amount: 6000, period: 'yearly', paymentMethod: '' })
        const again = await start(folder)
        expect(((await again.call('list')) as Subscription[]).map(({ name, period }) => [name, period])).toEqual([
            ['Netflix', 'monthly'],
            ['Domain', 'yearly'],
        ])
    })

    it('updates a subscription, which also cancels it and makes it active again', async () => {
        const { call } = await start()
        const { id } = (await call('create', netflix)) as Subscription
        const canceled = { ...netflix, amount: 5990, canceledOn: '2026-11-28' }
        expect(await call('update', { id, ...canceled })).toEqual({ id, ...canceled })
        expect(await call('update', { id, ...netflix })).toEqual({ id, ...netflix })
        expect(await call('list')).toEqual([{ id, ...netflix }])
    })

    it('removes a subscription', async () => {
        const { call } = await start()
        const { id } = (await call('create', netflix)) as Subscription
        await call('remove', id)
        expect(await call('list')).toEqual([])
    })

    it('refuses an id that does not exist or is not one', async () => {
        const { call } = await start()
        await expect(call('update', { id: 7, ...netflix })).rejects.toThrow('There is no subscription 7')
        await expect(call('remove', 7)).rejects.toThrow('There is no subscription 7')
        await expect(call('remove', '7')).rejects.toThrow('whole number above zero')
        await expect(call('remove', 0)).rejects.toThrow('whole number above zero')
        await expect(call('update', null)).rejects.toThrow('whole number above zero')
    })

    it('refuses a subscription that is not an object', async () => {
        const { call } = await start()
        await expect(call('create', 'Netflix')).rejects.toThrow('must be an object')
        await expect(call('create', null)).rejects.toThrow('must be an object')
    })

    it('takes the largest amount it allows', async () => {
        const { call } = await start()
        expect(await call('create', { ...netflix, amount: 1_000_000_000 })).toMatchObject({ amount: 1_000_000_000 })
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
        ['another period', { ...netflix, period: 'weekly' }, 'The period must be'],
        ['a charge date that does not exist', { ...netflix, chargeDate: '2026-02-30' }, 'The charge date must be'],
        ['a charge date in another format', { ...netflix, chargeDate: '05/12/2026' }, 'The charge date must be'],
        ['no payment method', { ...netflix, paymentMethod: undefined }, 'The payment method must be'],
        ['a cancellation that is not a date', { ...netflix, canceledOn: 'yesterday' }, 'The cancellation date must be'],
    ])('refuses to create or update a subscription with %s', async (_name, fields, message) => {
        const { call } = await start()
        await expect(call('create', fields)).rejects.toThrow(message)
        const { id } = (await call('create', netflix)) as Subscription
        await expect(call('update', { ...fields, id })).rejects.toThrow(message)
        expect(await call('list')).toEqual([{ id, ...netflix }])
    })

    it('has a database that refuses the same rows, in case something else writes to it', async () => {
        await start()
        const insert = opened[0]!.prepare(
            'INSERT INTO subscriptions (name, amount, period, charge_date, payment_method, canceled_on) VALUES (?, ?, ?, ?, ?, ?)',
        )
        const valid: SqlValue[] = ['Netflix', 4490, 'monthly', '2026-12-05', '', null]
        const broken: [number, SqlValue][] = [
            [0, ' '],
            [1, 0],
            [1, 1_000_000_001],
            [2, 'weekly'],
            [3, ''],
            [3, 'garbage'],
            [3, '2026-02-30'],
            [3, '2026-1-5'],
            [5, 'yesterday'],
            [5, '2026-02-30'],
        ]
        for (const [column, value] of broken) {
            const row = valid.with(column, value)
            expect(() => insert.run(...row), JSON.stringify(row)).toThrow('CHECK constraint failed')
        }
        expect(insert.run(...valid).changes).toBe(1)
    })

    it('never gives the id of a deleted subscription to a new one', async () => {
        const { call } = await start()
        await call('create', netflix)
        const { id } = (await call('create', netflix)) as Subscription
        await call('remove', id)
        expect(((await call('create', netflix)) as Subscription).id).toBe(id + 1)
    })
})
