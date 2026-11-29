import { DatabaseIcon, SettingsIcon } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import type { ImportResult, ModuleInfo } from '../../shared/modules'
import type { Theme } from '../../shared/theme'
import { Button } from '@/components/ui/button'
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog'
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
// installed modules, which can be uninstalled, and the export and import of all of the app's data,
// or of one module's, as .rabbitdock files. The main process asks where with the system's dialogs,
// and confirms an import or an uninstall before it changes anything.
export function AppSettings({ modules, theme, onThemeChange, onImported }: AppSettingsProps) {
    const [status, setStatus] = useState('')
    // While an export, an import or an uninstall runs, the buttons that start another one are off.
    const [busy, setBusy] = useState(false)
    const modulesId = useId()
    const dataId = useId()

    // The page keeps the code of the modules it loaded, so it reloads once one is gone.
    async function uninstall(module: ModuleInfo) {
        setStatus('')
        setBusy(true)
        try {
            if (await window.rabbitdock.uninstallModule(module.id)) window.location.reload()
        } catch (error) {
            setStatus(`Could not uninstall ${module.name}: ${invokeErrorMessage(error)}`)
        } finally {
            setBusy(false)
        }
    }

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
                <section aria-labelledby={modulesId} className="grid gap-2">
                    <h3 id={modulesId} className="text-sm font-medium">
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
                                    <Button aria-label={`Uninstall ${module.name}`} disabled={busy} onClick={() => void uninstall(module)}>
                                        Uninstall…
                                    </Button>
                                </li>
                            ))}
                        </ul>
                    )}
                </section>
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
