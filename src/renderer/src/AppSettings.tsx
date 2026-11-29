import { DatabaseIcon, SettingsIcon } from 'lucide-react'
import { Suspense, use, useId, useState, type ReactNode } from 'react'
import type { CatalogEntry, ImportResult, ModuleInfo } from '../../shared/modules'
import type { Theme } from '../../shared/theme'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
import { CatalogFailure, CatalogRows, install, requestCatalog, type CatalogResult } from './ModuleCatalog'
import { ModuleIcon } from './ModuleIcon'
import { invokeErrorMessage } from './modules'
import { ThemeChoice } from './ThemeChoice'

interface AppSettingsProps {
    modules: ModuleInfo[]
    theme: Theme
    onThemeChange(theme: Theme): void
    // Called after an import, with its result, or without one when it failed, which may still have
    // touched the data, so the open module's page loads it again either way.
    onImported(result?: ImportResult): void
}

// The app's settings, behind the button at the foot of the sidebar. They hold the theme, the
// modules, which install, update and uninstall there, and the export and import of all of the
// app's data, or of one module's, as .rabbitdock files. The main process asks where with the
// system's dialogs, and confirms an import or an uninstall before it changes anything.
export function AppSettings({ modules, theme, onThemeChange, onImported }: AppSettingsProps) {
    const [status, setStatus] = useState('')
    // While one of the buttons works, the others are off.
    const [busy, setBusy] = useState(false)
    const dataId = useId()

    async function exportData(moduleId: string | null, what: string) {
        setStatus('')
        setBusy(true)
        try {
            const path = await window.rabbitdock.exportData(moduleId)
            if (path) setStatus(`Exported ${what} to ${path}`)
        } catch (error) {
            setStatus(`Could not export ${what}: ${invokeErrorMessage(error)}`)
        } finally {
            setBusy(false)
        }
    }

    async function importData(moduleId: string | null, what: string) {
        setStatus('')
        setBusy(true)
        try {
            const result = await window.rabbitdock.importData(moduleId)
            if (!result) return
            setStatus(`Imported ${what} from ${result.file}. What it replaced is in ${result.backup}`)
            onImported(result)
        } catch (error) {
            setStatus(`Could not import ${what}: ${invokeErrorMessage(error)}`)
            onImported()
        } finally {
            setBusy(false)
        }
    }

    const row = (moduleId: string | null, label: string, what: string, icon: ReactNode) => (
        <DataRow key={moduleId ?? ''} icon={icon} label={label} busy={busy} onExport={() => exportData(moduleId, what)} onImport={() => importData(moduleId, what)} />
    )

    return (
        <Dialog onOpenChange={() => setStatus('')}>
            <DialogTrigger render={<Button className="w-full justify-start gap-2 px-2 font-normal" />}>
                <SettingsIcon className="text-muted-foreground" />
                Settings
            </DialogTrigger>
            <DialogContent className="sm:max-w-md">
                <DialogHeader>
                    <DialogTitle>Settings</DialogTitle>
                </DialogHeader>
                <ThemeChoice theme={theme} onChange={onThemeChange} />
                <ModulesSection modules={modules} busy={busy} setBusy={setBusy} setStatus={setStatus} />
                <section aria-labelledby={dataId} className="grid gap-2">
                    <h3 id={dataId} className="text-sm font-medium">
                        Data
                    </h3>
                    <ul className="grid divide-y divide-border rounded-md border border-border">
                        {row(null, 'All data', 'all data', <DatabaseIcon className="size-4 shrink-0 text-muted-foreground" />)}
                        {modules.map((module) => row(module.id, module.name, module.name, <ModuleIcon url={module.icon} />))}
                    </ul>
                </section>
                <DialogFooter className="items-center">
                    {/* Always there, even empty, so that a screen reader hears what goes in it. */}
                    <p role="status" className="mr-auto text-sm break-all text-muted-foreground">
                        {status}
                    </p>
                    <DialogClose render={<Button variant="primary" />}>Done</DialogClose>
                </DialogFooter>
            </DialogContent>
        </Dialog>
    )
}

interface ModulesSectionProps {
    modules: ModuleInfo[]
    busy: boolean
    setBusy(busy: boolean): void
    setStatus(status: string): void
}

