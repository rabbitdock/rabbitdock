import { TrendingDownIcon, TrendingUpIcon, WalletIcon, type LucideIcon } from 'lucide-react'
import { useId } from 'react'
import { allocation, totals, type Entry } from './entries'
import { percent, type Money } from './money'

type Sums = ReturnType<typeof totals>

// What comes in, what goes out and what remains, in a month and in a year, without the entries left
// out of the totals. What remains subtracts the sums as they show, so the three always add up on
// screen. Under them, how much of the income the expenses take, while there is income.
export function Summary({ income, expenses, money, locale }: { income: Entry[]; expenses: Entry[]; money: Money; locale: string }) {
    const titleId = useId()
    const earned = totals(income.filter((entry) => !entry.excluded), money.digits)
    const spent = totals(expenses.filter((entry) => !entry.excluded), money.digits)
    const left = { monthly: earned.monthly - spent.monthly, yearly: earned.yearly - spent.yearly }
    return (
        <section aria-labelledby={titleId} className="fin:grid fin:gap-4">
            <h3 id={titleId} className="fin:sr-only">
                Summary
            </h3>
            {/* Each sum takes a column while there is room, and they stack in a narrow window. The
                columns that no sum takes collapse, so the three fill the width, which they would
                not with anything else in this grid. */}
            <div className="fin:grid fin:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] fin:gap-4">
                <Total label="Income" sums={earned} money={money} Icon={TrendingUpIcon} />
                <Total label="Expenses" sums={spent} money={money} Icon={TrendingDownIcon} />
                <Total label="Remaining" sums={left} money={money} Icon={WalletIcon} />
            </div>
            <Allocation earned={earned.monthly} spent={spent.monthly} money={money} locale={locale} />
        </section>
    )
}

// The month's income split into what the expenses take and what they leave, as a bar and as text.
// The text says all that the bar shows, so the bar is only for the eye. In Windows' high contrast
// mode the colors that fill it turn to the system's, which still tell the two apart.
function Allocation({ earned, spent, money, locale }: { earned: number; spent: number; money: Money; locale: string }) {
    const id = useId()
    const share = allocation(earned, spent)
    if (!share) return null
    const left = earned - spent
    return (
        <div role="group" aria-labelledby={id} className="fin:grid fin:gap-2 fin:rounded-lg fin:border fin:border-border fin:px-4 fin:py-3">
            <p id={id} className="fin:text-sm fin:font-medium">
                Income allocation
            </p>
            <div
                aria-hidden
                className="fin:flex fin:h-2 fin:overflow-hidden fin:rounded-full fin:bg-[color:light-dark(#7d9b88,#86a897)] fin:forced-colors:bg-[Canvas] fin:forced-colors:outline fin:forced-colors:outline-[CanvasText] fin:forced-colors:forced-color-adjust-none"
            >
                <div className="fin:bg-ring fin:forced-colors:bg-[Highlight]" style={{ width: `${Math.min(share.committed, 1) * 100}%` }} />
            </div>
            <div className="fin:flex fin:flex-wrap fin:justify-between fin:gap-x-6 fin:gap-y-2 fin:text-sm">
                <p className="fin:grid fin:gap-0.5">
                    <span className="fin:text-muted-foreground fin:tabular-nums">Committed · {percent(share.committed, locale)}</span>
                    <span className="fin:font-semibold fin:tabular-nums">{money.format(spent)}</span>
                </p>
                <p className="fin:grid fin:justify-items-end fin:gap-0.5 fin:text-right">
                    <span className="fin:text-muted-foreground fin:tabular-nums">Remaining · {percent(share.remaining, locale)}</span>
                    <span className={`fin:font-semibold fin:tabular-nums${left < 0 ? ' fin:text-destructive' : ''}`}>{money.format(left)}</span>
                </p>
            </div>
        </div>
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
