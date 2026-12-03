import type { BackendClient } from '@rabbitdock/contract'
import { Button, Dialog, DialogContent } from '@rabbitdock/ui'
import { ArrowLeftIcon, PlusIcon } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { BalanceChart } from './balance-chart'
import { BalanceForm } from './balance-form'
import { InvestmentForm } from './investment-form'
import { afterLastBalance, formatDate, monthReturn, periods, today, totalReturn, type Balance, type Investment, type Movement } from './investments'
import type { Money } from './money'
import { KIND_ITEMS, MovementForm } from './movement-form'
import { Gain, None, Signed } from './returns'

// Like the lists of the budget, see entry-section.tsx.
const CELL = 'fin:px-3 fin:py-2.5'
const FIRST_CELL = 'fin:py-2.5 fin:pr-3 fin:pl-5'
const SHORT_CELL = `${CELL} fin:w-36 fin:whitespace-nowrap`
const ACTION_CELL = 'fin:w-0 fin:py-1.5 fin:pr-3 fin:pl-3 fin:whitespace-nowrap'

// The dialog that is open, with what it works on.
type OpenDialog =
    | { kind: 'investment'; investment: Investment | null }
    | { kind: 'balance'; investment: Investment; balance: Balance | null }
    | { kind: 'movement'; investment: Investment; movement: Movement | null }

interface InvestmentsPageProps {
    backend: BackendClient
    money: Money
    locale: string
}

// The investments, each with its balance and what it gained, from the balances that the user types
// in. Updating a balance, the page's most common task, takes one button on each investment's row,
// and on its own page, which also lists its balances and its contributions and withdrawals to edit.
export function InvestmentsPage({ backend, money, locale }: InvestmentsPageProps) {
    const [investments, setInvestments] = useState<Investment[]>()
    const [error, setError] = useState('')
    const [selectedId, setSelectedId] = useState<number>()
    const [dialog, setDialog] = useState<OpenDialog>()
    // While a form waits for the backend, the dialog stays open, see index.tsx.
    const [saving, setSaving] = useState(false)
    // The focus goes back to the button that opened the dialog, or to the fallback when that button
    // is gone, like the row of a deleted investment, or to the list's add button when both are, like
    // after deleting the investment whose page was open.
    const opener = useRef<HTMLElement | null>(null)
    const fallback = useRef<HTMLElement | null>(null)
    const addId = useId()

    const load = useCallback(
        () =>
            backend.call('investments').then(
                (list) => {
                    setInvestments(list as Investment[])
                    setError('')
                },
                (reason: Error) => setError(`Could not load the investments: ${reason.message}`),
            ),
        [backend],
    )
    useEffect(() => {
        void load()
    }, [load])

    // The lists reload before the dialog closes, so that a deleted row is gone by the time focus
    // goes back.
    async function done() {
        await load()
        setDialog(undefined)
    }

    const open = (next: OpenDialog, button: HTMLElement, otherwise: HTMLElement | null) => {
        opener.current = button
        fallback.current = otherwise
        setDialog(next)
    }

    const selected = investments?.find((investment) => investment.id === selectedId)
    const view = {
        money,
        locale,
        onAdd: (button: HTMLElement) => open({ kind: 'investment', investment: null }, button, button),
        onEdit: (investment: Investment, button: HTMLElement, otherwise: HTMLElement | null) => open({ kind: 'investment', investment }, button, otherwise),
        onBalance: (investment: Investment, balance: Balance | null, button: HTMLElement, otherwise: HTMLElement | null) => open({ kind: 'balance', investment, balance }, button, otherwise),
        onMovement: (investment: Investment, movement: Movement | null, button: HTMLElement, otherwise: HTMLElement | null) => open({ kind: 'movement', investment, movement }, button, otherwise),
    }

    return (
        <>
            {error && <p role="alert">{error}</p>}
            {!error && investments === undefined && (
                <p role="status" className="fin:text-muted-foreground">
                    Loading...
                </p>
            )}
            {investments &&
                (selected ? (
                    <InvestmentDetail investment={selected} onBack={() => setSelectedId(undefined)} {...view} />
                ) : (
                    <InvestmentList investments={investments} addId={addId} onSelect={setSelectedId} {...view} />
                ))}
            {/* A click outside would lose what was typed, so only Escape and the close button close
                it, and not during a save. */}
            <Dialog open={dialog !== undefined} onOpenChange={(isOpen) => !isOpen && !saving && setDialog(undefined)} disablePointerDismissal>
                <DialogContent
                    className="fin:sm:max-w-md"
                    finalFocus={() => [opener.current, fallback.current].find((element) => element?.isConnected) ?? document.getElementById(addId)}
                >
                    {dialog?.kind === 'investment' && <InvestmentForm key={dialog.investment?.id ?? 'new'} investment={dialog.investment} backend={backend} onSaving={setSaving} onDone={done} />}
                    {dialog?.kind === 'balance' && (
                        <BalanceForm
                            key={`${dialog.investment.id} ${dialog.balance?.id ?? 'new'}`}
                            investment={dialog.investment}
                            balance={dialog.balance}
                            money={money}
                            locale={locale}
                            backend={backend}
                            onSaving={setSaving}
                            onDone={done}
                        />
                    )}
                    {dialog?.kind === 'movement' && (
                        <MovementForm
                            key={`${dialog.investment.id} ${dialog.movement?.id ?? 'new'}`}
                            investment={dialog.investment}
                            movement={dialog.movement}
                            money={money}
                            locale={locale}
                            backend={backend}
                            onSaving={setSaving}
                            onDone={done}
                        />
                    )}
                </DialogContent>
            </Dialog>
        </>
    )
}

