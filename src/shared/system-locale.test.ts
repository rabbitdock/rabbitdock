import { describe, expect, it } from 'vitest'
import { canonicalLocale, SYSTEM_LOCALE_ARGUMENT, systemLocaleFrom } from './system-locale'

describe('systemLocaleFrom', () => {
    it('reads the locale from its argument among the others, in its canonical form', () => {
        expect(systemLocaleFrom(['electron', `${SYSTEM_LOCALE_ARGUMENT}pt-BR`, '--other'], 'en-US')).toBe('pt-BR')
        expect(systemLocaleFrom([`${SYSTEM_LOCALE_ARGUMENT}fi-fi`], 'en-US')).toBe('fi-FI')
    })

    it('falls back when the argument is missing, empty or not a locale', () => {
        expect(systemLocaleFrom(['electron', '--other=pt-BR'], 'en-US')).toBe('en-US')
        expect(systemLocaleFrom([`x${SYSTEM_LOCALE_ARGUMENT}pt-BR`], 'en-US')).toBe('en-US')
        expect(systemLocaleFrom([SYSTEM_LOCALE_ARGUMENT], 'de-DE')).toBe('de-DE')
        expect(systemLocaleFrom([`${SYSTEM_LOCALE_ARGUMENT}C`], 'de-DE')).toBe('de-DE')
        expect(systemLocaleFrom([`${SYSTEM_LOCALE_ARGUMENT}pt_BR`], 'de-DE')).toBe('de-DE')
    })
})

describe('canonicalLocale', () => {
    it('gives a locale in its canonical form, and the fallback for anything else', () => {
        expect(canonicalLocale('en-us', 'de-DE')).toBe('en-US')
        expect(['', 'C', 'C.UTF-8', 'en_US', undefined].map((value) => canonicalLocale(value, 'de-DE'))).toEqual(Array(5).fill('de-DE'))
    })
})
