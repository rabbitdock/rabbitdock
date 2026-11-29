import { describe, expect, it } from 'vitest'
import { AMOUNT_SCALE, totals, type EntryFields } from './entries'

// An amount in the currency's unit, like 44.9 for R$ 44,90.
const units = (value: number) => Math.round(value * AMOUNT_SCALE)
const entry = (amount: number, months = 1): EntryFields => ({ name: 'Netflix', amount: units(amount), months })

describe('totals', () => {
    it('adds a twelfth of the yearly amounts to the month and twelve of the monthly ones to the year', () => {
        expect(totals([entry(44.9), entry(21.9), entry(60, 12)], 2)).toEqual({ monthly: units(71.8), yearly: units(861.6) })
    })

    it('spreads an amount over the months it covers', () => {
        expect(totals([entry(30, 3), entry(10, 6)], 2)).toEqual({ monthly: units(11.67), yearly: units(140) })
        expect(totals([], 2)).toEqual({ monthly: 0, yearly: 0 })
    })

    it('rounds each sum once, after adding, to the smallest unit of the currency', () => {
        expect(totals([entry(10, 12), entry(10, 12)], 2)).toEqual({ monthly: units(1.67), yearly: units(20) })
        expect(totals([entry(10, 3)], 2)).toEqual({ monthly: units(3.33), yearly: units(40) })
        // Whole yen, and thousandths of a Kuwaiti dinar.
        expect(totals([entry(1000, 12), entry(10, 3)], 0)).toEqual({ monthly: units(87), yearly: units(1040) })
        expect(totals([entry(10, 3)], 3)).toEqual({ monthly: units(3.333), yearly: units(40) })
        expect(totals([entry(10, 3)], 4)).toEqual({ monthly: units(3.3333), yearly: units(40) })
    })

    it('rounds a sum of exactly a half up, like a single amount, where adding in floating point falls short', () => {
        // R$ 809,605 a year, which adding 1907.85 / 48 and 1330.57 / 48 leaves a hair below.
        expect(totals([entry(1907.85, 48), entry(1330.57, 48)], 2).yearly).toBe(units(809.61))
        // KWD 161.7955 a year.
        expect(totals([entry(47.873, 8), entry(44.993, 6)], 3).yearly).toBe(units(161.796))
        expect(totals([entry(0.005, 1)], 2)).toEqual({ monthly: units(0.01), yearly: units(0.06) })
        expect(totals([entry(0.0049, 1)], 2).monthly).toBe(0)
    })

    it('agrees with exact sums over many periods and amounts', () => {
        // Exact, from whole numbers: the sum of amount × (L / months), over L, with a half rounding up.
        const exact = (list: EntryFields[], digits: number, factor: bigint) => {
            const common = 2_329_089_562_800n // the least common multiple of 1 to 30
            const unit = 10n ** BigInt(4 - digits)
            const sum = list.reduce((total, { amount, months }) => total + BigInt(amount) * (common / BigInt(months)), 0n) * factor
            return Number(((2n * sum + common * unit) / (2n * common * unit)) * unit)
        }
        // mulberry32, so that every run draws the same lists.
        let seed = 7
        const random = (limit: number) => {
            seed = (seed + 0x6d2b79f5) | 0
            let mixed = Math.imul(seed ^ (seed >>> 15), seed | 1)
            mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61)
            return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32) * limit)
        }
        // Amounts in the currency's smallest unit, like the ones people type, where sums of exactly
        // a half come up, about once in a thousand lists.
        for (let round = 0; round < 10_000; round++) {
            for (const digits of [0, 2, 3]) {
                const list = Array.from({ length: 2 + random(4) }, () => ({ name: 'x', amount: (1 + random(1_000_000)) * 10 ** (4 - digits), months: 1 + random(30) }))
                expect(totals(list, digits)).toEqual({ monthly: exact(list, digits, 1n), yearly: exact(list, digits, 12n) })
            }
        }
    })
})
