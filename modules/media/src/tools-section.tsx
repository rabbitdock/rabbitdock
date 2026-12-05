import type { BackendClient } from '@rabbitdock/contract'
import { Button } from '@rabbitdock/ui'
import { useEffect, useId, useState } from 'react'
import { TOOLS, type ToolsState } from './tools'

// The tools Media runs, with the version of each, and the button that installs or updates them,
// which the backend does in the background, telling the page each step, see tools.ts.
export function ToolsSection({ backend }: { backend: BackendClient }) {
    const titleId = useId()
    const [state, setState] = useState<ToolsState>()
    const [error, setError] = useState('')

    useEffect(() => {
        const stop = backend.on('tools', (next) => setState(next as ToolsState))
        backend.call('tools').then(
            (loaded) => setState(loaded as ToolsState),
            (reason: Error) => setError(`Could not read the tools: ${reason.message}`),
        )
        return stop
    }, [backend])

    function update() {
        backend.call('updateTools').then(
            (next) => {
                setState(next as ToolsState)
                setError('')
            },
            (reason: Error) => setError(`Could not update the tools: ${reason.message}`),
        )
    }

    const none = state !== undefined && TOOLS.every(({ id }) => !state.installed[id])
    const working = TOOLS.find(({ id }) => id === state?.working)
    const failures = TOOLS.filter(({ id }) => state?.failures[id])
    return (
        <section aria-labelledby={titleId} className="med:rounded-lg med:border med:border-border">
            <div className="med:flex med:items-center med:justify-between med:gap-4 med:py-3 med:pr-3 med:pl-5">
                <h3 id={titleId} className="med:font-semibold">
                    Tools
                </h3>
                <Button variant={none ? 'primary' : undefined} disabled={state === undefined || working !== undefined} onClick={update}>
                    {working ? 'Updating...' : none ? 'Install tools' : 'Update tools'}
                </Button>
            </div>
            <div className="med:overflow-x-auto med:border-t med:border-border">
                <table aria-labelledby={titleId} className="med:w-full med:text-sm">
                    <thead className="med:bg-sidebar med:text-left med:text-xs med:text-foreground/80">
                        <tr>
                            <th className="med:py-2.5 med:pr-3 med:pl-5 med:font-medium">Tool</th>
                            <th className="med:px-3 med:py-2.5 med:font-medium">Version</th>
                            <th className="med:py-2.5 med:pr-5 med:pl-3 med:font-medium">License</th>
                        </tr>
                    </thead>
                    <tbody>
                        {TOOLS.map(({ id, name, license }) => {
                            const installed = state?.installed[id]
                            return (
                                <tr key={id} className="med:border-t med:border-border">
                                    <td className="med:py-2.5 med:pr-3 med:pl-5 med:font-medium">{name}</td>
                                    <td className={`med:px-3 med:py-2.5 med:tabular-nums${installed ? '' : ' med:text-muted-foreground'}`}>{installed?.version ?? 'Not installed'}</td>
                                    <td className="med:py-2.5 med:pr-5 med:pl-3 med:text-muted-foreground">{license}</td>
                                </tr>
                            )
                        })}
                    </tbody>
                </table>
            </div>
            <div className="med:grid med:gap-1 med:border-t med:border-border med:px-5 med:py-3 med:text-sm">
                <p role="status" className="med:text-muted-foreground">
                    {working ? `Downloading ${working.name}...` : "Downloaded from each project's own releases, checked against the checksums they publish, and kept out of backups."}
                </p>
                {error && <p role="alert">{error}</p>}
                {failures.map(({ id, name }) => (
                    <p key={id} role="alert" className="med:text-destructive">
                        {state!.installed[id] ? `Could not update ${name}, so the version before stays.` : `Could not install ${name}.`} {state!.failures[id]}
                    </p>
                ))}
            </div>
        </section>
    )
}