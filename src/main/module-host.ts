// Runs one module's backend in a utility process of its own, see module-backends.ts. The main
// process sends a start message and then one message per call, which this answers by id.
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { Backend, BackendMethods } from '../shared/module-contract'
import type { FromBackendHost, ToBackendHost } from './backend-messages'
import { endLeftovers } from './backend-containment'
import { isAppFolder } from './folders'
import { openModuleDatabase, type ModuleDatabase } from './module-database'
import { PROCESS_TIMEOUT_MS, spawnContained } from './module-process'
import { moveNew } from './move-new'
import { ProcessRecords } from './process-records'

const require = createRequire(__filename)
let methods: Promise<BackendMethods> | undefined
let database: ModuleDatabase | undefined

// Closes the database when the process ends on its own. A killed process leaves it to SQLite's
// journal, which keeps the file whole.
process.on('exit', () => database?.close())

function send(message: FromBackendHost): void {
    process.parentPort.postMessage(message)
}

process.parentPort.on('message', ({ data }: { data: ToBackendHost }) => {
    if (data.type === 'start') {
        methods = start(data.backendPath, data.appDir, data.dataDir, data.cacheDir, data.processDir)
        // A backend that fails to start fails each call with the reason, and says so to the main
        // process, which ends this process, since a failure like a busy database may not last.
        methods.catch((error: unknown) => send({ type: 'failed', error: error instanceof Error ? error.message : String(error) }))
    } else {
        void answer(data.id, data.method, data.params)
    }
})

async function start(backendPath: string, appDir: string, dataDir: string, cacheDir: string, processDir: string): Promise<BackendMethods> {
    // What a backend of the module from before left running, after the app crashed for example,
    // ends before the module's code runs again.
    await endLeftovers(processDir, PROCESS_TIMEOUT_MS)
    const records = new ProcessRecords(processDir)
    // A CommonJS bundle whose only export is the default one puts it in module.exports itself.
    const loaded: unknown = require(backendPath)
    const backend = typeof loaded === 'function' ? loaded : (loaded as { default?: unknown } | null)?.default
    if (typeof backend !== 'function') throw new Error('The backend does not export a function')
    return (backend as Backend)({
        dataDir,
        cacheDir,
        isAppFolder: (path) => isAppFolder(path, appDir),
        spawn: (file, args, output) => spawnContained(file, args, output ?? {}, records),
        moveNew: (from, to) => moveNew(from, to),
        emit: (event, data) => send({ type: 'event', event, data }),
        database: (migrations) => (database ??= openModuleDatabase(join(dataDir, 'data.sqlite'), migrations)),
    })
}

async function answer(id: number, method: string, params: unknown): Promise<void> {
    try {
        if (!methods) throw new Error('The backend was not started')
        const all = await methods
        // Only the backend's own methods, never something inherited like toString.
        const handler = Object.hasOwn(all, method) ? all[method] : undefined
        if (typeof handler !== 'function') throw new Error(`The backend has no method ${method}`)
        // Called on its object, so a method that uses this works.
        send({ type: 'result', id, result: await handler.call(all, params) })
    } catch (error) {
        send({ type: 'result', id, error: error instanceof Error ? error.message : String(error) })
    }
}
