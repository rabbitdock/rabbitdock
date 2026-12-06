import type { BackendClient } from '@rabbitdock/contract'
import { Button, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label } from '@rabbitdock/ui'
import { useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react'
import { flushSync } from 'react-dom'
import { MAX_AMOUNT } from './entries'
import { formatDate, isDate, today, type Balance, type Investment } from './investments'
import type { Mistake, Money } from './money'

// 10,000 in the currency, like R$ 10.000,00, as an example of how to write a balance.
const EXAMPLE_AMOUNT = 100_000_000

type Field = 'amount' | 'date'

interface BalanceFormProps {
    investment: Investment
    // The balance to edit, or null for the one of a day, today unless the date changes.
    balance: Balance | null
    money: Money
    locale: string
    backend: BackendClient
    // Called with true while the form waits for the backend, and with false when it stops waiting.
    onSaving(saving: boolean): void
    // Called once the backend saved or deleted the balance.
    onDone(): Promise<void>
}

// What the dialog that updates the balance of an investment shows, which is the page's quickest
// operation. The amount comes first, with the focus, the date is today's unless it changes, and
// Enter saves. A new balance for a day that has one replaces it, which the dialog says. An earlier
// balance can also move to another day, or go.
export function BalanceForm({ investment, balance, money, locale, backend, onSaving, onDone }: BalanceFormProps) {
    // Like an entry's amount, see entry-form.tsx, a balance left as it was saves as it was.
    const initialAmount = balance ? money.text(balance.amount) : ''
    const [amount, setAmount] = useState(initialAmount)
    const [date, setDate] = useState(balance?.date ?? today())
    const [errors, setErrors] = useState<Partial<Record<Field, Mistake>>>({})
    const [failure, setFailure] = useState('')
    const [busy, setBusy] = useState(false)
    const [confirmingDelete, setConfirmingDelete] = useState(false)
    const deleteButton = useRef<HTMLButtonElement>(null)
    const keepButton = useRef<HTMLButtonElement>(null)
    const id = useId()
    const replaced = balance ? undefined : investment.balances.find((existing) => existing.date === date)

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

    function save(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault()
        const value = balance && amount === initialAmount ? balance.amount : money.parse(amount)
        const found: Partial<Record<Field, Mistake>> = {}
        if (value === null) found.amount = (current) => `Write the balance, like ${current.text(EXAMPLE_AMOUNT)}.`
        else if (value > MAX_AMOUNT) found.amount = (current) => `The balance can be at most ${current.format(MAX_AMOUNT)}.`
        if (!isDate(date)) found.date = () => 'Choose the day of the balance.'
        else if (date > today()) found.date = () => 'The day cannot come after today.'
        // Rendered before the focus moves, so that a screen reader hears the field as invalid.
        flushSync(() => setErrors(found))
        const first = Object.keys(found)[0]
        if (first) {
            document.getElementById(`${id}-${first}`)?.focus()
            return
        }
        void send(balance ? 'updateBalance' : 'setBalance', balance ? { id: balance.id, date, amount: value } : { investmentId: investment.id, date, amount: value })
    }

    // The question replaces the first Delete button, so focus moves to the safe answer, and back to
    // Delete if the answer is to keep it.
    function askToDelete(asking: boolean) {
        flushSync(() => setConfirmingDelete(asking))
        const target = asking ? keepButton : deleteButton
        target.current?.focus()
    }

    // Props that tie a field to its message.
    const describe = (field: Field) => ({
        id: `${id}-${field}`,
        'aria-invalid': errors[field] ? true : undefined,
        'aria-describedby': errors[field] ? `${id}-${field}-error` : undefined,
    })
    const message = (field: Field) =>
        errors[field] && (
            <p id={`${id}-${field}-error`} className="fin:text-sm fin:text-destructive">
                {errors[field](money)}
            </p>
        )

    return (
        <form onSubmit={save} noValidate className="fin:grid fin:gap-4">
            <DialogHeader>
                {/* Room for the dialog's close button, which sits over the corner. */}
                <DialogTitle className="fin:pr-8">{balance ? `Edit the balance of ${formatDate(balance.date, locale)}` : `Update ${investment.name}`}</DialogTitle>
                <DialogDescription>The balance in the bank's app, with that day's contributions and withdrawals already in it.</DialogDescription>
            </DialogHeader>
            <div className="fin:grid fin:grid-cols-2 fin:gap-4">
                <Group>
                    <Label htmlFor={`${id}-amount`}>Balance</Label>
                    <Input {...describe('amount')} value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" placeholder={money.text(EXAMPLE_AMOUNT)} autoComplete="off" className="fin:tabular-nums" />
                    {message('amount')}
                </Group>
                <Group>
                    <Label htmlFor={`${id}-date`}>Day</Label>
                    <Input {...describe('date')} type="date" value={date} max={today()} onChange={(event) => setDate(event.target.value)} />
                    {message('date')}
                </Group>
            </div>
            {replaced && <p className="fin:text-sm fin:text-muted-foreground">It replaces the balance of {money.format(replaced.amount)} that this day has.</p>}
            {failure && (
                <p role="alert" className="fin:text-sm fin:text-destructive">
                    {failure}
                </p>
            )}
            <DialogFooter className="fin:items-center">
                {balance && !confirmingDelete && (
                    <Button ref={deleteButton} type="button" variant="destructive" className="fin:mr-auto" disabled={busy} onClick={() => askToDelete(true)}>
                        Delete
                    </Button>
                )}
                {balance && confirmingDelete ? (
                    <>
                        <p id={`${id}-delete-question`} className="fin:mr-auto fin:text-sm">
                            Delete this balance for good?
                        </p>
                        <Button ref={keepButton} type="button" aria-describedby={`${id}-delete-question`} disabled={busy} onClick={() => askToDelete(false)}>
                            Keep it
                        </Button>
                        <Button type="button" variant="destructive" aria-describedby={`${id}-delete-question`} disabled={busy} onClick={() => void send('deleteBalance', balance.id)}>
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
