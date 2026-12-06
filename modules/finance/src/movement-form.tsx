import type { BackendClient } from '@rabbitdock/contract'
import { Button, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label, Select, SelectContent, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@rabbitdock/ui'
import { useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react'
import { flushSync } from 'react-dom'
import { MAX_AMOUNT } from './entries'
import { formatDate, isDate, today, type Investment, type Movement, type MovementKind } from './investments'
import type { Mistake, Money } from './money'

// 500 in the currency, like R$ 500,00, as an example of how to write an amount.
const EXAMPLE_AMOUNT = 5_000_000

export const KIND_ITEMS: { value: MovementKind; label: string }[] = [
    { value: 'contribution', label: 'Contribution' },
    { value: 'withdrawal', label: 'Withdrawal' },
]

type Field = 'amount' | 'date'

interface MovementFormProps {
    investment: Investment
    // The movement to edit, or null for a new one, a contribution of today unless that changes.
    movement: Movement | null
    money: Money
    locale: string
    backend: BackendClient
    onSaving(saving: boolean): void
    onDone(): Promise<void>
}

// What the dialog that adds a contribution or a withdrawal, changes it or deletes it shows. The
// balance of a day includes that day's movements, so a movement on a day that has a balance already
// may need that balance updated, which the dialog says, with the balance it means.
export function MovementForm({ investment, movement, money, locale, backend, onSaving, onDone }: MovementFormProps) {
    const initialAmount = movement ? money.text(movement.amount) : ''
    const [kind, setKind] = useState<MovementKind>(movement?.kind ?? 'contribution')
    const [amount, setAmount] = useState(initialAmount)
    const [date, setDate] = useState(movement?.date ?? today())
    const [errors, setErrors] = useState<Partial<Record<Field, Mistake>>>({})
    const [failure, setFailure] = useState('')
    const [busy, setBusy] = useState(false)
    const [confirmingDelete, setConfirmingDelete] = useState(false)
    const deleteButton = useRef<HTMLButtonElement>(null)
    const keepButton = useRef<HTMLButtonElement>(null)
    const id = useId()
    const label = KIND_ITEMS.find((item) => item.value === kind)!.label
    const balanceOfDay = investment.balances.find((balance) => balance.date === date)
    const included = investment.balances.some((balance) => balance.date >= date)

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
        // Like an entry's amount, see entry-form.tsx, an amount left as it was saves as it was.
        const value = movement && amount === initialAmount ? movement.amount : money.parse(amount)
        const found: Partial<Record<Field, Mistake>> = {}
        if (value === null) found.amount = (current) => `Write an amount, like ${current.text(EXAMPLE_AMOUNT)}.`
        else if (value <= 0) found.amount = () => 'The amount must be above zero.'
        else if (value > MAX_AMOUNT) found.amount = (current) => `The amount can be at most ${current.format(MAX_AMOUNT)}.`
        if (!isDate(date)) found.date = () => 'Choose the day of the movement.'
        else if (date > today()) found.date = () => 'The day cannot come after today.'
        // Rendered before the focus moves, so that a screen reader hears the field as invalid.
        flushSync(() => setErrors(found))
        const first = Object.keys(found)[0]
        if (first) {
            document.getElementById(`${id}-${first}`)?.focus()
            return
        }
        const fields = { date, kind, amount: value }
        void send(movement ? 'updateMovement' : 'addMovement', movement ? { ...fields, id: movement.id } : { ...fields, investmentId: investment.id })
    }

    function askToDelete(asking: boolean) {
        flushSync(() => setConfirmingDelete(asking))
        const target = asking ? keepButton : deleteButton
        target.current?.focus()
    }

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
                <DialogTitle className="fin:pr-8">{movement ? `Edit the ${label.toLowerCase()} of ${formatDate(movement.date, locale)}` : `Add a movement to ${investment.name}`}</DialogTitle>
                <DialogDescription>Money put into the investment, or taken out of it.</DialogDescription>
            </DialogHeader>
            <Group>
                <Select items={KIND_ITEMS} value={kind} onValueChange={(value) => setKind(value as MovementKind)}>
                    <SelectLabel>Kind</SelectLabel>
                    <SelectTrigger className="fin:w-full">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {KIND_ITEMS.map((item) => (
                            <SelectItem key={item.value} value={item.value}>
                                {item.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </Group>
            <div className="fin:grid fin:grid-cols-2 fin:gap-4">
                <Group>
                    <Label htmlFor={`${id}-amount`}>Amount</Label>
                    <Input {...describe('amount')} value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" placeholder={money.text(EXAMPLE_AMOUNT)} autoComplete="off" className="fin:tabular-nums" />
                    {message('amount')}
                </Group>
                <Group>
                    <Label htmlFor={`${id}-date`}>Day</Label>
                    <Input {...describe('date')} type="date" value={date} max={today()} onChange={(event) => setDate(event.target.value)} />
                    {message('date')}
                </Group>
            </div>
            {balanceOfDay && (
                <p className="fin:text-sm fin:text-muted-foreground">
                    {formatDate(date, locale)} already has a balance of {money.format(balanceOfDay.amount)}, which should include this {label.toLowerCase()}. If it does not, update that balance
                    as well.
                </p>
            )}
            {!included && isDate(date) && (
                <p className="fin:text-sm fin:text-muted-foreground">
                    No balance includes this {label.toLowerCase()} yet, so the returns leave it out until you update the balance of {formatDate(date, locale)} or of a later day.
                </p>
            )}
            {failure && (
                <p role="alert" className="fin:text-sm fin:text-destructive">
                    {failure}
                </p>
            )}
            <DialogFooter className="fin:items-center">
                {movement && !confirmingDelete && (
                    <Button ref={deleteButton} type="button" variant="destructive" className="fin:mr-auto" disabled={busy} onClick={() => askToDelete(true)}>
                        Delete
                    </Button>
                )}
                {movement && confirmingDelete ? (
                    <>
                        <p id={`${id}-delete-question`} className="fin:mr-auto fin:text-sm">
                            Delete this {label.toLowerCase()} for good?
                        </p>
                        <Button ref={keepButton} type="button" aria-describedby={`${id}-delete-question`} disabled={busy} onClick={() => askToDelete(false)}>
                            Keep it
                        </Button>
                        <Button type="button" variant="destructive" aria-describedby={`${id}-delete-question`} disabled={busy} onClick={() => void send('deleteMovement', movement.id)}>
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
