import './index.css'
import type { ModulePageProps } from '@rabbitdock/contract'
import { Button, Dialog, DialogContent } from '@rabbitdock/ui'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { formatMoney, formatPeriod } from './format'
import { ExpenseForm } from './expense-form'
import type { Expense } from './expenses'
import { DEFAULT_SORT, nextSort, sortExpenses, type Sort, type SortColumn } from './sort'
import { SortableHeader } from './sortable-header'
import { Summary } from './summary'

// Every column but the last keeps a gap to the next one. Amounts and periods stay on one line, so
// the name takes the wrapping.
const CELL = 'fin:py-2 fin:pr-6'
const SHORT_CELL = `${CELL} fin:whitespace-nowrap`
const LAST_CELL = 'fin:py-2 fin:whitespace-nowrap'

// Sums up the expenses and lists them, by name until the header of another column sorts them by
// that column. The name of each opens it in a dialog for editing.
export default function FinancePage({ backend }: ModulePageProps) {
    const [expenses, setExpenses] = useState<Expense[]>()
    const [error, setError] = useState('')
    const [sort, setSort] = useState<Sort>(DEFAULT_SORT)
    // The expense in the dialog, null for a new one, or undefined while the dialog is closed.
    const [editing, setEditing] = useState<Expense | null>()
    // While the form waits for the backend, the dialog stays open, so that closing it never looks
    // like it stopped a save that still happens.
    const [saving, setSaving] = useState(false)
    const titleId = useId()
    const opener = useRef<HTMLElement | null>(null)
    const addButton = useRef<HTMLButtonElement>(null)

    const load = useCallback(
        () =>
            backend.call('list').then(
                (result) => {
                    setExpenses(result as Expense[])
                    setError('')
                },
                (reason: Error) => setError(reason.message),
            ),
        [backend],
    )
    useEffect(() => {
        void load()
    }, [load])

    function open(expense: Expense | null, button: HTMLElement) {
        opener.current = button
        setEditing(expense)
    }

    // The list reloads before the dialog closes, so that a deleted expense is gone by the time
    // focus goes back, and focus goes to the add button instead of its missing name.
    async function done() {
        await load()
        setEditing(undefined)
    }

    const sortBy = (column: SortColumn) => setSort((current) => nextSort(current, column))
    const rows = sortExpenses(expenses ?? [], sort)

    return (
        <section className="fin:grid fin:gap-4 fin:p-6">
            <div className="fin:flex fin:items-center fin:justify-between fin:gap-4">
                <h2 id={titleId} className="fin:text-lg fin:font-semibold">
                    Recurring expenses
                </h2>
                <Button ref={addButton} variant="primary" onClick={(event) => open(null, event.currentTarget)}>
                    Add expense
                </Button>
            </div>
            {error && <p role="alert">Could not load the recurring expenses: {error}</p>}
            {!error && expenses === undefined && (
                <p role="status" className="fin:text-muted-foreground">
                    Loading recurring expenses...
                </p>
            )}
            {expenses?.length === 0 && <p className="fin:text-muted-foreground">No recurring expenses yet.</p>}
            {rows.length > 0 && (
                <>
                    <Summary expenses={rows} />
                    {/* In a narrow window the list scrolls on its own, instead of the whole page. */}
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
                                    <SortableHeader column="months" sort={sort} onSort={sortBy} className={LAST_CELL}>
                                        Period
                                    </SortableHeader>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((row) => (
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
                                        <td className={`${SHORT_CELL} fin:text-right fin:tabular-nums`}>{formatMoney(row.amount)}</td>
                                        <td className={LAST_CELL}>{formatPeriod(row.months)}</td>
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                </>
            )}
            {/* A click outside would close the dialog and lose what was typed, so only Escape and
                the close button close it, and not during a save. */}
            <Dialog open={editing !== undefined} onOpenChange={(isOpen) => !isOpen && !saving && setEditing(undefined)} disablePointerDismissal>
                <DialogContent
                    className="fin:sm:max-w-md"
                    finalFocus={() => (opener.current?.isConnected ? opener.current : addButton.current)}
                >
                    {editing !== undefined && (
                        <ExpenseForm key={editing?.id ?? 'new'} expense={editing} backend={backend} onSaving={setSaving} onDone={done} />
                    )}
                </DialogContent>
            </Dialog>
        </section>
    )
}
