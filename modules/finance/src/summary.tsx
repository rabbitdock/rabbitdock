import { TrendingDownIcon, TrendingUpIcon, WalletIcon, type LucideIcon } from 'lucide-react'
import { useId } from 'react'
import { totals, type Entry } from './entries'
import type { Money } from './money'

type Sums = ReturnType<typeof totals>

// What comes in, what goes out and what remains, in a month and in a year, without the entries left
// out of the totals. What remains subtracts the sums as they show, so the three always add up on
// screen.
export function Summary({ income, expenses, money }: { income: Entry[]; expenses: Entry[]; money: Money }) {
    const titleId = useId()
    const earned = totals(income.filter((entry) => !entry.excluded), money.digits)
    const spent = totals(expenses.filter((entry) => !entry.excluded), money.digits)
    const left = { monthly: earned.monthly - spent.monthly, yearly: earned.yearly - spent.yearly }
    return (
        // Each sum takes a column while there is room, and they stack in a narrow window.
        <section aria-labelledby={titleId} className="fin:grid fin:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] fin:gap-4">
            <h3 id={titleId} className="fin:sr-only">
                Summary
            </h3>
            <Total label="Income" sums={earned} money={money} Icon={TrendingUpIcon} />
            <Total label="Expenses" sums={spent} money={money} Icon={TrendingDownIcon} />
            <Total label="Remaining" sums={left} money={money} Icon={WalletIcon} />
        </section>
    )
}

// A sum, with what it comes to in a month first. A negative one, which only what remains can
// be, shows in the color of mistakes.
function Total({ label, sums, money, Icon }: { label: string; sums: Sums; money: Money; Icon: LucideIcon }) {
    const id = useId()
    return (
        <div role="group" aria-labelledby={id} className="fin:grid fin:gap-2 fin:rounded-lg fin:border fin:border-border fin:p-4">
            <p id={id} className="fin:flex fin:items-center fin:gap-1.5 fin:text-sm fin:font-medium fin:text-muted-foreground">
                <Icon className="fin:size-4 fin:shrink-0" />
                {label}
            </p>
            <div className="fin:grid fin:gap-0.5">
                <p className="fin:flex fin:flex-wrap fin:items-baseline fin:gap-x-1.5">
                    <span className={`fin:text-2xl fin:font-semibold fin:tracking-tight fin:tabular-nums${sums.monthly < 0 ? ' fin:text-destructive' : ''}`}>
                        {money.format(sums.monthly)}
                    </span>{' '}
                    <span className="fin:text-sm fin:text-muted-foreground">per month</span>
                </p>
                <p className="fin:text-sm fin:text-muted-foreground fin:tabular-nums">{money.format(sums.yearly)} per year</p>
            </div>
        </div>
    )
}
