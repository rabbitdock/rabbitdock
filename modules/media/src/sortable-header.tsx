import { ArrowDownIcon, ArrowUpDownIcon, ArrowUpIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { Sort, SortColumn } from './library-list'

interface SortableHeaderProps {
    column: SortColumn
    sort: Sort
    onSort(column: SortColumn): void
    className: string
    // For a column of numbers, whose label lines up with them on the right, with the arrow before it.
    alignRight?: boolean
    children: ReactNode
}

// The header of a column, which sorts the list by that column when clicked, like Finance's. Only the
// column the list is sorted by has aria-sort, which tells a screen reader the order, and an arrow
// that always shows. The others show theirs only under the pointer or the keyboard focus, in a space
// they always keep, so that the labels never move.
export function SortableHeader({ column, sort, onSort, className, alignRight = false, children }: SortableHeaderProps) {
    const active = sort.column === column
    const Arrow = active ? (sort.direction === 'ascending' ? ArrowUpIcon : ArrowDownIcon) : ArrowUpDownIcon
    return (
        <th aria-sort={active ? sort.direction : undefined} className={`${className} med:font-medium`}>
            <button
                type="button"
                onClick={() => onSort(column)}
                className={`med:group med:flex med:items-center med:gap-1 med:rounded-sm med:transition-colors med:hover:text-foreground med:focus-visible:ring-2 med:focus-visible:ring-ring med:focus-visible:outline-hidden${active ? ' med:text-foreground' : ''}${alignRight ? ' med:ml-auto med:flex-row-reverse' : ''}`}
            >
                {children}
                <Arrow className={`med:size-3.5 med:shrink-0${active ? '' : ' med:opacity-0 med:transition-opacity med:group-hover:opacity-60 med:group-focus-visible:opacity-60'}`} />
            </button>
        </th>
    )
}
