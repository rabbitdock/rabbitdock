import type { BackendClient } from '@rabbitdock/contract'
import { Button, Input } from '@rabbitdock/ui'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { sizeOf } from './downloads'
import { formatDuration } from './formats'
import type { LibraryFiles, LibraryItem } from './library'
import { dayOf, DEFAULT_SORT, fileStates, foundOf, nextSort, noticesOf, pageOf, qualityOf, rangeOf, searchItems, sortItems, summaryOf, type FileState, type SortColumn } from './library-list'
import { SortableHeader } from './sortable-header'

// Like the lists of Finance, the card's padding at the edges and a gap between the columns, which keep
// their width whatever they hold, so that they stay in place from one page or search to the next, and
// leave the title the rest of it and the wrapping.
const FIRST_CELL = 'med:min-w-52 med:py-2.5 med:pr-3 med:pl-5'
const CELL = 'med:w-24 med:px-3 med:py-2.5 med:whitespace-nowrap'
const LAST_CELL = 'med:w-44 med:py-2.5 med:pr-5 med:pl-3 med:whitespace-nowrap'

interface LibrarySectionProps {
    backend: BackendClient
    // The folder chosen.
    library: string
    locale: string
    onChangeFolder(): void
}

// What Media downloaded, the last first, a page at a time, with the search and the order of a column.
// The list comes from the database at once, and the backend looks for the files in the background,
// when the page opens, when the window is used again, when another download arrives and when another
// folder is chosen, see library-files.ts. An item whose file is not found stays, and says so, as does
// one whose file was not looked for yet.
export function LibrarySection({ backend, library, locale, onChangeFolder }: LibrarySectionProps) {
    const titleId = useId()
    const [items, setItems] = useState<LibraryItem[]>()
    const [files, setFiles] = useState<LibraryFiles>()
    const [error, setError] = useState('')
    const [query, setQuery] = useState('')
    const [sort, setSort] = useState(DEFAULT_SORT)
    const [page, setPage] = useState(0)
    const section = useRef<HTMLElement>(null)

    const load = useCallback(
        () =>
            backend.call('items').then(
                (loaded) => {
                    setItems(loaded as LibraryItem[])
                    setError('')
                },
                (reason: Error) => setError(`Could not load the library. ${reason.message}`),
            ),
        [backend],
    )
    // What the backend finds comes as events, while the answer to the call only has what it knew
    // before, which an event that came first makes old. A call that fails leaves the list as it is.
    const heard = useRef(0)
    const look = useCallback(() => {
        const before = heard.current
        backend.call('checkFiles').then(
            (known) => {
                if (heard.current === before) setFiles(known as LibraryFiles)
            },
            () => {},
        )
    }, [backend])

    useEffect(() => {
        // What is known of the files comes before the items, so that none shows as not checked when it
        // was before.
        const refresh = () => {
            look()
            void load()
        }
        const offItems = backend.on('items', refresh)
        const offFiles = backend.on('files', (found) => {
            heard.current++
            setFiles(found as LibraryFiles)
        })
        window.addEventListener('focus', look)
        refresh()
        return () => {
            offItems()
            offFiles()
            window.removeEventListener('focus', look)
        }
    }, [backend, load, look])

    // Sorted before the search, so that a key typed only takes the search again.
    const sorted = useMemo(() => sortItems(items ?? [], sort, locale), [items, sort, locale])
    const matches = useMemo(() => searchItems(sorted, query), [sorted, query])
    const shown = pageOf(matches, page)
    const stateOf = useMemo(() => fileStates(files), [files])
    const sortBy = (column: SortColumn) => {
        setSort(nextSort(sort, column))
        setPage(0)
    }
    // The page changes from under the list, so its start comes back into view, while the focus stays on
    // the button, for another press.
    const turnTo = (next: number) => {
        setPage(next)
        section.current?.scrollIntoView({ block: 'start' })
    }

    return (
        <section ref={section} aria-labelledby={titleId} className="med:rounded-lg med:border med:border-border">
            <div className="med:flex med:min-h-14 med:flex-wrap med:items-center med:justify-between med:gap-x-4 med:gap-y-2 med:py-3 med:pr-3 med:pl-5">
                <div className="med:flex med:flex-wrap med:items-baseline med:gap-x-3">
                    <h3 id={titleId} className="med:font-semibold">
                        Library
                    </h3>
                    <p aria-live="polite" className="med:text-sm med:text-muted-foreground med:tabular-nums">
                        {items && items.length > 0 && (matches.length === items.length ? summaryOf(items, locale) : foundOf(matches.length, items.length, locale))}
                    </p>
                </div>
                {items && items.length > 0 && (
                    <Input
                        type="search"
                        value={query}
                        onChange={(event) => {
                            setQuery(event.target.value)
                            setPage(0)
                        }}
                        aria-label="Search by title or channel"
                        placeholder="Search by title or channel"
                        spellCheck={false}
                        className="med:w-64"
                    />
                )}
            </div>
            {error && (
                <p role="alert" className="med:border-t med:border-border med:px-5 med:py-3 med:text-sm">
                    {error}
                </p>
            )}
            {noticesOf(files, items ?? [], library, locale).map((notice) => (
                <div key={notice.text} className="med:flex med:items-center med:justify-between med:gap-4 med:border-t med:border-border med:bg-sidebar med:py-3 med:pr-3 med:pl-5 med:text-sm">
                    <p role="status" className="med:min-w-0 med:break-words">
                        {notice.text}
                    </p>
                    {notice.isLibrary && (
                        <Button variant="outline" onClick={onChangeFolder}>
                            Change folder
                        </Button>
                    )}
                </div>
            ))}
            {!items && !error && (
                <p role="status" className="med:border-t med:border-border med:px-5 med:py-8 med:text-center med:text-sm med:text-muted-foreground">
                    Loading...
                </p>
            )}
            {items && matches.length === 0 && (
                <p className="med:border-t med:border-border med:px-5 med:py-8 med:text-center med:text-sm med:text-muted-foreground">
                    {items.length === 0 ? 'No videos yet. What you download shows here.' : 'Nothing in the library has these words in its title or channel.'}
                </p>
            )}
            {matches.length > 0 && (
                // In a narrow window the list scrolls on its own, instead of the whole page.
                <div className={`med:overflow-x-auto med:border-t med:border-border${shown.pages === 1 ? ' med:rounded-b-lg' : ''}`}>
                    <table aria-labelledby={titleId} className="med:w-full med:text-sm">
                        <thead className="med:bg-sidebar med:text-left med:text-xs med:text-foreground/80">
                            <tr>
                                <SortableHeader column="title" sort={sort} onSort={sortBy} className={FIRST_CELL}>
                                    Title
                                </SortableHeader>
                                <SortableHeader column="duration" sort={sort} onSort={sortBy} className={CELL} alignRight>
                                    Length
                                </SortableHeader>
                                <SortableHeader column="height" sort={sort} onSort={sortBy} className={CELL} alignRight>
                                    Quality
                                </SortableHeader>
                                <SortableHeader column="size" sort={sort} onSort={sortBy} className={CELL} alignRight>
                                    Size
                                </SortableHeader>
                                <SortableHeader column="downloadedAt" sort={sort} onSort={sortBy} className={LAST_CELL} alignRight>
                                    Downloaded
                                </SortableHeader>
                            </tr>
                        </thead>
                        <tbody>
                            {shown.items.map((item) => (
                                <Row key={item.id} item={item} state={stateOf(item)} locale={locale} />
                            ))}
                        </tbody>
                    </table>
                </div>
            )}
            {shown.pages > 1 && (
                <nav aria-label="Pages of the library" className="med:flex med:items-center med:justify-between med:gap-4 med:border-t med:border-border med:py-2 med:pr-3 med:pl-5 med:text-sm">
                    <p className="med:text-muted-foreground med:tabular-nums">{rangeOf(shown.page, matches.length, locale)}</p>
                    {/* A button at the end of the pages keeps the focus, which a disabled one would drop. */}
                    <div className="med:flex med:gap-1">
                        <Button disabled={shown.page === 0} focusableWhenDisabled className="med:data-disabled:pointer-events-none med:data-disabled:opacity-50" onClick={() => turnTo(shown.page - 1)}>
                            Previous
                        </Button>
                        <Button disabled={shown.page === shown.pages - 1} focusableWhenDisabled className="med:data-disabled:pointer-events-none med:data-disabled:opacity-50" onClick={() => turnTo(shown.page + 1)}>
                            Next
                        </Button>
                    </div>
                </nav>
            )}
        </section>
    )
}

