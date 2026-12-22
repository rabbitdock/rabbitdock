import { describe, expect, it } from 'vitest'
import { AMOUNT_SCALE, SCALE_DIGITS } from './entries'
import { amountIn, currencyChoices, FORMAT_LOCALES, formatChoices, money, percent, signedPercent, SYSTEM_FORMAT } from './money'

// An amount in the currency's unit, like 44.9 for R$ 44,90.
const units = (value: number) => Math.round(value * AMOUNT_SCALE)
// Intl separates with a no-break space, and with a narrow one in French.
const nbsp = (text: string) => text.replaceAll('_', ' ').replaceAll('~', ' ')

describe('money', () => {
    it('writes an amount with the currency the way the locale does, in the digits 0 to 9', () => {
        expect(money('BRL', 'pt-BR').format(units(1234.5))).toBe(nbsp('R$_1.234,50'))
        expect(money('BRL', 'en-US').format(units(-44.9))).toBe('-R$44.90')
        expect(money('EUR', 'de-DE').format(units(44.9))).toBe(nbsp('44,90_€'))
        expect(money('JPY', 'en-US').format(units(44.9))).toBe('¥45')
        expect(money('KWD', 'en-US').format(units(44.9))).toBe(nbsp('KWD_44.900'))
        expect(money('EGP', 'ar-EG').format(units(44.9))).toMatch(/44\.90/)
    })

    it('knows how many decimals each currency has, never more than the amounts keep', () => {
        expect(['BRL', 'JPY', 'KWD'].map((currency) => money(currency, 'en-US').digits)).toEqual([2, 0, 3])
        for (const currency of Intl.supportedValuesOf('currency')) expect(money(currency, 'en-US').digits).toBeLessThanOrEqual(SCALE_DIGITS)
    })

    it('writes an amount for a field without the currency or a thousands separator', () => {
        expect(money('BRL', 'pt-BR').text(units(1234567.8))).toBe('1234567,80')
        expect(money('BRL', 'en-US').text(units(44.9))).toBe('44.90')
        expect(money('JPY', 'en-US').text(units(44.9))).toBe('45')
        expect(money('KWD', 'de-DE').text(units(44.9))).toBe('44,900')
    })

    it('writes the field with the decimal separator that the page shows, where plain numbers use another', () => {
        expect(money('EUR', 'en-DE').format(units(1234.5))).toBe('€1,234.50')
        expect(money('EUR', 'en-DE').text(units(1234.5))).toBe('1234.50')
        expect(money('KWD', 'en-DE').text(units(1.234))).toBe('1.234')
    })

    it.each([
        ['de-AT', 'EUR', '€ 1.234,56', 1234.56],
        ['de-AT', 'EUR', '1.234,56', 1234.56],
        ['de-AT', 'EUR', '1.234', 1234],
        ['de-AT', 'EUR', '1 234,56', 1234.56],
        ['en-DE', 'EUR', '€1,234.56', 1234.56],
        ['en-DE', 'EUR', '1,234', 1234],
        ['en-DE', 'EUR', '1.234,56', 1234.56],
        ['en-DE', 'EUR', '1.234', 1234],
        ['en-DE', 'EUR', '1,5', 1.5],
        ['en-DE', 'KWD', '1.234', 1.234],
        ['en-DE', 'KWD', 'KWD 1,234.567', 1234.567],
    ])('reads %s %s %j as shown or as plain numbers there, as %d', (locale, currency, text, value) => {
        expect(money(currency, locale).parse(text)).toBe(units(value))
    })

    it.each([
        ['pt-BR', 'BRL', '44,90', 44.9],
        ['pt-BR', 'BRL', '44.90', 44.9],
        ['pt-BR', 'BRL', '44', 44],
        ['pt-BR', 'BRL', '44,9', 44.9],
        ['pt-BR', 'BRL', 'R$ 44,90', 44.9],
        ['pt-BR', 'BRL', 'R$44,90', 44.9],
        ['pt-BR', 'BRL', ' 44,90 ', 44.9],
        ['pt-BR', 'BRL', '1.234,56', 1234.56],
        ['pt-BR', 'BRL', '1.234', 1234],
        ['pt-BR', 'BRL', '1234,5', 1234.5],
        ['pt-BR', 'BRL', '12.345', 12345],
        ['pt-BR', 'BRL', '1.234.567,89', 1234567.89],
        ['pt-BR', 'BRL', '0,99', 0.99],
        ['pt-BR', 'BRL', '1.23', 1.23],
        ['en-US', 'USD', '1,23', 1.23],
        ['en-US', 'USD', '1,234.56', 1234.56],
        ['en-US', 'USD', '1,234', 1234],
        ['en-US', 'USD', '44,90', 44.9],
        ['en-US', 'USD', '$44.90', 44.9],
        ['en-US', 'USD', 'USD 44.90', 44.9],
        ['de-DE', 'EUR', '44,90 €', 44.9],
        ['de-DE', 'EUR', '44,90 EUR', 44.9],
        ['fr-FR', 'EUR', nbsp('1~234,56'), 1234.56],
        ['fr-FR', 'EUR', '1 234 567,89', 1234567.89],
        ['de-CH', 'CHF', "1'234.56", 1234.56],
        ['de-CH', 'CHF', '1’234.56', 1234.56],
        ['ar-EG', 'EGP', '‏1,234.56', 1234.56],
        ['en-US', 'JPY', '1,234', 1234],
        ['en-US', 'KWD', '1,234.567', 1234.567],
        ['en-IN', 'INR', '1,00,000', 100000],
        ['en-IN', 'INR', '12,34,567.89', 1234567.89],
        ['en-IN', 'INR', '₹1,234', 1234],
        ['en-IN', 'INR', '12,345', 12345],
        ['hi-IN', 'INR', '1,23,45,678', 12345678],
        ['da-DK', 'DKK', '1.234,56 kr.', 1234.56],
        ['da-DK', 'DKK', 'kr. 44,90', 44.9],
        ['da-DK', 'DKK', '  kr. 44,90', 44.9],
        ['da-DK', 'DKK', '1.234,56 kr.  ', 1234.56],
        ['es-PE', 'PEN', 'S/ 44.90', 44.9],
        ['es-PE', 'PEN', 'S/44.90', 44.9],
        ['pt-BR', 'KWD', '1,234', 1.234],
    ])('reads %s %s %j as %d', (locale, currency, text, value) => {
        expect(money(currency, locale).parse(text)).toBe(units(value))
    })

    it.each([
        ['pt-BR', 'BRL', ['', 'abc', '44,901', '1,234.56', '12.34.56', '-5', '44,', '44 90', '1.234.56', '1.234,5,6', '4R$4', ',90']],
        ['en-US', 'USD', ['1.234,56', '12,34,567']],
        ['en-IN', 'INR', ['123,45,678', '1,2,345', '12,34,5678']],
        ['da-DK', 'DKK', ['kr 44,90.', 'kr.. 44,90']],
        ['en-US', 'JPY', ['44.90', '44,9', '1,234.5']],
        ['de-CH', 'CHF', ['1.234.56', '1 234']],
        ['fr-FR', 'EUR', ['1.234,56']],
    ])('refuses in %s %s each of %j', (locale, currency, texts) => {
        expect(texts.map((text) => money(currency, locale).parse(text))).toEqual(texts.map(() => null))
    })

    it('reads back what format writes, so an amount the page shows can be typed as it is', () => {
        const amounts = [0.5, 44.9, 1234.56, 1_234_567.89]
        const locales = [['BRL', 'pt-BR'], ['USD', 'en-US'], ['INR', 'en-IN'], ['DKK', 'da-DK'], ['PEN', 'es-PE'], ['EUR', 'fr-FR'], ['CHF', 'de-CH'], ['EGP', 'ar-EG'], ['BRL', 'es-ES']] as const
        // Where the currency format and plain numbers have other separators or groups.
        const mixed = [['EUR', 'de-AT'], ['CHF', 'fr-CH'], ['EUR', 'en-DE'], ['KWD', 'en-DE'], ['INR', 'ml'], ['USD', 'pt-CV']] as const
        for (const [currency, locale] of [...locales, ...mixed]) {
            const format = money(currency, locale)
            expect(amounts.map((value) => format.parse(format.format(units(value)))), `${currency} ${locale}`).toEqual(amounts.map(units))
        }
    })

    it('reads back what text writes, down to the decimals of the currency', () => {
        for (const [currency, locale] of [['BRL', 'pt-BR'], ['USD', 'en-US'], ['JPY', 'ja-JP'], ['KWD', 'fr-FR'], ['CHF', 'de-CH'], ['EGP', 'ar-EG'], ['KWD', 'en-DE'], ['CHF', 'fr-CH']] as const) {
            const format = money(currency, locale)
            const values = format.digits > 0 ? [44, 1234567, 0.5] : [44, 1234567]
            expect(values.map((value) => format.parse(format.text(units(value))))).toEqual(values.map(units))
        }
    })
})

