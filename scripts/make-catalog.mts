// Builds and packs every module in modules/, and writes the packages and the catalog.json that
// lists them, signed, into out/release, for a release whose files will be at the base URL given.
// The list also keeps the versions of the published list that were written for another contract,
// see carryOver in src/main/catalog.mts, so the releases that hold their packages have to stay.
// The release workflow takes the private key from a secret of the repository, in the variable
// CATALOG_SIGNING_KEY, and a file can give it instead. Usage:
//     node scripts/make-catalog.mts <base URL> [<private key file>]
import { createPrivateKey } from 'node:crypto'
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
    CATALOG_FORMAT,
    CATALOG_KEY,
    CATALOG_URL,
    carryOver,
    catalogEntry,
    catalogKey,
    fetchPublishedCatalog,
    publicKeyOf,
    readCatalog,
    signCatalog,
    type CatalogModule,
} from '../src/main/catalog.mts'
import { parseManifest } from '../src/main/module-manifest.mts'
import { packageFileName, packModule } from '../src/main/module-package.mts'
import { buildModule } from './spawn-build.mts'

const [baseUrl, keyFile] = process.argv.slice(2)
if (!baseUrl) throw new Error('Usage: node scripts/make-catalog.mts <base URL> [<private key file>]')
const pem = keyFile ? await readFile(keyFile, 'utf8') : process.env['CATALOG_SIGNING_KEY']
if (!pem) throw new Error('The private key goes in CATALOG_SIGNING_KEY, or in a file given after the base URL')
const privateKey = createPrivateKey(pem)
// A list signed with another key would reach every app, and every app would refuse it.
if (publicKeyOf(privateKey) !== CATALOG_KEY) throw new Error('This private key does not pair with CATALOG_KEY in src/main/catalog.mts')

const repository = join(import.meta.dirname, '..')
const release = join(repository, 'out', 'release')
await rm(release, { recursive: true, force: true })
await mkdir(release, { recursive: true })
const modules: CatalogModule[] = []
for (const entry of await readdir(join(repository, 'modules'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const moduleDir = join(repository, 'modules', entry.name)
    const { id } = parseManifest(JSON.parse(await readFile(join(moduleDir, 'manifest.json'), 'utf8')))
    if (!(await buildModule(moduleDir))) process.exit(1)
    const { manifest, content } = await packModule(join(repository, 'out', 'modules', id))
    const file = packageFileName(manifest)
    await writeFile(join(release, file), content)
    modules.push(catalogEntry(manifest, content, new URL(file, baseUrl).href))
}
const published = await fetchPublishedCatalog(fetch, CATALOG_URL, catalogKey(CATALOG_KEY))
const listed = carryOver(published, modules)
const catalog = signCatalog({ format: CATALOG_FORMAT, modules: listed }, privateKey)
// The app reads the list the same way, so a list it would refuse, like one with an icon too large,
// stops here instead of in every app.
readCatalog(catalog, catalogKey(CATALOG_KEY))
await writeFile(join(release, 'catalog.json'), catalog)
const kept = listed.slice(modules.length).map((module) => `${module.id} ${module.version} for contract ${module.contract}`)
console.log(`Wrote ${modules.map((module) => `${module.id} ${module.version}`).join(', ')} and their list into ${release}${kept.length > 0 ? `, which keeps ${kept.join(', ')}` : ''}`)