interface ViewProps {
    money: Money
    locale: string
    onAdd(button: HTMLElement): void
    onEdit(investment: Investment, button: HTMLElement, otherwise: HTMLElement | null): void
    onBalance(investment: Investment, balance: Balance | null, button: HTMLElement, otherwise: HTMLElement | null): void
    onMovement(investment: Investment, movement: Movement | null, button: HTMLElement, otherwise: HTMLElement | null): void
}

// The month of today, whose return the page shows.
const thisMonth = () => today().slice(0, 7)

// Every investment, by name, with its balance, the day of it, what it gained in its last period, in
// this month and since its first balance, and the button that updates its balance.
function InvestmentList({ investments, addId, onSelect, money, locale, onAdd, onBalance }: ViewProps & { investments: Investment[]; addId: string; onSelect(id: number): void }) {
    const titleId = useId()
    const addButton = useRef<HTMLButtonElement>(null)
    const rows = investments.toSorted((a, b) => a.name.localeCompare(b.name) || a.id - b.id)
    return (
        <section aria-labelledby={titleId} className="fin:rounded-lg fin:border fin:border-border">
            <div className="fin:flex fin:items-center fin:justify-between fin:gap-4 fin:py-3 fin:pr-3 fin:pl-5">
                <h3 id={titleId} className="fin:font-semibold">
                    Investments
                </h3>
                <Button ref={addButton} id={addId} onClick={(event) => onAdd(event.currentTarget)}>
                    <PlusIcon />
                    Add investment
                </Button>
            </div>
            {rows.length === 0 ? (
                <p className="fin:border-t fin:border-border fin:px-5 fin:py-8 fin:text-center fin:text-sm fin:text-muted-foreground">No investments yet.</p>
            ) : (
                <div className="fin:overflow-x-auto fin:rounded-b-lg fin:border-t fin:border-border">
                    <table aria-labelledby={titleId} className="fin:w-full fin:text-sm">
                        <thead className="fin:bg-sidebar fin:text-left fin:text-xs fin:text-foreground/80">
                            <tr>
                                <th className={`${FIRST_CELL} fin:font-medium`}>Name</th>
                                <th className={`${SHORT_CELL} fin:text-right fin:font-medium`}>Balance</th>
                                <th className={`${SHORT_CELL} fin:font-medium`}>Day</th>
                                <th className={`${SHORT_CELL} fin:text-right fin:font-medium`}>Last return</th>
                                <th className={`${SHORT_CELL} fin:text-right fin:font-medium`}>This month</th>
                                <th className={`${SHORT_CELL} fin:text-right fin:font-medium`}>Total return</th>
                                <th className={ACTION_CELL}>
                                    <span className="fin:sr-only">Update</span>
                                </th>
                            </tr>
                        </thead>
                        <tbody>
                            {rows.map((investment) => {
                                const latest = investment.balances.at(-1)
                                const gains = periods(investment.balances, investment.movements)
                                const month = monthReturn(gains, thisMonth())
                                return (
                                    <tr key={investment.id} className="fin:border-t fin:border-border fin:transition-colors fin:hover:bg-accent/50">
                                        <td className={FIRST_CELL}>
                                            <button
                                                type="button"
                                                className="fin:rounded-sm fin:text-left fin:font-medium fin:underline-offset-2 fin:hover:underline fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden"
                                                onClick={() => onSelect(investment.id)}
                                            >
                                                {investment.name}
                                            </button>
                                        </td>
                                        <td className={`${SHORT_CELL} fin:text-right fin:tabular-nums`}>{latest ? money.format(latest.amount) : <None />}</td>
                                        <td className={`${SHORT_CELL} fin:text-muted-foreground`}>{latest ? formatDate(latest.date, locale) : 'No balance yet'}</td>
                                        <td className={`${SHORT_CELL} fin:text-right`}>{gains.length > 0 ? <Gain period={gains.at(-1)!} money={money} /> : <None />}</td>
                                        <td className={`${SHORT_CELL} fin:text-right`}>{month === undefined ? <None /> : <Signed amount={month} money={money} />}</td>
                                        <td className={`${SHORT_CELL} fin:text-right`}>{gains.length > 0 ? <Signed amount={totalReturn(gains)} money={money} /> : <None />}</td>
                                        <td className={ACTION_CELL}>
                                            <Button
                                                variant="outline"
                                                aria-label={`Update balance of ${investment.name}`}
                                                onClick={(event) => onBalance(investment, null, event.currentTarget, addButton.current)}
                                            >
                                                Update balance
                                            </Button>
                                        </td>
                                    </tr>
                                )
                            })}
                        </tbody>
                    </table>
                </div>
            )}
        </section>
    )
}

