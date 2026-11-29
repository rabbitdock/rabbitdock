// Builds a module and packs it into out/packages/<id>-<version>.rabbitdock-module, the file the app
// installs, and prints its size and SHA-256, which the list of modules to install gives. Usage:
//     node scripts/pack-module.mts <module folder>
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { parseManifest } from '../src/main/module-manifest.mts'
import { packageFileName, packModule } from '../src/main/module-package.mts'

const [folder] = process.argv.slice(2)
if (!folder) throw new Error('Usage: node scripts/pack-module.mts <module folder>')
const moduleDir = resolve(folder)
const { id } = parseManifest(JSON.parse(await readFile(join(moduleDir, 'manifest.json'), 'utf8')))

const built = await new Promise<boolean>((done) => {
    spawn(process.execPath, [join(import.meta.dirname, 'build-module.mts'), moduleDir], { stdio: 'inherit' }).on('exit', (code) => done(code === 0))
})
if (!built) process.exit(1)

const { manifest, content } = await packModule(join(import.meta.dirname, '..', 'out', 'modules', id))
const packages = join(import.meta.dirname, '..', 'out', 'packages')
await mkdir(packages, { recursive: true })
const path = join(packages, packageFileName(manifest))
await writeFile(path, content)
console.log(`Packed ${manifest.id} ${manifest.version} into ${path}, ${content.length} bytes, SHA-256 ${createHash('sha256').update(content).digest('hex')}`)
