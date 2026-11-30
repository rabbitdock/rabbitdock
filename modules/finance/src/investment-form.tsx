import type { BackendClient } from '@rabbitdock/contract'
import { Button, DialogFooter, DialogHeader, DialogTitle, Input, Label } from '@rabbitdock/ui'
import { useId, useRef, useState, type SubmitEvent } from 'react'
import { flushSync } from 'react-dom'
import type { Investment } from './investments'

interface InvestmentFormProps {
    // The investment to rename or delete, or null for a new one.
    investment: Investment | null
    backend: BackendClient
    onSaving(saving: boolean): void
    onDone(): Promise<void>
}

// What the dialog that adds an investment, renames it or deletes it with its balances shows.
export function InvestmentForm({ investment, backend, onSaving, onDone }: InvestmentFormProps) {
    const [name, setName] = useState(investment?.name ?? '')
    const [error, setError] = useState('')
    const [failure, setFailure] = useState('')
    const [busy, setBusy] = useState(false)
    const [confirmingDelete, setConfirmingDelete] = useState(false)
    const deleteButton = useRef<HTMLButtonElement>(null)
    const keepButton = useRef<HTMLButtonElement>(null)
    const id = useId()

    async function send(method: string, params: unknown) {
        setBusy(true)
        setFailure('')
        onSaving(true)
        try {
            await backend.call(method, params)
        } catch (reason) {
            setFailure((reason as Error).message)
            setBusy(false)
            return
        } finally {
            onSaving(false)
        }
        await onDone()
    }

    function save(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault()
        const found = name.trim() === '' ? 'Give it a name.' : ''
        // Rendered before the focus moves, so that a screen reader hears the field as invalid.
        flushSync(() => setError(found))
        if (found) {
            document.getElementById(`${id}-name`)?.focus()
            return
        }
        void send(investment ? 'renameInvestment' : 'createInvestment', investment ? { id: investment.id, name } : { name })
    }

    function askToDelete(asking: boolean) {
        flushSync(() => setConfirmingDelete(asking))
        const target = asking ? keepButton : deleteButton
        target.current?.focus()
    }

    return (
        <form onSubmit={save} noValidate className="fin:grid fin:gap-4">
            <DialogHeader>
                <DialogTitle className="fin:pr-8">{investment ? `Edit ${investment.name}` : 'Add an investment'}</DialogTitle>
            </DialogHeader>
            <div className="fin:grid fin:gap-2">
                <Label htmlFor={`${id}-name`}>Name</Label>
                <Input
                    id={`${id}-name`}
                    aria-invalid={error ? true : undefined}
                    aria-describedby={error ? `${id}-name-error` : undefined}
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Like CDB 2027"
                    autoComplete="off"
                />
                {error && (
                    <p id={`${id}-name-error`} className="fin:text-sm fin:text-destructive">
                        {error}
                    </p>
                )}
            </div>
            {failure && (
                <p role="alert" className="fin:text-sm fin:text-destructive">
                    {failure}
                </p>
            )}
            <DialogFooter className="fin:items-center">
                {investment && !confirmingDelete && (
                    <Button ref={deleteButton} type="button" variant="destructive" className="fin:mr-auto" disabled={busy} onClick={() => askToDelete(true)}>
                        Delete
                    </Button>
                )}
                {investment && confirmingDelete ? (
                    <>
                        <p id={`${id}-delete-question`} className="fin:mr-auto fin:text-sm">
                            Delete it with all of its balances?
                        </p>
                        <Button ref={keepButton} type="button" aria-describedby={`${id}-delete-question`} disabled={busy} onClick={() => askToDelete(false)}>
                            Keep it
                        </Button>
                        <Button type="button" variant="destructive" aria-describedby={`${id}-delete-question`} disabled={busy} onClick={() => void send('deleteInvestment', investment.id)}>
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
