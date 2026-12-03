import { describe, expect, it } from 'vitest'
import { AMOUNT_SCALE } from './entries'
import { afterLastBalance, daysBetween, formatDate, isDate, monthReturn, periods, today, totalReturn, type Balance, type Movement } from './investments'

// An amount in the currency's unit, like 10000 for R$ 10.000,00.
const units = (value: number) => Math.round(value * AMOUNT_SCALE)
let nextId = 1
const balance = (date: string, amount: number): Balance => ({ id: nextId++, date, amount: units(amount) })
const contribution = (date: string, amount: number): Movement => ({ id: nextId++, date, kind: 'contribution', amount: units(amount) })
const withdrawal = (date: string, amount: number): Movement => ({ id: nextId++, date, kind: 'withdrawal', amount: units(amount) })
const returns = (list: ReturnType<typeof periods>) => list.map((period) => [period.to.date, period.days, period.return / AMOUNT_SCALE])

describe('periods', () => {
    it('takes what a balance gained since the one before it, the first being where it starts', () => {
        expect(returns(periods([balance('2026-11-27', 10_000), balance('2026-11-28', 10_005)], []))).toEqual([['2026-11-28', 1, 5]])
        expect(periods([balance('2026-11-27', 10_000)], [])).toEqual([])
        expect(periods([], [])).toEqual([])
    })

    it('leaves out the money that went in or came out, which the balance of its day includes', () => {
        const list = periods([balance('2026-11-27', 10_000), balance('2026-11-28', 10_505), balance('2026-11-29', 10_006)], [contribution('2026-11-28', 500), withdrawal('2026-11-29', 500)])
        expect(returns(list)).toEqual([
            ['2026-11-28', 1, 5],
            ['2026-11-29', 1, 1],
        ])
    })

    it('gives the days a balance was skipped to the next balance, without making up the ones between', () => {
        const list = periods([balance('2026-11-20', 10_000), balance('2026-11-23', 10_015), balance('2026-11-24', 10_020)], [contribution('2026-11-21', 100), contribution('2026-11-22', 100)])
        expect(returns(list)).toEqual([
            ['2026-11-23', 3, -185],
            ['2026-11-24', 1, 5],
        ])
    })

    it('counts no movement before the first balance or after the last, until a balance includes it', () => {
        const balances = [balance('2026-11-27', 10_000), balance('2026-11-28', 10_005)]
        expect(returns(periods(balances, [contribution('2026-11-27', 300), contribution('2026-11-20', 50), withdrawal('2026-11-29', 2000)]))).toEqual([['2026-11-28', 1, 5]])
    })

    it('sorts the balances by date, however they come', () => {
        expect(returns(periods([balance('2026-11-28', 10_005), balance('2026-11-27', 10_000)], []))).toEqual([['2026-11-28', 1, 5]])
    })

    it('adds up what the investment gained since its first balance', () => {
        const list = periods([balance('2026-11-20', 10_000), balance('2026-11-23', 10_015), balance('2026-11-24', 10_020)], [])
        expect(totalReturn(list)).toBe(units(20))
        expect(totalReturn([])).toBe(0)
    })
})

describe('afterLastBalance', () => {
    it('finds the movements after the last balance, however the balances come, and none without a balance', () => {
        const later = withdrawal('2026-11-29', 5)
        const movements = [contribution('2026-11-27', 1), contribution('2026-11-28', 2), later]
        expect(afterLastBalance([balance('2026-11-26', 9_000), balance('2026-11-28', 10_000), balance('2026-11-27', 9_500)], movements)).toEqual([later])
        expect(afterLastBalance([balance('2026-11-29', 10_000)], movements)).toEqual([])
        expect(afterLastBalance([], movements)).toEqual([])
    })
})

describe('monthReturn', () => {
    it('adds up the periods that end in the month, a period over its start going whole to it', () => {
        const list = periods([balance('2026-10-30', 10_000), balance('2026-11-02', 10_006), balance('2026-11-03', 10_008), balance('2026-12-01', 10_020)], [])
        expect(monthReturn(list, '2026-11')).toBe(units(8))
        expect(monthReturn(list, '2026-12')).toBe(units(12))
        // The first balance starts the following, and a month with no period ending in it has no return.
        expect(monthReturn(list, '2026-10')).toBeUndefined()
        expect(monthReturn(list, '2027-01')).toBeUndefined()
        // Only the month itself, not one whose number starts the same.
        expect(monthReturn(periods([balance('2026-01-01', 10_000), balance('2026-01-02', 10_001)], []), '2026-1')).toBeUndefined()
    })
})

describe('dates', () => {
    it('counts the days between two dates, over the end of a month, a leap day and a change of the clock', () => {
        expect([daysBetween('2026-11-28', '2026-11-29'), daysBetween('2026-01-30', '2026-03-02'), daysBetween('2028-02-28', '2028-03-01')]).toEqual([1, 31, 2])
        // The tests run in New York, see vitest.config.mts, whose clock goes back an hour on 2026-11-01.
        expect(new Date(2026, 9, 31).getTimezoneOffset()).not.toBe(new Date(2026, 10, 2).getTimezoneOffset())
        expect(daysBetween('2026-10-31', '2026-11-02')).toBe(2)
    })

    it('writes today where the user is', () => {
        expect(today(new Date(2026, 10, 29, 23, 59))).toBe('2026-11-29')
        expect(today(new Date(2026, 0, 5, 0, 0))).toBe('2026-01-05')
        expect(today()).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    })

    it.each(['2026-11-29', '2028-02-29', '2026-12-31', '2026-01-01'])('takes %j as a date', (date) => {
        expect(isDate(date)).toBe(true)
    })

    it.each(['2026-02-29', '2026-11-31', '2026-13-01', '2026-00-10', '2026-11-00', '0050-01-01', '26-11-29', '2026-11-29T00:00', '2026-11-29-1', ' 2026-11-29', '+2026-11-29', '2026/11/29', 'today', '', 20261129, null, ['2026-11-29']])('refuses %j as a date', (date) => {
        expect(isDate(date)).toBe(false)
    })

    it('writes a date the way the locale does', () => {
        expect(formatDate('2026-11-29', 'en-US')).toBe('Nov 29, 2026')
        expect(formatDate('2026-11-29', 'pt-BR')).toBe('29 de nov. de 2026')
        expect(formatDate('2026-01-01', 'ar-EG')).toMatch(/2026/)
    })
})
