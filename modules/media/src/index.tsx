import type { ModulePageProps } from '@rabbitdock/contract'
import { Button } from '@rabbitdock/ui'
import { FolderIcon } from 'lucide-react'
import { useCallback, useEffect, useId, useRef, useState } from 'react'
import './index.css'
import { DownloadSection } from './download-section'
import type { LibrarySettings } from './library'
import { LibrarySection } from './library-section'
import { SettingsDialog } from './settings-dialog'
import { useTools } from './tools-section'

// Media's page. Before anything else it asks where the videos go, see library.ts.
export default function Media({ backend, locale, pickFolder }: ModulePageProps) {
    const [settings, setSettings] = useState<LibrarySettings>()
    const [error, setError] = useState('')
    // Why the last folder chosen cannot be the library, which shows where it was chosen.
    const [folderError, setFolderError] = useState('')
    const [settingsOpen, setSettingsOpen] = useState(false)
    const tools = useTools(backend)
    const welcomeId = useId()
    // The button that asks for a folder, like the welcome's, can leave the page once it is chosen, with
    // the focus on it, so the focus goes to the settings, where the folder is from then on.
    const settingsButton = useRef<HTMLButtonElement>(null)
    const chosen = useRef(false)

    const load = useCallback(
        () =>
            backend.call('settings').then(
                (loaded) => {
                    setSettings(loaded as LibrarySettings)
                    setError('')
                },
                (reason: Error) => setError(`Could not load the settings. ${reason.message}`),
            ),
        [backend],
    )
    useEffect(() => {
        void load()
    }, [load])

    async function choose() {
        setFolderError('')
        try {
            // It starts where the system chooses, and not in the library, since the dialog looks at the
            // folder that it starts in, and imported data can bring any, see backend/chosen-folders.ts.
            const path = await pickFolder({ title: 'Choose the folder for the videos' })
            if (path === undefined) return
            const saved = (await backend.call('setLibrary', path)) as LibrarySettings
            chosen.current = true
            setSettings(saved)
        } catch (reason) {
            setFolderError(`Could not use that folder. ${(reason as Error).message}`)
        }
    }

    useEffect(() => {
        if (!chosen.current) return
        chosen.current = false
        // Only when the focus left with the button, so that it never moves away from where it is.
        if (document.activeElement === document.body) settingsButton.current?.focus()
    }, [settings?.library])

    function openSettings(open: boolean) {
        setFolderError('')
        setSettingsOpen(open)
    }

    return (
        <div className="med:mx-auto med:grid med:w-full med:max-w-5xl med:grid-cols-1 med:gap-6 med:px-5 med:py-6">
            <div className="med:flex med:min-h-8 med:items-center med:justify-between med:gap-4">
                <h2 className="med:text-xl med:font-semibold med:tracking-tight">Media</h2>
                {settings?.library && (
                    <SettingsDialog
                        trigger={settingsButton}
                        open={settingsOpen}
                        onOpenChange={openSettings}
                        library={settings.library}
                        onChangeFolder={() => void choose()}
                        error={folderError}
                        tools={tools}
                    />
                )}
            </div>
            {error && <p role="alert">{error}</p>}
            {folderError && !settingsOpen && <p role="alert">{folderError}</p>}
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
            {settings?.library && (
                <>
                    <DownloadSection backend={backend} tools={tools} locale={locale} />
                    <LibrarySection backend={backend} library={settings.library} locale={locale} onChangeFolder={() => void choose()} />
                </>
            )}
        </div>
    )
}
