// The other computers on which the user chose a folder here. Windows signs in to a computer as soon as
// anything looks at a path there, like \\nas\videos, which tells that computer who the user is, and
// imported data can bring any path. So Media looks at no path on a computer that nobody chose here, and
// notes the ones chosen in its cache folder, which no backup holds and no import brings.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

// The plain paths of this computer, like E:\Videos and /home/me/Videos. Windows takes many forms of one
// on another, like \\nas\videos and \??\UNC\nas\videos, so every other path counts as such a one.
const LOCAL = /^(?:[a-z]:[\\/]|\/[^\\/?])/i

export function createComputers(cacheDir: string) {
    const file = join(cacheDir, 'computers.json')
    const chosen = read(file)
    return {
        // Whether Media may look at a path, which it always may on this computer.
        mayLookAt(path: string): boolean {
            return LOCAL.test(path) || chosen.has(computerOf(path))
        },
        // Notes that the user chose a folder, so that Media may look at the computer it is on.
        choose(path: string): void {
            if (LOCAL.test(path)) return
            chosen.add(computerOf(path))
            writeFileSync(file, JSON.stringify([...chosen]))
        },
    }
}

// The computer that a path starts with, like \\nas, whose name Windows reads in any case. A path that
// names none there, like \\?\UNC\nas\videos, stands for itself alone, so that choosing it allows no
// other.
function computerOf(path: string): string {
    const name = /^[\\/]{2}([^\\/?.][^\\/]*)/.exec(path)?.[1]
    return (name ? `\\\\${name}` : path).toLowerCase()
}

// Without the file, or with one that a power cut left broken, the user only has to choose again.
function read(file: string): Set<string> {
    try {
        return new Set(JSON.parse(String(readFileSync(file))))
    } catch {
        return new Set()
    }
}
