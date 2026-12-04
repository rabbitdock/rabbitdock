import { describe, expect, it } from 'vitest'
import { chartScale, dateTicks, formatTick, nearest, rangeStart, valueTicks } from './chart'

describe('chartScale', () => {
    const scale = chartScale('2026-11-26', '2026-11-29', 100, 300, { left: 10, right: 110, top: 20, bottom: 100 })

    it('puts a date across by the days since the first date, so that skipped days keep their room', () => {
        expect([scale.x('2026-11-26'), scale.x('2026-11-29')]).toEqual([10, 110])
        expect(scale.x('2026-11-27')).toBeCloseTo(10 + 100 / 3)
    })

    it('puts an amount up between the lowest and the highest value of the axis', () => {
        expect([scale.y(100), scale.y(300), scale.y(200), scale.y(250)]).toEqual([100, 20, 60, 40])
    })
})

describe('valueTicks', () => {
    it('steps by 1, 2 or 5 times a power of ten, from at or below the lowest to at or above the highest', () => {
        expect(valueTicks(100_000_000, 100_050_000, 4, 100)).toEqual([100_000_000, 100_020_000, 100_040_000, 100_060_000])
        expect(valueTicks(0, 140_000, 4, 100)).toEqual([0, 50_000, 100_000, 150_000])
        expect(valueTicks(0, 18_000, 4, 100)).toEqual([0, 10_000, 20_000])
        expect(valueTicks(0, 300, 4, 100)).toEqual([0, 100, 200, 300])
        expect(valueTicks(150, 950, 3, 100)).toEqual([0, 500, 1000])
    })

    it('steps by the smallest amount the currency writes at least, and gives two values to amounts that are all the same', () => {
        expect(valueTicks(0, 30, 4, 100)).toEqual([0, 100])
        expect(valueTicks(100_000_000, 100_000_000, 4, 100)).toEqual([100_000_000, 100_000_100])
        // A yen has no cents, and a dinar has thousandths.
        expect(valueTicks(0, 3000, 4, 10_000)).toEqual([0, 10_000])
        expect(valueTicks(0, 30, 4, 10)).toEqual([0, 10, 20, 30])
    })
})

describe('dateTicks', () => {
    it('takes every day, or every few days back from the last date, while they fit', () => {
        expect(dateTicks('2026-11-26', '2026-11-29', 9)).toEqual({ dates: ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'], byMonth: false })
        expect(dateTicks('2026-11-26', '2026-11-29', 4).dates).toEqual(['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29'])
        expect(dateTicks('2026-11-01', '2026-11-07', 4).dates).toEqual(['2026-11-01', '2026-11-03', '2026-11-05', '2026-11-07'])
        expect(dateTicks('2026-11-01', '2026-12-01', 5).dates).toEqual(['2026-11-03', '2026-11-10', '2026-11-17', '2026-11-24', '2026-12-01'])
        expect(dateTicks('2026-11-01', '2026-12-15', 4).dates).toEqual(['2026-11-03', '2026-11-17', '2026-12-01', '2026-12-15'])
    })

    it('takes the first days of the months between the dates once days do not fit', () => {
        expect(dateTicks('2026-11-15', '2027-03-10', 4)).toEqual({ dates: ['2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01'], byMonth: true })
        // The first date counts when it is the first of a month, and so does the month of the last date.
        expect(dateTicks('2026-12-01', '2027-05-20', 6).dates).toEqual(['2026-12-01', '2027-01-01', '2027-02-01', '2027-03-01', '2027-04-01', '2027-05-01'])
        expect(dateTicks('0999-11-15', '1000-02-10', 4).dates).toEqual(['0999-12-01', '1000-01-01', '1000-02-01'])
    })

    it('takes every few months on the quarters and years of the calendar', () => {
        expect(dateTicks('2026-01-10', '2027-01-10', 5).dates).toEqual(['2026-04-01', '2026-07-01', '2026-10-01', '2027-01-01'])
        expect(dateTicks('2000-01-01', '2030-06-01', 4)).toEqual({ dates: ['2000-01-01', '2010-01-01', '2020-01-01', '2030-01-01'], byMonth: true })
    })

    it('takes just the two dates when no first of a month falls between them, or when nothing fits', () => {
        expect(dateTicks('2026-01-02', '2026-01-31', 2)).toEqual({ dates: ['2026-01-02', '2026-01-31'], byMonth: false })
        expect(dateTicks('2000-01-01', '2030-06-01', 3)).toEqual({ dates: ['2000-01-01', '2030-06-01'], byMonth: false })
    })
})

describe('formatTick', () => {
    it('writes the month and day, or the month and year, the way the locale does', () => {
        expect(formatTick('2026-11-29', false, 'en-US')).toBe('Nov 29')
        expect(formatTick('2026-12-01', true, 'en-US')).toBe('Dec 2026')
        expect(formatTick('2026-11-29', false, 'pt-BR')).toBe('29 de nov.')
        expect(formatTick('2026-01-01', true, 'ar-EG')).toMatch(/2026/)
    })
})

describe('rangeStart', () => {
    it('goes back a month, three months or a year to the same day, or to the end of a shorter month', () => {
        expect((['1M', '3M', '1Y', 'All'] as const).map((range) => rangeStart(range, '2026-12-03'))).toEqual(['2026-11-03', '2026-09-03', '2025-12-03', undefined])
        expect(rangeStart('1M', '2026-03-31')).toBe('2026-02-28')
        expect(rangeStart('1M', '2028-03-31')).toBe('2028-02-29')
        expect(rangeStart('3M', '2026-01-15')).toBe('2025-10-15')
        expect(rangeStart('1M', '2026-01-31')).toBe('2025-12-31')
        expect(rangeStart('1Y', '2028-02-29')).toBe('2027-02-28')
        expect(rangeStart('1Y', '1000-01-05')).toBe('0999-01-05')
    })
})

describe('nearest', () => {
    it('finds the position closest to a point, the first of two as close', () => {
        expect([0, 6, 21, 100, 5].map((point) => nearest([0, 10, 30], point))).toEqual([0, 1, 2, 2, 0])
        expect(nearest([10, 0], 9)).toBe(0)
    })
})
