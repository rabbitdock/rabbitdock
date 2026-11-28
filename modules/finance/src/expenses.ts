// The shape of an expense and the math on it, shared by the page and the backend.

// Up to R$ 10 million, so that a total of every expense stays a safe integer.
export const MAX_AMOUNT = 1_000_000_000

// The longest period, ten years.
export const MAX_MONTHS = 120

// What the page sends to create or update an expense.
export interface ExpenseFields {
    name: string
    // In cents, of reais for now, the only currency.
    amount: number
    // How many months each charge pays for, 1 for monthly and 12 for yearly.
    months: number
}

export interface Expense extends ExpenseFields {
    id: number
}

// What the expenses cost in a month and in a year, in cents, with each amount spread over the
// months it pays for and the sums taken to the nearest cent once.
export function totals(expenses: readonly ExpenseFields[]): { monthly: number; yearly: number } {
    let monthly = 0
    for (const { amount, months } of expenses) monthly += amount / months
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
