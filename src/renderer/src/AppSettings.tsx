import { DatabaseIcon, SettingsIcon } from 'lucide-react'
import { useId, useState, type ReactNode } from 'react'
import type { ModuleInfo } from '../../shared/modules'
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
}

// The app's settings, behind the button at the foot of the sidebar. They hold the theme and the
// export of all of the app's data, or of one module's, into a .rabbitdock file where the save
// dialog says.
export function AppSettings({ modules, theme, onThemeChange }: AppSettingsProps) {
    const [status, setStatus] = useState('')
    const dataId = useId()

    async function exportData(moduleId: string | null, what: string) {
        setStatus('')
        try {
            const path = await window.rabbitdock.exportData(moduleId)
            if (path) setStatus(`Exported ${what} to ${path}`)
        } catch (error) {
            setStatus(`Could not export ${what}: ${invokeErrorMessage(error)}`)
        }
    }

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
                <section aria-labelledby={dataId} className="grid gap-2">
                    <h3 id={dataId} className="text-sm font-medium">
                        Data
                    </h3>
                    <ul className="grid divide-y divide-border rounded-md border border-border">
                        <DataRow icon={<DatabaseIcon className="size-4 shrink-0 text-muted-foreground" />} label="All data" onExport={() => exportData(null, 'all data')} />
                        {modules.map((module) => (
                            <DataRow key={module.id} icon={<ModuleIcon url={module.icon} />} label={module.name} onExport={() => exportData(module.id, module.name)} />
                        ))}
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

function DataRow({ icon, label, onExport }: { icon: ReactNode; label: string; onExport(): void }) {
    return (
        <li className="flex items-center justify-between gap-2 py-1 pr-1 pl-3">
            <span className="flex items-center gap-2 text-sm">
                {icon}
                {label}
            </span>
            <Button aria-label={`Export ${label}`} onClick={onExport}>
                Export…
            </Button>
        </li>
    )
}
