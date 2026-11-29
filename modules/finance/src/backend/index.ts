import type { Backend, SqlValue } from '@rabbitdock/contract'
import { MAX_AMOUNT, MAX_MONTHS, type Entry, type EntryFields, type Kind, type Settings } from '../entries'
import { FORMAT_LOCALES } from '../money'

// Only ever appended, see BackendContext.database in the module contract, so they write their
// numbers out instead of using constants that may change. The checks repeat parseFields, parseKind
// and parseSettings for whatever else may write rows one day. AUTOINCREMENT keeps the id of a
// deleted entry from going to a new one while a page may still hold it. The settings are one row,
// which does not exist until the currency is chosen, and a locale of NULL follows the system's. An
// excluded entry stays in its list, out of the totals.
const MIGRATIONS = [
    `CREATE TABLE entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        kind TEXT NOT NULL CHECK (kind IN ('income', 'expense')),
        name TEXT NOT NULL CHECK (trim(name) <> ''),
        amount INTEGER NOT NULL CHECK (amount > 0 AND amount <= 100000000000000),
        months INTEGER NOT NULL CHECK (months BETWEEN 1 AND 120),
        excluded INTEGER NOT NULL DEFAULT 0 CHECK (excluded IN (0, 1))
    ) STRICT;
    CREATE TABLE settings (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        currency TEXT NOT NULL CHECK (currency GLOB '[A-Z][A-Z][A-Z]'),
        locale TEXT CHECK (locale <> '')
    ) STRICT`,
]

const COLUMNS = 'id, kind, name, amount, months, excluded'
const KINDS: readonly Kind[] = ['income', 'expense']

// Keeps the income, the recurring expenses and the settings. Everything the page sends gets checked
// here, before it reaches the database, whose data has to outlive any bug in the page.
const backend: Backend = ({ database }) => {
    const db = database(MIGRATIONS)
    const all = db.prepare(`SELECT ${COLUMNS} FROM entries ORDER BY id`)
    const insert = db.prepare(`INSERT INTO entries (kind, name, amount, months) VALUES (?, ?, ?, ?) RETURNING ${COLUMNS}`)
    const update = db.prepare(`UPDATE entries SET name = ?, amount = ?, months = ? WHERE id = ? RETURNING ${COLUMNS}`)
    const exclude = db.prepare(`UPDATE entries SET excluded = ? WHERE id = ? RETURNING ${COLUMNS}`)
    const remove = db.prepare('DELETE FROM entries WHERE id = ?')
    const readSettings = db.prepare('SELECT currency, locale FROM settings')
    const writeSettings = db.prepare(
        'INSERT INTO settings (id, currency, locale) VALUES (1, ?, ?) ON CONFLICT (id) DO UPDATE SET currency = excluded.currency, locale = excluded.locale',
    )
    return {
        // Null for both until the currency is chosen.
        settings(): Settings {
            const row = readSettings.get()
            return row ? { currency: String(row['currency']), locale: row['locale'] as string | null } : { currency: null, locale: null }
        },
        // Takes Settings with a currency.
        saveSettings(params) {
            const settings = parseSettings(params)
            writeSettings.run(settings.currency, settings.locale)
            return settings
        },
        list: () => all.all().map(toEntry),
        // Takes EntryFields with the kind.
        create(params) {
            const fields = parseFields(params)
            return toEntry(insert.get(parseKind((params as { kind?: unknown }).kind), ...values(fields))!)
        },
        // Takes EntryFields with the id. The kind stays.
        update(params) {
            const id = parseId((params as { id?: unknown } | null)?.id)
            const row = update.get(...values(parseFields(params)), id)
            if (!row) throw new Error(`There is no entry ${id}`)
            return toEntry(row)
        },
        // Takes the id and whether the entry stays out of the totals.
        setExcluded(params) {
            const id = parseId((params as { id?: unknown } | null)?.id)
            const { excluded } = params as { excluded?: unknown }
            if (typeof excluded !== 'boolean') throw new Error('Excluded must be true or false')
            const row = exclude.get(Number(excluded), id)
            if (!row) throw new Error(`There is no entry ${id}`)
            return toEntry(row)
        },
        // Takes the id.
        remove(params) {
            const id = parseId(params)
            if (remove.run(id).changes === 0) throw new Error(`There is no entry ${id}`)
        },
    }
}

export default backend

function parseFields(params: unknown): EntryFields {
    if (typeof params !== 'object' || params === null) throw new Error('An entry must be an object')
    const { name, amount, months } = params as Record<string, unknown>
    if (typeof name !== 'string' || name.trim() === '') throw new Error('An entry needs a name')
    if (!isWholeNumber(amount) || amount <= 0 || amount > MAX_AMOUNT) {
        throw new Error(`The amount must be a whole number of ten-thousandths of the currency, above zero and up to ${MAX_AMOUNT}`)
    }
    if (!isWholeNumber(months) || months < 1 || months > MAX_MONTHS) throw new Error(`The period must be a whole number of months, from 1 to ${MAX_MONTHS}`)
    return { name: name.trim(), amount, months }
}

function parseSettings(params: unknown): Settings & { currency: string } {
    const { currency, locale } = (params ?? {}) as Record<string, unknown>
    if (!Intl.supportedValuesOf('currency').includes(currency as string)) throw new Error('The currency must be the code of one in use, like BRL')
    if (locale !== null && !FORMAT_LOCALES.includes(locale as string)) throw new Error(`The locale must be null for the system's or one of ${FORMAT_LOCALES.join(', ')}`)
    return { currency: currency as string, locale: locale as string | null }
}

function parseKind(kind: unknown): Kind {
    if (!KINDS.includes(kind as Kind)) throw new Error('The kind must be income or expense')
    return kind as Kind
}

function parseId(id: unknown): number {
    if (!isWholeNumber(id) || id <= 0) throw new Error('An entry id must be a whole number above zero')
    return id
}

// Number.isSafeInteger, which refuses anything that is not a number, with the type guard that
// TypeScript's declaration of it lacks.
function isWholeNumber(value: unknown): value is number {
    return Number.isSafeInteger(value)
}

function values(fields: EntryFields): SqlValue[] {
    return [fields.name, fields.amount, fields.months]
}

function toEntry(row: Record<string, SqlValue>): Entry {
    return { id: Number(row['id']), kind: row['kind'] as Kind, name: String(row['name']), amount: Number(row['amount']), months: Number(row['months']), excluded: row['excluded'] === 1 }
}
