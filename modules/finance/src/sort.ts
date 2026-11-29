import type { Entry } from './entries'

// The columns a list sorts by, named after the field each one shows, and the two that show what an
// entry comes to in a month and in a year.
export type SortColumn = 'name' | 'amount' | 'months' | 'monthly' | 'yearly'

// What each column of numbers sorts by. A year is twelve months for every entry, so what an entry
// comes to in a month sorts both of those columns.
const perMonth = (entry: Entry) => entry.amount / entry.months
const NUMBERS: Record<Exclude<SortColumn, 'name'>, (entry: Entry) => number> = {
    amount: (entry) => entry.amount,
    months: (entry) => entry.months,
    monthly: perMonth,
    yearly: perMonth,
}
// Named like the values of aria-sort, which the header of the column takes.
export type SortDirection = 'ascending' | 'descending'

export interface Sort {
    column: SortColumn
    direction: SortDirection
}

export const DEFAULT_SORT: Sort = { column: 'name', direction: 'ascending' }

// The sort after a click on the header of a column. A second click on the same column turns the
// order around. Another column starts from A to Z for names and from the largest for numbers, which
// puts the largest amounts first.
export function nextSort(current: Sort, column: SortColumn): Sort {
    if (current.column === column) return { column, direction: current.direction === 'ascending' ? 'descending' : 'ascending' }
    return { column, direction: column === 'name' ? 'ascending' : 'descending' }
}

// A sorted copy. Entries that tie on the column follow by name, and those with the same name in the
// order they were added, so the order never depends on the order they came in.
export function sortEntries(entries: readonly Entry[], { column, direction }: Sort): Entry[] {
    const sign = direction === 'ascending' ? 1 : -1
    const compare = column === 'name' ? byName : (a: Entry, b: Entry) => NUMBERS[column](a) - NUMBERS[column](b)
    return entries.toSorted((a, b) => sign * compare(a, b) || byName(a, b) || a.id - b.id)
}

function byName(a: Entry, b: Entry): number {
    return a.name.localeCompare(b.name)
}
