import { Suspense, use, useId, useState } from 'react'
import type { CatalogEntry } from '../../shared/modules'
import { Button } from '@/components/ui/button'
import { invokeErrorMessage, SELECTED_MODULE } from './modules'

// What the list of modules offers, or why it could not be had, so that the promise never rejects
// and use() needs no error boundary.
export type CatalogResult = { entries: CatalogEntry[] } | { error: string }

export function requestCatalog(): Promise<CatalogResult> {
    return window.rabbitdock.listCatalog().then(
        (entries) => ({ entries }),
        (error: unknown) => ({ error: invokeErrorMessage(error) }),
    )
}

// Installs or updates a module, then reloads the page, which keeps the code of the modules it
// loaded, on the module when it is a new one.
export async function install(entry: CatalogEntry): Promise<void> {
    await window.rabbitdock.installModule(entry.id)
    if (!entry.isUpdate) sessionStorage.setItem(SELECTED_MODULE, entry.id)
    window.location.reload()
}

// The main area while no module is installed, which is how the app starts.
export function Welcome() {
    const [request, setRequest] = useState(requestCatalog)
    const headingId = useId()
    return (
        <section aria-labelledby={headingId} className="mx-auto grid max-w-md content-start gap-4 px-4 pt-[16vh] pb-8">
            <div className="grid gap-1">
                <h2 id={headingId} className="text-lg font-semibold">
                    Install a module
                </h2>
                <p className="text-sm text-muted-foreground">Each module adds a page to the sidebar. The settings install more and uninstall them later.</p>
            </div>
            <Suspense fallback={<p className="text-sm text-muted-foreground">Looking for modules…</p>}>
                <WelcomeCatalog request={request} onRetry={() => setRequest(requestCatalog())} />
            </Suspense>
        </section>
    )
}

function WelcomeCatalog({ request, onRetry }: { request: Promise<CatalogResult>; onRetry(): void }) {
    const result = use(request)
    const [installing, setInstalling] = useState<string>()
    const [status, setStatus] = useState('')

    // A module that installs reloads the page, so the buttons stay off until then.
    async function installEntry(entry: CatalogEntry) {
        setStatus('')
        setInstalling(entry.id)
        try {
            await install(entry)
        } catch (error) {
            setStatus(`Could not install ${entry.name}: ${invokeErrorMessage(error)}`)
            setInstalling(undefined)
        }
    }

    if ('error' in result) return <CatalogFailure error={result.error} onRetry={onRetry} />
    if (result.entries.length === 0) return <p className="text-sm text-muted-foreground">The list of modules has none to install yet.</p>
    return (
        <>
            <CatalogRows entries={result.entries} disabled={installing !== undefined} installing={installing} onInstall={(entry) => void installEntry(entry)} />
            {/* Always there, even empty, so that a screen reader hears what goes in it. */}
            <p role="status" className="text-sm break-all text-muted-foreground">
                {status}
            </p>
        </>
    )
}

export function CatalogRows({ entries, disabled, installing, onInstall }: { entries: CatalogEntry[]; disabled: boolean; installing: string | undefined; onInstall(entry: CatalogEntry): void }) {
    return (
        <ul className="grid divide-y divide-border rounded-md border border-border">
            {entries.map((entry) => (
                <li key={entry.id} className="flex items-center justify-between gap-3 py-2 pr-1 pl-3">
                    <span className="grid gap-0.5 text-sm">
                        <span className="font-medium">{entry.name}</span>
                        <span className="text-muted-foreground">{entry.description}</span>
                    </span>
                    <Button aria-label={`Install ${entry.name}`} disabled={disabled} onClick={() => onInstall(entry)}>
                        {installing === entry.id ? 'Installing…' : 'Install'}
                    </Button>
                </li>
            ))}
        </ul>
    )
}

export function CatalogFailure({ error, onRetry }: { error: string; onRetry(): void }) {
    return (
        <div className="flex items-start justify-between gap-3">
            <p className="text-sm break-all text-muted-foreground">Could not get the list of modules: {error}</p>
            <Button onClick={onRetry}>Try again</Button>
        </div>
    )
}
