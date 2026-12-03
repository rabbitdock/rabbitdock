// The investments that Finance follows, like a CDB, from the balances that the user reads in the
// bank's app and types in, which are the source of truth. The balance of a day includes every
// contribution and withdrawal of that day. Shared by the page and the backend.

// A date is a day where the user is, written YYYY-MM-DD.
export interface Balance {
    id: number
    date: string
    // In ten-thousandths of the currency, see AMOUNT_SCALE in entries.ts.
    amount: number
}

export type MovementKind = 'contribution' | 'withdrawal'

export interface Movement {
    id: number
    date: string
    kind: MovementKind
    // Above zero, whichever way the money goes.
    amount: number
}

// Its balances and movements come by date.
export interface Investment {
    id: number
    name: string
    balances: Balance[]
    movements: Movement[]
}

// What an investment gained from one balance to the next, beyond the money that went in or came out
// in between, over the days between them, however many the user skipped.
export interface Period {
    from: Balance
    to: Balance
    days: number
    return: number
}

// The periods between each balance and the one before it. The first balance is where following the
// investment starts, with no period before it. A movement counts in the period whose last day is the
// first balance on or after it, since that balance includes it, so a movement before the first
// balance, which the first balance already holds, counts in none, and neither does one after the
// last balance, until a balance includes it.
export function periods(balances: readonly Balance[], movements: readonly Movement[]): Period[] {
    const sorted = balances.toSorted((a, b) => a.date.localeCompare(b.date))
    return sorted.slice(1).map((to, index) => {
        const from = sorted[index]!
        const moved = movements
            .filter((movement) => movement.date > from.date && movement.date <= to.date)
            .reduce((sum, movement) => sum + (movement.kind === 'contribution' ? movement.amount : -movement.amount), 0)
        return { from, to, days: daysBetween(from.date, to.date), return: to.amount - from.amount - moved }
    })
}

// The movements after the last balance, which no balance includes yet, so that the returns leave
// them out until the user updates the balance. None without a balance, which has no returns.
export function afterLastBalance(balances: readonly Balance[], movements: readonly Movement[]): Movement[] {
    const last = balances.map((balance) => balance.date).toSorted().at(-1)
    return last ? movements.filter((movement) => movement.date > last) : []
}

// What the investment gained since its first balance.
export function totalReturn(list: readonly Period[]): number {
    return list.reduce((sum, period) => sum + period.return, 0)
}

// What the investment gained in a month, written YYYY-MM, from the periods that end in it, or
// undefined when none does. A period that started in the month before goes whole to the month it
// ends in, since splitting it would make up what each day gained.
export function monthReturn(list: readonly Period[], month: string): number | undefined {
    const inMonth = list.filter((period) => period.to.date.startsWith(`${month}-`))
    return inMonth.length > 0 ? totalReturn(inMonth) : undefined
}

export function daysBetween(from: string, to: string): number {
    return (dayNumber(to) - dayNumber(from)) / 86_400_000
}

// Today where the user is.
export function today(now = new Date()): string {
    return [now.getFullYear(), now.getMonth() + 1, now.getDate()].map((part) => String(part).padStart(2, '0')).join('-')
}

// Whether a value is a day that exists, written YYYY-MM-DD. A day that does not exist, like
// 2026-02-30, moves to another, which writes differently, and so does text written another way.
export function isDate(value: unknown): value is string {
    if (typeof value !== 'string') return false
    const time = dayNumber(value)
    return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value
}

// A day the way the locale writes it, like 29 de nov. de 2026 in Brazil.
export function formatDate(date: string, locale: string): string {
    return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC', numberingSystem: 'latn' }).format(dayNumber(date))
}

// The day as a moment in UTC, which has no changes of the clock, so that days are all as long.
function dayNumber(date: string): number {
    const [year, month, day] = date.split('-').map(Number) as [number, number, number]
    return Date.UTC(year, month - 1, day)
}
