import type { BackendClient } from '@rabbitdock/contract'
import { Button, Dialog, DialogContent } from '@rabbitdock/ui'
import { ArrowLeftIcon, CalendarDaysIcon, ChevronRightIcon, PlusIcon, TrendingUpIcon, WalletIcon, type LucideIcon } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { BalanceChart } from './balance-chart'
import { BalanceForm } from './balance-form'
import { EDIT_CELL, EditButton } from './edit-button'
import { InvestmentForm } from './investment-form'
import { rangeStart, type ChartRange } from './chart'
import { afterLastBalance, formatDate, formatSpan, periods, today, type Balance, type Investment, type Movement } from './investments'
import { signedPercent, type Money } from './money'
import { KIND_ITEMS, MovementForm } from './movement-form'
import { combine, measure, monthPeriods, portfolioSeries, type Combined, type Measure, type PortfolioPoint } from './performance'
import { Gain, None, Signed } from './returns'

// Like the lists of the budget, see entry-section.tsx.
const CELL = 'fin:px-3 fin:py-2.5'
const FIRST_CELL = 'fin:py-2.5 fin:pr-3 fin:pl-5'
const SHORT_CELL = `${CELL} fin:w-36 fin:whitespace-nowrap`
const ACTION_CELL = 'fin:w-0 fin:py-1.5 fin:pr-3 fin:pl-3 fin:whitespace-nowrap'
// The list of investments has more columns, which take the width of what they hold, so that the
// name keeps the rest.
const LIST_CELL = `${CELL} fin:whitespace-nowrap`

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

// What an investment gained in its last period, in this month and since its first balance, each
// measured from the balance it starts at to the one it ends at, see performance.ts.
function returnsOf(investment: Investment) {
    const gains = periods(investment.balances, investment.movements)
    return {
        gains,
        last: measure(gains.slice(-1), investment.movements),
        month: measure(monthPeriods(gains, thisMonth()), investment.movements),
        total: measure(gains, investment.movements),
    }
}

// How far back the chart of all the investments goes, kept for the session like the tab.
const RANGE_KEY = 'rabbitdock.finance.chartRange'
const RANGES: ChartRange[] = ['1M', '3M', '1Y', 'All']
const RANGE_NAMES: Record<ChartRange, string> = { '1M': 'last month', '3M': 'last 3 months', '1Y': 'last year', All: 'all time' }

