// The types of the module contract, for a module's page and backend. A module imports them with
// `import type { ... } from '@rabbitdock/contract'`, an alias that only the type checker knows.

// What a module's page receives as its backend prop. call() runs a method of the module's backend
// and resolves with what it returns, and on() listens to the events the backend emits until the
// function it returns is called.
export interface BackendClient {
    call(method: string, params?: unknown): Promise<unknown>
    on(event: string, listener: (data: unknown) => void): () => void
}

// The props of the page a module's src/index.tsx default-exports.
export interface ModulePageProps {
    backend: BackendClient
}

// What the app gives a module's backend, which runs in a process of its own.
export interface BackendContext {
    // A folder of the module's own for its data, kept when the module is updated.
    dataDir: string
    // Sends an event to the module's page.
    emit(event: string, data?: unknown): void
}

// The methods the module's page can call. Params and results cross processes, so they must be
// plain data that structured clone can copy.
export type BackendMethods = Record<string, (params: unknown) => unknown>

// What a module's src/backend/index.ts default-exports.
export type Backend = (context: BackendContext) => BackendMethods | Promise<BackendMethods>
