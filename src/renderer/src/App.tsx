import { cn } from 'cn'
import { BoxIcon } from 'lucide-react'
import { use, useState } from 'react'
import symbolOnDark from '../../../brand/svg/rabbitdock-symbol-dark-small.svg'
import symbol from '../../../brand/svg/rabbitdock-symbol-small.svg'
import { Button } from '@/components/ui/button'
import { installedModules } from './modules'
import { ModuleView } from './ModuleView'
import { ThemeChoice } from './ThemeChoice'

// The chosen module survives a reload of the window, which `npm run dev` does when a module is
// installed again, see src/main/index.ts. The storage lasts as long as the window.
const SELECTED_MODULE = 'rabbitdock.selected-module'

export function App() {
    const modules = use(installedModules)
    const [selectedId, setSelectedId] = useState(() => sessionStorage.getItem(SELECTED_MODULE) ?? undefined)
    const selected = modules.find((module) => module.id === selectedId)

    function select(id: string) {
        sessionStorage.setItem(SELECTED_MODULE, id)
        setSelectedId(id)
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
                    <ThemeChoice />
                </div>
            </aside>
            <main className="overflow-auto">
                {selected ? (
                    // The key gives each module its own page state and error boundary.
                    <ModuleView key={selected.id} module={selected} />
                ) : (
                    <p className="grid h-full place-items-center text-muted-foreground">
                        {modules.length === 0 ? 'No modules installed yet.' : 'Choose a module in the sidebar.'}
                    </p>
                )}
            </main>
        </div>
    )
}

// A module's icon in the sidebar's muted text color. Its icon.svg only gives the shape, as a mask,
// so every module's icon matches the app's in both themes. A module without one gets a box.
function ModuleIcon({ url }: { url: string | undefined }) {
    if (!url) return <BoxIcon data-icon="generic" className="text-muted-foreground" />
    return (
        <span
            aria-hidden
            data-icon="module"
            className="size-4 shrink-0 bg-muted-foreground"
            style={{ maskImage: `url("${url}")`, maskSize: 'contain', maskRepeat: 'no-repeat', maskPosition: 'center' }}
        />
    )
}
