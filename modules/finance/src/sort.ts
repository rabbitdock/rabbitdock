import type { Expense } from './expenses'

// The columns the list sorts by, named after the field each one shows.
export type SortColumn = 'name' | 'amount' | 'months'
// Named like the values of aria-sort, which the header of the column takes.
export type SortDirection = 'ascending' | 'descending'

export interface Sort {
    column: SortColumn
    direction: SortDirection
}

export const DEFAULT_SORT: Sort = { column: 'name', direction: 'ascending' }

// The sort after a click on the header of a column. A second click on the same column turns the
// order around. Another column starts from A to Z for names and from the largest for numbers, which
// puts the most expensive expenses first.
export function nextSort(current: Sort, column: SortColumn): Sort {
    if (current.column === column) return { column, direction: current.direction === 'ascending' ? 'descending' : 'ascending' }
    return { column, direction: column === 'name' ? 'ascending' : 'descending' }
}

// A sorted copy. Expenses that tie on the column follow by name, and those with the same name in the
// order they were added, so the order never depends on the order they came in.
export function sortExpenses(expenses: readonly Expense[], { column, direction }: Sort): Expense[] {
    const sign = direction === 'ascending' ? 1 : -1
    const compare = column === 'name' ? byName : (a: Expense, b: Expense) => a[column] - b[column]
    return expenses.toSorted((a, b) => sign * compare(a, b) || byName(a, b) || a.id - b.id)
}

function byName(a: Expense, b: Expense): number {
    return a.name.localeCompare(b.name)
}
