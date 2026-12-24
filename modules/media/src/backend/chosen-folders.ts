// The folders that the user chose on this computer, the only ones at which Media looks. Imported data
// can bring any path, and Windows signs in to another computer as soon as anything looks at a path
// there, which tells that computer who the user is. A path like \\nas\videos is not the only one that
// leads there, since a drive letter and a link can too, and asking the system where a path leads
// already looks at it. So a folder is told by the text of its path alone, before anything touches the
// disk. The folders are noted in the cache folder, which no backup holds and no import brings.
import { readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

interface ChosenFolder {
    folder: string
    // Where it led when the user chose it, with each link and drive letter followed, by which a change
    // of its files can tell that it still leads there. Null when the system could not say.
    realPath: string | null
}

export function createChosenFolders(cacheDir: string, platform: NodeJS.Platform = process.platform) {
    const file = join(cacheDir, 'chosen-folders.json')
    // Windows reads a path in any case, so the same one can come in another, like when it is typed.
    // Only the letters of ASCII count as the same, so that none passes for one that it only looks like.
    const keyOf = (folder: string) => (platform === 'win32' ? folder.replace(/[A-Z]/g, (letter) => letter.toLowerCase()) : folder)
    const chosen = read()

    // Without the file, or with one that a power cut left broken, the user only has to choose again.
    function read(): Map<string, ChosenFolder> {
        try {
            const noted = JSON.parse(String(readFileSync(file))) as ChosenFolder[]
            return new Map(noted.map((one) => [keyOf(one.folder), one]))
        } catch {
            return new Map()
        }
    }

    return {
        // Whether the user chose this very folder here, which says nothing of a folder inside it.
        has: (folder: string) => chosen.has(keyOf(folder)),
        // Notes a folder that the user just chose, whose drive answered the dialog a moment ago.
        add(folder: string): void {
            chosen.set(keyOf(folder), { folder, realPath: realPathOf(folder) })
            writeFileSync(file, JSON.stringify([...chosen.values()]))
        },
    }
}

function realPathOf(folder: string): string | null {
    try {
        return realpathSync.native(folder)
    } catch {
        return null
    }
}
