import type { Backend, SqlValue } from '@rabbitdock/contract'
import { MAX_AMOUNT, MAX_MONTHS, type Expense, type ExpenseFields } from '../expenses'

// Only ever appended, see BackendContext.database in the module contract, so they write their
// numbers out instead of using constants that may change. The checks repeat parseFields for whatever
// else may write rows one day. AUTOINCREMENT keeps the id of a deleted expense from going to a
// new one while a page may still hold it.
const MIGRATIONS = [
    `CREATE TABLE expenses (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL CHECK (trim(name) <> ''),
        amount INTEGER NOT NULL CHECK (amount > 0 AND amount <= 1000000000),
        months INTEGER NOT NULL CHECK (months BETWEEN 1 AND 120)
    ) STRICT`,
]

const COLUMNS = 'id, name, amount, months'

// Keeps the expenses. Everything the page sends gets checked here, before it reaches the
// database, whose data has to outlive any bug in the page.
const backend: Backend = ({ database }) => {
    const db = database(MIGRATIONS)
    const all = db.prepare(`SELECT ${COLUMNS} FROM expenses ORDER BY id`)
    const insert = db.prepare(`INSERT INTO expenses (name, amount, months) VALUES (?, ?, ?) RETURNING ${COLUMNS}`)
    const update = db.prepare(`UPDATE expenses SET name = ?, amount = ?, months = ? WHERE id = ? RETURNING ${COLUMNS}`)
    const remove = db.prepare('DELETE FROM expenses WHERE id = ?')
    return {
        list: () => all.all().map(toExpense),
        // Takes ExpenseFields.
        create: (params) => toExpense(insert.get(...values(parseFields(params)))!),
        // Takes ExpenseFields with the id.
        update(params) {
            const id = parseId((params as { id?: unknown } | null)?.id)
            const row = update.get(...values(parseFields(params)), id)
            if (!row) throw new Error(`There is no expense ${id}`)
            return toExpense(row)
        },
        // Takes the id.
        remove(params) {
            const id = parseId(params)
            if (remove.run(id).changes === 0) throw new Error(`There is no expense ${id}`)
        },
    }
}

export default backend

function parseFields(params: unknown): ExpenseFields {
    if (typeof params !== 'object' || params === null) throw new Error('An expense must be an object')
    const { name, amount, months } = params as Record<string, unknown>
    if (typeof name !== 'string' || name.trim() === '') throw new Error('An expense needs a name')
    if (!isWholeNumber(amount) || amount <= 0 || amount > MAX_AMOUNT) {
        throw new Error(`The amount must be a whole number of cents, above zero and up to ${MAX_AMOUNT}`)
    }
    if (!isWholeNumber(months) || months < 1 || months > MAX_MONTHS) throw new Error(`The period must be a whole number of months, from 1 to ${MAX_MONTHS}`)
    return { name: name.trim(), amount, months }
}

function parseId(id: unknown): number {
    if (!isWholeNumber(id) || id <= 0) throw new Error('An expense id must be a whole number above zero')
    return id
}

// Number.isSafeInteger, which refuses anything that is not a number, with the type guard that
// TypeScript's declaration of it lacks.
function isWholeNumber(value: unknown): value is number {
    return Number.isSafeInteger(value)
}

function values(fields: ExpenseFields): SqlValue[] {
    return [fields.name, fields.amount, fields.months]
}

function toExpense(row: Record<string, SqlValue>): Expense {
    return { id: Number(row['id']), name: String(row['name']), amount: Number(row['amount']), months: Number(row['months']) }
}
