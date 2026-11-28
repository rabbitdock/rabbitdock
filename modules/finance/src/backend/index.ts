import type { Backend, SqlValue } from '@rabbitdock/contract'
import { isDate, MAX_AMOUNT, type Period, type Subscription, type SubscriptionFields } from '../subscriptions'

// Only ever appended, see BackendContext.database in the module contract. The checks repeat
// parseFields for whatever else may write rows one day, because a charge date that is not a date
// would make nextCharge throw on every render of the page. IS compares with the NULL that date()
// returns for text that is not a date, where = would let it through. AUTOINCREMENT keeps the id of
// a deleted subscription from going to a new one while a page may still hold it.
const MIGRATIONS = [
    `CREATE TABLE subscriptions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL CHECK (trim(name) <> ''),
        amount INTEGER NOT NULL CHECK (amount > 0 AND amount <= ${MAX_AMOUNT}),
        period TEXT NOT NULL CHECK (period IN ('monthly', 'yearly')),
        charge_date TEXT NOT NULL CHECK (charge_date IS date(charge_date)),
        payment_method TEXT NOT NULL,
        canceled_on TEXT CHECK (canceled_on IS NULL OR canceled_on IS date(canceled_on))
    ) STRICT`,
]

const COLUMNS = 'id, name, amount, period, charge_date, payment_method, canceled_on'

// Keeps the subscriptions. Everything the page sends gets checked here, before it reaches the
// database, whose data has to outlive any bug in the page.
const backend: Backend = ({ database }) => {
    const db = database(MIGRATIONS)
    const all = db.prepare(`SELECT ${COLUMNS} FROM subscriptions ORDER BY id`)
    const insert = db.prepare(
        `INSERT INTO subscriptions (name, amount, period, charge_date, payment_method, canceled_on) VALUES (?, ?, ?, ?, ?, ?) RETURNING ${COLUMNS}`,
    )
    const update = db.prepare(
        `UPDATE subscriptions SET name = ?, amount = ?, period = ?, charge_date = ?, payment_method = ?, canceled_on = ? WHERE id = ? RETURNING ${COLUMNS}`,
    )
    const remove = db.prepare('DELETE FROM subscriptions WHERE id = ?')
    return {
        list: () => all.all().map(toSubscription),
        // Takes SubscriptionFields.
        create: (params) => toSubscription(insert.get(...values(parseFields(params)))!),
        // Takes SubscriptionFields with the id.
        update(params) {
            const id = parseId((params as { id?: unknown } | null)?.id)
            const row = update.get(...values(parseFields(params)), id)
            if (!row) throw new Error(`There is no subscription ${id}`)
            return toSubscription(row)
        },
        // Takes the id.
        remove(params) {
            const id = parseId(params)
            if (remove.run(id).changes === 0) throw new Error(`There is no subscription ${id}`)
        },
    }
}

export default backend

function parseFields(params: unknown): SubscriptionFields {
    if (typeof params !== 'object' || params === null) throw new Error('A subscription must be an object')
    const { name, amount, period, chargeDate, paymentMethod, canceledOn } = params as Record<string, unknown>
    if (typeof name !== 'string' || name.trim() === '') throw new Error('A subscription needs a name')
    if (!isWholeNumber(amount) || amount <= 0 || amount > MAX_AMOUNT) {
        throw new Error(`The amount must be a whole number of cents, above zero and up to ${MAX_AMOUNT}`)
    }
    if (period !== 'monthly' && period !== 'yearly') throw new Error('The period must be monthly or yearly')
    if (!isDate(chargeDate)) throw new Error('The charge date must be a date that exists, as YYYY-MM-DD')
    if (typeof paymentMethod !== 'string') throw new Error('The payment method must be text')
    if (canceledOn !== null && !isDate(canceledOn)) throw new Error('The cancellation date must be null or a date, as YYYY-MM-DD')
    return { name: name.trim(), amount, period, chargeDate, paymentMethod: paymentMethod.trim(), canceledOn }
}

function parseId(id: unknown): number {
    if (!isWholeNumber(id) || id <= 0) throw new Error('A subscription id must be a whole number above zero')
    return id
}

// Number.isSafeInteger, which refuses anything that is not a number, with the type guard that
// TypeScript's declaration of it lacks.
function isWholeNumber(value: unknown): value is number {
    return Number.isSafeInteger(value)
}

function values(fields: SubscriptionFields): SqlValue[] {
    return [fields.name, fields.amount, fields.period, fields.chargeDate, fields.paymentMethod, fields.canceledOn]
}

function toSubscription(row: Record<string, SqlValue>): Subscription {
    return {
        id: Number(row['id']),
        name: String(row['name']),
        amount: Number(row['amount']),
        period: row['period'] as Period,
        chargeDate: String(row['charge_date']),
        paymentMethod: String(row['payment_method']),
        canceledOn: row['canceled_on'] === null ? null : String(row['canceled_on']),
    }
}
