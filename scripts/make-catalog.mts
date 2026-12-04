// Builds and packs every module in modules/, and writes the packages into out/release/packages and
// the list of them into out/release/catalog.unsigned.json, for a release whose files will be at the
// base URL given. scripts/sign-catalog.mts signs the list afterwards, apart from this build, which
// runs the code of many packages, see release.yml. The list also keeps the versions of the
// published list for each module and contract that this release gives no version for, see carryOver
// in src/main/catalog.mts, so the releases that hold their packages have to stay. Usage:
//     node scripts/make-catalog.mts <base URL>
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CATALOG_FORMAT, CATALOG_KEY, CATALOG_URL, carryOver, catalogEntry, catalogKey, checkCatalogText, fetchPublishedCatalog, type CatalogModule } from '../src/main/catalog.mts'
import { parseManifest } from '../src/main/module-manifest.mts'
import { packageFileName, packModule } from '../src/main/module-package.mts'
import { buildModule } from './spawn-build.mts'

const [baseUrl] = process.argv.slice(2)
if (!baseUrl) throw new Error('Usage: node scripts/make-catalog.mts <base URL>')

const repository = join(import.meta.dirname, '..')
const release = join(repository, 'out', 'release')
const packages = join(release, 'packages')
await rm(release, { recursive: true, force: true })
await mkdir(packages, { recursive: true })
const modules: CatalogModule[] = []
for (const entry of await readdir(join(repository, 'modules'), { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const moduleDir = join(repository, 'modules', entry.name)
    const { id } = parseManifest(JSON.parse(await readFile(join(moduleDir, 'manifest.json'), 'utf8')))
    if (!(await buildModule(moduleDir))) process.exit(1)
    const { manifest, content } = await packModule(join(repository, 'out', 'modules', id))
    const file = packageFileName(manifest)
    await writeFile(join(packages, file), content)
    modules.push(catalogEntry(manifest, content, new URL(file, baseUrl).href))
}
const published = await fetchPublishedCatalog(fetch, CATALOG_URL, catalogKey(CATALOG_KEY))
const listed = carryOver(published, modules)
const text = JSON.stringify({ format: CATALOG_FORMAT, modules: listed })
// The app reads the list the same way, so a list it would refuse, like one with an icon too large,
// stops here instead of in every app.
checkCatalogText(text)
await writeFile(join(release, 'catalog.unsigned.json'), text)
const kept = listed.slice(modules.length).map((module) => `${module.id} ${module.version} for contract ${module.contract}`)
console.log(`Wrote ${modules.map((module) => `${module.id} ${module.version}`).join(', ')} and their list into ${release}${kept.length > 0 ? `, which keeps ${kept.join(', ')}` : ''}`)