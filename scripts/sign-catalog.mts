// Signs the list that scripts/make-catalog.mts wrote, into the catalog.json that the app reads. The
// release workflow runs it in a job that installs no package, with the private key in the variable
// CATALOG_SIGNING_KEY, so the key never meets code from outside the project, see release.yml. It
// imports nothing but Node's own modules and catalog-signature.mts, and a file can give the key
// instead. Usage:
//     node scripts/sign-catalog.mts <unsigned list> <signed list> [<private key file>]
import { createPrivateKey } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { CATALOG_KEY, catalogKey, publicKeyOf, signCatalogText, signedText } from '../src/main/catalog-signature.mts'

const [unsigned, signed, keyFile] = process.argv.slice(2)
if (!unsigned || !signed) throw new Error('Usage: node scripts/sign-catalog.mts <unsigned list> <signed list> [<private key file>]')
const pem = keyFile ? readFileSync(keyFile, 'utf8') : process.env['CATALOG_SIGNING_KEY']
if (!pem) throw new Error('The private key goes in CATALOG_SIGNING_KEY, or in a file given after the lists')
const privateKey = createPrivateKey(pem)
// A list signed with another key would reach every app, and every app would refuse it.
if (publicKeyOf(privateKey) !== CATALOG_KEY) throw new Error('This private key does not pair with CATALOG_KEY in src/main/catalog-signature.mts')
const text = readFileSync(unsigned, 'utf8')
const file = signCatalogText(text, privateKey)
if (signedText(file, catalogKey(CATALOG_KEY)) !== text) throw new Error('The signature does not check out with the public key')
writeFileSync(signed, file)
console.log(`Signed ${unsigned} into ${signed}`)