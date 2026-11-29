import { Button } from '@rabbitdock/ui'
import { useId, useRef, useState } from 'react'
import { totals, type Entry } from './entries'
import { formatPeriod } from './format'
import type { Money } from './money'
import { DEFAULT_SORT, nextSort, sortEntries, type Sort, type SortColumn } from './sort'
import { SortableHeader } from './sortable-header'

// Every column but the last keeps a gap to the next one. Amounts and periods stay on one line, so
// the name takes the wrapping.
const CELL = 'fin:py-2 fin:pr-6'
const SHORT_CELL = `${CELL} fin:whitespace-nowrap`
const LAST_CELL = 'fin:py-2 fin:whitespace-nowrap'

interface EntrySectionProps {
    title: string
    addLabel: string
    emptyText: string
    entries: Entry[]
    money: Money
    // Called with the entry to edit, or null for a new one, the button that asked for it and the
    // add button, which gets the focus back if that button is gone when the dialog closes.
    onOpen(entry: Entry | null, opener: HTMLElement, fallback: HTMLElement | null): void
}

// The income or the recurring expenses, by name until the header of another column sorts them by
// that column. The name of each opens it for editing.
export function EntrySection({ title, addLabel, emptyText, entries, money, onOpen }: EntrySectionProps) {
    const [sort, setSort] = useState<Sort>(DEFAULT_SORT)
    const titleId = useId()
    const addButton = useRef<HTMLButtonElement>(null)
    const sortBy = (column: SortColumn) => setSort((current) => nextSort(current, column))
    const open = (entry: Entry | null, opener: HTMLElement) => onOpen(entry, opener, addButton.current)
    const rows = sortEntries(entries, sort)

    return (
        <section aria-labelledby={titleId} className="fin:grid fin:gap-4">
            <div className="fin:flex fin:items-center fin:justify-between fin:gap-4">
                <h2 id={titleId} className="fin:text-lg fin:font-semibold">
                    {title}
                </h2>
                <Button ref={addButton} variant="primary" onClick={(event) => open(null, event.currentTarget)}>
                    {addLabel}
                </Button>
            </div>
            {rows.length === 0 ? (
                <p className="fin:text-muted-foreground">{emptyText}</p>
            ) : (
                // In a narrow window the list scrolls on its own, instead of the whole page.
                <div className="fin:overflow-x-auto">
                    <table aria-labelledby={titleId} className="fin:w-full fin:text-sm">
                        <thead className="fin:text-left fin:text-muted-foreground">
                            <tr className="fin:border-b fin:border-border">
                                <SortableHeader column="name" sort={sort} onSort={sortBy} className={CELL}>
                                    Name
                                </SortableHeader>
                                <SortableHeader column="amount" sort={sort} onSort={sortBy} className={SHORT_CELL} alignRight>
                                    Amount
                                </SortableHeader>
                                <SortableHeader column="months" sort={sort} onSort={sortBy} className={SHORT_CELL}>
                                    Period
                                </SortableHeader>
                                <SortableHeader column="monthly" sort={sort} onSort={sortBy} className={SHORT_CELL} alignRight>
                                    Per month
                                </SortableHeader>
                                <SortableHeader column="yearly" sort={sort} onSort={sortBy} className={LAST_CELL} alignRight>
                                    Per year
                                </SortableHeader>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => {
                                // Each row rounds on its own, while the summary rounds the sum, so a
                                // sum of the rows can differ from it by the smallest unit.
                                const { monthly, yearly } = totals([row], money.digits)
                                return (
                                    <tr key={row.id} className="fin:border-b fin:border-border">
                                        <td className={CELL}>
                                            <button
                                                type="button"
                                                aria-label={`Edit ${row.name}`}
                                                className="fin:rounded-sm fin:text-left fin:underline-offset-2 fin:hover:underline fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden"
                                                onClick={(event) => open(row, event.currentTarget)}
                                            >
                                                {row.name}
                                            </button>
                                        </td>
                                        <td className={`${SHORT_CELL} fin:text-right fin:tabular-nums`}>{money.format(row.amount)}</td>
                                        <td className={SHORT_CELL}>{formatPeriod(row.months)}</td>
                                        <td className={`${SHORT_CELL} fin:text-right fin:tabular-nums`}>{money.format(monthly)}</td>
                                        <td className={`${LAST_CELL} fin:text-right fin:tabular-nums`}>{money.format(yearly)}</td>
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    )
}
