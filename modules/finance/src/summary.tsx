import { TrendingDownIcon, TrendingUpIcon, WalletIcon, type LucideIcon } from 'lucide-react'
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
        <section aria-labelledby={titleId} className="fin:grid fin:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] fin:gap-4">
            <h3 id={titleId} className="fin:sr-only">
                Summary
            </h3>
            <Total label="Income" sums={earned} money={money} Icon={TrendingUpIcon} tone="fin:bg-emerald-500/10 fin:text-emerald-700 fin:dark:text-emerald-400" />
            <Total label="Expenses" sums={spent} money={money} Icon={TrendingDownIcon} tone="fin:bg-rose-500/10 fin:text-rose-700 fin:dark:text-rose-400" />
            <Total label="Left over" sums={left} money={money} Icon={WalletIcon} tone="fin:bg-ring/10 fin:text-ring" />
        </section>
    )
}

interface TotalProps {
    label: string
    sums: Sums
    money: Money
    Icon: LucideIcon
    // The colors of the icon's badge.
    tone: string
}

// A sum, with what it comes to in a month first. A negative one, which only what is left over can
// be, shows in the color of mistakes.
function Total({ label, sums, money, Icon, tone }: TotalProps) {
    const id = useId()
    return (
        <div role="group" aria-labelledby={id} className="fin:grid fin:gap-3 fin:rounded-xl fin:border fin:border-border fin:p-5 fin:shadow-xs">
            <div className="fin:flex fin:items-center fin:justify-between fin:gap-2">
                <p id={id} className="fin:text-sm fin:font-medium fin:text-muted-foreground">
                    {label}
                </p>
                <span className={`fin:grid fin:size-8 fin:place-items-center fin:rounded-lg ${tone}`}>
                    <Icon className="fin:size-4" />
                </span>
            </div>
            <div className="fin:grid fin:gap-1">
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
