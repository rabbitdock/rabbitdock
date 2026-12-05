import type { ModulePageProps } from '@rabbitdock/contract'
import { Button } from '@rabbitdock/ui'
import { FolderIcon } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import './index.css'
import type { LibrarySettings } from './library'
import { DownloadSection } from './download-section'
import { ToolsSection } from './tools-section'

// Media's page. Before anything else it asks where the videos go, see library.ts.
export default function Media({ backend, pickFolder }: ModulePageProps) {
    const [settings, setSettings] = useState<LibrarySettings>()
    const [error, setError] = useState('')
    const welcomeId = useId()
    const libraryId = useId()
    // The welcome's button leaves the page once the folder is chosen, with the focus on it, so the
    // focus goes to the button that comes in its place.
    const changeButton = useRef<HTMLButtonElement>(null)
    const firstChoice = useRef(false)

    const load = useCallback(
        () =>
            backend.call('settings').then(
                (loaded) => {
                    setSettings(loaded as LibrarySettings)
                    setError('')
                },
                (reason: Error) => setError(`Could not load the settings: ${reason.message}`),
            ),
        [backend],
    )
    useEffect(() => {
        void load()
    }, [load])

    async function choose() {
        const first = !settings?.library
        try {
            const path = await pickFolder({ title: 'Choose the folder for the videos', defaultPath: settings?.library ?? undefined })
            if (path === undefined) return
            const saved = (await backend.call('setLibrary', path)) as LibrarySettings
            firstChoice.current = first
            setSettings(saved)
            setError('')
        } catch (reason) {
            setError(`Could not use that folder: ${(reason as Error).message}`)
        }
    }

    useEffect(() => {
        if (!firstChoice.current || !settings?.library) return
        firstChoice.current = false
        // Only when the focus left with the button, so that it never moves away from where it is.
        if (document.activeElement === document.body) changeButton.current?.focus()
    }, [settings?.library])

    return (
        <div className="med:mx-auto med:grid med:w-full med:max-w-5xl med:grid-cols-1 med:gap-6 med:px-5 med:py-6">
            <div className="med:flex med:min-h-8 med:items-center">
                <h2 className="med:text-xl med:font-semibold med:tracking-tight">Media</h2>
            </div>
            {error && <p role="alert">{error}</p>}
            {!error && settings === undefined && (
                <p role="status" className="med:text-muted-foreground">
                    Loading...
                </p>
            )}
            {settings && !settings.library && (
                <section
                    aria-labelledby={welcomeId}
                    className="med:mx-auto med:mt-8 med:grid med:w-full med:max-w-sm med:justify-items-center med:gap-4 med:rounded-lg med:border med:border-border med:p-6 med:text-center"
                >
                    <FolderIcon className="med:size-5 med:text-muted-foreground" />
                    <div className="med:grid med:gap-1">
                        <h3 id={welcomeId} className="med:font-semibold">
                            Where should the videos go?
                        </h3>
                        <p className="med:text-sm med:text-muted-foreground">Media keeps them in a folder of your choice, which it never deletes, not even when it is uninstalled.</p>
                    </div>
                    <Button variant="primary" onClick={() => void choose()}>
                        Choose a folder
                    </Button>
                </section>
            )}
            {settings?.library && <DownloadSection backend={backend} />}
            {settings?.library && (
                <section aria-labelledby={libraryId} className="med:rounded-lg med:border med:border-border">
                    <div className="med:flex med:items-center med:justify-between med:gap-4 med:py-3 med:pr-3 med:pl-5">
                        <h3 id={libraryId} className="med:font-semibold">
                            Library
                        </h3>
                        <Button ref={changeButton} onClick={() => void choose()}>
                            Change folder
                        </Button>
                    </div>
                    <div className="med:grid med:gap-1 med:border-t med:border-border med:px-5 med:py-4 med:text-sm">
                        <p className="med:break-all med:font-medium">{settings.library}</p>
                        {settings.problem === null && <p className="med:text-muted-foreground">Changing the folder leaves the videos in this one where they are.</p>}
                        {settings.problem === 'missing' && <p className="med:text-destructive">This folder is not there, or its drive is not connected. Connect it, or choose another folder.</p>}
                        {settings.problem === 'appFolder' && (
                            <p className="med:text-destructive">This folder is among RabbitDock's own files, which an uninstall or an import may delete, so Media does not use it. Choose another folder.</p>
                        )}
                    </div>
                </section>
            )}
            {settings?.library && <ToolsSection backend={backend} />}
        </div>
    )
}