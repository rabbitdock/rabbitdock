import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Sort, SortColumn } from './sort'

interface SortableHeaderProps {
    column: SortColumn
    sort: Sort
    onSort(column: SortColumn): void
    className: string
    // For a column of numbers, whose label lines up with them on the right, with the arrow before it.
    alignRight?: boolean
    children: ReactNode
}

// The header of a column, which sorts the list by that column when clicked. Only the column the list
// is sorted by has aria-sort, which tells a screen reader the order. Its arrow points up from A to Z
// or from the smallest, and the other columns show an arrow both ways only under the pointer or the
// keyboard focus, in a space they always keep so the labels never move. The button is a block, as
// wide as its label, because a button that flows with the text sits on its baseline, which a row
// reversed for the columns on the right takes from the arrow instead of the label, raising those
// labels.
export function SortableHeader({ column, sort, onSort, className, alignRight = false, children }: SortableHeaderProps) {
    const active = sort.column === column
    const Arrow = active ? (sort.direction === 'ascending' ? ArrowUpIcon : ArrowDownIcon) : ArrowUpDownIcon
    return (
        <th aria-sort={active ? sort.direction : undefined} className={`${className} fin:font-medium`}>
            <button
                type="button"
                onClick={() => onSort(column)}
                className={`fin:group fin:flex fin:items-center fin:gap-1 fin:rounded-sm fin:transition-colors fin:hover:text-foreground fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden${active ? ' fin:text-foreground' : ''}${alignRight ? ' fin:ml-auto fin:flex-row-reverse' : ''}`}
            >
                {children}
                <Arrow
                    className={`fin:size-3.5 fin:shrink-0${active ? '' : ' fin:opacity-0 fin:transition-opacity fin:group-hover:opacity-60 fin:group-focus-visible:opacity-60'}`}
                />
            </button>
        </th>
    )
}
