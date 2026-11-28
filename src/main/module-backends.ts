import { utilityProcess, type UtilityProcess } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import type { FromBackendHost, ToBackendHost } from './backend-messages'

interface PendingCall {
    resolve: (result: unknown) => void
    reject: (error: Error) => void
}

interface RunningBackend {
    child: UtilityProcess
    pending: Map<number, PendingCall>
    // Messages wait here until the process exists.
    queue: ToBackendHost[] | undefined
    // Why the app stopped the process, for the calls that end with it.
    stopReason?: string
}

// How long a call may take, start of the backend included. A method that takes longer, like a
// download, has to answer right away and report its progress through events.
const CALL_TIMEOUT_SECONDS = 30

// Runs each module's backend in a utility process of its own, started on the module's first call.
// A crash rejects the calls in flight, and the next call starts the backend again, so a broken
// backend never takes the app down. A call that does not answer in time stops the backend, which
// may be stuck, with the same effect. The process keeps crashes and memory apart, not
// permissions, which is fine because modules are the project's own.
export class ModuleBackends {
    private readonly running = new Map<string, RunningBackend>()
    private nextCallId = 1

    constructor(
        private readonly hostPath: string,
        private readonly dataRoot: string,
        private readonly onEvent: (moduleId: string, event: string, data: unknown) => void,
    ) {}

    call(moduleId: string, backendPath: string, method: string, params: unknown): Promise<unknown> {
        const backend = this.running.get(moduleId) ?? this.start(moduleId, backendPath)
        const id = this.nextCallId++
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                if (!backend.pending.delete(id)) return
                backend.stopReason = `because it did not answer ${method} within ${CALL_TIMEOUT_SECONDS} seconds`
                reject(new Error(`The backend of ${moduleId} did not answer ${method} within ${CALL_TIMEOUT_SECONDS} seconds`))
                // Out of the map right away, so the next call starts a new backend instead of
                // reaching this one before it exits.
                if (this.running.get(moduleId) === backend) this.running.delete(moduleId)
                backend.child.kill()
            }, CALL_TIMEOUT_SECONDS * 1000)
            const settle = () => clearTimeout(timer)
            backend.pending.set(id, {
                resolve: (result) => {
                    settle()
                    resolve(result)
                },
                reject: (error) => {
                    settle()
                    reject(error)
                },
            })
            send(backend, { type: 'call', id, method, params })
        })
    }

    // Stops a module's backend, if it runs, so that the next call starts the module's code again,
    // like after the module was installed again. The calls in flight end with the given reason.
    stop(moduleId: string, reason: string): void {
        const backend = this.running.get(moduleId)
        if (!backend) return
        this.running.delete(moduleId)
        backend.stopReason = reason
        backend.child.kill()
    }

    private start(moduleId: string, backendPath: string): RunningBackend {
        const dataDir = join(this.dataRoot, moduleId)
        mkdirSync(dataDir, { recursive: true })
        const child = utilityProcess.fork(this.hostPath, [], { serviceName: `RabbitDock module ${moduleId}` })
        const backend: RunningBackend = { child, pending: new Map(), queue: [{ type: 'start', backendPath, dataDir }] }
        child.once('spawn', () => {
            for (const message of backend.queue ?? []) child.postMessage(message)
            backend.queue = undefined
        })
        child.on('message', (message: unknown) => {
            if (!isHostMessage(message)) return
            if (message.type === 'event') {
                // A backend the app already replaced no longer speaks for the module.
                if (this.running.get(moduleId) === backend) this.onEvent(moduleId, message.event, message.data)
                return
            }
            const call = backend.pending.get(message.id)
            if (!call) return
            backend.pending.delete(message.id)
            if (message.error === undefined) call.resolve(message.result)
            else call.reject(new Error(message.error))
        })
        child.on('exit', (code) => {
            if (this.running.get(moduleId) === backend) this.running.delete(moduleId)
            // On Windows a killed process can also exit with code 0.
            const reason = backend.stopReason ?? `with code ${code}`
            for (const call of backend.pending.values()) call.reject(new Error(`The backend of ${moduleId} stopped ${reason}`))
            backend.pending.clear()
        })
        this.running.set(moduleId, backend)
        return backend
    }
}

// Only module-host.ts sends messages, but the backend runs in the same process and could post
// anything, which must not throw in the main process.
function isHostMessage(message: unknown): message is FromBackendHost {
    if (typeof message !== 'object' || message === null) return false
    const { type, id, event } = message as Record<string, unknown>
    return (type === 'result' && typeof id === 'number') || (type === 'event' && typeof event === 'string')
}

function send(backend: RunningBackend, message: ToBackendHost): void {
    if (backend.queue) backend.queue.push(message)
    else backend.child.postMessage(message)
}
