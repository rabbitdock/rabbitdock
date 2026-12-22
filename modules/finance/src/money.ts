import { AMOUNT_SCALE, SCALE_DIGITS } from './entries'

// What the amounts look like in the formats on offer, a large one so that every separator shows.
const SAMPLE = 1_234_567.89 * AMOUNT_SCALE

// Formats that differ in their separators or in where the currency goes, which the module offers
// next to the system's. Each one looks different from the others for every currency.
export const FORMAT_LOCALES = ['en-US', 'pt-BR', 'de-DE', 'fr-FR', 'de-CH', 'en-IN']

// The value of the choice that follows the system's format, which the settings keep as null.
export const SYSTEM_FORMAT = 'system'

// What a form says is wrong with a field, written with the money of the moment it shows, since the
// settings can change while the form is open, like when the page takes back settings that the
// backend could not save.
export type Mistake = (money: Money) => string

// What the user typed in a field for an amount, with the money it was typed in, see amountIn.
export interface Typed {
    text: string
    money: Money
}

// The text and the amount of a field for an amount, which shows the amount saved, if there is one,
// in the money of the moment until the user types, and reads what they typed in the money they typed
// it in, so that no change of the settings while the form is open changes an amount. Left as it was,
// or typed as the field showed it then, it is the amount as it was saved, which may have more
// decimals than the currency shows, like 44,90 shown as 45 in yen, so that a change of currency and
// back keeps it, as entries.ts promises. What was typed is never compared in another money, where
// the same text can say another amount, like 1,234, a thousand in one format and one in another.
export function amountIn(typed: Typed | undefined, money: Money, saved: number | undefined): { text: string; value: number | null } {
    const written = typed?.money ?? money
    // Stryker disable next-line ConditionalExpression: text writes no part of a number that is not one
    const original = saved === undefined ? '' : written.text(saved)
    const text = typed?.text ?? original
    return { text, value: saved !== undefined && text === original ? saved : written.parse(text) }
}

// Amounts in one currency, written the way one locale writes numbers, always with the digits 0 to 9,
// which parse reads.
export interface Money {
    // How many decimals the currency has, 2 for most, 0 for the yen and 3 for the Kuwaiti dinar.
    digits: number
    // With the currency, like R$ 44,90, for showing.
    format(amount: number): string
    // Without the currency or a thousands separator, like 44,90, for a field that parse reads. Its
    // decimals start with the separator that format shows.
    text(amount: number): string
    // Reads an amount typed with or without the currency and thousands separators, like 44,90,
    // 1.234,56 or R$ 44 in Brazil, either as format shows it or as the locale writes plain numbers,
    // which a few locales write with other separators, like € 1.234,56 next to 1 234,56 in Austria.
    // A thousands separator must be followed by three digits, and with none, a dot and a comma both
    // start the decimals, up to the currency's. Returns null for anything else, like 44 90.
    parse(text: string): number | null
}

// The parts of a number that a field for an amount holds, without the currency or groups.
const NUMBER_PARTS = new Set(['integer', 'decimal', 'fraction'])

