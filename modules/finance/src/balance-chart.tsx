import { useLayoutEffect, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react'
import { chartScale, dateTicks, formatTick, nearest, valueTicks } from './chart'
import { AMOUNT_SCALE } from './entries'
import { formatDate } from './investments'
import type { Money } from './money'

const PLOT_HEIGHT = 176
// The dates go below the plot, inside the chart's height.
const AXIS_HEIGHT = 28
// Room around the line for the dot at its end.
const INSET = 8
// About the width of a date of the axis, like nov. de 2026, with room between two of them.
const TICK_WIDTH = 110
// A date of the axis this close to an edge lines up with the edge, so that it stays inside.
const EDGE = 48

interface BalanceChartProps {
    // By date, two of them at least.
    points: readonly { date: string; amount: number }[]
    // What the line is, like Balance, which starts the chart's name.
    subject: string
    // More about a point, under its amount and date, like what it gained.
    detail(index: number): ReactNode
    money: Money
    locale: string
}

// A balance over time, a line through the points, at the real distance between their dates, so
// that skipped days keep their room without a balance made up for them. Pointing at the chart, or
// going through it with the arrow keys, shows the point closest to that day, with its detail. The
// list under the chart has the same numbers.
export function BalanceChart({ points: balances, subject, detail, money, locale }: BalanceChartProps) {
    const plot = useRef<HTMLDivElement>(null)
    const [width, setWidth] = useState(0)
    // The balance that the chart shows the details of, and the one a screen reader heard of last.
    const [active, setActive] = useState<number>()
    const [spoken, setSpoken] = useState<number>()

    useLayoutEffect(() => {
        const observer = new ResizeObserver(([entry]) => setWidth(entry!.contentRect.width))
        observer.observe(plot.current!)
        return () => observer.disconnect()
    }, [])

    const first = balances[0]!
    const last = balances.at(-1)!
    const amounts = balances.map((balance) => balance.amount)
    const values = valueTicks(Math.min(...amounts), Math.max(...amounts), 4, AMOUNT_SCALE / 10 ** money.digits)
    const scale = chartScale(first.date, last.date, values[0]!, values.at(-1)!, { left: INSET, right: width - INSET, top: INSET, bottom: PLOT_HEIGHT })
    const points = balances.map((balance) => ({ x: scale.x(balance.date), y: scale.y(balance.amount) }))
    const dates = dateTicks(first.date, last.date, Math.max(2, Math.floor(width / TICK_WIDTH)))
    const height = PLOT_HEIGHT + AXIS_HEIGHT
    const shown = active === undefined ? undefined : balances[active]
    const heard = spoken === undefined ? undefined : balances[spoken]

    function point(event: PointerEvent<HTMLDivElement>) {
        const x = event.clientX - event.currentTarget.getBoundingClientRect().left
        setActive(nearest(points.map((place) => place.x), x))
    }

    // Keys with a modifier, like Alt and the left arrow that goes back, stay the browser's.
    function move(event: KeyboardEvent<HTMLDivElement>) {
        if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return
        const current = active ?? balances.length - 1
        const next = { ArrowLeft: current - 1, ArrowRight: current + 1, Home: 0, End: balances.length - 1 }[event.key]
        if (next === undefined) return
        event.preventDefault()
        const index = Math.min(Math.max(next, 0), balances.length - 1)
        setActive(index)
        setSpoken(index)
    }

    const anchor = (x: number) => (x < EDGE ? 'start' : x > width - EDGE ? 'end' : 'middle')
    return (
        <>
            <div className="fin:grid fin:grid-cols-[auto_minmax(0,1fr)] fin:gap-x-3 fin:px-5 fin:py-4">
                {/* The values of the axis all go in one cell, so that the column is as wide as the
                    widest of them, each one moved down to its line. */}
                <div aria-hidden className="fin:grid fin:text-right fin:text-xs fin:text-muted-foreground fin:tabular-nums" style={{ height }}>
                    {values.map((value) => (
                        <span key={value} className="fin:self-start" style={{ gridArea: '1 / 1', translate: `0 calc(${scale.y(value)}px - 50%)` }}>
                            {money.format(value)}
                        </span>
                    ))}
                </div>
                <div
                    ref={plot}
                    role="img"
                    tabIndex={0}
                    aria-label={`${subject} from ${money.format(first.amount)} on ${formatDate(first.date, locale)} to ${money.format(last.amount)} on ${formatDate(last.date, locale)}. The arrow keys go through the balances.`}
                    className="fin:relative fin:rounded-sm fin:focus-visible:ring-2 fin:focus-visible:ring-ring fin:focus-visible:outline-hidden"
                    style={{ height }}
                    onPointerMove={point}
                    onPointerLeave={(event) => document.activeElement !== event.currentTarget && setActive(undefined)}
                    onFocus={() => {
                        const index = active ?? balances.length - 1
                        setActive(index)
                        setSpoken(index)
                    }}
                    onBlur={() => {
                        setActive(undefined)
                        setSpoken(undefined)
                    }}
                    onKeyDown={move}
                >
                    {width > 0 && (
                        // The line keeps inside the chart, so that it never widens the page, also between
                        // the moment the window narrows and the one the chart learns its new width.
                        <svg aria-hidden width={width} height={height} className="fin:block fin:max-w-full">
                            {values.map((value) => {
                                // On a whole pixel, so that the line stays a hairline.
                                const y = Math.round(scale.y(value)) + 0.5
                                return <line key={value} x1={0} x2={width} y1={y} y2={y} className="fin:stroke-border" />
                            })}
                            {dates.dates.map((date) => {
                                const x = scale.x(date)
                                const side = anchor(x)
                                return (
                                    <text key={date} x={side === 'start' ? 0 : side === 'end' ? width : x} y={PLOT_HEIGHT + 20} textAnchor={side} className="fin:fill-muted-foreground fin:text-xs">
                                        {formatTick(date, dates.byMonth, locale)}
                                    </text>
                                )
                            })}
                            {shown && <line x1={points[active!]!.x} x2={points[active!]!.x} y1={0} y2={PLOT_HEIGHT} className="fin:stroke-muted-foreground/50" />}
                            <path
                                d={points.map((place, index) => `${index === 0 ? 'M' : 'L'}${place.x} ${place.y}`).join(' ')}
                                fill="none"
                                strokeWidth={2}
                                strokeLinejoin="round"
                                strokeLinecap="round"
                                className="fin:stroke-ring"
                            />
                            <Dot x={points.at(-1)!.x} y={points.at(-1)!.y} />
                            {shown && <Dot x={points[active!]!.x} y={points[active!]!.y} />}
                        </svg>
                    )}
                    {shown && (
                        <div
                            className="fin:pointer-events-none fin:absolute fin:top-0 fin:grid fin:gap-0.5 fin:rounded-md fin:border fin:border-border fin:bg-background fin:px-3 fin:py-2 fin:text-xs fin:w-max"
                            style={detailsPlace(points[active!]!.x, width)}
                        >
                            <span className="fin:text-sm fin:font-semibold fin:tabular-nums">{money.format(shown.amount)}</span>
                            <span className="fin:text-muted-foreground">{formatDate(shown.date, locale)}</span>
                            {detail(active!)}
                        </div>
                    )}
                </div>
            </div>
            <p aria-live="polite" className="fin:sr-only">
                {heard && (
                    <>
                        {money.format(heard.amount)} on {formatDate(heard.date, locale)}, {detail(spoken!)}
                    </>
                )}
            </p>
        </>
    )
}

// Where the details of a point go, beside it on the side with more room, which they never pass, so
// that they never widen the page either.
function detailsPlace(x: number, width: number) {
    const gap = 12
    const room = (side: number) => ({ maxWidth: Math.min(256, side - gap) })
    return x > width / 2 ? { right: width - x + gap, ...room(x) } : { left: x + gap, ...room(width - x) }
}

// A dot on the line, edged in the color of the background, so that it stands out where it crosses
// the line.
function Dot({ x, y }: { x: number; y: number }) {
    return <circle cx={x} cy={y} r={4} strokeWidth={2} className="fin:fill-ring fin:stroke-background" />
}
