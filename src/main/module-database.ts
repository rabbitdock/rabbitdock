import { DatabaseSync } from 'node:sqlite'
import type { Database, Statement } from '../shared/module-contract'

// The app also closes the database, which the module itself has no reason to do.
export interface ModuleDatabase extends Database {
    close(): void
}

// Opens a module's database, see BackendContext.database in module-contract.ts. The number of
// migrations a database ran is its user_version, which lives in the file itself.
export function openModuleDatabase(path: string, migrations: readonly string[]): ModuleDatabase {
    // A lock that another connection holds for a moment, like an export's copy, is waited for
    // instead of failing at once, which is SQLite's default.
    const connection = new Connection(new DatabaseSync(path, { timeout: 5000 }))
    try {
        migrate(connection, migrations)
    } catch (error) {
        connection.close()
        throw error
    }
    return connection
}

// SQLite ignores PRAGMA foreign_keys inside a transaction, and rebuilding a table, which is how
// SQLite changes what ALTER TABLE cannot, drops the old table, which with the keys on would delete
// or block the rows that point to it. So the keys are off while migrations run, and each migration
// checks them before it commits.
function migrate(db: Connection, migrations: readonly string[]): void {
    const applied = Number(db.prepare('PRAGMA user_version').get()!['user_version'])
    if (applied > migrations.length) {
        throw new Error(`The database ran ${applied} migrations, but this version of the module only has ${migrations.length}`)
    }
    db.exec('PRAGMA foreign_keys = OFF')
    try {
        for (let index = applied; index < migrations.length; index++) {
            db.transaction(() => {
                db.exec(migrations[index]!)
                const broken = db.prepare('PRAGMA foreign_key_check').all()
                if (broken.length > 0) throw new Error(`Migration ${index + 1} leaves ${broken.length} rows pointing at rows that do not exist`)
                db.exec(`PRAGMA user_version = ${index + 1}`)
            })
        }
    } finally {
        db.exec('PRAGMA foreign_keys = ON')
    }
}

// Transactions are savepoints, which work inside and outside a transaction, so they nest. A
// RAISE(ROLLBACK), an ON CONFLICT ROLLBACK or an I/O error makes SQLite roll back the whole
// transaction on its own, savepoints included. From then on every statement and transaction fails
// with that error until the outermost transaction ends, so that nothing a function runs after
// catching it gets written outside a transaction.
class Connection implements ModuleDatabase {
    private depth = 0
    private abort: { error: unknown } | undefined

    constructor(private readonly db: DatabaseSync) {}

    exec(sql: string): void {
        this.guard(() => this.db.exec(sql))
    }

    prepare(sql: string): Statement {
        // The node:sqlite statement has these methods, with wider parameter types than the contract.
        const statement = this.guard(() => this.db.prepare(sql)) as unknown as Statement
        return {
            run: (...parameters) => this.guard(() => statement.run(...parameters)),
            get: (...parameters) => this.guard(() => statement.get(...parameters)),
            all: (...parameters) => this.guard(() => statement.all(...parameters)),
        }
    }

    transaction<T>(fn: () => T): T {
        this.throwIfAborted()
        const name = `rabbitdock_${++this.depth}`
        try {
            this.db.exec(`SAVEPOINT ${name}`)
            const result = fn()
            if (typeof result === 'object' && result !== null && 'then' in result) {
                throw new Error('A transaction cannot wait for a promise, so its function must be synchronous')
            }
            // Without this check the RELEASE would fail on the savepoint that SQLite's rollback removed,
            // and the catch would throw the same error, so a mutant that drops it changes nothing.
            // Stryker disable next-line all
            this.throwIfAborted()
            this.db.exec(`RELEASE ${name}`)
            return result
        } catch (error) {
            // After SQLite's own rollback there is no savepoint left to roll back to.
            if (this.db.isTransaction) this.db.exec(`ROLLBACK TO ${name}; RELEASE ${name}`)
            throw this.abort ? this.abort.error : error
        } finally {
            if (--this.depth === 0) this.abort = undefined
        }
    }

    close(): void {
        this.db.close()
    }

    private throwIfAborted(): void {
        if (this.abort) throw this.abort.error
    }

    private guard<T>(run: () => T): T {
        this.throwIfAborted()
        try {
            return run()
        } catch (error) {
            if (this.depth > 0 && !this.db.isTransaction) this.abort = { error }
            throw error
        }
    }
}
