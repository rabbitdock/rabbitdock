import type { BackendClient } from '@rabbitdock/contract'
import { Button, Input, Label, Select, SelectContent, SelectItem, SelectLabel, SelectTrigger, SelectValue } from '@rabbitdock/ui'
import { useId, useState, type SubmitEvent } from 'react'
import { formatDuration, type Inspected } from './formats'

// The URL of a video, which Media checks with yt-dlp, and the format to download it in, chosen from
// what yt-dlp said of that URL. Changing the URL drops what was checked, so that the format always
// belongs to the URL in the field, and the field waits while yt-dlp answers, so that no answer
// comes for a URL that is no longer there.
export function DownloadSection({ backend }: { backend: BackendClient }) {
    const titleId = useId()
    const urlId = useId()
    const [url, setUrl] = useState('')
    const [checked, setChecked] = useState<Inspected>()
    const [format, setFormat] = useState<string>()
    const [checking, setChecking] = useState(false)
    const [error, setError] = useState('')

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

    const items = checked?.options.map((option) => ({ value: option.id, label: option.label })) ?? []
    return (
        <section aria-labelledby={titleId} className="med:rounded-lg med:border med:border-border">
            <h3 id={titleId} className="med:py-3 med:pr-3 med:pl-5 med:font-semibold">
                Download
            </h3>
            <div className="med:grid med:gap-4 med:border-t med:border-border med:px-5 med:py-4">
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
                    {error && (
                        <p id={`${urlId}-error`} role="alert" className="med:text-sm med:text-destructive">
                            {error}
                        </p>
                    )}
                </form>
                {checked && (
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
                    </div>
                )}
            </div>
        </section>
    )
}
