import { existsSync } from 'node:fs'
import type { Backend } from '@rabbitdock/contract'

// Answers the example page from a process of the module's own. crash() ends that process, so the
// smoke test can check that the app survives it and starts the backend again.
const backend: Backend = ({ dataDir, emit }) => ({
    greet(name) {
        emit('greeted', name)
        return { message: `Hello, ${String(name)}`, pid: process.pid, dataDirExists: existsSync(dataDir) }
    },
    crash() {
        process.exit(1)
    },
})

export default backend
