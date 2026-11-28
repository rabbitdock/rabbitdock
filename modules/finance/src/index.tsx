import './index.css'
import type { ModulePageProps } from '@rabbitdock/contract'
import { Button, Dialog, DialogContent } from '@rabbitdock/ui'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import { formatDate, formatMoney, PERIODS } from './format'
import { SubscriptionForm } from './subscription-form'
import { localDate, subscriptionState, type Subscription } from './subscriptions'

// Every column but the last keeps a gap to the next one. Amounts, periods and dates stay on one
// line, so the name and the payment method take the wrapping.
const CELL = 'fin:py-2 fin:pr-6'
const SHORT_CELL = `${CELL} fin:whitespace-nowrap`
const LAST_CELL = 'fin:py-2'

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

// Lists the subscriptions that still run by their next charge, or by the day a canceled one ends,
// and then the ones that ended, the latest first. The name of each opens it in a dialog for editing.
export default function FinancePage({ backend }: ModulePageProps) {
    const [subscriptions, setSubscriptions] = useState<Subscription[]>()
    const [error, setError] = useState('')
    // The subscription in the dialog, null for a new one, or undefined while the dialog is closed.
    const [editing, setEditing] = useState<Subscription | null>()
    // While the form waits for the backend, the dialog stays open, so that closing it never looks
    // like it stopped a save that still happens.
    const [saving, setSaving] = useState(false)
    const today = useToday()
    const titleId = useId()
    const opener = useRef<HTMLElement | null>(null)
    const addButton = useRef<HTMLButtonElement>(null)

    const load = useCallback(
        () =>
            backend.call('list').then(
                (result) => {
                    setSubscriptions(result as Subscription[])
                    setError('')
                },
                (reason: Error) => setError(reason.message),
            ),
        [backend],
    )
    useEffect(() => {
        void load()
    }, [load])

    function open(subscription: Subscription | null, button: HTMLElement) {
        opener.current = button
        setEditing(subscription)
    }

    // The list reloads before the dialog closes, so that a deleted subscription is gone by the time
    // focus goes back, and focus goes to the add button instead of its missing name.
    async function done() {
        await load()
        setEditing(undefined)
    }

    const rows = (subscriptions ?? []).map((subscription) => {
        const state = subscriptionState(subscription, today)
        if (state.kind === 'active') return { ...subscription, ended: false, date: state.next, charge: formatDate(state.next) }
        if (state.kind === 'ending') return { ...subscription, ended: false, date: state.endsOn, charge: `Ends on ${formatDate(state.endsOn)}` }
        return { ...subscription, ended: true, date: state.endedOn, charge: `Ended on ${formatDate(state.endedOn)}` }
    })
    rows.sort(
        (a, b) =>
            Number(a.ended) - Number(b.ended) || (a.ended ? b.date.localeCompare(a.date) : a.date.localeCompare(b.date)) || a.name.localeCompare(b.name),
    )

    return (
        <section className="fin:grid fin:gap-4 fin:p-6">
            <div className="fin:flex fin:items-center fin:justify-between fin:gap-4">
                <h2 id={titleId} className="fin:text-lg fin:font-semibold">
                    Subscriptions
                </h2>
                <Button ref={addButton} variant="primary" onClick={(event) => open(null, event.currentTarget)}>
                    Add subscription
                </Button>
            </div>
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
                                <tr key={row.id} className={`fin:border-b fin:border-border ${row.ended ? 'fin:text-muted-foreground' : ''}`}>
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
                                    <td className={SHORT_CELL}>{PERIODS[row.period]}</td>
                                    <td className={`${SHORT_CELL} fin:tabular-nums`}>{row.charge}</td>
                                    <td className={LAST_CELL}>{row.paymentMethod}</td>
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {/* A click outside would close the dialog and lose what was typed, so only Escape and
                the close button close it, and not during a save. */}
            <Dialog open={editing !== undefined} onOpenChange={(isOpen) => !isOpen && !saving && setEditing(undefined)} disablePointerDismissal>
                <DialogContent
                    className="fin:sm:max-w-md"
                    finalFocus={() => (opener.current?.isConnected ? opener.current : addButton.current)}
                >
                    {editing !== undefined && (
                        <SubscriptionForm key={editing?.id ?? 'new'} subscription={editing} today={today} backend={backend} onSaving={setSaving} onDone={done} />
                    )}
                </DialogContent>
            </Dialog>
        </section>
    )
}
