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
})
