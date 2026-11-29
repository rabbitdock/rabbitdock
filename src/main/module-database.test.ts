import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { openModuleDatabase as open, type ModuleDatabase } from './module-database'

const folders: string[] = []
const opened: ModuleDatabase[] = []

function databasePath(): string {
    const folder = mkdtempSync(join(tmpdir(), 'rabbitdock-db-'))
    folders.push(folder)
    return join(folder, 'data.sqlite')
}

// Windows does not delete a file that is still open, so every database gets closed first.
function openModuleDatabase(path: string, list: readonly string[]): ModuleDatabase {
    const db = open(path, list)
    opened.push(db)
    return db
}

afterEach(() => {
    for (const db of opened.splice(0)) db.close()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

const migrations = ['CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)', 'ALTER TABLE notes ADD COLUMN done INTEGER NOT NULL DEFAULT 0']

describe('openModuleDatabase', () => {
    it('waits for a lock that another connection holds for a moment, instead of failing at once', async () => {
        const path = databasePath()
        openModuleDatabase(path, migrations)
        // In a process of its own, since this thread cannot let go of a lock while it waits for it.
        const script = `const { DatabaseSync } = require('node:sqlite'); const database = new DatabaseSync(${JSON.stringify(path)}); database.exec('BEGIN EXCLUSIVE'); console.log('locked'); setTimeout(() => { database.exec('COMMIT'); database.close() }, 500)`
        const holder = spawn(process.execPath, ['-e', script])
        await new Promise((resolve) => holder.stdout.once('data', resolve))
        const database = openModuleDatabase(path, [...migrations, 'CREATE TABLE more (x INTEGER)'])
        expect(database.prepare('SELECT count(*) AS tables FROM sqlite_schema WHERE name = ?').get('more')).toEqual({ tables: 1 })
        await new Promise((resolve) => holder.once('exit', resolve))
    })

    it('applies the migrations in order, records how many ran and turns foreign keys back on', () => {
        const db = openModuleDatabase(databasePath(), migrations)
        db.prepare('INSERT INTO notes (text, done) VALUES (?, ?)').run('first', 1)
        expect(db.prepare('SELECT text, done FROM notes').all()).toEqual([{ text: 'first', done: 1 }])
        expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 2 })
        expect(db.prepare('PRAGMA foreign_keys').get()).toEqual({ foreign_keys: 1 })
    })

    it('applies only the new migrations when the module adds some', () => {
        const path = databasePath()
        openModuleDatabase(path, migrations.slice(0, 1)).prepare('INSERT INTO notes (text) VALUES (?)').run('kept')
        const db = openModuleDatabase(path, migrations)
        expect(db.prepare('SELECT text, done FROM notes').all()).toEqual([{ text: 'kept', done: 0 }])
    })

    it('leaves the database as it was when a migration fails', () => {
        const path = databasePath()
        openModuleDatabase(path, migrations.slice(0, 1))
        // The first statement works and the second does not, so only a transaction undoes the first.
        expect(() => openModuleDatabase(path, [migrations[0]!, 'ALTER TABLE notes ADD COLUMN x; NOT SQL'])).toThrow()
        const db = openModuleDatabase(path, migrations.slice(0, 1))
        expect(db.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 })
        expect(db.prepare("SELECT name FROM pragma_table_info('notes')").all()).toEqual([{ name: 'id' }, { name: 'text' }])
    })

    it('lets a migration rebuild a table that other rows point to', () => {
        const path = databasePath()
        const lists = [
            'CREATE TABLE lists (id INTEGER PRIMARY KEY, name TEXT)',
            'CREATE TABLE items (id INTEGER PRIMARY KEY, list INTEGER NOT NULL REFERENCES lists(id) ON DELETE CASCADE)',
        ]
        const db = openModuleDatabase(path, lists)
        db.exec('INSERT INTO lists (id, name) VALUES (1, NULL); INSERT INTO items (list) VALUES (1), (1)')
        // SQLite's way to change a column, which drops the old table.
        const rebuild =
            "CREATE TABLE lists_new (id INTEGER PRIMARY KEY, name TEXT NOT NULL DEFAULT ''); INSERT INTO lists_new SELECT id, coalesce(name, '') FROM lists; DROP TABLE lists; ALTER TABLE lists_new RENAME TO lists"
        const rebuilt = openModuleDatabase(path, [...lists, rebuild])
        expect(rebuilt.prepare('SELECT count(*) AS total FROM items').get()).toEqual({ total: 2 })
        expect(() => openModuleDatabase(path, [...lists, rebuild, 'DELETE FROM lists'])).toThrow('Migration 4 leaves 2 rows pointing at rows that do not exist')
    })

    it('refuses a database that ran more migrations than the module has', () => {
        const path = databasePath()
        openModuleDatabase(path, migrations)
        expect(() => openModuleDatabase(path, migrations.slice(0, 1))).toThrow('ran 2 migrations')
    })

    it('commits a transaction that returns and rolls back one that throws', () => {
        const db = openModuleDatabase(databasePath(), migrations)
        const insert = db.prepare('INSERT INTO notes (text) VALUES (?)')
        expect(db.transaction(() => insert.run('committed').changes)).toBe(1)
        expect(db.transaction(() => null)).toBeNull()
        expect(() =>
            db.transaction(() => {
                insert.run('rolled back')
                throw new Error('stop')
            }),
        ).toThrow('stop')
        expect(db.prepare('SELECT text FROM notes').all()).toEqual([{ text: 'committed' }])
    })

    it('rolls back only the inner of two nested transactions', () => {
        const db = openModuleDatabase(databasePath(), migrations)
        const insert = db.prepare('INSERT INTO notes (text) VALUES (?)')
        db.transaction(() => {
            insert.run('outer')
            expect(() =>
                db.transaction(() => {
                    insert.run('inner')
                    throw new Error('stop')
                }),
            ).toThrow('stop')
        })
        expect(db.prepare('SELECT text FROM notes').all()).toEqual([{ text: 'outer' }])
    })

    it('throws the error of a rollback that SQLite did on its own', () => {
        const db = openModuleDatabase(databasePath(), migrations)
        db.exec("CREATE TRIGGER no_bad BEFORE INSERT ON notes WHEN NEW.text = 'bad' BEGIN SELECT RAISE(ROLLBACK, 'no bad notes'); END")
        expect(() => db.transaction(() => db.prepare('INSERT INTO notes (text) VALUES (?)').run('bad'))).toThrow('no bad notes')
    })

    it('fails every open transaction after SQLite rolls back all of them, even when a function catches it', () => {
        const db = openModuleDatabase(databasePath(), migrations)
        db.exec("CREATE TRIGGER no_bad BEFORE INSERT ON notes WHEN NEW.text = 'bad' BEGIN SELECT RAISE(ROLLBACK, 'no bad notes'); END")
        const insert = db.prepare('INSERT INTO notes (text) VALUES (?)')
        // toThrow with a text skips the text when the thrown value is not truthy, so the error is
        // matched as an object.
        const noBadNotes = expect.objectContaining({ message: expect.stringContaining('no bad notes') })
        let ranAfterRollback = false
        expect(() =>
            db.transaction(() => {
                insert.run('before')
                expect(() => db.transaction(() => insert.run('bad'))).toThrow(noBadNotes)
                expect(() => insert.run('after')).toThrow(noBadNotes)
                expect(() =>
                    db.transaction(() => {
                        ranAfterRollback = true
                    }),
                ).toThrow(noBadNotes)
            }),
        ).toThrow(noBadNotes)
        expect(ranAfterRollback).toBe(false)
        expect(db.prepare('SELECT text FROM notes').all()).toEqual([])
        db.transaction(() => insert.run('later'))
        expect(db.prepare('SELECT text FROM notes').all()).toEqual([{ text: 'later' }])
    })

    it('refuses a function that returns a promise and undoes what it did first', () => {
        const db = openModuleDatabase(databasePath(), migrations)
        expect(() =>
            db.transaction(async () => {
                db.prepare('INSERT INTO notes (text) VALUES (?)').run('early')
            }),
        ).toThrow('must be synchronous')
        expect(db.prepare('SELECT count(*) AS total FROM notes').get()).toEqual({ total: 0 })
    })
})
