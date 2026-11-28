// Messages between the main process and the utility process that runs a module's backend.

export type ToBackendHost =
    | { type: 'start'; backendPath: string; dataDir: string }
    | { type: 'call'; id: number; method: string; params: unknown }

export type FromBackendHost =
    | { type: 'result'; id: number; result?: unknown; error?: string }
    | { type: 'event'; event: string; data: unknown }
