import { Suspense, use, useId, useState } from 'react'
import type { CatalogEntry } from '../../shared/modules'
import { Button } from '@/components/ui/button'
import { ModuleIcon } from './ModuleIcon'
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

// The main area while no module is installed, which is how the app starts. It sits in the middle
// of the area, and once a long list is taller than the area it starts at the top and the area
// scrolls.
export function Welcome() {
    const [request, setRequest] = useState(requestCatalog)
    const headingId = useId()
    return (
        <div className="grid min-h-full place-items-center px-6 py-12">
            <section aria-labelledby={headingId} className="grid w-full max-w-140 gap-6">
                <div className="grid gap-1">
                    <h2 id={headingId} className="text-xl font-semibold">
                        Welcome to RabbitDock
                    </h2>
                    <p className="text-sm text-muted-foreground">Choose a module to get started.</p>
                </div>
                <Suspense fallback={<p className="text-sm text-muted-foreground">Looking for modules…</p>}>
                    <WelcomeCatalog request={request} onRetry={() => setRequest(requestCatalog())} />
                </Suspense>
            </section>
        </div>
    )
}

function WelcomeCatalog({ request, onRetry }: { request: Promise<CatalogResult>; onRetry(): void }) {
    const result = use(request)
    const [installing, setInstalling] = useState<string>()
    const [status, setStatus] = useState('')

    // A module that installs reloads the page, so the buttons stay off until then.
    async function installEntry(entry: CatalogEntry) {
        setStatus(`Installing ${entry.name}…`)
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
                // The icon lines up with the name and the description goes under the name, while
                // the button stays to the right of both. The order in the page, which a screen
                // reader follows, is name, description and button.
                <li key={entry.id} className="grid grid-cols-[auto_1fr_auto] items-center gap-x-3 gap-y-0.5 py-2.5 pr-2.5 pl-3 text-sm">
                    <span className="col-start-1 row-start-1 flex">
                        <ModuleIcon url={entry.icon} />
                    </span>
                    <span className="col-start-2 row-start-1 font-medium">{entry.name}</span>
                    <span className="col-start-2 row-start-2 text-muted-foreground">{entry.description}</span>
                    {/* The name starts with what the button shows, and says what it does while it works. */}
                    <Button
                        variant="outline"
                        className="col-start-3 row-span-2 row-start-1"
                        aria-label={`${installing === entry.id ? 'Installing' : 'Install'} ${entry.name}`}
                        disabled={disabled}
                        onClick={() => onInstall(entry)}
                    >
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
