import { describe, expect, it } from 'vitest'
import { AMOUNT_SCALE } from './entries'
import { periods, type Balance, type Investment, type Movement } from './investments'
import { combine, measure, monthPeriods, portfolioSeries } from './performance'

const units = (value: number) => Math.round(value * AMOUNT_SCALE)
let nextId = 1
const balance = (date: string, amount: number): Balance => ({ id: nextId++, date, amount: units(amount) })
const contribution = (date: string, amount: number): Movement => ({ id: nextId++, date, kind: 'contribution', amount: units(amount) })
const withdrawal = (date: string, amount: number): Movement => ({ id: nextId++, date, kind: 'withdrawal', amount: units(amount) })
// The measure of all of an investment's periods.
const whole = (balances: Balance[], movements: Movement[] = []) => measure(periods(balances, movements), movements)

describe('measure and combine, for one investment', () => {
    it('gives 21% to 1.000, 1.100 and 1.210 with no movements, over the whole stretch', () => {
        const result = combine([whole([balance('2026-11-01', 1000), balance('2026-11-15', 1100), balance('2026-11-30', 1210)])])!
        expect(result).toMatchObject({ from: '2026-11-01', to: '2026-11-30', return: units(210), estimated: false, count: 1 })
        expect(result.rate).toBeCloseTo(0.21, 12)
    })

    it('weighs a contribution by the days it was at work, so that it does not count as a gain', () => {
        const movements = [contribution('2026-11-02', 5000)]
        const stretch = whole([balance('2026-11-01', 10_000), balance('2026-11-03', 15_004)], movements)!
        // 10.000 for two days and 5.000 for one, 12.500 on average.
        expect(stretch).toEqual({ from: '2026-11-01', to: '2026-11-03', return: units(4), capitalDays: units(25_000) })
        expect(combine([stretch])!.rate).toBeCloseTo(4 / 12_500, 12)
    })

    it('takes a withdrawal out of the capital from its day on', () => {
        const movements = [withdrawal('2026-11-02', 5000)]
        const stretch = whole([balance('2026-11-01', 10_000), balance('2026-11-03', 5002)], movements)!
        expect(stretch).toMatchObject({ return: units(2), capitalDays: units(15_000) })
        expect(combine([stretch])!.rate).toBeCloseTo(2 / 7500, 12)
    })

    it('gives no weight to a movement on the last day, and none at all to one outside the stretch', () => {
        const movements = [contribution('2026-11-01', 700), contribution('2026-11-03', 5000), contribution('2026-11-04', 900)]
        const stretch = whole([balance('2026-11-01', 10_000), balance('2026-11-03', 15_004)], movements)!
        expect(stretch).toEqual({ from: '2026-11-01', to: '2026-11-03', return: units(4), capitalDays: units(20_000) })
    })

    it('measures a month from the balance before its first period, which may be in the month before', () => {
        const list = periods([balance('2026-10-30', 10_000), balance('2026-11-02', 10_006), balance('2026-11-03', 10_008), balance('2026-12-01', 10_020)], [])
        expect(monthPeriods(list, '2026-11').map((period) => period.to.date)).toEqual(['2026-11-02', '2026-11-03'])
        expect(measure(monthPeriods(list, '2026-11'), [])).toEqual({ from: '2026-10-30', to: '2026-11-03', return: units(8), capitalDays: units(40_000) })
        expect(monthPeriods(list, '2026-10')).toEqual([])
        expect(monthPeriods(periods([balance('2026-01-01', 1), balance('2026-01-02', 2)], []), '2026-1')).toEqual([])
    })

    it('has no percent without capital above zero, nor anything without a period', () => {
        expect(combine([whole([balance('2026-11-01', 0), balance('2026-11-02', 0)])])).toMatchObject({ return: 0, rate: undefined })
        expect(combine([whole([balance('2026-11-01', 0), balance('2026-11-02', 5)])])).toMatchObject({ return: units(5), rate: undefined })
        // All of it taken out on the next day, so that the capital is less than zero.
        const out = [withdrawal('2026-11-02', 30)]
        expect(combine([whole([balance('2026-11-01', 10), balance('2026-11-03', 0)], out)])).toMatchObject({ return: units(20), rate: undefined })
        expect(whole([balance('2026-11-01', 10)])).toBeUndefined()
        expect(measure([], [])).toBeUndefined()
        expect(combine([])).toBeUndefined()
        expect(combine([undefined])).toBeUndefined()
    })

    it('keeps the money it gained exact, in whole ten-thousandths', () => {
        const stretch = whole([{ id: 1, date: '2026-11-01', amount: 123_456_789 }, { id: 2, date: '2026-11-04', amount: 123_460_001 }])!
        expect(combine([stretch])!.return).toBe(3212)
    })
})

