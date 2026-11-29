import { spawn } from 'node:child_process'
import { join } from 'node:path'

// Builds the module in moduleDir with build-module.mts, in a process of its own as
// `npm run build:module` does, and resolves with whether the build succeeded, which it reports
// itself.
export function buildModule(moduleDir: string): Promise<boolean> {
    return new Promise((done) => {
        spawn(process.execPath, [join(import.meta.dirname, 'build-module.mts'), moduleDir], { stdio: 'inherit' }).on('exit', (code) => done(code === 0))
    })
}