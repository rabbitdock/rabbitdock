// The types of the module contract, for a module's page and backend. A module imports them with
// `import type { ... } from '@rabbitdock/contract'`, an alias that only the type checker knows.

// What a module's page receives as its backend prop. call() runs a method of the module's backend
// and resolves with what it returns, and on() listens to the events the backend emits until the
// function it returns is called.
export interface BackendClient {
    call(method: string, params?: unknown): Promise<unknown>
    on(event: string, listener: (data: unknown) => void): () => void
}

// The props of the page a module's src/index.tsx default-exports. The comments say which version of
// the contract, see MODULE_CONTRACTS in src/main/module-manifest.mts, added what came after 1.
export interface ModulePageProps {
    backend: BackendClient
    // The system's regional format, a BCP 47 tag like en-US or pt-BR, for writing numbers and dates
    // the way the rest of the system does. On Windows it follows the regional format, which can
    // differ from the language of the system.
    locale: string
    // Shows the system's dialog to choose a folder, which can also make one, starting in defaultPath
    // when it is given, and resolves with the chosen folder's path, or undefined when the dialog was
    // closed. A folder in the app's profile, where the app replaces and deletes folders, is refused
    // with the reason. Since 2.
    pickFolder(options?: { title?: string; defaultPath?: string }): Promise<string | undefined>
}

// What the app gives a module's backend, which runs in a process of its own.
export interface BackendContext {
    // A folder of the module's own for its data, kept when the module is updated. A backup of the
    // module's data holds this folder whole.
    dataDir: string
    // A folder of the module's own for files it can download or make again, like tools, kept when the
    // module is updated and removed when it is uninstalled, but never in a backup. Since 2.
    cacheDir: string
    // Whether path is in the app's profile, also through a link, where the app replaces and deletes
    // folders, so a module keeps nothing there but in its own folders. pickFolder refuses such a
    // folder, and this checks one that came another way, like in imported data. Since 2.
    isAppFolder(path: string): boolean
    // Starts an executable, with the arguments as they are and through no shell, so that it and every
    // process it starts end when stop is called, when the executable exits and when the backend
    // ends in any way. The executable runs only once that holds, and the call rejects otherwise,
    // before it runs. A name without a folder is looked up in the PATH. On Linux nothing else keeps
    // a process with the backend, so a module starts every process with this. Since 2.
    spawn(file: string, args: readonly string[], output?: ProcessOutput): Promise<ModuleProcess>
    // Renames a file or folder to a name that nothing has, and never replaces what is there, also
    // what appears there in the meantime. It rejects with the code EEXIST when the name is taken,
    // EXDEV when it is on another volume, since it copies nothing, ENOENT when from or the folder of
    // to is not there, and EINVAL when the file system cannot rename without that risk, like some
    // that FUSE mounts on Linux. Since 2.
    moveNew(from: string, to: string): Promise<void>
    // Sends an event to the module's page.
    emit(event: string, data?: unknown): void
    // Opens the module's SQLite database in dataDir and applies the migrations it has not applied
    // yet, each in a transaction. Migrations only ever get appended, because changing one that
    // already ran has no effect on existing databases. Foreign keys are off while they run, so that
    // a migration can rebuild a table, which also means that ON DELETE does nothing there and a
    // migration that deletes rows has to delete the rows that point to them too. A database that ran
    // more migrations than the list holds, because the module went back to an older version, does
    // not open. Later calls return the same database.
    database(migrations: readonly string[]): Database
}

// Takes what a process that spawn started writes, as it comes. What no function takes is read and
// dropped, so that the process never waits on a full pipe. A function that throws ends the process,
// see ModuleProcess. Since 2.
export interface ProcessOutput {
    stdout?(chunk: Uint8Array): void
    stderr?(chunk: Uint8Array): void
}

// A process that spawn started. Since 2.
export interface ModuleProcess {
    pid: number
    // Resolves once the process exited, with its exit code, or with null when stop ended it, after
    // what it left running ended too and everything they wrote was handed over. Rejects with what
    // an output function threw, or when the processes are not confirmed gone within ten seconds.
    exited: Promise<number | null>
    // Ends the process and everything it started, and resolves once none of them is left, or
    // rejects when that is not confirmed within ten seconds.
    stop(): Promise<void>
}

export type SqlValue = null | number | bigint | string | Uint8Array

// Values for the ? placeholders, in order, or one object for named ones like $name.
export type SqlParameters = SqlValue[] | [Record<string, SqlValue>]

export interface Statement {
    run(...parameters: SqlParameters): { changes: number | bigint; lastInsertRowid: number | bigint }
    get(...parameters: SqlParameters): Record<string, SqlValue> | undefined
    all(...parameters: SqlParameters): Record<string, SqlValue>[]
}

// The part of node:sqlite's DatabaseSync that modules use, so the contract does not change with it.
export interface Database {
    exec(sql: string): void
    prepare(sql: string): Statement
    // Runs fn in a transaction, committed when fn returns and rolled back when it throws. fn must be
    // synchronous, because the transaction cannot wait for a promise, and transactions can nest.
    // When SQLite rolls back the whole transaction on its own, after a RAISE(ROLLBACK) for example,
    // every open transaction fails with that error, even if fn catches it.
    transaction<T>(fn: () => T): T
}

// The methods the module's page can call. Params and results cross processes, so they must be
// plain data that structured clone can copy.
export type BackendMethods = Record<string, (params: unknown) => unknown>

// What a module's src/backend/index.ts default-exports.
export type Backend = (context: BackendContext) => BackendMethods | Promise<BackendMethods>
