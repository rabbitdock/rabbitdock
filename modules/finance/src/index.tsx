import './index.css'
import type { ModulePageProps } from '@rabbitdock/contract'
import { Dialog, DialogContent } from '@rabbitdock/ui'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { Entry, Kind, Settings } from './entries'
import { EntryForm } from './entry-form'
import { EntrySection } from './entry-section'
import { money } from './money'
import { Preferences } from './preferences'
import { Summary } from './summary'

// Sums up the income and the recurring expenses and lists each of them, in the currency and the
// format chosen at the top. An entry opens in a dialog for editing.
export default function FinancePage({ backend, locale: systemLocale }: ModulePageProps) {
    const [settings, setSettings] = useState<Settings>()
    const [entries, setEntries] = useState<Entry[]>()
    const [error, setError] = useState('')
    // The entry in the dialog, or null for a new one of the kind, or undefined while the dialog is
    // closed.
    const [editing, setEditing] = useState<{ kind: Kind; entry: Entry | null }>()
    // While the form waits for the backend, the dialog stays open, so that closing it never looks
    // like it stopped a save that still happens.
    const [saving, setSaving] = useState(false)
    // The focus goes back to the button that opened the dialog, or to the add button of its list
    // when that button left with a deleted entry.
    const opener = useRef<HTMLElement | null>(null)
    const fallback = useRef<HTMLElement | null>(null)

    const load = useCallback(
        () =>
            Promise.all([backend.call('settings'), backend.call('list')]).then(
                ([loadedSettings, list]) => {
                    setSettings(loadedSettings as Settings)
                    setEntries(list as Entry[])
                    setError('')
                },
                (reason: Error) => setError(`Could not load the income and expenses: ${reason.message}`),
            ),
        [backend],
    )
    useEffect(() => {
        void load()
    }, [load])

    function changeSettings(next: Settings & { currency: string }) {
        backend.call('saveSettings', next).then(
            (saved) => {
                setSettings(saved as Settings)
                setError('')
            },
            (reason: Error) => setError(`Could not save the settings: ${reason.message}`),
        )
    }

    const amounts = useMemo(() => (settings?.currency ? money(settings.currency, settings.locale ?? systemLocale) : undefined), [settings, systemLocale])

    const openFor = (kind: Kind) => (entry: Entry | null, button: HTMLElement, add: HTMLElement | null) => {
        opener.current = button
        fallback.current = add
        setEditing({ kind, entry })
    }

    function toggle(entry: Entry) {
        backend.call('setExcluded', { id: entry.id, excluded: !entry.excluded }).then(
            () => load(),
            (reason: Error) => setError(`Could not change ${entry.name}: ${reason.message}`),
        )
    }

    // The lists reload before the dialog closes, so that a deleted entry is gone by the time focus
    // goes back.
    async function done() {
        await load()
        setEditing(undefined)
    }

    const income = entries?.filter((entry) => entry.kind === 'income') ?? []
    const expenses = entries?.filter((entry) => entry.kind === 'expense') ?? []

    return (
        <div className="fin:grid fin:gap-8 fin:p-6">
            {error && <p role="alert">{error}</p>}
            {!error && settings === undefined && (
                <p role="status" className="fin:text-muted-foreground">
                    Loading...
                </p>
            )}
            {settings && <Preferences settings={settings} systemLocale={systemLocale} onChange={changeSettings} />}
            {settings && !amounts && <p className="fin:text-muted-foreground">Choose the currency of your amounts to start.</p>}
            {entries && amounts && (
                <>
                    {entries.length > 0 && <Summary income={income} expenses={expenses} money={amounts} />}
                    <EntrySection title="Income" addLabel="Add income" emptyText="No income yet." entries={income} money={amounts} onOpen={openFor('income')} onToggle={toggle} />
                    <EntrySection
                        title="Recurring expenses"
                        addLabel="Add expense"
                        emptyText="No recurring expenses yet."
                        entries={expenses}
                        money={amounts}
                        onOpen={openFor('expense')}
                        onToggle={toggle}
                    />
                </>
            )}
            {/* A click outside would close the dialog and lose what was typed, so only Escape and
                the close button close it, and not during a save. */}
            <Dialog open={editing !== undefined} onOpenChange={(isOpen) => !isOpen && !saving && setEditing(undefined)} disablePointerDismissal>
                <DialogContent className="fin:sm:max-w-md" finalFocus={() => (opener.current?.isConnected ? opener.current : fallback.current)}>
                    {editing && amounts && (
                        <EntryForm
                            key={editing.entry?.id ?? `new ${editing.kind}`}
                            entry={editing.entry}
                            kind={editing.kind}
                            money={amounts}
                            backend={backend}
                            onSaving={setSaving}
                            onDone={done}
                        />
                    )}
                </DialogContent>
            </Dialog>
        </div>
    )
}
