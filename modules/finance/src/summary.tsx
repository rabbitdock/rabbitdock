import { useId } from 'react'
import { totals, type Entry } from './entries'
import { formatMoney } from './format'

type Sums = ReturnType<typeof totals>

// What comes in, what goes out and what is left over, in a month and in a year. What is left over
// subtracts the sums as they show, so the three always add up on screen.
export function Summary({ income, expenses }: { income: Entry[]; expenses: Entry[] }) {
    const titleId = useId()
    const earned = totals(income)
    const spent = totals(expenses)
    const left = { monthly: earned.monthly - spent.monthly, yearly: earned.yearly - spent.yearly }
    return (
        // Each sum takes a column while there is room, and they stack in a narrow window.
        <section aria-labelledby={titleId} className="fin:grid fin:grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] fin:gap-4">
            <h2 id={titleId} className="fin:sr-only">
                Summary
            </h2>
            <Total label="Income" sums={earned} />
            <Total label="Expenses" sums={spent} />
            <Total label="Left over" sums={left} />
        </section>
    )
}

function Total({ label, sums }: { label: string; sums: Sums }) {
    const id = useId()
    return (
        <div role="group" aria-labelledby={id} className="fin:grid fin:content-start fin:gap-1 fin:rounded-lg fin:border fin:border-border fin:p-4">
            <h3 id={id} className="fin:text-sm fin:text-muted-foreground">
                {label}
            </h3>
            <p className="fin:grid">
                <span className="fin:text-2xl fin:font-semibold fin:tabular-nums">{formatMoney(sums.monthly)}</span>{' '}
                <span className="fin:text-sm fin:text-muted-foreground">per month</span>
            </p>
            <p className="fin:text-sm fin:tabular-nums">{formatMoney(sums.yearly)} per year</p>
        </div>
    )
}
