// The signature of the list of modules, see catalog.mts. This file imports nothing but Node's own
// modules, so that the job of the release workflow that signs the list, with scripts/sign-catalog.mts,
// installs no package and runs no code from outside the project next to the private key, see
// release.yml. It is .mts so that Node runs it as it is, like module-manifest.mts.
import { createPublicKey, sign, verify, type KeyObject } from 'node:crypto'

// The public key that must have signed the list, as the x of its JWK, its 32 bytes in base64url.
// scripts/make-catalog-key.mts makes a pair, and scripts/sign-catalog.mts refuses to sign with a
// private key that is not this one's.
export const CATALOG_KEY = 'RIE_frjnhTlKQDPDDklin7CMQXaWpFKUt_tO5SLV9dc'

// The published file holds the list as text, beside the signature of its UTF-8 bytes, so that the
// app checks the very bytes that were signed, and not JSON that could be written in more than one
// way.
export function signCatalogText(text: string, privateKey: KeyObject | string): string {
    return `${JSON.stringify({ catalog: text, signature: sign(null, Buffer.from(text), privateKey).toString('base64') }, null, 4)}\n`
}

// The text of the list in a published file, when the key signed it, or undefined.
export function signedText(file: string, key: KeyObject): string | undefined {
    let envelope: unknown
    try {
        envelope = JSON.parse(file)
    } catch {
        // Text that is not JSON leaves no envelope, so no signature either.
    }
    const { catalog, signature } = (envelope ?? {}) as Record<string, unknown>
    if (typeof catalog !== 'string' || typeof signature !== 'string') return undefined
    return verify(null, Buffer.from(catalog), key, Buffer.from(signature, 'base64')) ? catalog : undefined
}

// A public key from the x of its JWK, which is how the app keeps it.
export function catalogKey(x: string): KeyObject {
    return createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' })
}

// The x of the public key that pairs with a private one.
export function publicKeyOf(privateKey: KeyObject): string {
    return createPublicKey(privateKey).export({ format: 'jwk' }).x!
}