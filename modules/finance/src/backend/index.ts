import type { Backend, SqlValue } from '@rabbitdock/contract'
import { MAX_AMOUNT, MAX_MONTHS, type Entry, type EntryFields, type Kind, type Settings } from '../entries'
import { isDate, today, type Balance, type Investment, type Movement, type MovementKind } from '../investments'
import { FORMAT_LOCALES } from '../money'

// Only ever appended, see BackendContext.database in the module contract, so they write their
// numbers out instead of using constants that may change. The checks repeat parseFields, parseKind
// and parseSettings for whatever else may write rows one day. AUTOINCREMENT keeps the id of a
// deleted entry from going to a new one while a page may still hold it. The settings are one row,
// which does not exist until the currency is chosen, and a locale of NULL follows the system's. An
// excluded entry stays in its list, out of the totals. An investment has one balance a day at most,
// and its balances and movements go with it. A date is a day that exists, written YYYY-MM-DD, which
// date() gives back as it is, and gives back otherwise, or not at all, for a day that does not.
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
    `CREATE TABLE investments (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL CHECK (trim(name) <> '')
    ) STRICT;
    CREATE TABLE balances (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        investment_id INTEGER NOT NULL REFERENCES investments (id) ON DELETE CASCADE,
        date TEXT NOT NULL CHECK (date(date) IS date),
        amount INTEGER NOT NULL CHECK (amount >= 0 AND amount <= 100000000000000),
        UNIQUE (investment_id, date)
    ) STRICT;
    CREATE TABLE movements (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        investment_id INTEGER NOT NULL REFERENCES investments (id) ON DELETE CASCADE,
        date TEXT NOT NULL CHECK (date(date) IS date),
        kind TEXT NOT NULL CHECK (kind IN ('contribution', 'withdrawal')),
        amount INTEGER NOT NULL CHECK (amount > 0 AND amount <= 100000000000000)
    ) STRICT;
    CREATE INDEX movements_by_investment ON movements (investment_id, date)`,
]

const COLUMNS = 'id, kind, name, amount, months, excluded'
const KINDS: readonly Kind[] = ['income', 'expense']
const MOVEMENT_KINDS: readonly MovementKind[] = ['contribution', 'withdrawal']

