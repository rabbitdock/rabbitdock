// Messages between the main process and the utility process that runs a module's backend.

export type ToBackendHost =
    | { type: 'start'; backendPath: string; appDir: string; dataDir: string; cacheDir: string; processDir: string }
    | { type: 'call'; id: number; method: string; params: unknown }

// A backend that fails to start says so once, with the reason, so that the main process ends its
// process and the next call starts it again.
export type FromBackendHost =
    | { type: 'result'; id: number; result?: unknown; error?: string }
    | { type: 'event'; event: string; data: unknown }
    | { type: 'failed'; error: string }
