import type { BackendClient } from '@rabbitdock/contract'
import { Button } from '@rabbitdock/ui'
import { useEffect, useId, useState } from 'react'
import { TOOLS, type ToolsState } from './tools'

// The tools Media runs, as the page follows them, see tools.ts.
export interface Tools {
    // What the backend says of them, or undefined until it does.
    state: ToolsState | undefined
    // Why the backend did not say, or why an update did not start.
    error: string
    // Installs or updates every tool, which the backend does in the background, telling each step.
    update(): void
}

export function useTools(backend: BackendClient): Tools {
    const [state, setState] = useState<ToolsState>()
    const [error, setError] = useState('')

    useEffect(() => {
        const stop = backend.on('tools', (next) => setState(next as ToolsState))
        backend.call('tools').then(
            (loaded) => setState(loaded as ToolsState),
            (reason: Error) => setError(`Could not read the tools. ${reason.message}`),
        )
        return stop
    }, [backend])

    function update() {
        backend.call('updateTools').then(
            (next) => {
                setState(next as ToolsState)
                setError('')
            },
            (reason: Error) => setError(`Could not update the tools. ${reason.message}`),
        )
    }

    return { state, error, update }
}

// In place of the address to download, until Media has every tool, the button that installs them.
export function ToolsPrompt({ tools }: { tools: Tools }) {
    const { state, update } = tools
    return (
        <div className="med:grid med:justify-items-start med:gap-3 med:text-sm">
            {state && (
                <>
                    <p>Media downloads with yt-dlp, FFmpeg and Deno, which it gets from each project's own releases and keeps out of backups.</p>
                    <Button variant="primary" disabled={state.working !== null} onClick={update}>
                        {state.working ? 'Installing...' : 'Install tools'}
                    </Button>
                </>
            )}
            <ToolsProgress tools={tools} />
        </div>
    )
}

// In the settings, the version and the license of each tool, and the button that updates them.
export function ToolsSettings({ tools }: { tools: Tools }) {
    const titleId = useId()
    const { state, update } = tools
    const none = state !== undefined && TOOLS.every(({ id }) => !state.installed[id])
    return (
        <section aria-labelledby={titleId} className="med:rounded-lg med:border med:border-border">
            <div className="med:flex med:items-center med:justify-between med:gap-4 med:py-2 med:pr-2 med:pl-4">
                <h3 id={titleId} className="med:text-sm med:font-semibold">
                    Tools
                </h3>
                <Button disabled={!state || state.working !== null} onClick={update}>
                    {state?.working ? 'Updating...' : none ? 'Install tools' : 'Update tools'}
                </Button>
            </div>
            <div className="med:overflow-x-auto med:border-t med:border-border">
                <table aria-labelledby={titleId} className="med:w-full med:text-sm">
                    <thead className="med:bg-sidebar med:text-left med:text-xs med:text-foreground/80">
                        <tr>
                            <th className="med:py-2 med:pr-3 med:pl-4 med:font-medium">Tool</th>
                            <th className="med:px-3 med:py-2 med:font-medium">Version</th>
                            <th className="med:py-2 med:pr-4 med:pl-3 med:font-medium">License</th>
                        </tr>
                    </thead>
                    <tbody>
                        {TOOLS.map(({ id, name, license }) => {
                            const installed = state?.installed[id]
                            return (
                                <tr key={id} className="med:border-t med:border-border">
                                    <td className="med:py-2 med:pr-3 med:pl-4 med:font-medium">{name}</td>
                                    <td className={`med:px-3 med:py-2 med:tabular-nums${installed ? '' : ' med:text-muted-foreground'}`}>{installed?.version ?? 'Not installed'}</td>
                                    <td className="med:py-2 med:pr-4 med:pl-3 med:text-muted-foreground">{license}</td>
                                </tr>
                            )
                        })}
                    </tbody>
                </table>
            </div>
            <div className="med:grid med:gap-1 med:border-t med:border-border med:px-4 med:py-3 med:text-sm">
                {!state?.working && <p className="med:text-muted-foreground">Downloaded from each project's own releases, checked against the checksums they publish, and kept out of backups.</p>}
                <ToolsProgress tools={tools} />
            </div>
        </section>
    )
}

// The tool being downloaded, and what kept the last update from every tool.
function ToolsProgress({ tools: { state, error } }: { tools: Tools }) {
    const working = TOOLS.find(({ id }) => id === state?.working)
    const failures = TOOLS.filter(({ id }) => state?.failures[id])
    return (
        <>
            {working && (
                <p role="status" className="med:text-muted-foreground">
                    Downloading {working.name}...
                </p>
            )}
            {error && <p role="alert">{error}</p>}
            {failures.map(({ id, name }) => (
                <p key={id} role="alert" className="med:text-destructive">
                    {state!.installed[id] ? `Could not update ${name}, so the version before stays.` : `Could not install ${name}.`} {state!.failures[id]}
                </p>
            ))}
        </>
    )
}
