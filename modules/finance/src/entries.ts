// The shape of an entry, which is income or a recurring expense, and the math on it, shared by the
// page and the backend.

// Amounts are whole numbers of ten-thousandths of the currency, more decimals than any currency
// has, so that changing the currency keeps every amount as it was typed.
export const SCALE_DIGITS = 4
export const AMOUNT_SCALE = 10 ** SCALE_DIGITS

// Up to 10 billion, for the currencies whose unit is worth little, while what several of the
// largest come to in a year stays a safe integer.
export const MAX_AMOUNT = 10_000_000_000 * AMOUNT_SCALE

// The longest period, ten years.
export const MAX_MONTHS = 120

export type Kind = 'income' | 'expense'

// The currency of every amount, as its ISO code, and the format they are written in, as a locale, or
// null to follow the system's.
export interface Settings {
    currency: string | null
    locale: string | null
}

// What the form edits, and what the page sends to update an entry, with its id.
export interface EntryFields {
    name: string
    // In ten-thousandths of the currency, see AMOUNT_SCALE.
    amount: number
    // How many months each amount covers, 1 for monthly and 12 for yearly.
    months: number
}

// An entry keeps the kind it was created with.
export interface Entry extends EntryFields {
    id: number
    kind: Kind
    // Left out of the totals, while it stays in its list, to see what they come to without it.
    excluded: boolean
}

// What the entries come to in a month and in a year, with each amount spread over the months it
// covers and the sums taken once to the currency's smallest unit, given by its number of decimals.
export function totals(entries: readonly EntryFields[], digits: number): { monthly: number; yearly: number } {
    const unit = 10 ** (SCALE_DIGITS - digits)
    let monthly = 0
    for (const { amount, months } of entries) monthly += amount / months
    return { monthly: Math.round(monthly / unit) * unit, yearly: Math.round((monthly * 12) / unit) * unit }
}
