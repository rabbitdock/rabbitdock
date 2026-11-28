import type { Period } from './subscriptions'

// Amounts are in reais, so they are written the Brazilian way on any system. Dates name the month in
// English, like the rest of the text, which leaves no doubt about which number is the day.
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const dates = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' })

export const PERIODS: Record<Period, string> = { monthly: 'Monthly', yearly: 'Yearly' }

export function formatMoney(cents: number): string {
    return money.format(cents / 100)
}

export function formatDate(date: string): string {
    const [year, month, day] = date.split('-').map(Number)
    return dates.format(new Date(year!, month! - 1, day!))
}
