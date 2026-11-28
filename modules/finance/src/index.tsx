import './index.css'
import type { ModulePageProps } from '@rabbitdock/contract'
import { useEffect, useId, useState } from 'react'
import { localDate, nextCharge, type Period, type Subscription } from './subscriptions'

// Amounts are in reais, so they are written the Brazilian way on any system. Dates name the month in
// English, like the rest of the text, which leaves no doubt about which number is the day.
const money = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' })
const dates = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' })
const PERIODS: Record<Period, string> = { monthly: 'Monthly', yearly: 'Yearly' }

// Every column but the last keeps a gap to the next one. Amounts, periods and dates stay on one
// line, so the name and the payment method take the wrapping.
const CELL = 'fin:py-2 fin:pr-6'
const SHORT_CELL = `${CELL} fin:whitespace-nowrap`
const LAST_CELL = 'fin:py-2'

function formatDate(date: string): string {
    const [year, month, day] = date.split('-').map(Number)
    return dates.format(new Date(year!, month! - 1, day!))
}

// Today's date, which changes at midnight while the app stays open. A timer can run late after the
// computer sleeps, so the date is also read again when the window gets the focus back.
function useToday(): string {
    const [today, setToday] = useState(localDate)
    useEffect(() => {
        const refresh = () => setToday(localDate())
        const now = new Date()
        const midnight = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1)
        const timer = setTimeout(refresh, midnight.getTime() - now.getTime())
        window.addEventListener('focus', refresh)
        return () => {
            clearTimeout(timer)
            window.removeEventListener('focus', refresh)
        }
    }, [today])
    return today
}

// Lists the active subscriptions by their next charge, and then the canceled ones, the latest
// cancellation first.
export default function FinancePage({ backend }: ModulePageProps) {
    const [subscriptions, setSubscriptions] = useState<Subscription[]>()
    const [error, setError] = useState('')
    const today = useToday()
    const titleId = useId()

    useEffect(() => {
        backend.call('list').then(
            (result) => setSubscriptions(result as Subscription[]),
            (reason: Error) => setError(reason.message),
        )
    }, [backend])

    const active = (subscriptions ?? [])
        .filter((subscription) => subscription.canceledOn === null)
        .map((subscription) => ({ ...subscription, next: nextCharge(subscription.chargeDate, subscription.period, today) }))
        .sort((a, b) => a.next.localeCompare(b.next) || a.name.localeCompare(b.name))
    const canceled = (subscriptions ?? [])
        .filter((subscription) => subscription.canceledOn !== null)
        .sort((a, b) => b.canceledOn!.localeCompare(a.canceledOn!) || a.name.localeCompare(b.name))
    const rows = [
        ...active.map((row) => ({ ...row, charge: formatDate(row.next) })),
        ...canceled.map((row) => ({ ...row, charge: `Canceled on ${formatDate(row.canceledOn!)}` })),
    ]

    return (
        <section className="fin:grid fin:gap-4 fin:p-6">
            <h2 id={titleId} className="fin:text-lg fin:font-semibold">
                Subscriptions
            </h2>
            {error && <p role="alert">Could not load the subscriptions: {error}</p>}
            {!error && subscriptions === undefined && (
                <p role="status" className="fin:text-muted-foreground">
                    Loading subscriptions...
                </p>
            )}
            {subscriptions?.length === 0 && <p className="fin:text-muted-foreground">No subscriptions yet.</p>}
            {rows.length > 0 && (
                // In a narrow window the list scrolls on its own, instead of the whole page.
                <div className="fin:overflow-x-auto">
                    <table aria-labelledby={titleId} className="fin:w-full fin:text-sm">
                        <thead className="fin:text-left fin:text-muted-foreground">
                            <tr className="fin:border-b fin:border-border">
                                <th className={`${CELL} fin:font-medium`}>Name</th>
                                <th className={`${SHORT_CELL} fin:text-right fin:font-medium`}>Amount</th>
                                <th className={`${SHORT_CELL} fin:font-medium`}>Period</th>
                                <th className={`${SHORT_CELL} fin:font-medium`}>Next charge</th>
                                <th className={`${LAST_CELL} fin:font-medium`}>Payment method</th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((row) => (
                                <tr key={row.id} className={`fin:border-b fin:border-border ${row.canceledOn ? 'fin:text-muted-foreground' : ''}`}>
                                    <td className={CELL}>{row.name}</td>
                                    <td className={`${SHORT_CELL} fin:text-right fin:tabular-nums`}>{money.format(row.amount / 100)}</td>
                                    <td className={SHORT_CELL}>{PERIODS[row.period]}</td>
                                    <td className={`${SHORT_CELL} fin:tabular-nums`}>{row.charge}</td>
                                    <td className={LAST_CELL}>{row.paymentMethod}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    )
}