// Keeps the income, the recurring expenses, the investments and the settings. Everything the page
// sends gets checked here, before it reaches the database, whose data has to outlive any bug in the
// page.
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
    const investmentRows = db.prepare('SELECT id, name FROM investments ORDER BY id')
    const balanceRows = db.prepare('SELECT id, investment_id, date, amount FROM balances ORDER BY date')
    const movementRows = db.prepare('SELECT id, investment_id, date, kind, amount FROM movements ORDER BY date, id')
    const insertInvestment = db.prepare('INSERT INTO investments (name) VALUES (?) RETURNING id, name')
    const renameInvestment = db.prepare('UPDATE investments SET name = ? WHERE id = ? RETURNING id, name')
    const removeInvestment = db.prepare('DELETE FROM investments WHERE id = ?')
    const findInvestment = db.prepare('SELECT id FROM investments WHERE id = ?')
    const upsertBalance = db.prepare(
        'INSERT INTO balances (investment_id, date, amount) VALUES (?, ?, ?) ON CONFLICT (investment_id, date) DO UPDATE SET amount = excluded.amount RETURNING id, date, amount',
    )
    const updateBalance = db.prepare('UPDATE balances SET date = ?, amount = ? WHERE id = ? RETURNING id, date, amount')
    const sameDay = db.prepare('SELECT id FROM balances WHERE investment_id = (SELECT investment_id FROM balances WHERE id = ?) AND date = ? AND id <> ?')
    const removeBalance = db.prepare('DELETE FROM balances WHERE id = ?')
    const insertMovement = db.prepare('INSERT INTO movements (investment_id, date, kind, amount) VALUES (?, ?, ?, ?) RETURNING id, date, kind, amount')
    const updateMovement = db.prepare('UPDATE movements SET date = ?, kind = ?, amount = ? WHERE id = ? RETURNING id, date, kind, amount')
    const removeMovement = db.prepare('DELETE FROM movements WHERE id = ?')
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
        // Each with its balances and movements, by date.
        investments(): Investment[] {
            const balances = balanceRows.all()
            const movements = movementRows.all()
            return investmentRows.all().map((row) => {
                const id = Number(row['id'])
                return {
                    id,
                    name: String(row['name']),
                    balances: balances.filter((balance) => balance['investment_id'] === id).map(toBalance),
                    movements: movements.filter((movement) => movement['investment_id'] === id).map(toMovement),
                }
            })
        },
        // Takes the name.
        createInvestment(params): Investment {
            const row = insertInvestment.get(parseInvestmentName(params))!
            return { id: Number(row['id']), name: String(row['name']), balances: [], movements: [] }
        },
        // Takes the id and the name.
        renameInvestment(params) {
            const id = parseId((params as { id?: unknown } | null)?.id, 'An investment id')
            const row = renameInvestment.get(parseInvestmentName(params), id)
            if (!row) throw new Error(`There is no investment ${id}`)
            return { id, name: String(row['name']) }
        },
        // Takes the id, and removes its balances and movements with it.
        deleteInvestment(params) {
            const id = parseId(params, 'An investment id')
            if (removeInvestment.run(id).changes === 0) throw new Error(`There is no investment ${id}`)
        },
        // Takes the investment's id, the date and the amount, and replaces the balance of that day,
        // when there is one.
        setBalance(params): Balance {
            const id = parseId((params as { investmentId?: unknown } | null)?.investmentId, 'An investment id')
            const { date, amount } = parseBalance(params)
            if (!findInvestment.get(id)) throw new Error(`There is no investment ${id}`)
            return toBalance(upsertBalance.get(id, date, amount)!)
        },
        // Takes the balance's id, the date and the amount, whose day must have no other balance.
        updateBalance(params): Balance {
            const id = parseId((params as { id?: unknown } | null)?.id, 'A balance id')
            const { date, amount } = parseBalance(params)
            if (sameDay.get(id, date, id)) throw new Error(`There is already a balance on ${date}`)
            const row = updateBalance.get(date, amount, id)
            if (!row) throw new Error(`There is no balance ${id}`)
            return toBalance(row)
        },
        // Takes the balance's id.
        deleteBalance(params) {
            const id = parseId(params, 'A balance id')
            if (removeBalance.run(id).changes === 0) throw new Error(`There is no balance ${id}`)
        },
        // Takes the investment's id, the date, the kind and the amount.
        addMovement(params): Movement {
            const id = parseId((params as { investmentId?: unknown } | null)?.investmentId, 'An investment id')
            const { date, kind, amount } = parseMovement(params)
            if (!findInvestment.get(id)) throw new Error(`There is no investment ${id}`)
            return toMovement(insertMovement.get(id, date, kind, amount)!)
        },
        // Takes the movement's id, the date, the kind and the amount.
        updateMovement(params): Movement {
            const id = parseId((params as { id?: unknown } | null)?.id, 'A movement id')
            const { date, kind, amount } = parseMovement(params)
            const row = updateMovement.get(date, kind, amount, id)
            if (!row) throw new Error(`There is no movement ${id}`)
            return toMovement(row)
        },
        // Takes the movement's id.
        deleteMovement(params) {
            const id = parseId(params, 'A movement id')
            if (removeMovement.run(id).changes === 0) throw new Error(`There is no movement ${id}`)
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

function parseId(id: unknown, what = 'An entry id'): number {
    if (!isWholeNumber(id) || id <= 0) throw new Error(`${what} must be a whole number above zero`)
    return id
}

function parseInvestmentName(params: unknown): string {
    const { name } = (params ?? {}) as Record<string, unknown>
    if (typeof name !== 'string' || name.trim() === '') throw new Error('An investment needs a name')
    return name.trim()
}

// A balance of zero is an investment whose money all came out.
function parseBalance(params: unknown): Pick<Balance, 'date' | 'amount'> {
    const { date, amount } = (params ?? {}) as Record<string, unknown>
    if (!isWholeNumber(amount) || amount < 0 || amount > MAX_AMOUNT) {
        throw new Error(`The balance must be a whole number of ten-thousandths of the currency, from zero up to ${MAX_AMOUNT}`)
    }
    return { date: parseDate(date), amount }
}

function parseMovement(params: unknown): Pick<Movement, 'date' | 'kind' | 'amount'> {
    const { date, kind, amount } = (params ?? {}) as Record<string, unknown>
    if (!MOVEMENT_KINDS.includes(kind as MovementKind)) throw new Error('The kind must be contribution or withdrawal')
    if (!isWholeNumber(amount) || amount <= 0 || amount > MAX_AMOUNT) {
        throw new Error(`The amount must be a whole number of ten-thousandths of the currency, above zero and up to ${MAX_AMOUNT}`)
    }
    return { date: parseDate(date), kind: kind as MovementKind, amount }
}

function parseDate(date: unknown): string {
    if (!isDate(date) || date > today()) throw new Error('The date must be a day that exists, up to today, written like 2026-11-29')
    return date
}

// Number.isSafeInteger, which refuses anything that is not a number, with the type guard that
// TypeScript's declaration of it lacks.
function isWholeNumber(value: unknown): value is number {
    return Number.isSafeInteger(value)
}

function values(fields: EntryFields): SqlValue[] {
    return [fields.name, fields.amount, fields.months]
}

function toBalance(row: Record<string, SqlValue>): Balance {
    return { id: Number(row['id']), date: String(row['date']), amount: Number(row['amount']) }
}

function toMovement(row: Record<string, SqlValue>): Movement {
    return { id: Number(row['id']), date: String(row['date']), kind: row['kind'] as MovementKind, amount: Number(row['amount']) }
}

function toEntry(row: Record<string, SqlValue>): Entry {
    return { id: Number(row['id']), kind: row['kind'] as Kind, name: String(row['name']), amount: Number(row['amount']), months: Number(row['months']), excluded: row['excluded'] === 1 }
}
