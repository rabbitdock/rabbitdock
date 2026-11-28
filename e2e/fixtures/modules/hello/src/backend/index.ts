import type { Backend } from '@rabbitdock/contract'

// Answers the example page from a process of the module's own and counts the greetings in the
// module's database. crash() ends that process, so the smoke test can check that the app survives
// it, starts the backend again and still has the count.
const backend: Backend = ({ emit, database }) => {
    const db = database(['CREATE TABLE greetings (id INTEGER PRIMARY KEY, name TEXT NOT NULL)'])
    const insert = db.prepare('INSERT INTO greetings (name) VALUES (?)')
    const count = db.prepare('SELECT count(*) AS total FROM greetings')
    return {
        greet(name) {
            insert.run(String(name))
            emit('greeted', name)
            return { message: `Hello, ${String(name)}`, pid: process.pid, greetings: Number(count.get()?.['total']) }
        },
        crash() {
            process.exit(1)
        },
    }
}

export default backend
