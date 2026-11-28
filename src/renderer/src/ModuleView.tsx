import { Component, Suspense, type ReactNode } from 'react'
import type { ModuleInfo } from '../../shared/modules'
import { loadModule } from './modules'

const statusClass = 'p-6 text-muted-foreground'

// Shows an installed module's page. When a module fails to load or throws, only its page turns
// into a message and the rest of the app keeps working.
export function ModuleView({ module }: { module: ModuleInfo }) {
    const { Page, backend } = loadModule(module)
    return (
        <ModuleBoundary name={module.name}>
            <Suspense fallback={<p className={statusClass}>Loading {module.name}...</p>}>
                <Page backend={backend} locale={window.rabbitdock.systemLocale} />
            </Suspense>
        </ModuleBoundary>
    )
}

// React only catches render errors in a class component.
class ModuleBoundary extends Component<{ name: string; children: ReactNode }, { failed: boolean }> {
    state = { failed: false }

    static getDerivedStateFromError() {
        return { failed: true }
    }

    render() {
        if (this.state.failed) {
            return (
                <p className={statusClass} role="alert">
                    {this.props.name} failed to load.
                </p>
            )
        }
        return this.props.children
    }
}
