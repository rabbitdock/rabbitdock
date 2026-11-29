// Makes the Ed25519 key pair that signs the list of modules, see src/main/catalog.mts. The private
// key goes in the file given, which must not exist yet, and stays out of the repository. The public
// key, which this prints, goes in CATALOG_KEY in src/main/module-store.ts. Usage:
//     node scripts/make-catalog-key.mts <private key file>
import { generateKeyPairSync } from 'node:crypto'
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const [file] = process.argv.slice(2)
if (!file) throw new Error('Usage: node scripts/make-catalog-key.mts <private key file>')
const { privateKey, publicKey } = generateKeyPairSync('ed25519')
// The mode keeps the file to its owner where the system has modes, which Windows does not.
writeFileSync(file, privateKey.export({ format: 'pem', type: 'pkcs8' }), { flag: 'wx', mode: 0o600 })
console.log(`Wrote the private key to ${resolve(file)}. The public key is ${publicKey.export({ format: 'jwk' }).x}`)
