import { existsSync, realpathSync } from 'node:fs'
import { mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path'
import { isModuleId } from './module-manifest.mts'

// Replaces the folder name in dir, like a module's code in modules or its data in module-data, with
// these files, or removes it for null. The new folder is written beside the old one first and
// swapped in with renames, so there is always one whole folder. When the new folder cannot move
// in, the old one moves back. Only a crash between the renames leaves the old folder in
// .replaced-<name>, which recoverFolders moves back at the next start. Once the swap is done, an old
// folder that will not go away is left for the next swap or start to remove.
export async function replaceFolder(dir: string, name: string, files: Map<string, Uint8Array> | null): Promise<void> {
    const target = join(dir, name)
    const incoming = join(dir, `.importing-${name}`)
    const outgoing = join(dir, `.replaced-${name}`)
    // A folder removed for good moves under a name that the next swap or start always removes.
    // Under .replaced-<name>, a removal whose deletion could not finish would come back at the next
    // start, like an uninstalled module or data deleted with it.
    const removed = join(dir, `.removed-${name}`)
    await removeFolder(incoming)
    await removeFolder(outgoing)
    await removeFolder(removed)
    const leave = (path: string) => (error: unknown) => console.warn(`Could not remove ${path}, which the next swap or start removes:`, error)
    if (!files) {
        if (existsSync(target)) await retrying(() => rename(target, removed))
        await removeFolder(removed).catch(leave(removed))
        return
    }
    // No files still make a folder, an empty one.
    await mkdir(incoming, { recursive: true })
    for (const [path, data] of files) {
        await mkdir(dirname(join(incoming, path)), { recursive: true })
        await writeFile(join(incoming, path), data)
    }
    const hadFolder = existsSync(target)
    if (hadFolder) await retrying(() => rename(target, outgoing))
    try {
        await retrying(() => rename(incoming, target))
    } catch (error) {
        if (hadFolder) await retrying(() => rename(outgoing, target))
        throw error
    }
    await removeFolder(outgoing).catch(leave(outgoing))
}

// Finishes in dir what a swap or a removal that a crash stopped left there. An old folder of a
// module that has no folder moves back, and the rest of the old folders, every half-written new one
// and every removed one go away.
export async function recoverFolders(dir: string): Promise<void> {
    let names
    try {
        names = await readdir(dir)
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
    }
    for (const name of names) {
        const kind = ['.replaced-', '.importing-', '.removed-'].find((prefix) => name.startsWith(prefix))
        if (!kind) continue
        const id = name.slice(kind.length)
        const target = join(dir, id)
        if (kind === '.replaced-' && isModuleId(id) && !existsSync(target)) {
            console.warn(`Putting back ${id}, which a swap left in ${join(dir, name)}`)
            await retrying(() => rename(join(dir, name), target))
        } else {
            await removeFolder(join(dir, name))
        }
    }
}

// Whether path is root or a folder inside it, both whole paths, which relative compares without
// minding case on Windows. The caller resolves links first, so that a link to a folder inside root
// counts as inside it.
export function isInside(path: string, root: string): boolean {
    // From root to path, which goes up first when path is outside, or is whole when it is on another
    // drive.
    const way = relative(root, path)
    return !/^\.\.(?:[\\/]|$)/.test(way) && !isAbsolute(way)
}

// Whether path is in the app's profile, where the app replaces and deletes folders, also through a
// link or a junction to a folder there. A path that does not exist yet counts from the folders
// before it that do, whose real path also spells out a short name on Windows, like RUNNER~1.
export function isAppFolder(path: string, profile: string): boolean {
    return isInside(realPath(resolve(path)), realPath(resolve(profile)))
}

function realPath(path: string): string {
    try {
        return realpathSync.native(path)
    } catch {
        // Up to the root, which is the path itself, of a drive that is not there.
        const parent = dirname(path)
        return parent === path ? path : join(realPath(parent), basename(path))
    }
}

// Windows refuses for a moment to move or delete a file that another program has open, like an
// antivirus or the search indexer reading a file just written, so those tries are made again, a
// little later each time.
const BUSY_CODES = new Set(['EPERM', 'EBUSY', 'EACCES'])

export async function retrying<T>(action: () => Promise<T>, tries = 5, delayMs = 100): Promise<T> {
    for (let attempt = 1; ; attempt++) {
        try {
            return await action()
        } catch (error) {
            if (attempt >= tries || !BUSY_CODES.has((error as NodeJS.ErrnoException).code!)) throw error
            await new Promise((resolve) => setTimeout(resolve, delayMs * attempt))
        }
    }
}

// rm tries again by itself on the same errors.
function removeFolder(path: string): Promise<void> {
    return rm(path, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
}