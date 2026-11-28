// Builds a module and installs it into the development profile, where `npm run dev` and
// `npm run preview` find it, the same way the app will install a downloaded module. Usage:
//     node scripts/install-module.mts <module folder>
// The app reads its modules at startup, so restart it afterwards.
import { execFileSync } from 'node:child_process'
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

const [folder] = process.argv.slice(2)
if (!folder) throw new Error('Usage: node scripts/install-module.mts <module folder>')
execFileSync(process.execPath, [join(import.meta.dirname, 'build-module.mts'), folder], { stdio: 'inherit' })

const manifest = parseManifest(JSON.parse(await readFile(join(resolve(folder), 'manifest.json'), 'utf8')))
const built = join(import.meta.dirname, '..', 'out', 'modules', manifest.id)
const installed = join(appDataDir(), DEV_PROFILE_FOLDER, 'modules', manifest.id)
// The whole folder is replaced, as an update will do, so no file of an older build stays behind.
await rm(installed, { recursive: true, force: true })
await cp(built, installed, { recursive: true })
console.log(`Installed ${manifest.id} into ${installed}. Restart the app to load it.`)
