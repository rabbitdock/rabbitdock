import { useId } from 'react'
import { formatMoney } from './format'
import { totals, type Expense } from './expenses'

// What the expenses cost in a month and in a year.
export function Summary({ expenses }: { expenses: Expense[] }) {
    const { monthly, yearly } = totals(expenses)
    return (
        <div className="fin:grid fin:grid-cols-2 fin:gap-4">
            <Total label="Monthly total" cents={monthly} />
            <Total label="Yearly total" cents={yearly} />
        </div>
    )
}

function Total({ label, cents }: { label: string; cents: number }) {
    const id = useId()
    return (
        <section aria-labelledby={id} className="fin:grid fin:gap-1 fin:rounded-lg fin:border fin:border-border fin:p-4">
            <h3 id={id} className="fin:text-sm fin:text-muted-foreground">
                {label}
            </h3>
            <p className="fin:text-2xl fin:font-semibold fin:tabular-nums">{formatMoney(cents)}</p>
        </section>
    )
}
