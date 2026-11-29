import { describe, expect, it } from 'vitest'
import { formatPeriod } from './format'

describe('format', () => {
    it('names the periods', () => {
        expect([1, 3, 6, 12, 24].map(formatPeriod)).toEqual(['Monthly', 'Every 3 months', 'Every 6 months', 'Yearly', 'Every 24 months'])
    })
})
