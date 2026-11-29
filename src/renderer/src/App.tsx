import { cn } from 'cn'
import { use, useState } from 'react'
import symbolOnDark from '../../../brand/svg/rabbitdock-symbol-dark-small.svg'
import symbol from '../../../brand/svg/rabbitdock-symbol-small.svg'
import type { ImportResult } from '../../shared/modules'
import type { Theme } from '../../shared/theme'
import { AppSettings } from './AppSettings'
import { Button } from '@/components/ui/button'
import { Welcome } from './ModuleCatalog'
import { ModuleIcon } from './ModuleIcon'
import { installedModules, SELECTED_MODULE } from './modules'
import { ModuleView } from './ModuleView'
import { storedTheme } from './ThemeChoice'


export function App() {
    const modules = use(installedModules)
    // Read here, at the start, so that opening the settings never waits for it.
    const initialTheme = use(storedTheme)
    const [theme, setTheme] = useState(initialTheme)
    const [selectedId, setSelectedId] = useState(() => sessionStorage.getItem(SELECTED_MODULE) ?? undefined)
    // Goes up after each import, so that the open module's page starts again on the new data.
    const [imports, setImports] = useState(0)
    const selected = modules.find((module) => module.id === selectedId)

    function select(id: string) {
        sessionStorage.setItem(SELECTED_MODULE, id)
        setSelectedId(id)
    }

    // The main process applies the theme at once, to the shell and every module, and keeps it for
    // the next start.
    function chooseTheme(value: Theme) {
        setTheme(value)
        window.rabbitdock.setTheme(value).catch((error: unknown) => console.error('Could not keep the theme:', error))
    }

    // A failed import may still have applied the theme it brings, like one that only could not
    // remove its journal, so the theme is read again then.
    function imported(result?: ImportResult) {
        if (result) setTheme(result.theme)
        else window.rabbitdock.getTheme().then(setTheme, (error: unknown) => console.error('Could not read the theme:', error))
        setImports((count) => count + 1)
    }

    return (
        <div className="grid h-full grid-cols-[200px_1fr]">
            <aside className="flex flex-col overflow-y-auto border-r border-border bg-sidebar px-3 py-4">
                {/* The symbol's small drawing, made for this size, in the colors of the system's
                    theme. The name next to it says what it is. */}
                <h1 className="flex items-center gap-2 px-2 text-[15px] font-semibold">
                    <picture className="shrink-0">
                        <source media="(prefers-color-scheme: dark)" srcSet={symbolOnDark} />
                        <img src={symbol} alt="" className="size-[22px]" />
                    </picture>
                    RabbitDock
                </h1>
                {modules.length > 0 && (
                    <nav aria-label="Modules">
                        <ul className="mt-4 grid gap-0.5">
                            {modules.map((module) => {
                                const current = module.id === selectedId
                                return (
                                    <li key={module.id}>
                                        <Button
                                            variant="ghost"
                                            className={cn('w-full justify-start gap-2 px-2 font-normal', current && 'bg-selection font-medium hover:bg-selection')}
                                            aria-current={current ? 'page' : undefined}
                                            onClick={() => select(module.id)}
                                        >
                                            <ModuleIcon url={module.icon} />
                                            {module.name}
                                        </Button>
                                    </li>
                                )
                            })}
                        </ul>
                    </nav>
                )}
                <div className="mt-auto pt-4">
                    <AppSettings modules={modules} theme={theme} onThemeChange={chooseTheme} onImported={imported} />
                </div>
            </aside>
            <main className="overflow-auto">
                {selected ? (
                    // The key gives each module its own page state and error boundary, and a new
                    // one after an import.
                    <ModuleView key={`${selected.id} ${imports}`} module={selected} />
                ) : modules.length === 0 ? (
                    <Welcome />
                ) : (
                    <p className="grid h-full place-items-center text-muted-foreground">Choose a module in the sidebar.</p>
                )}
            </main>
        </div>
    )
}
