import { utilityProcess, type UtilityProcess } from 'electron'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { containBackend, endLeftovers, type Contain, type Containment } from './backend-containment'
import type { FromBackendHost, ToBackendHost } from './backend-messages'

interface PendingCall {
    resolve: (result: unknown) => void
    reject: (error: Error) => void
}

interface RunningBackend {
    moduleId: string
    child: UtilityProcess
    // Settles when the process exits.
    exited: Promise<void>
    // What keeps the processes the backend starts together with it, from when its process spawned.
    containment?: Containment
    pending: Map<number, PendingCall>
    // Messages wait here until the process exists.
    queue: ToBackendHost[] | undefined
    // Why the app stopped the process, for the calls that end with it.
    stopReason?: string
}

// How long a call may take, start of the backend included. A method that takes longer, like a
// download, has to answer right away and report its progress through events.
const CALL_TIMEOUT_SECONDS = 30
// How long stopping a backend waits for its processes to end, see confirm.
const STOP_TIMEOUT_SECONDS = 10

// Runs each module's backend in a utility process of its own, started on the module's first call.
// A crash rejects the calls in flight, and the next call starts the backend again, so a broken
// backend never takes the app down. A call that does not answer in time stops the backend, which
// may be stuck, with the same effect. The process keeps crashes and memory apart, not
// permissions, which is fine because modules are the project's own.
export class ModuleBackends {
    private readonly running = new Map<string, RunningBackend>()
    // The modules kept stopped while something works on their data or code, see whileStopped, with
    // the reason.
    private readonly paused = new Map<string, { done: Promise<void>; reason: string }>()
    // Backends that were ended or exited but whose processes, or those they started, may still be
    // running and hold their module's files, see confirm.
    private readonly ending = new Set<RunningBackend>()
    // The backends that start once those of their module before are confirmed gone, see backendFor.
    private readonly starting = new Map<string, Promise<RunningBackend>>()
    // Why every call fails, once the app closes, see stopAll.
    private closing: string | undefined
    private nextCallId = 1

    constructor(
        private readonly hostPath: string,
        // The app's profile, and where each module's data folder and cache folder go in it, see
        // BackendContext, and the folder of the notes of the processes its backends start, see
        // process-records.ts.
        private readonly appDir: string,
        private readonly dataRoot: string,
        private readonly cacheRoot: string,
        private readonly processRoot: string,
        private readonly onEvent: (moduleId: string, event: string, data: unknown) => void,
        private readonly contain: Contain = containBackend,
        private readonly endLeftoversOf: (dir: string, timeoutMs: number) => Promise<void> = endLeftovers,
    ) {}

    call(moduleId: string, backendPath: string, method: string, params: unknown): Promise<unknown> {
        let backend: RunningBackend | Promise<RunningBackend>
        try {
            this.refuseCalls(moduleId)
            backend = this.running.get(moduleId) ?? this.backendFor(moduleId, backendPath)
        } catch (error) {
            return Promise.reject(error as Error)
        }
        // A backend that runs, or starts now, gets the call at once.
        return backend instanceof Promise ? backend.then((started) => this.callOn(started, moduleId, method, params)) : this.callOn(backend, moduleId, method, params)
    }

