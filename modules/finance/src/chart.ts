// The arithmetic of the chart of an investment's balance, apart from its drawing, see
// balance-chart.tsx.
import { daysBetween } from './investments'


const DAY_STEPS = [1, 2, 7, 14]
// Whole months, and then whole years.
const MONTH_STEPS = [1, 2, 3, 6, 12, 24, 60, 120]

// How far back the chart goes, a month, three months, a year or all the way.
export type ChartRange = '1M' | '3M' | '1Y' | 'All'
const RANGE_MONTHS: Record<ChartRange, number | undefined> = { '1M': 1, '3M': 3, '1Y': 12, All: undefined }

// The first day a range shows, as many months before today on the same day of the month, or on the
// last day of a month too short for it, or undefined for all of them.
export function rangeStart(range: ChartRange, today: string): string | undefined {
    const months = RANGE_MONTHS[range]
    if (months === undefined) return undefined
    const index = Number(today.slice(0, 4)) * 12 + Number(today.slice(5, 7)) - 1 - months
    const year = Math.floor(index / 12)
    const month = (index % 12) + 1
    const lastDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
    return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(Math.min(Number(today.slice(8)), lastDay)).padStart(2, '0')}`
}

// The room the line has, in pixels from the top left corner.
export interface Box {
    left: number
    right: number
    top: number
    bottom: number
}

// Where a date and an amount go in the box. A date goes across by how many days it comes after the
// first date, so that the days the user skipped keep their room, and an amount goes up between the
// lowest and the highest value of the axis.
export function chartScale(first: string, last: string, low: number, high: number, box: Box) {
    const days = daysBetween(first, last)
    return {
        x: (date: string) => box.left + ((box.right - box.left) * daysBetween(first, date)) / days,
        y: (amount: number) => box.bottom - ((box.bottom - box.top) * (amount - low)) / (high - low),
    }
}

// The values of the value axis, about count of them, at a round step of 1, 2 or 5 times a power of
// ten, never below finest, the smallest amount the currency writes, like a cent, from the step at or
// below the lowest amount to the step at or above the highest, and at least two.
export function valueTicks(lowest: number, highest: number, count: number, finest: number): number[] {
    const rough = Math.max((highest - lowest) / (count - 1), finest)
    const power = 10 ** Math.floor(Math.log10(rough))
    const step = [1, 2, 5, 10].map((times) => times * power).find((candidate) => candidate >= rough)!
    const first = Math.floor(lowest / step) * step
    const last = Math.max(Math.ceil(highest / step) * step, first + step)
    return Array.from({ length: (last - first) / step + 1 }, (_, index) => first + index * step)
}

// The dates of the date axis, at most count of them, from the first date to the last. Every day or
// every few days while they fit, counted back from the last date, the latest balance, which so
// always has its date on the axis, and then the first days of every
// month or every few months, or of every year or every few years. When none of those fits, or no
// first of a month falls between the dates, just the two dates.
export function dateTicks(first: string, last: string, count: number): { dates: string[]; byMonth: boolean } {
    const days = daysBetween(first, last)
    for (const step of DAY_STEPS) {
        const length = Math.floor(days / step) + 1
        if (length <= count) return { dates: Array.from({ length }, (_, index) => addDays(last, (index + 1 - length) * step)), byMonth: false }
    }
    const choices = MONTH_STEPS.map((step) => monthStarts(first, last, step))
    const dates = choices.find((choice) => choice.length > 0 && choice.length <= count)
    return dates ? { dates, byMonth: true } : { dates: [first, last], byMonth: false }
}

// A date of the date axis the way the locale writes it, with its month and day, or with its month
// and year when the axis goes by month.
export function formatTick(date: string, byMonth: boolean, locale: string): string {
    const parts: Intl.DateTimeFormatOptions = byMonth ? { month: 'short', year: 'numeric' } : { month: 'short', day: 'numeric' }
    return new Intl.DateTimeFormat(locale, { ...parts, timeZone: 'UTC', numberingSystem: 'latn' }).format(Date.parse(date))
}

// The index of the position closest to a point, the first one of two as close.
export function nearest(positions: readonly number[], point: number): number {
    return positions.reduce((best, position, index) => (Math.abs(position - point) < Math.abs(positions[best]! - point) ? index : best), 0)
}

// A date-only ISO date is midnight in UTC, which has no changes of the clock.
function addDays(date: string, days: number): string {
    return new Date(Date.parse(date) + days * 86_400_000).toISOString().slice(0, 10)
}

// The first days of the months from the first date to the last whose number of months since year
// zero is a multiple of step, so that a step of three months falls on January, April, July and
// October, and a step of a year on January.
function monthStarts(first: string, last: string, step: number): string[] {
    const month = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1
    const dates: string[] = []
    for (let index = month(first); index <= month(last); index++) {
        const date = `${String(Math.floor(index / 12)).padStart(4, '0')}-${String((index % 12) + 1).padStart(2, '0')}-01`
        if (index % step === 0 && date >= first) dates.push(date)
    }
    return dates
}
