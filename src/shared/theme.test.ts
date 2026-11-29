import { describe, expect, it } from 'vitest'
import { isTheme, THEMES } from './theme'

describe('isTheme', () => {
    it('knows the three themes and nothing else', () => {
        expect(THEMES).toEqual(['system', 'light', 'dark'])
        expect(THEMES.every(isTheme)).toBe(true)
        expect([undefined, null, '', 'Dark', 'blue', 1].some(isTheme)).toBe(false)
    })
})