    private callOn(backend: RunningBackend, moduleId: string, method: string, params: unknown): Promise<unknown> {
        const id = this.nextCallId++
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
                if (!backend.pending.delete(id)) return
                reject(new Error(`The backend of ${moduleId} did not answer ${method} within ${CALL_TIMEOUT_SECONDS} seconds`))
                this.end(moduleId, backend, `because it did not answer ${method} within ${CALL_TIMEOUT_SECONDS} seconds`)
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

    // The module's backend, started now when no backend of it from before may still be running, or
    // else once those are confirmed gone, and never while one of them may be, since the new one would
    // open the files that the old one still uses. Calls that come in the meantime wait for the same
    // start, and fail when the old ones are not confirmed gone, or when the module was paused or the
    // app began to close in the meantime.
    private backendFor(moduleId: string, backendPath: string): RunningBackend | Promise<RunningBackend> {
        const starting = this.starting.get(moduleId)
        if (starting) return starting
        const before = [...this.ending].filter((backend) => backend.moduleId === moduleId)
        if (before.length === 0) return this.start(moduleId, backendPath)
        const started = (async () => {
            await Promise.all(before.map((backend) => this.confirm(backend)))
            this.refuseCalls(moduleId)
            return this.running.get(moduleId) ?? this.start(moduleId, backendPath)
        })().finally(() => this.starting.delete(moduleId))
        this.starting.set(moduleId, started)
        return started
    }

    // A call during a pause comes from a page that saw the data and the code from before, so
    // afterwards it would work on what replaced them, like changing an entry by an id that an import
    // gave to another, or starting a module that was just uninstalled and making its data folder
    // again. It fails instead, and the page loads again once the pause ends. Once the app closes,
    // every call fails.
    private refuseCalls(moduleId: string): void {
        const reason = this.closing ?? this.paused.get(moduleId)?.reason
        if (reason) throw new Error(`The backend of ${moduleId} is stopped ${reason}`)
    }

    // Stops every backend for the app to close, and resolves once their processes and what they
    // started are gone, or rejects when that is not confirmed, after at most STOP_TIMEOUT_SECONDS
    // for the backends and as long again for what they left. Every call fails from then on. A second
    // call joins the first.
    stopAll(reason: string): Promise<void> {
        this.closing ??= reason
        this.stoppingAll ??= (async () => {
            for (const [moduleId, backend] of this.running) this.end(moduleId, backend, reason)
            const modules = new Set([...this.ending].map((backend) => backend.moduleId))
            await Promise.all([...this.ending].map((backend) => this.confirm(backend)))
            // Those about to start waited for the same backends, and start nothing, since the app is
            // closing.
            await Promise.allSettled(this.starting.values())
            await Promise.all([...modules].map((moduleId) => this.endLeftoversOfModule(moduleId)))
        })()
        return this.stoppingAll
    }

    private stoppingAll: Promise<void> | undefined

    // Stops a module's backend, if it runs, so that the next call starts the module's code again,
    // like after the module was installed again. The calls in flight end with the given reason.
    stop(moduleId: string, reason: string): void {
        const backend = this.running.get(moduleId)
        if (backend) this.end(moduleId, backend, reason)
    }

    // Ends a backend's process. It leaves the map right away, so the next call starts a new backend
    // instead of reaching this one before it exits.
    private end(moduleId: string, backend: RunningBackend, reason: string): void {
        if (this.running.get(moduleId) === backend) this.running.delete(moduleId)
        backend.stopReason ??= reason
        this.ending.add(backend)
        // A process that has not spawned yet may not be there to kill, and would start the module's
        // code once it is, so it gets nothing to start and is killed again when it spawns.
        if (backend.queue) {
            backend.queue = []
            backend.child.once('spawn', () => backend.child.kill())
        }
        backend.child.kill()
    }

    // Stops the backends of these modules, waits until their processes are gone, so that nothing
    // holds their files open, and keeps them stopped while task runs, like an import replacing their
    // data folders. A call in the meantime fails, see call, and the first call after task starts
    // the backend again.
    async whileStopped<T>(moduleIds: readonly string[], reason: string, task: () => Promise<T>): Promise<T> {
        // One task at a time for a module. Nothing waits between the last check and the pause.
        while (moduleIds.some((id) => this.paused.has(id))) await Promise.all(moduleIds.map((id) => this.paused.get(id)?.done))
        let resume!: () => void
        const done = new Promise<void>((resolve) => (resume = resolve))
        for (const id of moduleIds) this.paused.set(id, { done, reason })
        try {
            await Promise.all(moduleIds.map((id) => this.stopAndWait(id, reason)))
            return await task()
        } finally {
            for (const id of moduleIds) this.paused.delete(id)
            resume()
        }
    }

    // Waits for the module's running backend and for those that were ended before, like one whose
    // call took too long, and rejects when one of them is not confirmed gone in time, so that the
    // task never runs.
    private async stopAndWait(moduleId: string, reason: string): Promise<void> {
        this.stop(moduleId, reason)
        const backends = [...this.ending].filter((backend) => backend.moduleId === moduleId)
        await Promise.all(backends.map((backend) => this.confirm(backend)))
        await this.endLeftoversOfModule(moduleId)
    }

    // Ends what the module's backends left running, see endLeftovers.
    private async endLeftoversOfModule(moduleId: string): Promise<void> {
        try {
            await this.endLeftoversOf(join(this.processRoot, moduleId), STOP_TIMEOUT_SECONDS * 1000)
        } catch (error) {
            throw notEnded(moduleId, error)
        }
    }

    // Resolves once the backend's process exited and nothing it started is left, and rejects when
    // that is not confirmed within STOP_TIMEOUT_SECONDS. A backend that is not confirmed gone stays
    // among the ending ones, so that the next task checks it again instead of touching files that
    // one of its processes may still use.
    private async confirm(backend: RunningBackend): Promise<void> {
        let timer: NodeJS.Timeout | undefined
        const late = new Promise<never>((_resolve, reject) => {
            timer = setTimeout(() => reject(new Error('Time ran out')), STOP_TIMEOUT_SECONDS * 1000)
        })
        try {
            await Promise.race([Promise.all([backend.exited, backend.containment?.end(STOP_TIMEOUT_SECONDS * 1000)]), late])
        } catch (error) {
            throw notEnded(backend.moduleId, error)
        } finally {
            clearTimeout(timer)
        }
        this.ending.delete(backend)
    }

    private start(moduleId: string, backendPath: string): RunningBackend {
        const dataDir = join(this.dataRoot, moduleId)
        const cacheDir = join(this.cacheRoot, moduleId)
        mkdirSync(dataDir, { recursive: true })
        mkdirSync(cacheDir, { recursive: true })
        const child = utilityProcess.fork(this.hostPath, [], { serviceName: `RabbitDock module ${moduleId}` })
        const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()))
        const processDir = join(this.processRoot, moduleId)
        const backend: RunningBackend = { moduleId, child, exited, pending: new Map(), queue: [{ type: 'start', backendPath, appDir: this.appDir, dataDir, cacheDir, processDir }] }
        child.once('spawn', () => {
            // The module's code only runs in a process whose end ends everything it starts.
            try {
                backend.containment = this.contain(child.pid!)
            } catch (error) {
                this.end(moduleId, backend, `because the app could not keep its processes together: ${error instanceof Error ? error.message : String(error)}`)
                return
            }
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
            if (message.type === 'failed') {
                this.end(moduleId, backend, `because it could not start: ${message.error}`)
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
            // What the backend started may outlive it, after a crash for example, until confirm ends it.
            this.ending.add(backend)
            this.confirm(backend).catch((error: unknown) => console.warn(error))
            // On Windows a killed process can also exit with code 0.
            const reason = backend.stopReason ?? `with code ${code}`
            for (const call of backend.pending.values()) call.reject(new Error(`The backend of ${moduleId} stopped ${reason}`))
            backend.pending.clear()
        })
        this.running.set(moduleId, backend)
        return backend
    }
}

function notEnded(moduleId: string, cause: unknown): Error {
    return new Error(`The processes of ${moduleId} did not end within ${STOP_TIMEOUT_SECONDS} seconds, so the app left its files as they were`, { cause })
}

// Only module-host.ts sends messages, but the backend runs in the same process and could post
// anything, which must not throw in the main process.
function isHostMessage(message: unknown): message is FromBackendHost {
    if (typeof message !== 'object' || message === null) return false
    const { type, id, event, error } = message as Record<string, unknown>
    return (type === 'result' && typeof id === 'number') || (type === 'event' && typeof event === 'string') || (type === 'failed' && typeof error === 'string')
}

function send(backend: RunningBackend, message: ToBackendHost): void {
    if (backend.queue) backend.queue.push(message)
    else backend.child.postMessage(message)
}