// What all the investments hold and gained, like the sums of the budget, the chart of their balance
// together, and every investment, by name, with its balance, the day of it, what it gained in its
// last period, in this month and since its first balance, and the button that updates its balance.
function InvestmentList({ investments, addId, onSelect, money, locale, onAdd, onBalance }: ViewProps & { investments: Investment[]; addId: string; onSelect(id: number): void }) {
    const titleId = useId()
    const addButton = useRef<HTMLButtonElement>(null)
    const rows = investments.toSorted((a, b) => a.name.localeCompare(b.name) || a.id - b.id)
    const returns = new Map(rows.map((investment) => [investment.id, returnsOf(investment)]))
    return (
        <>
            <PortfolioSummary investments={rows} returns={[...returns.values()]} money={money} locale={locale} />
            <PortfolioChart investments={rows} money={money} locale={locale} />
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
                    // Positioned, so that the text only a screen reader reads, which is positioned
                    // too, scrolls with the list instead of widening the page.
                    <div className="fin:relative fin:overflow-x-auto fin:rounded-b-lg fin:border-t fin:border-border">
                        <table aria-labelledby={titleId} className="fin:w-full fin:text-sm">
                            <thead className="fin:bg-sidebar fin:text-left fin:text-xs fin:text-foreground/80">
                                <tr>
                                    <th className={`${FIRST_CELL} fin:min-w-36 fin:font-medium`}>Name</th>
                                    <th className={`${LIST_CELL} fin:text-right fin:font-medium`}>Balance</th>
                                    <th className={`${LIST_CELL} fin:font-medium`}>Last update</th>
                                    <th className={`${LIST_CELL} fin:text-right fin:font-medium`}>Last return</th>
                                    <th className={`${LIST_CELL} fin:text-right fin:font-medium`}>This month</th>
                                    <th className={`${LIST_CELL} fin:text-right fin:font-medium`}>Total return</th>
                                    <th className={ACTION_CELL}>
                                        <span className="fin:sr-only">Update</span>
                                    </th>
                                </tr>
                            </thead>
                            <tbody>
                                {rows.map((investment) => {
                                    const latest = investment.balances.at(-1)
                                    const { gains, last, month, total } = returns.get(investment.id)!
                                    return (
                                        <tr key={investment.id} className="fin:border-t fin:border-border fin:align-top fin:transition-colors fin:hover:bg-accent/50">
                                            <td className={FIRST_CELL}>
                                                {/* The chevron says, without the pointer over it, that the name opens a page. */}
                                                <button
                                                    type="button"
                                                    className="fin:inline-flex fin:items-baseline fin:gap-1 fin:rounded-sm fin:text-left fin:font-medium fin:underline-offset-2 fin:hover:underline fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden"
                                                    onClick={() => onSelect(investment.id)}
                                                >
                                                    {investment.name}
                                                    <ChevronRightIcon className="fin:size-4 fin:shrink-0 fin:translate-y-0.5 fin:text-muted-foreground" />
                                                </button>
                                            </td>
                                            <td className={`${LIST_CELL} fin:text-right fin:tabular-nums`}>{latest ? money.format(latest.amount) : <None />}</td>
                                            <td className={`${LIST_CELL} fin:text-muted-foreground`}>{latest ? formatDate(latest.date, locale) : 'No balance yet'}</td>
                                            <ReturnCell measured={last} days={gains.at(-1)?.days} money={money} locale={locale} />
                                            <ReturnCell measured={month} month={thisMonth()} money={money} locale={locale} />
                                            <ReturnCell measured={total} money={money} locale={locale} />
                                            <td className={`${ACTION_CELL} fin:align-middle`}>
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
        </>
    )
}

// What every investment with a balance holds and gained together, see combine in performance.ts,
// once one has a balance. A percent is estimated when the investments were last updated on
// different days, and the notes say which days it measures and when it leaves out investments
// that cannot be measured yet, like one with a single balance, which still counts in the balance.
function PortfolioSummary({ investments, returns, money, locale }: { investments: Investment[]; returns: ReturnType<typeof returnsOf>[]; money: Money; locale: string }) {
    const titleId = useId()
    const held = investments.filter((investment) => investment.balances.length > 0)
    if (held.length === 0) return null
    const updated = held.map((investment) => investment.balances.at(-1)!.date).toSorted()
    const balance = held.reduce((sum, investment) => sum + investment.balances.at(-1)!.amount, 0)
    const month = combine(returns.map((item) => item.month))
    const total = combine(returns.map((item) => item.total))
    const count = (n: number) => (n === 1 ? '1 investment' : `${n} investments`)
    const note = (combined: Combined) => `${formatSpan(combined.from, combined.to, locale)}${combined.count < held.length ? `, ${combined.count} of ${count(held.length)}` : ''}`
    return (
        <section aria-labelledby={titleId} className="fin:grid fin:grid-cols-[repeat(auto-fit,minmax(13rem,1fr))] fin:gap-4">
            <h3 id={titleId} className="fin:sr-only">
                Summary
            </h3>
            <Figure
                label="Total balance"
                Icon={WalletIcon}
                note={`${count(held.length)}, updated ${updated[0] === updated.at(-1) ? formatDate(updated[0]!, locale) : formatSpan(updated[0]!, updated.at(-1)!, locale)}`}
            >
                {money.format(balance)}
            </Figure>
            <Figure label="This month" Icon={CalendarDaysIcon} note={month ? note(month) : 'No return this month yet'} rate={month && <Rate combined={month} locale={locale} />}>
                {month ? <Signed amount={month.return} money={money} /> : <None />}
            </Figure>
            <Figure label="Total return" Icon={TrendingUpIcon} note={total ? note(total) : 'Needs two balances of an investment'} rate={total && <Rate combined={total} locale={locale} />}>
                {total ? <Signed amount={total.return} money={money} /> : <None />}
            </Figure>
        </section>
    )
}

// The balance of all the investments together over time, see portfolioSeries in performance.ts,
// once there are two days to draw, over a month, three months, a year or all of it.
function PortfolioChart({ investments, money, locale }: { investments: Investment[]; money: Money; locale: string }) {
    const titleId = useId()
    const [range, setRange] = useState<ChartRange>(() => {
        const saved = sessionStorage.getItem(RANGE_KEY)
        return RANGES.find((item) => item === saved) ?? 'All'
    })
    const series = portfolioSeries(investments)
    if (series.length < 2) return null
    const start = rangeStart(range, today())
    const shown = start === undefined ? series : series.filter((point) => point.date >= start)

    function choose(next: ChartRange) {
        sessionStorage.setItem(RANGE_KEY, next)
        setRange(next)
    }

    return (
        <section aria-labelledby={titleId} className="fin:rounded-lg fin:border fin:border-border">
            <div className="fin:flex fin:flex-wrap fin:items-center fin:justify-between fin:gap-3 fin:py-2 fin:pr-3 fin:pl-5">
                <h3 id={titleId} className="fin:font-semibold">
                    Balance over time
                </h3>
                <div role="group" aria-label="Period" className="fin:flex fin:gap-1">
                    {RANGES.map((item) => (
                        <button
                            key={item}
                            type="button"
                            aria-pressed={item === range}
                            aria-label={`${item} (${RANGE_NAMES[item]})`}
                            onClick={() => choose(item)}
                            className={`fin:rounded-md fin:px-2 fin:py-1 fin:text-xs fin:font-medium fin:tabular-nums fin:transition-colors fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden${item === range ? ' fin:bg-accent fin:text-foreground' : ' fin:text-muted-foreground fin:hover:text-foreground'}`}
                        >
                            {item}
                        </button>
                    ))}
                </div>
            </div>
            <div className="fin:border-t fin:border-border">
                {shown.length < 2 ? (
                    <p className="fin:px-5 fin:py-8 fin:text-center fin:text-sm fin:text-muted-foreground">Fewer than two days with balances in this period.</p>
                ) : (
                    <BalanceChart key={range} points={shown} subject="Total balance" detail={(index) => <Carried point={shown[index]!} locale={locale} />} money={money} locale={locale} />
                )}
            </div>
        </section>
    )
}

// Which investments a point of the portfolio counts with a balance from an earlier day, the last one
// they have, or that every one has a balance of that day.
// One investment a line, so that the details stay narrow with many of them or long names.
function Carried({ point, locale }: { point: PortfolioPoint; locale: string }) {
    if (point.carried.length === 0) return <span className="fin:text-muted-foreground">Every balance from this day</span>
    return (
        <span className="fin:grid fin:text-muted-foreground">
            <span>With the last known {point.carried.length === 1 ? 'balance' : 'balances'} of </span>
            {point.carried.map((item, index) => (
                <span key={item.name + item.date} className="fin:break-words">
                    {item.name}, from {formatDate(item.date, locale)}
                    {index < point.carried.length - 1 && '; '}
                </span>
            ))}
        </span>
    )
}

// A cell of what an investment gained, with the percent under it, and how many days it took when
// the user skipped some. The month's also says which days it measures when they start in the month
// before, see monthPeriods in performance.ts.
function ReturnCell({ measured, days = 0, month, money, locale }: { measured: Measure | undefined; days?: number; month?: string; money: Money; locale: string }) {
    const combined = combine([measured])
    if (!combined) {
        return (
            <td className={`${LIST_CELL} fin:text-right`}>
                <None />
            </td>
        )
    }
    return (
        <td className={`${LIST_CELL} fin:text-right`}>
            <Signed amount={combined.return} money={money} />
            {days > 1 && <span className="fin:text-muted-foreground"> in {days} days</span>}
            <span className="fin:block fin:text-xs">
                (<Rate combined={combined} locale={locale} compact />)
            </span>
            {month && combined.from < `${month}-01` && <span className="fin:block fin:text-xs fin:text-muted-foreground">{formatSpan(combined.from, combined.to, locale)}</span>}
        </td>
    )
}

// The percent of what was gained, with its sign, a loss in the color of mistakes, and whether it is
// estimated. Without capital above zero there is no percent, which it says, apart from having no
// return at all, which the figures say with None.
function Rate({ combined, locale, compact = false }: { combined: Combined; locale: string; compact?: boolean }) {
    if (combined.rate === undefined) return <span className="fin:text-muted-foreground">{compact ? 'no capital' : 'No percent without capital above zero'}</span>
    // By the percent as written, so that a loss that rounds to 0,00% is not in red.
    const loss = Math.round(combined.rate * 10_000) < 0
    return (
        <>
            <span className={`fin:tabular-nums${loss ? ' fin:text-destructive' : ' fin:text-muted-foreground'}`}>{signedPercent(combined.rate, locale)}</span>
            {combined.estimated && <span className="fin:block fin:text-muted-foreground">Estimated · updated on different days</span>}
        </>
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
    const returns = returnsOf(investment)
    const byBalance = new Map(returns.gains.map((period) => [period.to.id, period]))
    const latest = investment.balances.at(-1)
    const [last, month, total] = [returns.last, returns.month, returns.total].map((measured) => combine([measured]))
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
                    <h3 ref={heading} id={titleId} tabIndex={-1} title={investment.name} className="fin:truncate fin:text-lg fin:font-semibold fin:focus-visible:outline-hidden">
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
                <Figure label="Last return" note={last ? formatSpan(last.from, last.to, locale) : 'Needs two balances'} rate={last && <Rate combined={last} locale={locale} />}>
                    {last ? <Signed amount={last.return} money={money} /> : <None />}
                </Figure>
                {/* With no period ending this month, its only balance is the first one, or it has none. */}
                <Figure
                    label="This month"
                    note={month ? formatSpan(month.from, month.to, locale) : latest?.date.startsWith(thisMonth()) ? 'Needs two balances' : 'No balance this month yet'}
                    rate={month && <Rate combined={month} locale={locale} />}
                >
                    {month ? <Signed amount={month.return} money={money} /> : <None />}
                </Figure>
                <Figure label="Total return" note={total ? formatSpan(total.from, total.to, locale) : 'Needs two balances'} rate={total && <Rate combined={total} locale={locale} />}>
                    {total ? <Signed amount={total.return} money={money} /> : <None />}
                </Figure>
            </div>
            {last && (
                <section aria-labelledby={chartId} className="fin:rounded-lg fin:border fin:border-border">
                    <h4 id={chartId} className="fin:py-3 fin:pr-3 fin:pl-5 fin:font-semibold">
                        Balance over time
                    </h4>
                    <div className="fin:border-t fin:border-border">
                        <BalanceChart
                            points={investment.balances}
                            subject="Balance"
                            detail={(index) => {
                                const period = byBalance.get(investment.balances[index]!.id)
                                return period ? <Gain period={period} money={money} /> : <span className="fin:text-muted-foreground">Start</span>
                            }}
                            money={money}
                            locale={locale}
                        />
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
                                    <th className={`${SHORT_CELL} fin:text-right fin:font-medium`}>Return</th>
                                    <td aria-hidden className={EDIT_CELL} />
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
                                                    data-edit
                                                    className="fin:rounded-sm fin:text-left fin:font-medium fin:underline-offset-2 fin:hover:underline fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden"
                                                    onClick={(event) => onBalance(investment, balance, event.currentTarget, updateButton.current)}
                                                >
                                                    {day}
                                                </button>
                                            </td>
                                            <td className={`${SHORT_CELL} fin:text-right fin:tabular-nums`}>{money.format(balance.amount)}</td>
                                            <td className={`${SHORT_CELL} fin:text-right`}>
                                                {period ? <Gain period={period} money={money} /> : <span className="fin:text-muted-foreground">Start</span>}
                                            </td>
                                            <td className={EDIT_CELL}>
                                                <EditButton />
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
                                    <th className={`${SHORT_CELL} fin:text-right fin:font-medium`}>Amount</th>
                                    <td aria-hidden className={EDIT_CELL} />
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
                                                    data-edit
                                                    className="fin:rounded-sm fin:text-left fin:font-medium fin:underline-offset-2 fin:hover:underline fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden"
                                                    onClick={(event) => onMovement(investment, movement, event.currentTarget, updateButton.current)}
                                                >
                                                    {day}
                                                </button>
                                            </td>
                                            <td className={`${SHORT_CELL} fin:text-muted-foreground`}>{label}</td>
                                            <td className={`${SHORT_CELL} fin:text-right fin:tabular-nums`}>{money.format(movement.amount)}</td>
                                            <td className={EDIT_CELL}>
                                                <EditButton />
                                            </td>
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

// A figure in a card, like the sums of the budget, see summary.tsx, with its percent under it when
// it has one.
function Figure({ label, note, Icon, rate, children }: { label: string; note: string; Icon?: LucideIcon; rate?: ReactNode; children: ReactNode }) {
    const id = useId()
    return (
        <div role="group" aria-labelledby={id} className="fin:grid fin:content-start fin:gap-2 fin:rounded-lg fin:border fin:border-border fin:p-4">
            <p id={id} className="fin:flex fin:items-center fin:gap-1.5 fin:text-sm fin:font-medium fin:text-muted-foreground">
                {Icon && <Icon className="fin:size-4 fin:shrink-0" />}
                {label}
            </p>
            <div className="fin:grid fin:gap-0.5">
                <p className="fin:text-2xl fin:font-semibold fin:tracking-tight fin:tabular-nums">{children}</p>
                {rate && <p className="fin:text-sm">{rate}</p>}
                <p className="fin:text-sm fin:text-muted-foreground">{note}</p>
            </div>
        </div>
    )
}

