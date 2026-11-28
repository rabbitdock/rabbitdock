// The shape of a subscription and the date math, shared by the page and the backend. Dates travel
// as YYYY-MM-DD strings, which compare in order and carry no time zone.

export type Period = 'monthly' | 'yearly'

// What the page sends to create or update a subscription.
export interface SubscriptionFields {
    name: string
    // In cents, of reais for now, the only currency.
    amount: number
    period: Period
    // A day it charges on. The other charges follow it every month or every year.
    chargeDate: string
    // Free text, like the name of a card.
    paymentMethod: string
    // The day it was canceled, or null while it is active.
    canceledOn: string | null
}

export interface Subscription extends SubscriptionFields {
    id: number
}

// True for a date that exists, written as YYYY-MM-DD.
export function isDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
    const [year, month, day] = parts(value)
    const date = new Date(Date.UTC(year, month - 1, day))
    return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day
}

// The computer's date, in its own time zone.
export function localDate(date = new Date()): string {
    return isoDate(date.getFullYear(), date.getMonth() + 1, date.getDate())
}

// The first charge on today or later. A charge on a day that a month does not have, like the 31st,
// falls on the last day of that month, and the month after goes back to the original day.
export function nextCharge(chargeDate: string, period: Period, today: string): string {
    // With anything else the math gives NaN, and the loop below would never end.
    if (!isDate(chargeDate) || !isDate(today)) throw new Error(`Cannot find the next charge from ${chargeDate} on ${today}`)
    const [year, month, day] = parts(chargeDate)
    const [todayYear, todayMonth] = parts(today)
    const step = period === 'monthly' ? 1 : 12
    const first = year * 12 + month - 1
    const charge = (index: number) => {
        const months = first + index * step
        const chargeYear = Math.floor(months / 12)
        const chargeMonth = (months % 12) + 1
        return isoDate(chargeYear, chargeMonth, Math.min(day, daysInMonth(chargeYear, chargeMonth)))
    }
    // Starts at the charge in today's month or just before it, so the loop runs at most twice.
    let index = Math.max(0, Math.floor((todayYear * 12 + todayMonth - 1 - first) / step))
    while (charge(index) < today) index++
    return charge(index)
}

function parts(date: string): [number, number, number] {
    const [year, month, day] = date.split('-').map(Number)
    return [year!, month!, day!]
}

function daysInMonth(year: number, month: number): number {
    return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function isoDate(year: number, month: number, day: number): string {
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}
