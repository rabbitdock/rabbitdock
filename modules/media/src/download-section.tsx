import type { BackendClient } from '@rabbitdock/contract'
import { Button, Input, Label, Select, SelectContent, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@rabbitdock/ui'
import { useEffect, useId, useState, type SubmitEvent } from 'react'
import { progressOf, type ActiveDownload, type DownloadsState } from './downloads'
import { formatDuration, type Inspected } from './formats'
import { hasEveryTool } from './tools'
import { ToolsPrompt, type Tools } from './tools-section'

// The URL of a video, which Media checks with yt-dlp, the format to download it in, chosen from
// what yt-dlp said of that URL, and the downloads, see backend/downloads.ts. Changing the URL drops
// what was checked, so that the format always belongs to the URL in the field, and the field waits
// while yt-dlp answers, so that no answer comes for a URL that is no longer there. Without the tools
// it asks for them first.
export function DownloadSection({ backend, tools, locale }: { backend: BackendClient; tools: Tools; locale: string }) {
    const titleId = useId()
    const urlId = useId()
    const [url, setUrl] = useState('')
    const [checked, setChecked] = useState<Inspected>()
    const [format, setFormat] = useState<string>()
    const [checking, setChecking] = useState(false)
    const [error, setError] = useState('')
    const [downloads, setDownloads] = useState<DownloadsState>({ active: null, waiting: [], last: null })

    useEffect(() => {
        const off = backend.on('downloads', (state) => setDownloads(state as DownloadsState))
        void backend.call('downloads').then((state) => setDownloads(state as DownloadsState))
        return off
    }, [backend])

    function change(next: string) {
        setUrl(next)
        setChecked(undefined)
        setFormat(undefined)
        setError('')
    }

    async function check(event: SubmitEvent<HTMLFormElement>) {
        event.preventDefault()
        setChecking(true)
        setError('')
        try {
            const result = (await backend.call('inspect', url)) as Inspected
            setChecked(result)
            setFormat(result.preferred)
        } catch (reason) {
            setError((reason as Error).message)
        } finally {
            setChecking(false)
        }
    }

    // Runs a call about the downloads, whose state comes back, or shows why it failed.
    async function act(method: string, params: unknown) {
        setError('')
        try {
            setDownloads((await backend.call(method, params)) as DownloadsState)
        } catch (reason) {
            setError((reason as Error).message)
        }
    }

    const items = checked?.options.map((option) => ({ value: option.id, label: option.label })) ?? []
    const { active, waiting, last } = downloads
    const ready = tools.state !== undefined && hasEveryTool(tools.state)
    const alert = error && (
        <p id={`${urlId}-error`} role="alert" className="med:text-sm med:text-destructive">
            {error}
        </p>
    )
    return (
        <section aria-labelledby={titleId} className="med:rounded-lg med:border med:border-border">
            <h3 id={titleId} className="med:py-3 med:pr-3 med:pl-5 med:font-semibold">
                Download
            </h3>
            <div className="med:grid med:gap-4 med:border-t med:border-border med:px-5 med:py-4">
                {ready ? (
                    <form onSubmit={(event) => void check(event)} className="med:grid med:gap-2">
                        <Label htmlFor={urlId}>Video address</Label>
                        <div className="med:flex med:gap-2">
                            <Input
                                id={urlId}
                                value={url}
                                onChange={(event) => change(event.target.value)}
                                disabled={checking}
                                placeholder="https://www.youtube.com/watch?v=..."
                                autoComplete="off"
                                spellCheck={false}
                                aria-invalid={error ? true : undefined}
                                aria-describedby={error ? `${urlId}-error` : undefined}
                            />
                            <Button type="submit" variant="primary" disabled={checking || url.trim() === ''}>
                                {checking ? 'Checking...' : 'Check'}
                            </Button>
                        </div>
                        {alert}
                    </form>
                ) : (
                    <>
                        <ToolsPrompt tools={tools} />
                        {alert}
                    </>
                )}
                {ready && checked && (
                    <div className="med:grid med:gap-3">
                        <div className="med:grid med:gap-0.5">
                            <p className="med:font-medium">{checked.title}</p>
                            <p className="med:text-sm med:text-muted-foreground">{[checked.channel, checked.duration === null ? null : formatDuration(checked.duration)].filter(Boolean).join(' · ')}</p>
                        </div>
                        <Select items={items} value={format} onValueChange={(next) => next !== null && setFormat(String(next))}>
                            <div className="med:grid med:gap-2">
                                <SelectLabel>Format</SelectLabel>
                                <SelectTrigger className="med:w-full">
                                    <SelectValue />
                                </SelectTrigger>
                            </div>
                            <SelectContent>
                                {items.map((item) => (
                                    <SelectItem key={item.value} value={item.value}>
                                        {item.label}
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <Button variant="primary" className="med:justify-self-start" disabled={active !== null} onClick={() => void act('startDownload', { token: checked.token, format })}>
                            Download
                        </Button>
                    </div>
                )}
                {active && <Progress download={active} locale={locale} onCancel={() => void act('cancelDownload', active.id)} />}
                {last?.outcome === 'saved' && (
                    <p role="status" className="med:text-sm">
                        Saved {last.name} in the library.
                    </p>
                )}
                {last?.outcome === 'failed' && (
                    <p role="alert" className="med:text-sm med:text-destructive">
                        Could not download {last.title}. {last.error}
                    </p>
                )}
                {last?.outcome === 'canceled' && (
                    <p role="status" className="med:text-sm med:text-muted-foreground">
                        Canceled the download of {last.title}.
                    </p>
                )}
                {waiting.length > 0 && (
                    <div className="med:grid med:gap-2">
                        <h4 className="med:text-sm med:font-medium">Waiting for the library</h4>
                        <ul aria-label="Waiting for the library" className="med:grid med:gap-2">
                            {waiting.map((download) => (
                                <li key={download.id} className="med:flex med:items-center med:gap-3">
                                    <div className="med:grid med:min-w-0 med:flex-1">
                                        <span className="med:truncate">{download.title}</span>
                                        <span className="med:text-sm med:text-muted-foreground">{download.reason}</span>
                                    </div>
                                    <Button disabled={active !== null} onClick={() => void act('retryDownload', download.id)}>
                                        Try again
                                    </Button>
                                    <Button variant="ghost" onClick={() => void act('discardDownload', download.id)}>
                                        Discard
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    </div>
                )}
            </div>
        </section>
    )
}

// What the running download does, how far it got, see progressOf, and its Cancel.
function Progress({ download, locale, onCancel }: { download: ActiveDownload; locale: string; onCancel: () => void }) {
    const percent = download.fraction === null ? undefined : Math.round(download.fraction * 100)
    return (
        <div className="med:grid med:gap-2">
            <div className="med:flex med:items-center med:gap-3">
                <div className="med:grid med:min-w-0 med:flex-1">
                    <span className="med:truncate med:font-medium">{download.title}</span>
                    <span className="med:text-sm med:text-muted-foreground">{progressOf(download, locale)}</span>
                </div>
                <Button onClick={onCancel}>Cancel</Button>
            </div>
            <div role="progressbar" aria-label={`Download of ${download.title}`} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="med:h-2 med:w-full med:overflow-hidden med:rounded-full med:bg-muted">
                <div className={percent === undefined ? 'med:h-full med:w-1/3 med:animate-pulse med:bg-primary' : 'med:h-full med:bg-primary'} style={percent === undefined ? undefined : { width: `${percent}%` }} />
            </div>
        </div>
    )
}