describe('amountIn', () => {
    // The Kuwaiti dinar has three decimals, so that a format whose dot starts them and one whose dot
    // groups thousands read 1.234 as amounts a thousand times apart.
    const us = money('KWD', 'en-US')
    const br = money('KWD', 'pt-BR')
    const saved = units(1.234)

    it('shows an amount saved in the money of the moment, and keeps it as it was saved', () => {
        expect(amountIn(undefined, us, saved)).toEqual({ text: '1.234', value: saved })
        expect(amountIn(undefined, br, saved)).toEqual({ text: '1,234', value: saved })
        // With more decimals than the currency shows.
        expect(amountIn(undefined, money('JPY', 'en-US'), units(44.9))).toEqual({ text: '45', value: units(44.9) })
    })

    it('reads what was typed in the money it was typed in', () => {
        expect(amountIn({ text: '1.234', money: br }, br, saved)).toEqual({ text: '1.234', value: units(1234) })
        expect(amountIn({ text: '2', money: us }, br, undefined)).toEqual({ text: '2', value: units(2) })
        expect(amountIn({ text: 'abc', money: us }, br, saved)).toEqual({ text: 'abc', value: null })
    })

    it('takes a text whose separators read otherwise in the format of the moment for what it said when typed', () => {
        // The amount saved is 1.234 in one format and 1,234 in the other, where each of them reads the
        // text of the other as a thousand times as much.
        expect(amountIn({ text: '1,234', money: us }, br, saved)).toEqual({ text: '1,234', value: units(1234) })
        expect(amountIn({ text: '1.234', money: br }, us, saved)).toEqual({ text: '1.234', value: units(1234) })
        expect(amountIn({ text: '1.234', money: us }, br, saved)).toEqual({ text: '1.234', value: saved })
        expect(amountIn({ text: '1,234', money: br }, us, saved)).toEqual({ text: '1,234', value: saved })
    })

    it('keeps an amount typed again as the field showed it then, with the decimals that it did not show', () => {
        const yen = money('JPY', 'en-US')
        const dollar = money('USD', 'en-US')
        expect(amountIn({ text: '45', money: yen }, yen, units(44.9))).toEqual({ text: '45', value: units(44.9) })
        expect(amountIn({ text: '45', money: yen }, dollar, units(44.9))).toEqual({ text: '45', value: units(44.9) })
        expect(amountIn({ text: '45', money: dollar }, yen, units(44.9))).toEqual({ text: '45', value: units(45) })
    })

    it('has no amount in the empty field of a new one', () => {
        expect(amountIn(undefined, us, undefined)).toEqual({ text: '', value: null })
    })
})