// One investment, with what it holds and gained, the chart of its balance once it has two, and its
// balances and its contributions and withdrawals, newest first, each of which opens for editing.
function InvestmentDetail({ investment, onBack, money, locale, onEdit, onBalance, onMovement }: ViewProps & { investment: Investment; onBack(): void }) {
    const titleId = useId()
    const chartId = useId()
    const balancesId = useId()
    const movementsId = useId()
    const backButton = useRef<HTMLButtonElement>(null)
    const updateButton = useRef<HTMLButtonElement>(null)
    const gains = periods(investment.balances, investment.movements)
    const byBalance = new Map(gains.map((period) => [period.to.id, period]))
    const first = investment.balances[0]
    const latest = investment.balances.at(-1)
    const last = gains.at(-1)
    const month = monthReturn(gains, thisMonth())
    const pending = afterLastBalance(investment.balances, investment.movements).length

    // The heading of the page gets the focus, so that the keyboard starts there and a screen reader
    // hears which investment it is.
    const heading = useRef<HTMLHeadingElement>(null)
    useEffect(() => heading.current?.focus(), [investment.id])

    return (
        <section aria-labelledby={titleId} className="fin:grid fin:grid-cols-1 fin:gap-4">
            <div className="fin:flex fin:flex-wrap fin:items-center fin:justify-between fin:gap-3">
                <div className="fin:flex fin:min-w-0 fin:items-center fin:gap-1">
                    <Button ref={backButton} size="icon" aria-label="All investments" onClick={onBack}>
                        <ArrowLeftIcon />
                    </Button>
                    <h3 ref={heading} id={titleId} tabIndex={-1} className="fin:truncate fin:text-lg fin:font-semibold fin:focus-visible:outline-hidden">
                        {investment.name}
                    </h3>
                </div>
                <div className="fin:flex fin:gap-1">
                    <Button onClick={(event) => onEdit(investment, event.currentTarget, backButton.current)}>Edit</Button>
                    <Button onClick={(event) => onMovement(investment, null, event.currentTarget, backButton.current)}>Add movement</Button>
                    <Button ref={updateButton} variant="outline" onClick={(event) => onBalance(investment, null, event.currentTarget, backButton.current)}>
                        Update balance
                    </Button>
                </div>
            </div>
            {/* Stays until a balance includes them, so that the page says the balance needs updating.
                The dialog of the movement already said so as it was typed. */}
            {latest && pending > 0 && (
                <p className="fin:rounded-lg fin:border fin:border-border fin:bg-sidebar fin:px-4 fin:py-3 fin:text-sm">
                    {pending === 1 ? 'A movement' : `${pending} movements`} after the last balance, of {formatDate(latest.date, locale)}, {pending === 1 ? 'is' : 'are'} not in the returns yet.
                    Update the balance to include {pending === 1 ? 'it' : 'them'}.
                </p>
            )}
            <div className="fin:grid fin:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] fin:gap-4">
                <Figure label="Balance" note={latest ? `on ${formatDate(latest.date, locale)}` : 'No balance yet'}>
                    {latest ? money.format(latest.amount) : <None />}
                </Figure>
                <Figure label="Last return" note={last ? `since ${formatDate(last.from.date, locale)}` : 'Needs two balances'}>
                    {last ? <Signed amount={last.return} money={money} /> : <None />}
                </Figure>
                {/* With no period ending this month, its only balance is the first one, or it has none. */}
                <Figure label="This month" note={month !== undefined ? 'up to the last balance' : latest?.date.startsWith(thisMonth()) ? 'Needs two balances' : 'No balance this month yet'}>
                    {month === undefined ? <None /> : <Signed amount={month} money={money} />}
                </Figure>
                <Figure label="Total return" note={first && last ? `since ${formatDate(first.date, locale)}` : 'Needs two balances'}>
                    {last ? <Signed amount={totalReturn(gains)} money={money} /> : <None />}
                </Figure>
            </div>
            {last && (
                <section aria-labelledby={chartId} className="fin:rounded-lg fin:border fin:border-border">
                    <h4 id={chartId} className="fin:py-3 fin:pr-3 fin:pl-5 fin:font-semibold">
                        Balance over time
                    </h4>
                    <div className="fin:border-t fin:border-border">
                        <BalanceChart balances={investment.balances} byBalance={byBalance} money={money} locale={locale} />
                    </div>
                </section>
            )}
            <section aria-labelledby={balancesId} className="fin:rounded-lg fin:border fin:border-border">
                <h4 id={balancesId} className="fin:py-3 fin:pr-3 fin:pl-5 fin:font-semibold">
                    Balances
                </h4>
                {investment.balances.length === 0 ? (
                    <p className="fin:border-t fin:border-border fin:px-5 fin:py-8 fin:text-center fin:text-sm fin:text-muted-foreground">No balance yet.</p>
                ) : (
                    <div className="fin:overflow-x-auto fin:rounded-b-lg fin:border-t fin:border-border">
                        <table aria-labelledby={balancesId} className="fin:w-full fin:text-sm">
                            <thead className="fin:bg-sidebar fin:text-left fin:text-xs fin:text-foreground/80">
                                <tr>
                                    <th className={`${FIRST_CELL} fin:font-medium`}>Day</th>
                                    <th className={`${SHORT_CELL} fin:text-right fin:font-medium`}>Balance</th>
                                    <th className={`${SHORT_CELL} fin:pr-5 fin:text-right fin:font-medium`}>Return</th>
                                </tr>
                            </thead>
                            <tbody>
                                {investment.balances.toReversed().map((balance) => {
                                    const period = byBalance.get(balance.id)
                                    const day = formatDate(balance.date, locale)
                                    return (
                                        <tr key={balance.id} className="fin:border-t fin:border-border fin:transition-colors fin:hover:bg-accent/50">
                                            <td className={FIRST_CELL}>
                                                <button
                                                    type="button"
                                                    aria-label={`Edit the balance of ${day}`}
                                                    className="fin:rounded-sm fin:text-left fin:font-medium fin:underline-offset-2 fin:hover:underline fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden"
                                                    onClick={(event) => onBalance(investment, balance, event.currentTarget, updateButton.current)}
                                                >
                                                    {day}
                                                </button>
                                            </td>
                                            <td className={`${SHORT_CELL} fin:text-right fin:tabular-nums`}>{money.format(balance.amount)}</td>
                                            <td className={`${SHORT_CELL} fin:pr-5 fin:text-right`}>
                                                {period ? <Gain period={period} money={money} /> : <span className="fin:text-muted-foreground">Start</span>}
                                            </td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
            <section aria-labelledby={movementsId} className="fin:rounded-lg fin:border fin:border-border">
                <h4 id={movementsId} className="fin:py-3 fin:pr-3 fin:pl-5 fin:font-semibold">
                    Contributions and withdrawals
                </h4>
                {investment.movements.length === 0 ? (
                    <p className="fin:border-t fin:border-border fin:px-5 fin:py-8 fin:text-center fin:text-sm fin:text-muted-foreground">No contributions or withdrawals yet.</p>
                ) : (
                    <div className="fin:overflow-x-auto fin:rounded-b-lg fin:border-t fin:border-border">
                        <table aria-labelledby={movementsId} className="fin:w-full fin:text-sm">
                            <thead className="fin:bg-sidebar fin:text-left fin:text-xs fin:text-foreground/80">
                                <tr>
                                    <th className={`${FIRST_CELL} fin:font-medium`}>Day</th>
                                    <th className={`${SHORT_CELL} fin:font-medium`}>Kind</th>
                                    <th className={`${SHORT_CELL} fin:pr-5 fin:text-right fin:font-medium`}>Amount</th>
                                </tr>
                            </thead>
                            <tbody>
                                {investment.movements.toReversed().map((movement) => {
                                    const label = KIND_ITEMS.find((item) => item.value === movement.kind)!.label
                                    const day = formatDate(movement.date, locale)
                                    return (
                                        <tr key={movement.id} className="fin:border-t fin:border-border fin:transition-colors fin:hover:bg-accent/50">
                                            <td className={FIRST_CELL}>
                                                <button
                                                    type="button"
                                                    aria-label={`Edit the ${label.toLowerCase()} of ${day}`}
                                                    className="fin:rounded-sm fin:text-left fin:font-medium fin:underline-offset-2 fin:hover:underline fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden"
                                                    onClick={(event) => onMovement(investment, movement, event.currentTarget, updateButton.current)}
                                                >
                                                    {day}
                                                </button>
                                            </td>
                                            <td className={`${SHORT_CELL} fin:text-muted-foreground`}>{label}</td>
                                            <td className={`${SHORT_CELL} fin:pr-5 fin:text-right fin:tabular-nums`}>{money.format(movement.amount)}</td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </section>
        </section>
    )
}

// A figure in a card, like the sums of the budget, see summary.tsx.
function Figure({ label, note, children }: { label: string; note: string; children: ReactNode }) {
    const id = useId()
    return (
        <div role="group" aria-labelledby={id} className="fin:grid fin:gap-2 fin:rounded-lg fin:border fin:border-border fin:p-4">
            <p id={id} className="fin:text-sm fin:font-medium fin:text-muted-foreground">
                {label}
            </p>
            <div className="fin:grid fin:gap-0.5">
                <p className="fin:text-2xl fin:font-semibold fin:tracking-tight fin:tabular-nums">{children}</p>
                <p className="fin:text-sm fin:text-muted-foreground">{note}</p>
            </div>
        </div>
    )
}

