import { Button } from '@rabbitdock/ui'
import { EyeIcon, EyeOffIcon, PlusIcon } from 'lucide-react'
import { useId, useRef, useState } from 'react'
import { EDIT_CELL, EditButton } from './edit-button'
import { totals, type Entry } from './entries'
import { formatPeriod } from './format'
import type { Money } from './money'
import { DEFAULT_SORT, nextSort, sortEntries, type Sort, type SortColumn } from './sort'
import { SortableHeader } from './sortable-header'

// Columns keep a gap between them and the card's padding at its edges. Amounts and periods stay on
// one line, in columns of the same width in both lists so that they line up, and the name takes the
// rest of the width and the wrapping.
const CELL = 'fin:px-3 fin:py-2.5'
const SHORT_CELL = `${CELL} fin:w-36 fin:whitespace-nowrap`
const LAST_CELL = 'fin:w-36 fin:py-2.5 fin:pr-3 fin:pl-3 fin:whitespace-nowrap'
// The eye, a little shorter than the text so the rows keep their height, in a column as narrow as
// it, which takes none of the spare width.
const EYE_CELL = 'fin:w-0 fin:py-1.5 fin:pr-0 fin:pl-3'

interface EntrySectionProps {
    title: string
    addLabel: string
    emptyText: string
    entries: Entry[]
    money: Money
    // Called with the entry to edit, or null for a new one, the button that asked for it and the
    // add button, which gets the focus back if that button is gone when the dialog closes.
    onOpen(entry: Entry | null, opener: HTMLElement, fallback: HTMLElement | null): void
    // Called to leave the entry out of the totals, or to count it again.
    onToggle(entry: Entry): void
}

// The income or the recurring expenses in a card, by name until the header of another column sorts
// them by that column. The name of each, and the pencil at the end of its row, open it for editing
// or deleting, see edit-button.tsx, and the eye before it leaves it out
// of the totals, greyed out, until it is clicked again. The eye stays faint until the pointer is on
// its row, except on a row left out.
export function EntrySection({ title, addLabel, emptyText, entries, money, onOpen, onToggle }: EntrySectionProps) {
    const [sort, setSort] = useState<Sort>(DEFAULT_SORT)
    const titleId = useId()
    const addButton = useRef<HTMLButtonElement>(null)
    const sortBy = (column: SortColumn) => setSort((current) => nextSort(current, column))
    const open = (entry: Entry | null, opener: HTMLElement) => onOpen(entry, opener, addButton.current)
    const rows = sortEntries(entries, sort)

    return (
        <section aria-labelledby={titleId} className="fin:rounded-lg fin:border fin:border-border">
            <div className="fin:flex fin:items-center fin:justify-between fin:gap-4 fin:py-3 fin:pr-3 fin:pl-5">
                <h3 id={titleId} className="fin:font-semibold">
                    {title}
                </h3>
                <Button ref={addButton} onClick={(event) => open(null, event.currentTarget)}>
                    <PlusIcon />
                    {addLabel}
                </Button>
            </div>
            {rows.length === 0 ? (
                <p className="fin:border-t fin:border-border fin:px-5 fin:py-8 fin:text-center fin:text-sm fin:text-muted-foreground">{emptyText}</p>
            ) : (
                // In a narrow window the list scrolls on its own, instead of the whole page.
                <div className="fin:overflow-x-auto fin:rounded-b-lg fin:border-t fin:border-border">
                    <table aria-labelledby={titleId} className="fin:w-full fin:text-sm">
                        <thead className="fin:bg-sidebar fin:text-left fin:text-xs fin:text-foreground/80">
                            <tr>
                                <th className={EYE_CELL}>
                                    <span className="fin:sr-only">In the totals</span>
                                </th>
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
                                <td aria-hidden className={EDIT_CELL} />
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => {
                                // Each row rounds on its own, while the summary rounds the sum, so a
                                // sum of the rows can differ from it by the smallest unit.
                                const { monthly, yearly } = totals([row], money.digits)
                                return (
                                    <tr
                                        key={row.id}
                                        className={`fin:group/row fin:border-t fin:border-border fin:transition-colors fin:hover:bg-accent/50${row.excluded ? ' fin:text-muted-foreground' : ''}`}
                                    >
                                        <td className={EYE_CELL}>
                                            <button
                                                type="button"
                                                aria-label={`Leave ${row.name} out of the totals`}
                                                aria-pressed={row.excluded}
                                                className={`fin:grid fin:size-7 fin:place-items-center fin:rounded-md fin:text-muted-foreground fin:transition fin:hover:bg-accent fin:hover:text-foreground fin:focus-visible:opacity-100 fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden${row.excluded ? '' : ' fin:opacity-40 fin:group-hover/row:opacity-100'}`}
                                                onClick={() => onToggle(row)}
                                            >
                                                {row.excluded ? <EyeOffIcon className="fin:size-4" /> : <EyeIcon className="fin:size-4" />}
                                            </button>
                                        </td>
                                        <td className={CELL}>
                                            <button
                                                type="button"
                                                aria-label={`Edit ${row.name}`}
                                                data-edit
                                                className="fin:rounded-sm fin:text-left fin:font-medium fin:underline-offset-2 fin:hover:underline fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden"
                                                onClick={(event) => open(row, event.currentTarget)}
                                            >
                                                {row.name}
                                            </button>
                                        </td>
                                        <td className={`${SHORT_CELL} fin:text-right fin:tabular-nums`}>{money.format(row.amount)}</td>
                                        <td className={`${SHORT_CELL} fin:text-muted-foreground`}>{formatPeriod(row.months)}</td>
                                        <td className={`${SHORT_CELL} fin:text-right fin:tabular-nums`}>{money.format(monthly)}</td>
                                        <td className={`${LAST_CELL} fin:text-right fin:tabular-nums`}>{money.format(yearly)}</td>
                                        <td className={EDIT_CELL}>
                                            <EditButton />
                                        </td>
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