// The installed modules, with an update when the list of modules has a newer version, and the
// modules the list offers besides. The list is asked for each time the settings open, since the
// dialog's content mounts then. Installing, updating and uninstalling reload the page, which keeps
// the code of the modules it loaded, so the buttons stay off until then.
function ModulesSection({ modules, busy, setBusy, setStatus }: ModulesSectionProps) {
    const [request, setRequest] = useState(requestCatalog)
    const [installing, setInstalling] = useState<string>()
    const headingId = useId()

    async function uninstall(module: ModuleInfo) {
        setStatus('')
        setBusy(true)
        try {
            if (await window.rabbitdock.uninstallModule(module.id)) window.location.reload()
            else setBusy(false)
        } catch (error) {
            setStatus(`Could not uninstall ${module.name}: ${invokeErrorMessage(error)}`)
            setBusy(false)
        }
    }

    async function installEntry(entry: CatalogEntry) {
        setStatus(`${entry.isUpdate ? 'Updating' : 'Installing'} ${entry.name}…`)
        setBusy(true)
        setInstalling(entry.id)
        try {
            await install(entry)
        } catch (error) {
            setStatus(`Could not ${entry.isUpdate ? 'update' : 'install'} ${entry.name}: ${invokeErrorMessage(error)}`)
            setBusy(false)
            setInstalling(undefined)
        }
    }

    const catalog = { request, disabled: busy, installing, onInstall: (entry: CatalogEntry) => void installEntry(entry) }
    return (
        <section aria-labelledby={headingId} className="grid gap-2">
            <h3 id={headingId} className="text-sm font-medium">
                Modules
            </h3>
            {modules.length === 0 ? (
                <p className="text-sm text-muted-foreground">No modules installed yet.</p>
            ) : (
                <ul className="grid divide-y divide-border rounded-md border border-border">
                    {modules.map((module) => (
                        <li key={module.id} className="flex items-center justify-between gap-2 py-1 pr-1 pl-3">
                            <span className="flex items-center gap-2 text-sm">
                                <ModuleIcon url={module.icon} />
                                {module.name}
                                <span className="text-muted-foreground tabular-nums">{module.version}</span>
                            </span>
                            <span className="flex">
                                <Suspense>
                                    <UpdateButton module={module} {...catalog} />
                                </Suspense>
                                <Button aria-label={`Uninstall ${module.name}`} disabled={busy} onClick={() => void uninstall(module)}>
                                    Uninstall…
                                </Button>
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            <Suspense fallback={<p className="text-sm text-muted-foreground">Looking for modules to install…</p>}>
                <AvailableModules {...catalog} onRetry={() => setRequest(requestCatalog())} />
            </Suspense>
        </section>
    )
}

interface CatalogProps {
    request: Promise<CatalogResult>
    disabled: boolean
    // The module being installed or updated, whose button says so.
    installing: string | undefined
    onInstall(entry: CatalogEntry): void
}

function UpdateButton({ module, request, disabled, installing, onInstall }: CatalogProps & { module: ModuleInfo }) {
    const result = use(request)
    const update = 'entries' in result ? result.entries.find((entry) => entry.id === module.id && entry.isUpdate) : undefined
    if (!update) return null
    return (
        // The name starts with what the button shows, and says what it does while it works.
        <Button aria-label={installing === update.id ? `Updating ${module.name}` : `Update to ${update.version} (${module.name})`} disabled={disabled} onClick={() => onInstall(update)}>
            {installing === update.id ? 'Updating…' : `Update to ${update.version}`}
        </Button>
    )
}

function AvailableModules({ request, disabled, installing, onInstall, onRetry }: CatalogProps & { onRetry(): void }) {
    const result = use(request)
    const headingId = useId()
    if ('error' in result) return <CatalogFailure error={result.error} onRetry={onRetry} />
    const available = result.entries.filter((entry) => !entry.isUpdate)
    if (available.length === 0) return null
    return (
        <section aria-labelledby={headingId} className="mt-1 grid gap-2">
            <h4 id={headingId} className="text-sm text-muted-foreground">
                Available
            </h4>
            <CatalogRows entries={available} disabled={disabled} installing={installing} onInstall={onInstall} />
        </section>
    )
}

function DataRow({ icon, label, busy, onExport, onImport }: { icon: ReactNode; label: string; busy: boolean; onExport(): void; onImport(): void }) {
    return (
        <li className="flex items-center justify-between gap-2 py-1 pr-1 pl-3">
            <span className="flex items-center gap-2 text-sm">
                {icon}
                {label}
            </span>
            <span className="flex">
                <Button aria-label={`Export ${label}`} disabled={busy} onClick={onExport}>
                    Export…
                </Button>
                <Button aria-label={`Import ${label}`} disabled={busy} onClick={onImport}>
                    Import…
                </Button>
            </span>
        </li>
    )
}
