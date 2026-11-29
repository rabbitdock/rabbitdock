// This file is .mts so that the scripts and the end-to-end tests can import it with Node, like
// module-manifest.mts.
import { createHash, createPublicKey, sign, verify, type KeyObject } from 'node:crypto'
import { isNewerVersion, MODULE_CONTRACT, parseModuleFields, type ModuleManifest } from './module-manifest.mts'
import { unpackModule, type UnpackedModule } from './module-package.mts'

// The list of the modules the app can install, which each release publishes as catalog.json beside
// the packages of the modules, see module-package.mts. The project's Ed25519 key signs it. The app
// reads only a list that this key signed, and installs only a package whose SHA-256 is the one the
// list gives, so a package changed anywhere between the release and the app never installs.
export const CATALOG_FORMAT = 1

// The list in the latest published release, and the public key that must have signed it, as the x
// of its JWK. scripts/make-catalog-key.mts makes a pair, and scripts/make-catalog.mts refuses to
// sign with a private key that is not this one's.
export const CATALOG_URL = 'https://github.com/rabbitdock/rabbitdock/releases/latest/download/catalog.json'
export const CATALOG_KEY = 'RIE_frjnhTlKQDPDDklin7CMQXaWpFKUt_tO5SLV9dc'

// Far more than the list and a package need, against a server that sends without end.
const MAX_CATALOG_SIZE = 2 ** 20
export const MAX_PACKAGE_SIZE = 2 ** 26
// A module's icon is a small drawing, and the list holds one for each module.
export const MAX_ICON_LENGTH = 2 ** 14
const CATALOG_TIMEOUT_MS = 30_000
const PACKAGE_TIMEOUT_MS = 300_000

export interface CatalogModule extends Pick<ModuleManifest, 'id' | 'name' | 'description' | 'version' | 'contract'> {
    // The package's URL, whole or relative to the list's own.
    file: string
    size: number
    sha256: string
    // The text of the icon.svg in the package, when it has one, so that the app shows the icon
    // before it downloads the package. A list from before icons has none, and the app shows a
    // generic one.
    icon?: string
}

export interface Catalog {
    format: number
    // A module can be there in several versions, each for the contract it was written for, so that
    // an app that is not up to date still finds the newest version it can run.
    modules: CatalogModule[]
}

// Node's fetch, or Electron's net.fetch, which follows the system's proxy settings.
export type Fetch = (url: string, init: RequestInit) => Promise<Response>

// The status says why a download failed when the server answered, like 404.
export class CatalogError extends Error {
    status: number | undefined

    constructor(message: string, status?: number) {
        super(message)
        this.status = status
    }
}

const NOT_SIGNED = 'The list of modules is not signed by RabbitDock'
const SHA256_PATTERN = /^[0-9a-f]{64}$/

// The published file holds the list as text, beside the signature of its UTF-8 bytes, so that the
// app checks the very bytes that were signed, and not JSON that could be written in more than one
// way.
export function signCatalog(catalog: Catalog, privateKey: KeyObject | string): string {
    const text = JSON.stringify(catalog)
    return `${JSON.stringify({ catalog: text, signature: sign(null, Buffer.from(text), privateKey).toString('base64') }, null, 4)}\n`
}

// A public key from the x of its JWK, its 32 bytes in base64url, which is how the app keeps it.
export function catalogKey(x: string): KeyObject {
    return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' })
}

// The x of the public key that pairs with a private one.
export function publicKeyOf(privateKey: KeyObject): string {
    return createPublicKey(privateKey).export({ format: 'jwk' }).x!
}

// What the list says of a package, which will be at the address in file, with the package's own
// icon.
export function catalogEntry({ id, name, description, version, contract }: ModuleManifest, content: Uint8Array, file: string): CatalogModule {
    const icon = unpackModule(content).files.get('icon.svg')
    return {
        id,
        name,
        description,
        version,
        contract,
        file,
        size: content.length,
        sha256: createHash('sha256').update(content).digest('hex'),
        ...(icon !== undefined && { icon: new TextDecoder().decode(icon) }),
    }
}

// Checks the signature of the published file, then the list in it, and throws a CatalogError with
// the reason when either fails.
export function readCatalog(text: string, key: KeyObject): Catalog {
    let envelope: unknown
    try {
        envelope = JSON.parse(text)
    } catch {
        // Text that is not JSON leaves no envelope, so no signature either.
    }
    const { catalog, signature } = (envelope ?? {}) as Record<string, unknown>
    if (typeof catalog !== 'string' || typeof signature !== 'string' || !verify(null, Buffer.from(catalog), key, Buffer.from(signature, 'base64'))) {
        throw new CatalogError(NOT_SIGNED)
    }
    // Only the project's release could have written what follows, so a problem in it is a mistake
    // of the release, which the reason helps to find.
    try {
        return parseCatalog(JSON.parse(catalog))
    } catch (error) {
        if (error instanceof CatalogError) throw error
        throw new CatalogError(`The list of modules is damaged: ${(error as Error).message}`)
    }
}

function parseCatalog(value: unknown): Catalog {
    if (typeof value !== 'object' || value === null) throw new Error('it is not an object')
    const { format, modules } = value as Record<string, unknown>
    if (!isWholeFrom(format, 1)) throw new Error('the format must be a whole number from 1')
    if (format > CATALOG_FORMAT) throw new CatalogError('The list of modules needs a newer version of RabbitDock')
    if (!Array.isArray(modules)) throw new Error('the modules must be a list')
    return { format, modules: modules.map(parseEntry) }
}

