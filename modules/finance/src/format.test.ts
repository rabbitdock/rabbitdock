import { describe, expect, it } from 'vitest'
import { formatMoney, formatPeriod } from './format'

describe('format', () => {
    // Intl puts a no-break space after R$.
    it('writes amounts in reais the Brazilian way', () => {
        expect([4490, 99, 123456789].map(formatMoney)).toEqual(['R$ 44,90', 'R$ 0,99', 'R$ 1.234.567,89'])
    })

    it('names the periods', () => {
        expect([1, 3, 6, 12, 24].map(formatPeriod)).toEqual(['Monthly', 'Every 3 months', 'Every 6 months', 'Yearly', 'Every 24 months'])
    })
})
