import { useId } from 'react'
import { totals, type Entry } from './entries'
import type { Money } from './money'

type Sums = ReturnType<typeof totals>

// What comes in, what goes out and what is left over, in a month and in a year, without the entries
// left out of the totals. What is left over subtracts the sums as they show, so the three always add
// up on screen.
export function Summary({ income, expenses, money }: { income: Entry[]; expenses: Entry[]; money: Money }) {
    const titleId = useId()
    const earned = totals(income.filter((entry) => !entry.excluded), money.digits)
    const spent = totals(expenses.filter((entry) => !entry.excluded), money.digits)
    const left = { monthly: earned.monthly - spent.monthly, yearly: earned.yearly - spent.yearly }
    return (
        // Each sum takes a column while there is room, and they stack in a narrow window.
        <section aria-labelledby={titleId} className="fin:grid fin:grid-cols-[repeat(auto-fit,minmax(12rem,1fr))] fin:gap-4">
            <h2 id={titleId} className="fin:sr-only">
                Summary
            </h2>
            <Total label="Income" sums={earned} money={money} />
            <Total label="Expenses" sums={spent} money={money} />
            <Total label="Left over" sums={left} money={money} />
        </section>
    )
}

function Total({ label, sums, money }: { label: string; sums: Sums; money: Money }) {
    const id = useId()
    return (
        <div role="group" aria-labelledby={id} className="fin:grid fin:content-start fin:gap-1 fin:rounded-lg fin:border fin:border-border fin:p-4">
            <h3 id={id} className="fin:text-sm fin:text-muted-foreground">
                {label}
            </h3>
            <p className="fin:grid">
                <span className="fin:text-2xl fin:font-semibold fin:tabular-nums">{money.format(sums.monthly)}</span>{' '}
                <span className="fin:text-sm fin:text-muted-foreground">per month</span>
            </p>
            <p className="fin:text-sm fin:tabular-nums">{money.format(sums.yearly)} per year</p>
        </div>
    )
}
