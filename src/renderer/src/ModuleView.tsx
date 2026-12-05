import { Component, Suspense, type ReactNode } from 'react'
import type { ModuleInfo } from '../../shared/modules'
import { invokeErrorMessage, loadModule } from './modules'

const statusClass = 'p-6 text-muted-foreground'

// Shows an installed module's page. When a module fails to load or throws, only its page turns
// into a message and the rest of the app keeps working.
export function ModuleView({ module }: { module: ModuleInfo }) {
    const { Page, backend } = loadModule(module)
    return (
        <ModuleBoundary name={module.name}>
            <Suspense fallback={<p className={statusClass}>Loading {module.name}...</p>}>
                <Page backend={backend} locale={window.rabbitdock.systemLocale} pickFolder={pickFolder} />
            </Suspense>
        </ModuleBoundary>
    )
}

// The same for every module, which the app's dialog serves, see PICK_FOLDER_CHANNEL, and which
// fails with the main process's own message, like for a folder of the app's profile.
const pickFolder = async (options?: { title?: string; defaultPath?: string }) => {
    try {
        return (await window.rabbitdock.pickFolder(options ?? {})) ?? undefined
    } catch (error) {
        throw new Error(invokeErrorMessage(error))
    }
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
