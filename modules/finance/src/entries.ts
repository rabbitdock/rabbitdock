// The shape of an entry, which is income or a recurring expense, and the math on it, shared by the
// page and the backend.

// Up to R$ 10 million, so that a total of every entry stays a safe integer.
export const MAX_AMOUNT = 1_000_000_000

// The longest period, ten years.
export const MAX_MONTHS = 120

export type Kind = 'income' | 'expense'

// What the form edits, and what the page sends to update an entry, with its id.
export interface EntryFields {
    name: string
    // In cents, of reais for now, the only currency.
    amount: number
    // How many months each amount covers, 1 for monthly and 12 for yearly.
    months: number
}

// An entry keeps the kind it was created with.
export interface Entry extends EntryFields {
    id: number
    kind: Kind
}

// What the entries come to in a month and in a year, in cents, with each amount spread over the
// months it covers and the sums taken to the nearest cent once.
export function totals(entries: readonly EntryFields[]): { monthly: number; yearly: number } {
    let monthly = 0
    for (const { amount, months } of entries) monthly += amount / months
    return { monthly: Math.round(monthly), yearly: Math.round(monthly * 12) }
}

// Reads an amount typed in reais, like 44,90, 44.90, 1.234,56 or 44, as cents. A dot followed by
// three digits groups thousands, so 1.000 is a thousand reais, and after such groups only a comma
// starts the cents. Returns null for anything else, like 44 90.
export function parseAmount(text: string): number | null {
    const match = /^(?:(\d{1,3}(?:\.\d{3})+)(?:,(\d{1,2}))?|(\d+)(?:[.,](\d{1,2}))?)$/.exec(text.trim().replace(/^R\$\s*/, ''))
    if (!match) return null
    const [, grouped, groupedCents, plain, plainCents] = match
    return Number((grouped ?? plain)!.replaceAll('.', '')) * 100 + Number((groupedCents ?? plainCents ?? '').padEnd(2, '0'))
}

// The way the form shows an amount, which parseAmount reads back.
export function amountText(cents: number): string {
    return (cents / 100).toFixed(2).replace('.', ',')
}
