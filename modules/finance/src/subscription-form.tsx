import type { BackendClient } from '@rabbitdock/contract'
import { Button, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label, Select, SelectContent, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@rabbitdock/ui'
import { useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react'
import { flushSync } from 'react-dom'
import { formatDate, formatMoney, PERIODS } from './format'
import { amountText, chargeOnOrBefore, isDate, MAX_AMOUNT, nextCharge, parseAmount, type Period, type Subscription, type SubscriptionFields } from './subscriptions'

const PERIOD_ITEMS = Object.entries(PERIODS).map(([value, label]) => ({ value, label }))

type Field = 'name' | 'amount' | 'next' | 'canceledOn'

interface SubscriptionFormProps {
    // The subscription to edit, or null for a new one.
    subscription: Subscription | null
    today: string
    backend: BackendClient
    // Called with true while the form waits for the backend, and with false when it stops waiting.
    onSaving(saving: boolean): void
    // Called once the backend saved or deleted the subscription.
    onDone(): Promise<void>
}

// What the dialog that adds or edits a subscription shows. It checks the fields before it sends
// them, so that each mistake shows next to its field, and shows anything the backend still refuses
// at the bottom.
export function SubscriptionForm({ subscription, today, backend, onSaving, onDone }: SubscriptionFormProps) {
    // Read once, so that a dialog left open past midnight still compares with what it showed.
    const [initialNext] = useState(() => (subscription ? nextCharge(subscription.chargeDate, subscription.period, today) : today))
    const [name, setName] = useState(subscription?.name ?? '')
    const [amount, setAmount] = useState(subscription ? amountText(subscription.amount) : '')
    const [period, setPeriod] = useState<Period>(subscription?.period ?? 'monthly')
    const [next, setNext] = useState(initialNext)
    const [paymentMethod, setPaymentMethod] = useState(subscription?.paymentMethod ?? '')
    const [canceledOn, setCanceledOn] = useState(subscription?.canceledOn ?? '')
    const [errors, setErrors] = useState<Partial<Record<Field, string>>>({})
    const [failure, setFailure] = useState('')
    const [busy, setBusy] = useState(false)
    const [confirmingDelete, setConfirmingDelete] = useState(false)
    const deleteButton = useRef<HTMLButtonElement>(null)
    const keepButton = useRef<HTMLButtonElement>(null)
    const id = useId()

    // The form asks for the next charge, while the backend keeps a charge date that later charges
    // follow. Saving the next charge in its place would move a charge on the 31st to the 30th of a
    // shorter month, so the old date stays unless the date or the period changed. A new schedule
    // for a canceled subscription goes back to a charge before the cancellation, see
    // chargeOnOrBefore.
    let chargeDate = next
    if (subscription && next === initialNext && period === subscription.period) chargeDate = subscription.chargeDate
    else if (isDate(next) && isDate(canceledOn)) chargeDate = chargeOnOrBefore(next, period, canceledOn)

    async function send(method: string, params: unknown) {
        setBusy(true)
        setFailure('')
        onSaving(true)
        try {
            await backend.call(method, params)
        } catch (error) {
            setFailure((error as Error).message)
            setBusy(false)
            return
        } finally {
            onSaving(false)
        }
        await onDone()
    }

    // A date input with part of the date typed has an empty value, like one left empty, and only
    // its validity tells them apart.
    function partial(field: Field): boolean {
        return (document.getElementById(`${id}-${field}`) as HTMLInputElement | null)?.validity.badInput === true
    }

    function save(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault()
        const cents = parseAmount(amount)
        const found: Partial<Record<Field, string>> = {}
        if (name.trim() === '') found.name = 'Give it a name.'
        if (cents === null) found.amount = 'Write an amount in reais, like 44,90.'
        else if (cents <= 0) found.amount = 'The amount must be above zero.'
        else if (cents > MAX_AMOUNT) found.amount = `The amount can be at most ${formatMoney(MAX_AMOUNT)}.`
        if (partial('next') || !isDate(next)) found.next = 'Pick a whole date.'
        if (partial('canceledOn') || (canceledOn !== '' && !isDate(canceledOn))) found.canceledOn = 'Pick a whole date, or clear it.'
        else if (canceledOn > today) found.canceledOn = 'Pick the day you canceled it, today or earlier.'
        // Rendered before the focus moves, so that a screen reader hears the field as invalid.
        flushSync(() => setErrors(found))
        const first = Object.keys(found)[0]
        if (first) {
            document.getElementById(`${id}-${first}`)?.focus()
            return
        }
        const fields: SubscriptionFields = {
            name: name.trim(),
            amount: cents!,
            period,
            chargeDate,
            paymentMethod: paymentMethod.trim(),
            canceledOn: canceledOn === '' ? null : canceledOn,
        }
        void send(subscription ? 'update' : 'create', subscription ? { ...fields, id: subscription.id } : fields)
    }

    // The question replaces the first Delete button, so focus moves to the safe answer, and back to
    // Delete if the answer is to keep it.
    function askToDelete(asking: boolean) {
        flushSync(() => setConfirmingDelete(asking))
        const target = asking ? keepButton : deleteButton
        target.current?.focus()
    }

    // Props that tie a field to its message, or to its hint while it has none.
    const describe = (field: Field, hint?: string) => ({
        id: `${id}-${field}`,
        'aria-invalid': errors[field] ? true : undefined,
        'aria-describedby': errors[field] ? `${id}-${field}-error` : hint,
    })
    const message = (field: Field) =>
        errors[field] && (
            <p id={`${id}-${field}-error`} className="fin:text-sm fin:text-destructive">
                {errors[field]}
            </p>
        )
    const ending = isDate(canceledOn) && isDate(next) ? nextCharge(chargeDate, period, canceledOn) : null

    return (
        <form onSubmit={save} noValidate className="fin:grid fin:gap-4">
            <DialogHeader>
                {/* Room for the dialog's close button, which sits over the corner. */}
                <DialogTitle className="fin:pr-8">{subscription ? `Edit ${subscription.name}` : 'Add a subscription'}</DialogTitle>
                <DialogDescription>Amounts are in reais.</DialogDescription>
            </DialogHeader>
            <Group>
                <Label htmlFor={`${id}-name`}>Name</Label>
                <Input {...describe('name')} value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" />
                {message('name')}
            </Group>
            <div className="fin:grid fin:grid-cols-2 fin:gap-4">
                <Group>
                    <Label htmlFor={`${id}-amount`}>Amount</Label>
                    <Input {...describe('amount')} value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" placeholder="44,90" autoComplete="off" />
                    {message('amount')}
                </Group>
                <Group>
                    <Select items={PERIOD_ITEMS} value={period} onValueChange={(value) => setPeriod(value as Period)}>
                        <SelectLabel>Period</SelectLabel>
                        <SelectTrigger className="fin:w-full">
                            <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                            {PERIOD_ITEMS.map((item) => (
                                <SelectItem key={item.value} value={item.value}>
                                    {item.label}
                                </SelectItem>
                            ))}
                        </SelectContent>
                    </Select>
                </Group>
            </div>
            <Group>
                <Label htmlFor={`${id}-next`}>Next charge</Label>
                <Input {...describe('next')} type="date" value={next} onChange={(event) => setNext(event.target.value)} />
                {message('next')}
            </Group>
            <Group>
                <Label htmlFor={`${id}-payment`}>Payment method</Label>
                <Input id={`${id}-payment`} value={paymentMethod} onChange={(event) => setPaymentMethod(event.target.value)} placeholder="Optional, like a card's name" autoComplete="off" />
            </Group>
            {subscription && (
                <Group>
                    <Label htmlFor={`${id}-canceledOn`}>Canceled on</Label>
                    <Input {...describe('canceledOn', `${id}-canceledOn-hint`)} type="date" max={today} value={canceledOn} onChange={(event) => setCanceledOn(event.target.value)} />
                    {message('canceledOn') ?? (
                        <p id={`${id}-canceledOn-hint`} className="fin:text-sm fin:text-muted-foreground">
                            {ending ? `It runs until ${formatDate(ending)}, without that charge.` : 'Leave it empty while it is active.'}
                        </p>
                    )}
                </Group>
            )}
            {failure && (
                <p role="alert" className="fin:text-sm fin:text-destructive">
                    {failure}
                </p>
            )}
            <DialogFooter className="fin:items-center">
                {subscription && !confirmingDelete && (
                    <Button ref={deleteButton} type="button" variant="destructive" className="fin:mr-auto" disabled={busy} onClick={() => askToDelete(true)}>
                        Delete
                    </Button>
                )}
                {subscription && confirmingDelete ? (
                    <>
                        <p id={`${id}-delete-question`} className="fin:mr-auto fin:text-sm">
                            Delete it for good?
                        </p>
                        <Button ref={keepButton} type="button" aria-describedby={`${id}-delete-question`} disabled={busy} onClick={() => askToDelete(false)}>
                            Keep it
                        </Button>
                        <Button
                            type="button"
                            variant="destructive"
                            aria-describedby={`${id}-delete-question`}
                            disabled={busy}
                            onClick={() => void send('remove', subscription.id)}
                        >
                            Delete
                        </Button>
                    </>
                ) : (
                    <Button type="submit" variant="primary" disabled={busy}>
                        Save
                    </Button>
                )}
            </DialogFooter>
        </form>
    )
}

function Group({ children }: { children: ReactNode }) {
    return <div className="fin:grid fin:content-start fin:gap-2">{children}</div>
}