describe('signedPercent', () => {
    it('writes a change with two decimals and its sign, and none when it rounds to zero', () => {
        expect([0.0009, 0.21, -0.00041, 0.00001, 0].map((fraction) => signedPercent(fraction, 'pt-BR'))).toEqual(['+0,09%', '+21,00%', '-0,04%', '0,00%', '0,00%'])
        expect(signedPercent(0.0009, 'en-US')).toBe('+0.09%')
        // In Arabic too, with the digits 0 to 9.
        expect(signedPercent(0.5, 'ar-EG')).toMatch(/50[.,\u066b]00/)
    })
})

describe('percent', () => {
    it('writes a share with one decimal, the way the locale writes percents', () => {
        expect([percent(0.342, 'en-US'), percent(0.342, 'pt-BR'), percent(0.342, 'de-DE')]).toEqual(['34.2%', '34,2%', nbsp('34,2_%')])
        expect([percent(0, 'en-US'), percent(1.2, 'pt-BR'), percent(-0.2, 'en-US')]).toEqual(['0.0%', '120,0%', '-20.0%'])
        expect(percent(0.5, 'ar-EG')).toMatch(/50\.0/)
    })
})

describe('formatChoices', () => {
    it('offers the system format first, then each of the others, with the currency', () => {
        expect(formatChoices('BRL', 'en-US')).toEqual([
            { value: 'system', label: 'System (R$1,234,567.89)' },
            { value: 'en-US', label: 'R$1,234,567.89' },
            { value: 'pt-BR', label: nbsp('R$_1.234.567,89') },
            { value: 'de-DE', label: nbsp('1.234.567,89_R$') },
            { value: 'fr-FR', label: nbsp('1~234~567,89_R$') },
            { value: 'de-CH', label: nbsp("R$_1'234'567.89") },
            { value: 'en-IN', label: 'R$12,34,567.89' },
        ])
        expect(formatChoices('JPY', 'pt-BR')[0]).toEqual({ value: SYSTEM_FORMAT, label: nbsp('System (JP¥_1.234.568)') })
    })

    it('offers formats that look different from each other for every currency', () => {
        for (const currency of Intl.supportedValuesOf('currency')) {
            const labels = formatChoices(currency, 'en-US').slice(1).map((choice) => choice.label)
            expect(new Set(labels).size, currency).toBe(FORMAT_LOCALES.length)
        }
    })
})

describe('currencyChoices', () => {
    it('offers every currency in use by its English name', () => {
        const choices = currencyChoices()
        expect(choices.map((choice) => choice.value).toSorted()).toEqual(Intl.supportedValuesOf('currency'))
        expect(choices.slice(0, 3)).toEqual([
            { value: 'AFN', label: 'Afghan Afghani (AFN)' },
            { value: 'ALL', label: 'Albanian Lek (ALL)' },
            { value: 'DZD', label: 'Algerian Dinar (DZD)' },
        ])
        expect(choices).toContainEqual({ value: 'BRL', label: 'Brazilian Real (BRL)' })
    })
})
