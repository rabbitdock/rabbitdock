import './index.css'
import type { ModulePageProps } from '@rabbitdock/contract'
import { Button, Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@rabbitdock/ui'
import { CoinsIcon, SettingsIcon } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import type { Entry, Kind, Settings } from './entries'
import { EntryForm } from './entry-form'
import { EntrySection } from './entry-section'
import { InvestmentsPage } from './investments-page'
import { money } from './money'
import { Preferences } from './preferences'
import { Summary } from './summary'

// The two pages of Finance, which the tabs under its title show one at a time.
const TABS = [
    { id: 'budget', label: 'Budget' },
    { id: 'investments', label: 'Investments' },
] as const
type Tab = (typeof TABS)[number]['id']

// The tab survives a reload of the window, like the module chosen in the sidebar, see modules.ts in
// the app. The storage lasts as long as the window.
const TAB_KEY = 'rabbitdock.finance.tab'

// Sums up the income and the recurring expenses and lists each of them, or follows the investments,
// in the currency and the format chosen in the settings, which the first visit asks for before
// anything else. An entry opens in a dialog for editing.
export default function FinancePage({ backend, locale: systemLocale }: ModulePageProps) {
    const welcomeId = useId()
    const tabsId = useId()
    const [tab, setTab] = useState<Tab>(() => (sessionStorage.getItem(TAB_KEY) === 'investments' ? 'investments' : 'budget'))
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
    // The first currency's control leaves the page once the choice is saved, with the focus on it,
    // so the focus goes to the settings button that comes in its place and says the currency.
    const settingsButton = useRef<HTMLButtonElement>(null)
    const firstChoice = useRef(false)

    const load = useCallback(
        () =>
            // Each one is kept as soon as it comes, so that the investments, which only need the
            // settings, still open when the entries fail to load.
            Promise.all([backend.call('settings').then((loaded) => setSettings(loaded as Settings)), backend.call('list').then((list) => setEntries(list as Entry[]))]).then(
                () => setError(''),
                (reason: Error) => setError(`Could not load the income and expenses: ${reason.message}`),
            ),
        [backend],
    )
    useEffect(() => {
        void load()
    }, [load])

    // The page takes new settings at once, so that whatever opens next shows the amounts in them,
    // and takes back the backend's should the save fail, see Mistake and amountIn in money.ts for the
    // forms open meanwhile. Only the answer to the last save counts.
    const saves = useRef(0)
    function changeSettings(next: Settings & { currency: string }) {
        const turn = ++saves.current
        firstChoice.current = !settings?.currency
        setSettings(next)
        backend.call('saveSettings', next).then(
            (saved) => {
                if (turn !== saves.current) return
                setSettings(saved as Settings)
                setError('')
            },
            (reason: Error) => {
                setError(`Could not save the settings: ${reason.message}`)
                // A reading that fails too leaves the page as it is, with the message above.
                if (turn === saves.current) void backend.call('settings').then((loaded) => setSettings(loaded as Settings), () => {})
            },
        )
    }

    useEffect(() => {
        if (!firstChoice.current || !settings?.currency) return
        firstChoice.current = false
        // Only when the focus left with the control, so that it never moves away from where it is.
        if (document.activeElement === document.body) settingsButton.current?.focus()
    }, [settings?.currency])

    function chooseTab(next: Tab) {
        sessionStorage.setItem(TAB_KEY, next)
        setTab(next)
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
        // A wide window leaves the page at a width that still reads well. The one column may get
        // narrower than a list, which then scrolls on its own instead of the whole page.
        <div className="fin:mx-auto fin:grid fin:w-full fin:max-w-5xl fin:grid-cols-1 fin:gap-6 fin:px-5 fin:py-6">
            <div className="fin:flex fin:min-h-8 fin:items-center fin:justify-between fin:gap-4">
                <h2 className="fin:text-xl fin:font-semibold fin:tracking-tight">Finance</h2>
                {settings?.currency && (
                    <Dialog>
                        {/* Outlined, so that it reads as a button where nothing else is, with the gear
                            and the currency that the settings choose. */}
                        <DialogTrigger ref={settingsButton} render={<Button aria-label={`Settings (${settings.currency})`} className="fin:border-border" />}>
                            <SettingsIcon />
                            {settings.currency}
                        </DialogTrigger>
                        <DialogContent className="fin:sm:max-w-sm">
                            <DialogHeader>
                                <DialogTitle>Settings</DialogTitle>
                                <DialogDescription>Changing the currency keeps every amount as it was typed, without converting it, in the budget and in the investments.</DialogDescription>
                            </DialogHeader>
                            <Preferences settings={settings} systemLocale={systemLocale} onChange={changeSettings} />
                            <DialogFooter>
                                <DialogClose render={<Button variant="primary" />}>Done</DialogClose>
                            </DialogFooter>
                        </DialogContent>
                    </Dialog>
                )}
            </div>
            {error && <p role="alert">{error}</p>}
            {!error && settings === undefined && (
                <p role="status" className="fin:text-muted-foreground">
                    Loading...
                </p>
            )}
            {settings && !amounts && (
                <section
                    aria-labelledby={welcomeId}
                    className="fin:mx-auto fin:mt-8 fin:grid fin:w-full fin:max-w-sm fin:justify-items-center fin:gap-4 fin:rounded-lg fin:border fin:border-border fin:p-6 fin:text-center"
                >
                    <CoinsIcon className="fin:size-5 fin:text-muted-foreground" />
                    <h3 id={welcomeId} className="fin:font-semibold">
                        Which currency are your amounts in?
                    </h3>
                    <div className="fin:w-full">
                        <Preferences settings={settings} systemLocale={systemLocale} onChange={changeSettings} hideLabels />
                    </div>
                </section>
            )}
            {amounts && (
                <>
                    {/* Tabs as the keyboard expects them, one stop for the list, whose arrows move
                        between the tabs, each of which shows its page at once. */}
                    <div role="tablist" aria-label="Finance" className="fin:-mt-2 fin:flex fin:gap-5 fin:border-b fin:border-border">
                        {TABS.map((item, index) => {
                            const current = tab === item.id
                            return (
                                <button
                                    key={item.id}
                                    type="button"
                                    role="tab"
                                    id={`${tabsId}-${item.id}`}
                                    aria-selected={current}
                                    aria-controls={`${tabsId}-panel`}
                                    tabIndex={current ? 0 : -1}
                                    className={`fin:-mb-px fin:border-b-2 fin:pb-2 fin:text-sm fin:font-medium fin:transition-colors fin:focus-visible:rounded-sm fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden${current ? ' fin:border-foreground fin:text-foreground' : ' fin:border-transparent fin:text-muted-foreground fin:hover:text-foreground'}`}
                                    onClick={() => chooseTab(item.id)}
                                    onKeyDown={(event) => {
                                        const step = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
                                        if (step === 0) return
                                        event.preventDefault()
                                        const next = TABS[(index + step + TABS.length) % TABS.length]!
                                        chooseTab(next.id)
                                        document.getElementById(`${tabsId}-${next.id}`)?.focus()
                                    }}
                                >
                                    {item.label}
                                </button>
                            )
                        })}
                    </div>
                    {/* One column that may get narrower than a list, like the page's own, so the
                        list scrolls on its own. */}
                    <div role="tabpanel" id={`${tabsId}-panel`} aria-labelledby={`${tabsId}-${tab}`} className="fin:grid fin:grid-cols-1 fin:gap-6">
                        {tab === 'budget' ? (
                            entries && (
                                <>
                                {entries.length > 0 && <Summary income={income} expenses={expenses} money={amounts} locale={settings?.locale ?? systemLocale} />}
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
                            )
                        ) : (
                            <InvestmentsPage backend={backend} money={amounts} locale={settings?.locale ?? systemLocale} />
                        )}
                    </div>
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