// An item, whose title has its channel under it, and what became of its file when it is not in its
// place. One out of reach is greyed out, mostly with the rest of its folder, whose notice above says
// why. That its file was not looked for yet goes beside the channel, so that the rows keep their
// height when their folder answers, which mostly takes no more than a moment.
function Row({ item, state, locale }: { item: LibraryItem; state: FileState; locale: string }) {
    const underTitle = [item.channel, state === 'unchecked' && 'Not checked yet'].filter(Boolean).join(' · ')
    return (
        <tr className={`med:border-t med:border-border med:align-top med:transition-colors med:hover:bg-accent/50${state === 'outOfReach' ? ' med:text-muted-foreground' : ''}`}>
            <td className={FIRST_CELL}>
                <span className="med:block med:font-medium med:break-words">{item.title}</span>
                {underTitle && <span className="med:block med:text-xs med:text-muted-foreground">{underTitle}</span>}
                {state === 'missing' && <span className="med:block med:text-xs med:break-words med:text-destructive">Not found in {item.folder}</span>}
                {state === 'outOfReach' && <span className="med:block med:text-xs">Out of reach</span>}
            </td>
            <td className={`${CELL} med:text-right med:tabular-nums`}>{item.duration === null ? '' : formatDuration(item.duration)}</td>
            <td className={`${CELL} med:text-right med:tabular-nums`}>{qualityOf(item)}</td>
            <td className={`${CELL} med:text-right med:tabular-nums`}>{sizeOf(item.size, locale)}</td>
            <td className={`${LAST_CELL} med:text-right med:tabular-nums`}>
                <time dateTime={item.downloadedAt}>{dayOf(item, locale)}</time>
            </td>
        </tr>
    )
}