function parseEntry(value: unknown, index: number): CatalogModule {
    try {
        if (typeof value !== 'object' || value === null) throw new Error('it is not an object')
        const fields = parseModuleFields(value as Record<string, unknown>)
        const { contract, file, size, sha256, icon } = value as Record<string, unknown>
        if (!isWholeFrom(contract, 1)) throw new Error('the contract must be a whole number from 1')
        if (typeof file !== 'string' || file === '') throw new Error('the file must be a non-empty string')
        if (!isWholeFrom(size, 1) || size > MAX_PACKAGE_SIZE) {
            throw new Error(`the size must be a whole number of bytes from 1 to ${MAX_PACKAGE_SIZE}`)
        }
        if (typeof sha256 !== 'string' || !SHA256_PATTERN.test(sha256)) throw new Error('the sha256 must be 64 lowercase hexadecimal digits')
        if (icon !== undefined && !(typeof icon === 'string' && icon.length <= MAX_ICON_LENGTH)) {
            throw new Error(`the icon must be the text of an SVG of up to ${MAX_ICON_LENGTH} characters`)
        }
        return { ...fields, contract, file, size, sha256, ...(typeof icon === 'string' && { icon }) }
    } catch (error) {
        throw new Error(`in module ${index + 1}, ${(error as Error).message}`)
    }
}

// Number.isInteger is false for anything that is not a number.
function isWholeFrom(value: unknown, least: number): value is number {
    return Number.isInteger(value) && (value as number) >= least
}

// The newest version of each module in the list that an app on this contract can run, by name.
export function modulesFor(catalog: Catalog, contract = MODULE_CONTRACT): CatalogModule[] {
    const newest = new Map<string, CatalogModule>()
    for (const module of catalog.modules) {
        if (module.contract !== contract) continue
        const known = newest.get(module.id)
        if (!known || isNewerVersion(module.version, known.version)) newest.set(module.id, module)
    }
    return [...newest.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export async function fetchCatalog(fetch: Fetch, url: string, key: KeyObject): Promise<Catalog> {
    return readCatalog(new TextDecoder().decode(await download(fetch, url, MAX_CATALOG_SIZE, CATALOG_TIMEOUT_MS)), key)
}

// The list that the latest release published, for the next one to build on, or undefined before
// the first release, when there is none. Any other failure throws, so that a release never drops
// the versions an older list kept by mistake.
export async function fetchPublishedCatalog(fetch: Fetch, url: string, key: KeyObject): Promise<Catalog | undefined> {
    try {
        return await fetchCatalog(fetch, url, key)
    } catch (error) {
        if (error instanceof CatalogError && error.status === 404) return undefined
        throw error
    }
}

// The modules of a new list, which the packages of this release give for the app's contract, and
// the versions of the published list for other contracts. An app keeps reading the latest list
// after a newer app moves to another contract, and finds the newest versions it can run in it.
// Their packages stay in the releases that published them, so their addresses have to be whole.
export function carryOver(published: Catalog | undefined, current: CatalogModule[], contract = MODULE_CONTRACT): CatalogModule[] {
    const kept = (published?.modules ?? []).filter((module) => module.contract !== contract)
    const relative = kept.find((module) => !URL.canParse(module.file))
    if (relative) throw new CatalogError(`${relative.name} ${relative.version} in the published list is at ${relative.file}, which is not a whole address`)
    return [...current, ...kept]
}

// Downloads the package of a module in the list that came from catalogUrl, and checks it against
// the list, which only the project could have signed. A package that matches yet fails to open or
// holds another module is a mistake of the release.
export async function fetchPackage(fetch: Fetch, module: CatalogModule, catalogUrl: string): Promise<UnpackedModule> {
    const url = new URL(module.file, catalogUrl)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new CatalogError(`The package of ${module.name} is at ${url.href}, which is not a web address`)
    const content = await download(fetch, url.href, module.size, PACKAGE_TIMEOUT_MS)
    if (createHash('sha256').update(content).digest('hex') !== module.sha256) {
        throw new CatalogError(`The package of ${module.name} is not the one the list of modules gives`)
    }
    let unpacked
    try {
        unpacked = unpackModule(content)
    } catch (error) {
        throw new CatalogError(`The package of ${module.name} is damaged: ${(error as Error).message}`)
    }
    const { id, version } = unpacked.manifest
    if (id !== module.id || version !== module.version) throw new CatalogError(`The package of ${module.name} ${module.version} holds ${id} ${version} instead`)
    return unpacked
}

// Downloads url without the browser's cache, refusing an answer that is not a success or that is
// larger than maxSize, and gives up after timeoutMs.
async function download(fetch: Fetch, url: string, maxSize: number, timeoutMs: number): Promise<Buffer> {
    const response = await fetch(url, { cache: 'no-store', signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) {
        await response.body?.cancel()
        throw new CatalogError(`${url} answered ${response.status}`, response.status)
    }
    const tooLarge = new CatalogError(`${url} is larger than the ${maxSize} bytes expected`)
    if (Number(response.headers.get('content-length')) > maxSize) {
        await response.body?.cancel()
        throw tooLarge
    }
    const chunks: Uint8Array[] = []
    let size = 0
    // Leaving the loop early cancels the rest of the download.
    for await (const chunk of response.body ?? []) {
        size += chunk.length
        if (size > maxSize) throw tooLarge
        chunks.push(chunk)
    }
    return Buffer.concat(chunks)
}
