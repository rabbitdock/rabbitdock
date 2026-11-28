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

// True for a date that exists, written as YYYY-MM-DD, from the year 1000 on.
export function isDate(value: unknown): value is string {
    if (typeof value !== 'string' || !/^[1-9]\d{3}-\d{2}-\d{2}$/.test(value)) return false
    const [year, month, day] = parts(value)
    // A day that the month does not have rolls over into the next month, which changes the text.
    return new Date(Date.UTC(year, month - 1, day)).toISOString().startsWith(value)
}

// The computer's date, in its own time zone.
export function localDate(date = new Date()): string {
    return isoDate(date.getFullYear(), date.getMonth() + 1, date.getDate())
}

// The first charge on today or later. A charge on a day that a month does not have, like the 31st,
// falls on the last day of that month, and the month after goes back to the original day.
export function nextCharge(chargeDate: string, period: Period, today: string): string {
    // Anything else would come out as a date made of NaN.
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
    // The charge in today's month, or the last one before it for a yearly period, unless the first
    // charge is still to come. One step forward at most makes it today or later.
    let index = Math.max(0, Math.floor((todayYear * 12 + todayMonth - 1 - first) / step))
    if (charge(index) < today) index++
    return charge(index)
}

export type SubscriptionState =
    | { kind: 'active'; next: string }
    // Canceled, but still running until the charge it will no longer make.
    | { kind: 'ending'; endsOn: string }
    | { kind: 'ended'; endedOn: string }

// A canceled subscription makes no more charges and runs until the next one it would have made,
// which is the day of the cancellation itself when it falls on a charge day, because a cancellation
// on that day counts as made before the charge.
export function subscriptionState(subscription: SubscriptionFields, today: string): SubscriptionState {
    const { chargeDate, period, canceledOn } = subscription
    if (canceledOn === null) return { kind: 'active', next: nextCharge(chargeDate, period, today) }
    const endsOn = nextCharge(chargeDate, period, canceledOn)
    return endsOn > today ? { kind: 'ending', endsOn } : { kind: 'ended', endedOn: endsOn }
}

// The charge date to keep when the form gives a canceled subscription a new schedule. The form's date
// starts that schedule, but a cancellation before it would then count as made before the first
// charge, so the charge date goes back by whole periods to the last charge on or before the
// cancellation. It skips the charges that a shorter month moved to an earlier day, so that a
// schedule on the 31st stays on the 31st.
export function chargeOnOrBefore(next: string, period: Period, date: string): string {
    if (!isDate(next) || !isDate(date)) throw new Error(`Cannot find the charge before ${date} from ${next}`)
    const [year, month, day] = parts(next)
    const step = period === 'monthly' ? 1 : 12
    for (let months = year * 12 + month - 1; ; months -= step) {
        const chargeYear = Math.floor(months / 12)
        const chargeMonth = (months % 12) + 1
        if (day > daysInMonth(chargeYear, chargeMonth)) continue
        const charge = isoDate(chargeYear, chargeMonth, day)
        if (charge <= date) return charge
    }
}

// Up to R$ 10 million, so that a total of every subscription stays a safe integer.
export const MAX_AMOUNT = 1_000_000_000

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

function parts(date: string): [number, number, number] {
    const [year, month, day] = date.split('-').map(Number)
    return [year!, month!, day!]
}

function daysInMonth(year: number, month: number): number {
    return new Date(Date.UTC(year, month, 0)).getUTCDate()
}

function isoDate(year: number, month: number, day: number): string {
    // chargeOnOrBefore can go back past the year 1000, and a three-digit year would sort after it.
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`
}
