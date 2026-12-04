import { createHash, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { strToU8, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
    CATALOG_KEY,
    CATALOG_URL,
    catalogEntry,
    CatalogError,
    catalogKey,
    carryOver,
    checkCatalogText,
    fetchCatalog,
    fetchPackage,
    fetchPublishedCatalog,
    MAX_ICON_LENGTH,
    MAX_PACKAGE_SIZE,
    modulesFor,
    publicKeyOf,
    readCatalog,
    signCatalog,
    type Catalog,
    type CatalogModule,
    type Fetch,
} from './catalog.mts'

afterEach(() => {
    vi.restoreAllMocks()
})

const { privateKey, publicKey } = generateKeyPairSync('ed25519')
// The app keeps the public key as the x of its JWK, so the tests do too.
const key = catalogKey(publicKey.export({ format: 'jwk' }).x!)
const other = generateKeyPairSync('ed25519')

const sha256 = (content: Uint8Array) => createHash('sha256').update(content).digest('hex')

// The files carry a date of their own, so that the package, and the hash in the names of the tests
// below, are the same in every run, which Stryker needs to find each test again.
function packageOf(manifest: Record<string, unknown> = {}, extra: Record<string, string> = {}): Uint8Array {
    const fields = { id: 'finance', name: 'Finance', description: 'Money.', version: '0.2.0', contract: 1, cssPrefix: 'fin', ...manifest }
    const files = { 'manifest.json': JSON.stringify(fields), 'index.js': 'code', 'index.css': 'style', ...extra }
    return zipSync(Object.fromEntries(Object.entries(files).map(([name, text]) => [name, strToU8(text)])), { mtime: new Date(2026, 0, 1) })
}

function entry(extra: Partial<CatalogModule> = {}, content = packageOf()): CatalogModule {
    return { id: 'finance', name: 'Finance', description: 'Money.', version: '0.2.0', contract: 1, file: 'finance-0.2.0.rabbitdock-module', size: content.length, sha256: sha256(content), ...extra }
}

const catalog: Catalog = { format: 1, modules: [entry()] }

// A published file around any text, which signCatalog only writes around valid JSON.
function signed(text: string, signer: KeyObject = privateKey): string {
    return JSON.stringify({ catalog: text, signature: sign(null, Buffer.from(text), signer).toString('base64') })
}

describe('signCatalog and readCatalog', () => {
    it('reads the list that the key signed', () => {
        const text = signCatalog(catalog, privateKey)
        expect(text).toMatch(/^\{\n {4}"catalog": "\{\\"format\\":1,/)
        expect(text.endsWith('}\n')).toBe(true)
        expect(readCatalog(text, key)).toEqual(catalog)
        expect(readCatalog(signCatalog(catalog, privateKey.export({ format: 'pem', type: 'pkcs8' }) as string), key)).toEqual(catalog)
    })

    it('refuses a file that is not a list the key signed', () => {
        const text = signCatalog(catalog, privateKey)
        const { catalog: list, signature } = JSON.parse(text) as { catalog: string; signature: string }
        const refused = [
            'not JSON',
            'null',
            '5',
            '{}',
            JSON.stringify({ catalog: list }),
            JSON.stringify({ catalog: list, signature: 5 }),
            JSON.stringify({ catalog: JSON.parse(list), signature }),
            JSON.stringify({ catalog: list.replace('Money.', 'Money!'), signature }),
            JSON.stringify({ catalog: list, signature: signature.slice(0, 40) }),
            signCatalog(catalog, other.privateKey),
        ]
        for (const file of refused) {
            expect(() => readCatalog(file, key), file).toThrow(new CatalogError('The list of modules is not signed by RabbitDock'))
        }
    })

    it('says that a list in a newer format needs a newer app', () => {
        expect(() => readCatalog(signed(JSON.stringify({ format: 2, modules: [] })), key)).toThrow(new CatalogError('The list of modules needs a newer version of RabbitDock'))
    })

    it.each([
        ['not JSON', /^The list of modules is damaged: Unexpected token/],
        ['null', 'it is not an object'],
        ['5', 'it is not an object'],
        ['[]', 'the format must be a whole number from 1'],
        [{ modules: [] }, 'the format must be a whole number from 1'],
        [{ format: 0, modules: [] }, 'the format must be a whole number from 1'],
        [{ format: 1.5, modules: [] }, 'the format must be a whole number from 1'],
        [{ format: '1', modules: [] }, 'the format must be a whole number from 1'],
        [{ format: 1 }, 'the modules must be a list'],
        [{ format: 1, modules: {} }, 'the modules must be a list'],
        [{ format: 1, modules: [entry(), null] }, 'in module 2, it is not an object'],
        [{ format: 1, modules: ['finance'] }, 'in module 1, it is not an object'],
        [{ format: 1, modules: [entry({ id: 'Finance' })] }, 'in module 1, the id must be lowercase letters'],
        [{ format: 1, modules: [entry({ contract: 0 })] }, 'in module 1, the contract must be a whole number from 1'],
        [{ format: 1, modules: [entry({ contract: 1.5 })] }, 'the contract must be a whole number from 1'],
        [{ format: 1, modules: [entry({ contract: '1' as never })] }, 'the contract must be a whole number from 1'],
        [{ format: 1, modules: [entry({ file: '' })] }, 'the file must be a non-empty string'],
        [{ format: 1, modules: [entry({ file: 5 as never })] }, 'the file must be a non-empty string'],
        [{ format: 1, modules: [entry({ size: 0 })] }, `the size must be a whole number of bytes from 1 to ${MAX_PACKAGE_SIZE}`],
        [{ format: 1, modules: [entry({ size: 1.5 })] }, 'the size must be a whole number of bytes'],
        [{ format: 1, modules: [entry({ size: MAX_PACKAGE_SIZE + 1 })] }, 'the size must be a whole number of bytes'],
        [{ format: 1, modules: [entry({ size: '5' as never })] }, 'the size must be a whole number of bytes'],
        [{ format: 1, modules: [entry({ sha256: 'A'.repeat(64) })] }, 'the sha256 must be 64 lowercase hexadecimal digits'],
        [{ format: 1, modules: [entry({ sha256: 'a'.repeat(63) })] }, 'the sha256 must be 64 lowercase hexadecimal digits'],
        [{ format: 1, modules: [entry({ sha256: 5 as never })] }, 'the sha256 must be 64 lowercase hexadecimal digits'],
        [{ format: 1, modules: [entry({ icon: 5 as never })] }, `the icon must be the text of an SVG of up to ${MAX_ICON_LENGTH} characters`],
        [{ format: 1, modules: [entry({ icon: 'a'.repeat(MAX_ICON_LENGTH + 1) })] }, 'the icon must be the text of an SVG'],
        [{ format: 1, modules: [entry({ icon: ['<svg/>'] as never })] }, 'the icon must be the text of an SVG'],
        [{ format: 1, modules: [entry({ sha256: ['a'.repeat(64)] as never })] }, 'the sha256 must be 64 lowercase hexadecimal digits'],
        [{ format: 1, modules: [entry({ sha256: `x${'a'.repeat(64)}` })] }, 'the sha256 must be 64 lowercase hexadecimal digits'],
        [{ format: 1, modules: [entry({ sha256: `${'a'.repeat(64)}x` })] }, 'the sha256 must be 64 lowercase hexadecimal digits'],
    ])('says what is wrong in the signed list %j', (list, reason) => {
        const read = () => readCatalog(signed(typeof list === 'string' ? list : JSON.stringify(list)), key)
        expect(read).toThrow(CatalogError)
        expect(read).toThrow(/^The list of modules is damaged: /)
        expect(read).toThrow(reason)
    })

    it('takes the widest size and the smallest contract', () => {
        const list = { format: 1, modules: [entry({ size: MAX_PACKAGE_SIZE, contract: 1 }), entry({ size: 1 })] }
        expect(readCatalog(signed(JSON.stringify(list)), key).modules.map((module) => module.size)).toEqual([MAX_PACKAGE_SIZE, 1])
    })

    it('keeps the icon of a module that has one, up to the longest', () => {
        const icon = 'a'.repeat(MAX_ICON_LENGTH)
        const [withIcon, withoutIcon] = readCatalog(signed(JSON.stringify({ format: 1, modules: [entry({ icon }), entry()] })), key).modules
        expect(withIcon!.icon).toBe(icon)
        expect(withoutIcon).toStrictEqual(entry())
    })
})

describe('checkCatalogText', () => {
    it('checks a list before it is signed, the way the app reads it', () => {
        expect(checkCatalogText(JSON.stringify(catalog))).toEqual(catalog)
        expect(() => checkCatalogText(JSON.stringify({ format: 1, modules: [entry({ size: 0 })] }))).toThrow(new CatalogError(`The list of modules is damaged: in module 1, the size must be a whole number of bytes from 1 to ${MAX_PACKAGE_SIZE}`))
        expect(() => checkCatalogText('{')).toThrow(CatalogError)
    })

    it('signs with code that imports nothing but Node, so the job that signs installs no package', () => {
        // Stryker's copy of the code writes the imports with double quotes and a semicolon.
        const imports = (file: string) => [...readFileSync(join(import.meta.dirname, '..', '..', file), 'utf8').matchAll(/^import .* from ['"]([^'"]+)['"];?$/gm)].map(([, source]) => source)
        expect(imports('src/main/catalog-signature.mts')).toEqual(['node:crypto'])
        expect(imports('scripts/sign-catalog.mts')).toEqual(['node:crypto', 'node:fs', '../src/main/catalog-signature.mts'])
    })
})

describe('keys and entries', () => {
    it('reads the list from the latest published release, where the release workflow puts catalog.json', () => {
        expect(CATALOG_URL).toBe('https://github.com/rabbitdock/rabbitdock/releases/latest/download/catalog.json')
    })

    it("finds the public key of a private one, and takes the app's own", () => {
        expect(publicKeyOf(privateKey)).toBe(publicKey.export({ format: 'jwk' }).x)
        expect(catalogKey(CATALOG_KEY).asymmetricKeyType).toBe('ed25519')
    })

    it('describes a package as the list holds it, with its icon when it has one', () => {
        const manifest = { id: 'finance', name: 'Finance', description: 'Money.', version: '0.2.0', contract: 1, cssPrefix: 'fin' }
        const file = 'https://example.test/v0.2.0/finance-0.2.0.rabbitdock-module'
        const content = packageOf()
        expect(catalogEntry(manifest, content, file)).toStrictEqual(entry({ file }, content))
        const withIcon = packageOf({}, { 'icon.svg': '<svg>wallet</svg>' })
        expect(catalogEntry(manifest, withIcon, file)).toStrictEqual(entry({ file, icon: '<svg>wallet</svg>' }, withIcon))
    })
})

describe('modulesFor', () => {
    it('keeps the newest version of each module for the contracts that the app supports, by name', () => {
        const list: Catalog = {
            format: 1,
            modules: [
                entry({ id: 'notes', name: 'Notes', version: '1.0.0' }),
                entry({ version: '0.3.0', contract: 2 }),
                entry({ version: '0.1.0' }),
                entry({ version: '0.2.0', file: 'first' }),
                entry({ version: '0.2.0', file: 'second' }),
                entry({ id: 'notes', name: 'Notes', version: '0.9.0' }),
                entry({ id: 'agenda', name: 'Agenda', version: '0.1.0', contract: 2 }),
            ],
        }
        // This app supports both contracts, so it takes the newest version of each module in either.
        expect(modulesFor(list).map(({ id, version }) => `${id} ${version}`)).toEqual(['agenda 0.1.0', 'finance 0.3.0', 'notes 1.0.0'])
        // An app that only knows the first contract never sees a module written for the second.
        expect(modulesFor(list, [1]).map(({ id, version, file }) => `${id} ${version} ${file}`)).toEqual(['finance 0.2.0 first', 'notes 1.0.0 finance-0.2.0.rabbitdock-module'])
        expect(modulesFor(list, [2]).map(({ id, version }) => `${id} ${version}`)).toEqual(['agenda 0.1.0', 'finance 0.3.0'])
    })
})

// A fetch that answers every URL with what answer gives for it, and remembers what it was asked.
function fetching(answer: (url: string) => Response) {
    return vi.fn<Fetch>(async (url) => answer(url))
}

// A body that sends chunks of size bytes until it is canceled, which cancel then hears.
function endlessBody(size: number) {
    const cancel = vi.fn()
    return { cancel, body: new ReadableStream<Uint8Array>({ pull: (controller) => controller.enqueue(new Uint8Array(size)), cancel }) }
}

describe('fetchCatalog', () => {
    const url = 'https://example.test/latest/catalog.json'

    it('downloads the list without the cache, for at most 30 seconds', async () => {
        const timeout = vi.spyOn(AbortSignal, 'timeout')
        const fetch = fetching(() => new Response(signCatalog(catalog, privateKey)))
        expect(await fetchCatalog(fetch, url, key)).toEqual(catalog)
        expect(fetch).toHaveBeenCalledExactlyOnceWith(url, { cache: 'no-store', signal: expect.any(AbortSignal) })
        expect(timeout).toHaveBeenCalledExactlyOnceWith(30_000)
    })

    it('refuses an answer that is not a success, and stops its download', async () => {
        const { cancel, body } = endlessBody(10)
        await expect(fetchCatalog(fetching(() => new Response(body, { status: 404 })), url, key)).rejects.toThrow(new CatalogError(`${url} answered 404`, 404))
        expect(cancel).toHaveBeenCalled()
        await expect(fetchCatalog(fetching(() => new Response(null, { status: 503 })), url, key)).rejects.toThrow(new CatalogError(`${url} answered 503`, 503))
    })

    it('refuses a list larger than a mebibyte, by its declared size or by what comes', async () => {
        const declared = endlessBody(10)
        const tooLarge = new CatalogError(`${url} is larger than the 1048576 bytes expected`)
        await expect(fetchCatalog(fetching(() => new Response(declared.body, { headers: { 'content-length': String(2 ** 20 + 1) } })), url, key)).rejects.toThrow(tooLarge)
        expect(declared.cancel).toHaveBeenCalled()
        // The declared size alone refuses it, before anything comes.
        await expect(fetchCatalog(fetching(() => new Response('{}', { headers: { 'content-length': String(2 ** 20 + 1) } })), url, key)).rejects.toThrow(tooLarge)
        await expect(fetchCatalog(fetching(() => new Response(null, { headers: { 'content-length': String(2 ** 20 + 1) } })), url, key)).rejects.toThrow(tooLarge)
        const endless = endlessBody(2 ** 16)
        await expect(fetchCatalog(fetching(() => new Response(endless.body)), url, key)).rejects.toThrow(tooLarge)
        expect(endless.cancel).toHaveBeenCalled()
        // A list of exactly the largest size gets as far as its signature.
        const padded = signCatalog(catalog, privateKey).padEnd(2 ** 20, ' ')
        await expect(fetchCatalog(fetching(() => new Response(padded, { headers: { 'content-length': String(2 ** 20) } })), url, key)).resolves.toEqual(catalog)
    })

    it('takes an empty answer for a list that is not signed', async () => {
        await expect(fetchCatalog(fetching(() => new Response(null, { status: 204 })), url, key)).rejects.toThrow('The list of modules is not signed by RabbitDock')
        await expect(fetchCatalog(fetching(() => new Response('')), url, key)).rejects.toThrow('The list of modules is not signed by RabbitDock')
    })
})

describe('fetchPublishedCatalog and carryOver', () => {
    const url = 'https://example.test/latest/catalog.json'

    it('reads the published list, or nothing before the first release', async () => {
        expect(await fetchPublishedCatalog(fetching(() => new Response(signCatalog(catalog, privateKey))), url, key)).toEqual(catalog)
        expect(await fetchPublishedCatalog(fetching(() => new Response('Not Found', { status: 404 })), url, key)).toBeUndefined()
    })

    it('fails on anything else, so that no release drops the older versions by mistake', async () => {
        const failure = await fetchPublishedCatalog(fetching(() => new Response('', { status: 500 })), url, key).catch((error: unknown) => error)
        expect(failure).toEqual(new CatalogError(`${url} answered 500`, 500))
        expect((failure as CatalogError).status).toBe(500)
        await expect(fetchPublishedCatalog(fetching(() => new Response(signCatalog(catalog, other.privateKey))), url, key)).rejects.toThrow('The list of modules is not signed by RabbitDock')
        const offline = new TypeError('fetch failed')
        await expect(fetchPublishedCatalog(vi.fn<Fetch>(async () => Promise.reject(offline)), url, key)).rejects.toBe(offline)
    })

    it('keeps the versions of the published list for the contracts this release gives nothing for in a module, after those of this release', () => {
        const whole = (version: string, contract: number, id = 'finance') => entry({ id, version, contract, file: `https://example.test/v${version}/${id}-${version}.rabbitdock-module` })
        const published: Catalog = { format: 1, modules: [whole('0.3.0', 2), whole('0.2.0', 1), whole('0.1.0', 1)] }
        const current = [whole('0.4.0', 2), entry({ id: 'notes', name: 'Notes', contract: 2 })]
        expect(carryOver(published, current)).toEqual([...current, whole('0.2.0', 1), whole('0.1.0', 1)])
        expect(carryOver(undefined, current)).toEqual(current)
        expect(carryOver({ format: 1, modules: [whole('0.1.0', 1)] }, [whole('0.2.0', 1)])).toEqual([whole('0.2.0', 1)])
        // A release with modules for both contracts, like Finance for the first and Media for the
        // second, replaces only what it gives for each.
        const media = whole('0.2.0', 2, 'media')
        expect(carryOver({ format: 1, modules: [whole('0.1.0', 2, 'media'), whole('0.2.0', 1)] }, [whole('0.3.0', 1), media])).toEqual([whole('0.3.0', 1), media])
        expect(carryOver({ format: 1, modules: [whole('0.1.0', 2, 'media'), whole('0.2.0', 1)] }, [media])).toEqual([media, whole('0.2.0', 1)])
        // Another module for the same contract replaces nothing.
        expect(carryOver({ format: 1, modules: [whole('0.2.0', 1)] }, [whole('0.1.0', 1, 'notes')])).toEqual([whole('0.1.0', 1, 'notes'), whole('0.2.0', 1)])
    })

    it('refuses to keep a version whose package is at an address relative to the old list', () => {
        const published: Catalog = { format: 1, modules: [entry({ version: '0.1.0', contract: 1, file: 'finance-0.1.0.rabbitdock-module' })] }
        expect(() => carryOver(published, [])).toThrow(new CatalogError('Finance 0.1.0 in the published list is at finance-0.1.0.rabbitdock-module, which is not a whole address'))
        expect(carryOver(published, [entry({ version: '0.2.0', contract: 1 })])).toEqual([entry({ version: '0.2.0', contract: 1 })])
    })
})

describe('fetchPackage', () => {
    const catalogUrl = 'https://example.test/releases/catalog.json'

    it("downloads the package beside the list, or at its own address, for at most 5 minutes", async () => {
        const timeout = vi.spyOn(AbortSignal, 'timeout')
        const content = packageOf()
        const fetch = fetching(() => new Response(content))
        const { manifest, files } = await fetchPackage(fetch, entry(), catalogUrl)
        expect(manifest.id).toBe('finance')
        expect([...files.keys()].toSorted()).toEqual(['index.css', 'index.js', 'manifest.json'])
        expect(fetch).toHaveBeenCalledExactlyOnceWith('https://example.test/releases/finance-0.2.0.rabbitdock-module', { cache: 'no-store', signal: expect.any(AbortSignal) })
        expect(timeout).toHaveBeenCalledExactlyOnceWith(300_000)
        await fetchPackage(fetch, entry({ file: 'http://mirror.test/finance.zip' }), catalogUrl)
        expect(fetch).toHaveBeenLastCalledWith('http://mirror.test/finance.zip', expect.anything())
    })

    it('refuses a package that is not on the web', async () => {
        const fetch = fetching(() => new Response(packageOf()))
        await expect(fetchPackage(fetch, entry({ file: 'file:///C:/finance.zip' }), catalogUrl)).rejects.toThrow(
            new CatalogError('The package of Finance is at file:///C:/finance.zip, which is not a web address'),
        )
        expect(fetch).not.toHaveBeenCalled()
    })

    it('refuses a package larger than the list says', async () => {
        const content = packageOf()
        const tooLarge = (size: number) => `https://example.test/releases/finance-0.2.0.rabbitdock-module is larger than the ${size} bytes expected`
        await expect(fetchPackage(fetching(() => new Response(content)), entry({ size: content.length - 1 }), catalogUrl)).rejects.toThrow(tooLarge(content.length - 1))
        const endless = endlessBody(1024)
        await expect(fetchPackage(fetching(() => new Response(endless.body)), entry({}, content), catalogUrl)).rejects.toThrow(tooLarge(content.length))
        expect(endless.cancel).toHaveBeenCalled()
    })

    it('refuses a package that is not the one in the list', async () => {
        const fetch = fetching(() => new Response(packageOf()))
        await expect(fetchPackage(fetch, entry({ sha256: 'a'.repeat(64) }), catalogUrl)).rejects.toThrow(new CatalogError('The package of Finance is not the one the list of modules gives'))
    })

    it('says that a package which matches the list but does not open or holds another module is a mistake', async () => {
        const junk = strToU8('not a zip')
        await expect(fetchPackage(fetching(() => new Response(junk)), entry({}, junk), catalogUrl)).rejects.toThrow(new CatalogError('The package of Finance is damaged: invalid zip data'))
        const notes = packageOf({ id: 'notes' })
        await expect(fetchPackage(fetching(() => new Response(notes)), entry({}, notes), catalogUrl)).rejects.toThrow(new CatalogError('The package of Finance 0.2.0 holds notes 0.2.0 instead'))
        const older = packageOf({ version: '0.1.0' })
        await expect(fetchPackage(fetching(() => new Response(older)), entry({}, older), catalogUrl)).rejects.toThrow(new CatalogError('The package of Finance 0.2.0 holds finance 0.1.0 instead'))
    })
})
