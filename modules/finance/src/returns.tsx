import type { Period } from './investments'
import type { Money } from './money'

// What a period gained, with how many days it took when the user skipped some.
export function Gain({ period, money }: { period: Period; money: Money }) {
    return (
        <>
            <Signed amount={period.return} money={money} />
            {period.days > 1 && <span className="fin:text-muted-foreground"> in {period.days} days</span>}
        </>
    )
}

// What a figure shows before there is anything to show, faint.
export function None() {
    return <span className="fin:text-muted-foreground">None</span>
}

// A gain with its sign, and a loss in the color of mistakes, like the negative sums of the budget.
export function Signed({ amount, money }: { amount: number; money: Money }) {
    return <span className={`fin:tabular-nums${amount < 0 ? ' fin:text-destructive' : ''}`}>{amount > 0 ? `+${money.format(amount)}` : money.format(amount)}</span>
}
