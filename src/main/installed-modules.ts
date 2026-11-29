import { access, readdir, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { parseManifest, type ModuleManifest } from './module-manifest.mts'

export interface InstalledModule {
    manifest: ModuleManifest
    dir: string
    // The module's backend.cjs, when it has a backend.
    backend: string | undefined
    // Whether the module has an icon.svg for the sidebar.
    hasIcon: boolean
}

// Reads the modules installed in modulesDir, where each module has a folder named after its id.
// A folder whose manifest is missing or invalid is skipped with a warning, so one broken module
// does not keep the others from loading, and so is a module whose cssPrefix another one already
// uses. Anything that is not a plain folder, such as a link in place of a module's folder, is
// ignored.
export async function readInstalledModules(modulesDir: string): Promise<Map<string, InstalledModule>> {
    const modules = new Map<string, InstalledModule>()
    const prefixes = new Map<string, string>()
    let entries
    try {
        entries = await readdir(modulesDir, { withFileTypes: true })
    } catch (error) {
        // Before the first install the folder does not exist.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`Could not read ${modulesDir}:`, error)
        return modules
    }
    for (const entry of entries) {
        if (!entry.isDirectory()) continue
        const dir = join(modulesDir, entry.name)
        try {
            const manifest = parseManifest(JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8')))
            if (manifest.id !== entry.name) throw new Error(`the id is ${manifest.id} but the folder is ${entry.name}`)
            const owner = prefixes.get(manifest.cssPrefix)
            if (owner) throw new Error(`the cssPrefix ${manifest.cssPrefix} is already used by ${owner}`)
            prefixes.set(manifest.cssPrefix, manifest.id)
            const backend = join(dir, 'backend.cjs')
            const exists = (path: string) => access(path).then(() => true, () => false)
            modules.set(manifest.id, { manifest, dir, backend: (await exists(backend)) ? backend : undefined, hasIcon: await exists(join(dir, 'icon.svg')) })
        } catch (error) {
            console.warn(`Skipping the module in ${dir}: ${(error as Error).message}`)
        }
    }
    return modules
}
