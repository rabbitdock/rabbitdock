import { describe, expect, it } from 'vitest'
import { formatDate, formatMoney, PERIODS } from './format'

describe('format', () => {
    // Intl puts a no-break space after R$.
    it('writes amounts in reais the Brazilian way', () => {
        expect([4490, 99, 123456789].map(formatMoney)).toEqual(['R$ 44,90', 'R$ 0,99', 'R$ 1.234.567,89'])
    })

    it('writes dates with the month in English', () => {
        expect([formatDate('2026-12-05'), formatDate('2027-01-31')]).toEqual(['Dec 5, 2026', 'Jan 31, 2027'])
    })

    it('names the periods', () => {
        expect(PERIODS).toEqual({ monthly: 'Monthly', yearly: 'Yearly' })
    })
})
