import type { BackendClient } from '@rabbitdock/contract'
import { Button, DialogFooter, DialogHeader, DialogTitle, Input, Label, Select, SelectContent, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@rabbitdock/ui'
import { useId, useRef, useState, type ReactNode, type SubmitEvent } from 'react'
import { flushSync } from 'react-dom'
import { formatPeriod } from './format'
import { MAX_AMOUNT, MAX_MONTHS, type Entry, type EntryFields, type Kind } from './entries'
import type { Mistake, Money } from './money'

// 44.9 in the currency, like R$ 44,90, as an example of how to write an amount.
const EXAMPLE_AMOUNT = 449_000

// The usual periods, and a choice that asks for any other number of months.
const PRESETS = [1, 3, 6, 12]
const OTHER = 'other'
const PERIOD_ITEMS = [...PRESETS.map((months) => ({ value: String(months), label: formatPeriod(months) })), { value: OTHER, label: 'Other' }]

// A whole number of months that an entry can take, or null.
function parseMonths(text: string): number | null {
    const months = /^\d+$/.test(text.trim()) ? Number(text) : 0
    return months >= 1 && months <= MAX_MONTHS ? months : null
}

type Field = 'name' | 'amount' | 'months'

interface EntryFormProps {
    // The entry to edit, or null for a new one of this kind.
    entry: Entry | null
    kind: Kind
    money: Money
    backend: BackendClient
    // Called with true while the form waits for the backend, and with false when it stops waiting.
    onSaving(saving: boolean): void
    // Called once the backend saved or deleted the entry.
    onDone(): Promise<void>
}

// What the dialog that adds or edits an entry shows. It checks the fields before it sends them, so
// that each mistake shows next to its field, and shows anything the backend still refuses at the
// bottom.
export function EntryForm({ entry, kind, money, backend, onSaving, onDone }: EntryFormProps) {
    const [name, setName] = useState(entry?.name ?? '')
    // The field shows the amount in the currency's decimals, which may be fewer than it was typed
    // with in another currency, like 44,90 shown as 45 in yen. Left as it was, it saves the amount
    // as it was, so a change of currency and back keeps it, as entries.ts promises.
    const initialAmount = entry ? money.text(entry.amount) : ''
    const [amount, setAmount] = useState(initialAmount)
    const initialMonths = entry?.months ?? 1
    const [period, setPeriod] = useState(PRESETS.includes(initialMonths) ? String(initialMonths) : OTHER)
    const [otherMonths, setOtherMonths] = useState(PRESETS.includes(initialMonths) ? '' : String(initialMonths))
    const [errors, setErrors] = useState<Partial<Record<Field, Mistake>>>({})
    const [failure, setFailure] = useState('')
    const [busy, setBusy] = useState(false)
    const [confirmingDelete, setConfirmingDelete] = useState(false)
    const deleteButton = useRef<HTMLButtonElement>(null)
    const keepButton = useRef<HTMLButtonElement>(null)
    const id = useId()
    const months = period === OTHER ? parseMonths(otherMonths) : Number(period)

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
        const value = entry && amount === initialAmount ? entry.amount : money.parse(amount)
        const found: Partial<Record<Field, Mistake>> = {}
        if (name.trim() === '') found.name = () => 'Give it a name.'
        if (value === null) found.amount = (current) => `Write an amount, like ${current.text(EXAMPLE_AMOUNT)}.`
        else if (value <= 0) found.amount = () => 'The amount must be above zero.'
        else if (value > MAX_AMOUNT) found.amount = (current) => `The amount can be at most ${current.format(MAX_AMOUNT)}.`
        if (months === null) found.months = () => `Write a whole number of months, from 1 to ${MAX_MONTHS}.`
        // Rendered before the focus moves, so that a screen reader hears the field as invalid.
        flushSync(() => setErrors(found))
        const first = Object.keys(found)[0]
        if (first) {
            document.getElementById(`${id}-${first}`)?.focus()
            return
        }
        const fields: EntryFields = { name: name.trim(), amount: value!, months: months! }
        void send(entry ? 'update' : 'create', entry ? { ...fields, id: entry.id } : { ...fields, kind })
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
                <DialogTitle className="fin:pr-8">{entry ? `Edit ${entry.name}` : kind === 'income' ? 'Add income' : 'Add a recurring expense'}</DialogTitle>
            </DialogHeader>
            <Group>
                <Label htmlFor={`${id}-name`}>Name</Label>
                <Input {...describe('name')} value={name} onChange={(event) => setName(event.target.value)} autoComplete="off" />
                {message('name')}
            </Group>
            <div className="fin:grid fin:grid-cols-2 fin:gap-4">
                <Group>
                    <Label htmlFor={`${id}-amount`}>Amount</Label>
                    <Input {...describe('amount')} value={amount} onChange={(event) => setAmount(event.target.value)} inputMode="decimal" placeholder={money.text(EXAMPLE_AMOUNT)} autoComplete="off" className="fin:tabular-nums" />
                    {message('amount')}
                </Group>
                <Group>
                    <Select items={PERIOD_ITEMS} value={period} onValueChange={(value) => setPeriod(String(value))}>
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
                    {period === OTHER && (
                        <Input
                            {...describe('months')}
                            aria-label="Months between charges"
                            value={otherMonths}
                            onChange={(event) => setOtherMonths(event.target.value)}
                            inputMode="numeric"
                            placeholder="Months, like 4"
                            autoComplete="off"
                        />
                    )}
                    {message('months')}
                </Group>
            </div>
            {failure && (
                <p role="alert" className="fin:text-sm fin:text-destructive">
                    {failure}
                </p>
            )}
            <DialogFooter className="fin:items-center">
                {entry && !confirmingDelete && (
                    <Button ref={deleteButton} type="button" variant="destructive" className="fin:mr-auto" disabled={busy} onClick={() => askToDelete(true)}>
                        Delete
                    </Button>
                )}
                {entry && confirmingDelete ? (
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
                            onClick={() => void send('remove', entry.id)}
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