describe('combine, for a portfolio', () => {
    it('counts an investment that started later from its start, like a contribution to the portfolio', () => {
        const older = whole([balance('2026-11-01', 1000), balance('2026-12-01', 1030)])
        const newer = whole([balance('2026-11-21', 1000), balance('2026-12-01', 1010)])
        const result = combine([newer, older])!
        expect(result).toMatchObject({ from: '2026-11-01', to: '2026-12-01', return: units(40), estimated: false, count: 2 })
        // 1.000 for 30 days and 1.000 for 10, 1.333,33 on average.
        expect(result.rate).toBeCloseTo(0.03, 12)
    })

    it('is estimated when the investments were last updated on different days', () => {
        const result = combine([whole([balance('2026-11-01', 1000), balance('2026-11-30', 1010)]), whole([balance('2026-11-01', 1000), balance('2026-12-01', 1012)])])!
        expect(result).toMatchObject({ from: '2026-11-01', to: '2026-12-01', return: units(22), estimated: true, count: 2 })
        // 1.000 for 29 days and 1.000 for 30, over the 30 days from the start to the latest end.
        expect(result.rate).toBeCloseTo(22 / ((1000 * 29 + 1000 * 30) / 30), 12)
    })

    it('leaves out an investment with a single balance, which it says by how many it counts', () => {
        const result = combine([whole([balance('2026-11-01', 1000), balance('2026-11-30', 1010)]), whole([balance('2026-11-15', 5000)])])!
        expect(result).toMatchObject({ return: units(10), count: 1 })
    })

    it('cancels a transfer between investments in the capital only when both stretches end on the same day', () => {
        const capital = (...items: (ReturnType<typeof whole>)[]) => items.reduce((sum, item) => sum + item!.capitalDays, 0)
        const from = [withdrawal('2026-11-11', 1000)]
        const to = [contribution('2026-11-11', 1000)]
        const sameEnd = capital(whole([balance('2026-11-01', 2000), balance('2026-12-01', 1000)], from), whole([balance('2026-11-01', 1000), balance('2026-12-01', 2000)], to))
        const withoutTransfer = capital(whole([balance('2026-11-01', 2000), balance('2026-12-01', 2000)]), whole([balance('2026-11-01', 1000), balance('2026-12-01', 1000)]))
        expect(sameEnd).toBe(withoutTransfer)
        // The investment that got the money last updated ten days earlier, so it had it ten days fewer.
        const earlierEnd = capital(whole([balance('2026-11-01', 2000), balance('2026-12-01', 1000)], from), whole([balance('2026-11-01', 1000), balance('2026-11-21', 2000)], to))
        expect(withoutTransfer - earlierEnd).toBe(units(1000 * 10 + 1000 * 10))
    })
})

describe('portfolioSeries', () => {
    const investment = (name: string, balances: Balance[]): Investment => ({ id: nextId++, name, balances, movements: [] })

    it('adds up every investment on each day one has a balance, with the last known balance of the others', () => {
        const series = portfolioSeries([
            investment('CDB', [balance('2026-11-03', 1010), balance('2026-11-01', 1000)]),
            investment('LCI', [balance('2026-11-02', 500), balance('2026-11-03', 505)]),
            investment('Empty', []),
        ])
        expect(series).toEqual([
            { date: '2026-11-01', amount: units(1000), carried: [] },
            { date: '2026-11-02', amount: units(1500), carried: [{ name: 'CDB', date: '2026-11-01' }] },
            { date: '2026-11-03', amount: units(1515), carried: [] },
        ])
        expect(portfolioSeries([])).toEqual([])
    })
})
