// What investments gained in percent, by the Modified Dietz method, and their sum as one portfolio.
// The money they gained stays as investments.ts counts it, in whole ten-thousandths, and only the
// percent is a fraction, which the page rounds when it writes it.
import { daysBetween, totalReturn, type Investment, type Movement, type Period } from './investments'

// What an investment gained over a stretch from one of its balances to a later one, and its capital
// times the days it was at work there, the starting balance for every day of the stretch and each
// movement in it from its day to the end, a withdrawal as less capital. The capital divided by the
// days of the stretch is what the Modified Dietz method divides the return by.
export interface Measure {
    from: string
    to: string
    return: number
    capitalDays: number
}

// What one or more investments gained over their stretches together, and that as a fraction of the
// capital at work on average from the earliest start to the latest end, undefined when that capital
// is not above zero. An investment that started later adds capital only from its start, like a
// contribution to the portfolio on that day. Estimated when the stretches end on different days,
// since an investment updated earlier says nothing of the days after.
export interface Combined {
    from: string
    to: string
    return: number
    rate: number | undefined
    estimated: boolean
    // How many investments it counts.
    count: number
}

// The measure of a run of consecutive periods of one investment, or undefined for none. A movement
// counts in the stretch the way it counts in its periods, after the first balance, and one on the
// last day or after it was at work for no day of the stretch.
export function measure(list: readonly Period[], movements: readonly Movement[]): Measure | undefined {
    if (list.length === 0) return undefined
    const first = list[0]!
    const last = list.at(-1)!
    const from = first.from.date
    const to = last.to.date
    const moved = movements
        .filter((movement) => movement.date > from)
        .reduce((sum, movement) => sum + (movement.kind === 'contribution' ? movement.amount : -movement.amount) * Math.max(daysBetween(movement.date, to), 0), 0)
    return { from, to, return: totalReturn(list), capitalDays: first.from.amount * daysBetween(from, to) + moved }
}

// The measures together, or undefined when there are none.
export function combine(measures: readonly (Measure | undefined)[]): Combined | undefined {
    const present = measures.filter((item) => item !== undefined)
    if (present.length === 0) return undefined
    const from = present.map((item) => item.from).toSorted()[0]!
    const to = present.map((item) => item.to).toSorted().at(-1)!
    const gained = present.reduce((sum, item) => sum + item.return, 0)
    const capital = present.reduce((sum, item) => sum + item.capitalDays, 0) / daysBetween(from, to)
    return { from, to, return: gained, rate: capital > 0 ? gained / capital : undefined, estimated: new Set(present.map((item) => item.to)).size > 1, count: present.length }
}

// The periods that end in a month, written YYYY-MM. A period that started in the month before goes
// whole to the month it ends in, since splitting it would make up what each day gained, so a month's
// stretch may start in the month before, which the page says.
export function monthPeriods(list: readonly Period[], month: string): Period[] {
    return list.filter((period) => period.to.date.startsWith(`${month}-`))
}

// A point of the portfolio's balance, on a day that some investment has a balance of. Every
// investment that started by then counts with its balance of that day, or with the last one it has
// before, which carried says, since that is a balance known earlier and not one of that day.
export interface PortfolioPoint {
    date: string
    amount: number
    carried: { name: string; date: string }[]
}

// The balance of all the investments on every day that one of them has a balance of, by date.
export function portfolioSeries(investments: readonly Investment[]): PortfolioPoint[] {
    const dates = [...new Set(investments.flatMap((investment) => investment.balances.map((balance) => balance.date)))].toSorted()
    const sorted = investments.map((investment) => ({ name: investment.name, balances: investment.balances.toSorted((a, b) => a.date.localeCompare(b.date)), next: 0 }))
    return dates.map((date) => {
        const point: PortfolioPoint = { date, amount: 0, carried: [] }
        for (const investment of sorted) {
            while (investment.next < investment.balances.length && investment.balances[investment.next]!.date <= date) investment.next++
            const known = investment.balances[investment.next - 1]
            if (!known) continue
            point.amount += known.amount
            if (known.date !== date) point.carried.push({ name: investment.name, date: known.date })
        }
        return point
    })
}
