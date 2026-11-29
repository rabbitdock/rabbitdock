// This file is .mts so that scripts/pack-module.mts can import it with Node, like module-manifest.mts.
import { readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { strFromU8, unzipSync, zipSync } from 'fflate'
import { parseManifest, type ModuleManifest } from './module-manifest.mts'

// A module as the app installs it is a zip of the files its build writes, which are these and no
// others, at the zip's root.
export const MODULE_PACKAGE_EXTENSION = 'rabbitdock-module'
export const REQUIRED_FILES = ['manifest.json', 'index.js', 'index.css']
export const OPTIONAL_FILES = ['backend.cjs', 'icon.svg']

// The date every file in a package carries, the earliest a zip can hold, so the same build packs
// into the same bytes, whose hash the list of modules can then vouch for.
const PACKED_ON = new Date(1980, 0, 1)

// Packs the folder a module's build wrote, refusing one that lacks a file the app needs or holds
// anything else.
// A folder in it ends in a slash, like in a zip, so that it never passes for a file.
export async function packModule(dir: string): Promise<{ manifest: ModuleManifest; content: Uint8Array }> {
    const entries = await readdir(dir, { withFileTypes: true })
    const names = entries.map((entry) => (entry.isFile() ? entry.name : `${entry.name}/`))
    checkFiles(names, dir)
    const files = Object.fromEntries(await Promise.all(names.toSorted().map(async (name) => [name, new Uint8Array(await readFile(join(dir, name)))] as const)))
    const manifest = parseManifest(JSON.parse(strFromU8(files['manifest.json']!)))
    return { manifest, content: zipSync(files, { mtime: PACKED_ON }) }
}

export interface UnpackedModule {
    manifest: ModuleManifest
    // Each file's name and content, the way replaceFolder in folders.ts takes them.
    files: Map<string, Uint8Array>
}

// Opens a package, refusing one that is not a zip, lacks a file the app needs, holds anything else
// or has a manifest that is not valid.
export function unpackModule(content: Uint8Array): UnpackedModule {
    const files = new Map(Object.entries(unzipSync(content)))
    checkFiles([...files.keys()], 'The package')
    return { manifest: parseManifest(JSON.parse(strFromU8(files.get('manifest.json')!))), files }
}

// Throws unless the names are those of a package, every required file and maybe optional ones.
function checkFiles(names: string[], where: string): void {
    const unexpected = names.filter((name) => ![...REQUIRED_FILES, ...OPTIONAL_FILES].includes(name))
    if (unexpected.length > 0) throw new Error(`${where} holds ${unexpected.toSorted().join(', ')}, which a module's package cannot have`)
    const missing = REQUIRED_FILES.filter((name) => !names.includes(name))
    if (missing.length > 0) throw new Error(`${where} lacks ${missing.join(', ')}`)
}

// The package's file name, like finance-0.1.0.rabbitdock-module.
export function packageFileName(manifest: ModuleManifest): string {
    return `${manifest.id}-${manifest.version}.${MODULE_PACKAGE_EXTENSION}`
}