export function money(currency: string, locale: string): Money {
    const latin = { numberingSystem: 'latn' }
    const withCurrency = new Intl.NumberFormat(locale, { ...latin, style: 'currency', currency })
    const digits = withCurrency.resolvedOptions().maximumFractionDigits!
    // A currency without decimals has no decimal separator, and needs none.
    const decimals = (separators: string | undefined) => (digits > 0 ? `(?:[${separators}](\\d{1,${digits}}))?` : '')
    const shown = numberPattern(withCurrency, decimals)
    const plain = numberPattern(new Intl.NumberFormat(locale, latin), decimals)
    // Without groups, the separator that the page shows comes first, before the plain format's
    // groups, so that KWD 1.234 typed as shown with English in Germany is one dinar and not a
    // thousand. Then a dot and a comma both start the decimals.
    const shownUngrouped = new RegExp(`^(\\d+)${decimals(shown.decimal)}$`)
    const ungrouped = new RegExp(`^(\\d+)${decimals(`${shown.decimal}.,`)}$`)
    // The currency's own symbol, which may hold punctuation, like kr. or S/. The marks that set the
    // direction of the text come apart from it.
    const symbol = withCurrency.formatToParts(1).find((part) => part.type === 'currency')!.value
    return {
        digits,
        format: (amount) => withCurrency.format(amount / AMOUNT_SCALE),
        text: (amount) =>
            withCurrency
                .formatToParts(amount / AMOUNT_SCALE)
                .filter((part) => NUMBER_PARTS.has(part.type))
                .map((part) => part.value)
                .join(''),
        parse(text) {
            // The currency's symbol at either end, then any letters, currency signs, spaces and marks
            // that set the direction of the text around the number.
            let number = text.replace(/^[\p{Cf}\s]+|[\p{Cf}\s]+$/gu, '')
            if (number.startsWith(symbol)) number = number.slice(symbol.length)
            if (number.endsWith(symbol)) number = number.slice(0, -symbol.length)
            number = number.replace(/^[\p{L}\p{Sc}\p{Cf}\s]+|[\p{L}\p{Sc}\p{Cf}\s]+$/gu, '')
            const match = shown.grouped.exec(number) ?? shownUngrouped.exec(number) ?? plain.grouped.exec(number) ?? ungrouped.exec(number)
            if (!match) return null
            const [, whole, decimalDigits = ''] = match
            return Number(whole!.replace(/\D/g, '')) * AMOUNT_SCALE + Number(decimalDigits.padEnd(SCALE_DIGITS, '0'))
        },
    }
}

// How a format writes a large number, as its decimal separator and the pattern of a number with
// groups in it, like 1.234.567,89.
function numberPattern(format: Intl.NumberFormat, decimals: (separators: string | undefined) => string): { decimal: string | undefined; grouped: RegExp } {
    const parts = format.formatToParts(123_456_789.12)
    // Punctuation or a space, none of which means anything else inside the brackets of a pattern.
    const decimal = parts.find((part) => part.type === 'decimal')?.value
    const group = parts.find((part) => part.type === 'group')!.value
    // A space-like separator, like the narrow one in French, can be typed as a space, and the Swiss
    // apostrophe as either apostrophe.
    const groups = /\s/.test(group) ? `${group} ` : /['’]/.test(group) ? "'’" : group
    // How many digits the last group before the decimals has, and the groups before it, which have
    // two in Indian formats, like 12,34,56,789.
    const sizes = parts.filter((part) => part.type === 'integer').map((part) => part.value.length)
    const [before, last] = sizes.slice(-2)
    return { decimal, grouped: new RegExp(`^(\\d{1,${before}}(?:[${groups}]\\d{${before}})*[${groups}]\\d{${last}})${decimals(decimal)}$`) }
}

// A share, like 34,2% in Brazil, with one decimal, the way the locale writes percents, always with
// the digits 0 to 9.
export function percent(fraction: number, locale: string): string {
    return new Intl.NumberFormat(locale, { numberingSystem: 'latn', style: 'percent', minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(fraction)
}

// A change, like +0,09% in Brazil, with two decimals and its sign, none for one that rounds to zero,
// the way the locale writes percents, always with the digits 0 to 9.
export function signedPercent(fraction: number, locale: string): string {
    return new Intl.NumberFormat(locale, { numberingSystem: 'latn', style: 'percent', signDisplay: 'exceptZero', minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(fraction)
}

// The choices of format for a currency, the system's first, which may look like one of the others.
export function formatChoices(currency: string, systemLocale: string): { value: string; label: string }[] {
    return [
        { value: SYSTEM_FORMAT, label: `System (${money(currency, systemLocale).format(SAMPLE)})` },
        ...FORMAT_LOCALES.map((locale) => ({ value: locale, label: money(currency, locale).format(SAMPLE) })),
    ]
}

// Every currency in use, by its English name, like the rest of the module.
export function currencyChoices(): { value: string; label: string }[] {
    const names = new Intl.DisplayNames('en', { type: 'currency' })
    return Intl.supportedValuesOf('currency')
        .map((code) => ({ value: code, label: `${names.of(code)} (${code})` }))
        .sort((a, b) => a.label.localeCompare(b.label, 'en'))
}
