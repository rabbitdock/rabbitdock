import { describe, expect, it } from 'vitest'
import { amountText, parseAmount, totals, type ExpenseFields } from './expenses'

const withFields = (fields: Partial<ExpenseFields>): ExpenseFields => ({ name: 'Netflix', amount: 4490, months: 1, ...fields })

describe('totals', () => {
    it('adds a twelfth of the yearly amounts to the month and twelve of the monthly ones to the year', () => {
        expect(totals([withFields({ amount: 4490 }), withFields({ amount: 2190 }), withFields({ amount: 6000, months: 12 })])).toEqual({
            monthly: 7180,
            yearly: 86160,
        })
    })

    it('rounds the twelfths of the yearly amounts to a cent once, after adding them', () => {
        expect(totals([withFields({ amount: 1000, months: 12 }), withFields({ amount: 1000, months: 12 })])).toEqual({ monthly: 167, yearly: 2000 })
    })

    it('spreads an amount over the months it pays for, to the cent once for the month and once for the year', () => {
        expect(totals([withFields({ amount: 3000, months: 3 }), withFields({ amount: 1000, months: 6 })])).toEqual({ monthly: 1167, yearly: 14000 })
        expect(totals([withFields({ amount: 1000, months: 3 })])).toEqual({ monthly: 333, yearly: 4000 })
        expect(totals([])).toEqual({ monthly: 0, yearly: 0 })
    })
})

describe('parseAmount', () => {
    it.each([
        ['44,90', 4490],
        ['44.90', 4490],
        ['44', 4400],
        ['44,9', 4490],
        ['R$ 44,90', 4490],
        ['1.234,56', 123456],
        ['1.234', 123400],
        ['1234,5', 123450],
        ['0,99', 99],
        ['R$44,90', 4490],
        [' 44,90 ', 4490],
        ['1.000', 100000],
        ['12.345', 1234500],
        ['1.234.567,89', 123456789],
    ])('reads %j as %i cents', (text, cents) => {
        expect(parseAmount(text)).toBe(cents)
    })

    it.each(['', 'abc', '44,901', '1,234.56', '12.34.56', '-5', '44,', '44 90', '1.234.56', '1.234.5', '4R$4'])('refuses %j', (text) => {
        expect(parseAmount(text)).toBeNull()
    })

    it('reads back what amountText writes', () => {
        expect([4490, 99, 100000099].map((cents) => parseAmount(amountText(cents)))).toEqual([4490, 99, 100000099])
    })
})
