import { describe, expect, it } from 'vitest'
import type { Entry } from './entries'
import { DEFAULT_SORT, nextSort, sortEntries, type Sort } from './sort'

const bike: Entry = { id: 1, kind: 'expense', name: 'Bike checkup', amount: 1_500_000, months: 6, excluded: false }
const domain: Entry = { id: 2, kind: 'expense', name: 'Domain', amount: 400_000, months: 12, excluded: false }
const netflix: Entry = { id: 3, kind: 'expense', name: 'Netflix', amount: 449_000, months: 1, excluded: false }
const dentist: Entry = { id: 4, kind: 'expense', name: 'Dentist', amount: 449_000, months: 6, excluded: false }
const otherNetflix: Entry = { id: 5, kind: 'expense', name: 'Netflix', amount: 449_000, months: 1, excluded: false }

// Sorts the list and the list backwards, which must give the same order, and returns the names
// with the ids.
function sorted(entries: Entry[], sort: Sort): string[] {
    const forward = sortEntries(Object.freeze([...entries]), sort)
    expect(sortEntries(Object.freeze(entries.toReversed()), sort)).toEqual(forward)
    return forward.map(({ id, name }) => `${name} ${id}`)
}

describe('nextSort', () => {
    it('starts by name from A to Z, which a click on Name turns around and a second click turns back', () => {
        const turned = nextSort(DEFAULT_SORT, 'name')
        expect(turned).toEqual({ column: 'name', direction: 'descending' })
        expect(nextSort(turned, 'name')).toEqual({ column: 'name', direction: 'ascending' })
    })

    it('starts a column of numbers from the largest and turns it around on a second click', () => {
        const amount = nextSort(DEFAULT_SORT, 'amount')
        expect(amount).toEqual({ column: 'amount', direction: 'descending' })
        expect(nextSort(amount, 'amount')).toEqual({ column: 'amount', direction: 'ascending' })
        expect(nextSort({ column: 'amount', direction: 'ascending' }, 'months')).toEqual({ column: 'months', direction: 'descending' })
    })

    it('starts the names from A to Z when coming from another column, whatever its direction', () => {
        expect(nextSort({ column: 'amount', direction: 'descending' }, 'name')).toEqual(DEFAULT_SORT)
        expect(nextSort({ column: 'months', direction: 'ascending' }, 'name')).toEqual(DEFAULT_SORT)
    })
})

describe('sortEntries', () => {
    const all = [bike, domain, netflix, dentist]

    it('sorts by name either way', () => {
        expect(sorted(all, DEFAULT_SORT)).toEqual(['Bike checkup 1', 'Dentist 4', 'Domain 2', 'Netflix 3'])
        expect(sorted(all, { column: 'name', direction: 'descending' })).toEqual(['Netflix 3', 'Domain 2', 'Dentist 4', 'Bike checkup 1'])
    })

    it('sorts by amount and by period either way, with ties by name from A to Z', () => {
        expect(sorted(all, { column: 'amount', direction: 'descending' })).toEqual(['Bike checkup 1', 'Dentist 4', 'Netflix 3', 'Domain 2'])
        expect(sorted(all, { column: 'amount', direction: 'ascending' })).toEqual(['Domain 2', 'Dentist 4', 'Netflix 3', 'Bike checkup 1'])
        expect(sorted(all, { column: 'months', direction: 'descending' })).toEqual(['Domain 2', 'Bike checkup 1', 'Dentist 4', 'Netflix 3'])
        expect(sorted(all, { column: 'months', direction: 'ascending' })).toEqual(['Netflix 3', 'Bike checkup 1', 'Dentist 4', 'Domain 2'])
    })

    it('sorts by what each entry comes to in a month, and the same by what it comes to in a year', () => {
        // In a month, Netflix 44.90, Bike checkup 25.00, Dentist 7.48 and Domain 3.33.
        const byMonth = ['Netflix 3', 'Bike checkup 1', 'Dentist 4', 'Domain 2']
        expect(sorted(all, { column: 'monthly', direction: 'descending' })).toEqual(byMonth)
        expect(sorted(all, { column: 'monthly', direction: 'ascending' })).toEqual(byMonth.toReversed())
        expect(sorted(all, { column: 'yearly', direction: 'descending' })).toEqual(byMonth)
        expect(sorted(all, { column: 'yearly', direction: 'ascending' })).toEqual(byMonth.toReversed())
        // 30.00 every 3 months and 10.00 a month tie, so the names decide.
        const quarterly: Entry = { id: 6, kind: 'expense', name: 'Alarm', amount: 300_000, months: 3, excluded: false }
        const monthly: Entry = { id: 7, kind: 'expense', name: 'Cloud', amount: 100_000, months: 1, excluded: false }
        expect(sorted([monthly, quarterly], { column: 'monthly', direction: 'descending' })).toEqual(['Alarm 6', 'Cloud 7'])
    })

    it('keeps entries with the same name in the order they were added, whatever the direction', () => {
        for (const direction of ['ascending', 'descending'] as const) {
            expect(sorted([netflix, otherNetflix], { column: 'name', direction })).toEqual(['Netflix 3', 'Netflix 5'])
            expect(sorted([netflix, otherNetflix], { column: 'amount', direction })).toEqual(['Netflix 3', 'Netflix 5'])
        }
    })
})
