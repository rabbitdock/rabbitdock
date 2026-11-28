// Builds a module and installs it into the development profile, where `npm run dev` and
// `npm run preview` find it, the same way the app will install a downloaded module. Usage:
//     node scripts/install-module.mts [--watch] <module folder>
// `npm run dev` loads it again on its own, while `npm run preview` needs a restart. With --watch it
// builds and installs the module again whenever a file in its folder changes.
import { spawn } from 'node:child_process'
import { watch } from 'node:fs'
import { cp, readFile, rm } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { DEV_PROFILE_FOLDER } from '../src/main/dev-profile.mts'
import { parseManifest } from '../src/main/module-manifest.mts'

// Electron's app.getPath('appData'). On Windows Electron asks the system for the roaming app data
// folder, which APPDATA names too unless someone changed the variable. On Linux both read
// XDG_CONFIG_HOME, with ~/.config when it is unset.
function appDataDir(): string {
    if (process.platform === 'win32') return process.env['APPDATA'] || join(homedir(), 'AppData', 'Roaming')
    return process.env['XDG_CONFIG_HOME'] || join(homedir(), '.config')
}

const args = process.argv.slice(2)
const watching = args.includes('--watch')
const folder = args.find((arg) => arg !== '--watch')
if (!folder) throw new Error('Usage: node scripts/install-module.mts [--watch] <module folder>')
const moduleDir = resolve(folder)

// Resolves with whether the build succeeded, which it reports itself.
function build(): Promise<boolean> {
    return new Promise((done) => {
        spawn(process.execPath, [join(import.meta.dirname, 'build-module.mts'), moduleDir], { stdio: 'inherit' }).on('exit', (code) => done(code === 0))
    })
}

async function install(): Promise<boolean> {
    if (!(await build())) return false
    const manifest = parseManifest(JSON.parse(await readFile(join(moduleDir, 'manifest.json'), 'utf8')))
    const built = join(import.meta.dirname, '..', 'out', 'modules', manifest.id)
    const installed = join(appDataDir(), DEV_PROFILE_FOLDER, 'modules', manifest.id)
    // The whole folder is replaced, as an update will do, so no file of an older build stays behind.
    await rm(installed, { recursive: true, force: true })
    await cp(built, installed, { recursive: true })
    console.log(`Installed ${manifest.id} into ${installed}.`)
    return true
}

if (!watching) {
    if (!(await install())) process.exitCode = 1
} else {
    // A save can write several files, so the install waits for a quiet moment, and changes during
    // an install start another one after it instead of a second one at the same time.
    let installing = false
    let again = false
    let timer: NodeJS.Timeout | undefined
    const run = async () => {
        if (installing) {
            again = true
            return
        }
        installing = true
        await install()
        installing = false
        console.log(`Watching ${moduleDir} for changes.`)
        if (again) {
            again = false
            void run()
        }
    }
    watch(moduleDir, { recursive: true }, () => {
        clearTimeout(timer)
        timer = setTimeout(() => void run(), 200)
    })
    void run()
}
