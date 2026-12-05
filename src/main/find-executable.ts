// Where an executable that a module starts is, see spawn in the module contract.
import { accessSync, constants, statSync } from 'node:fs'
import { posix, win32 } from 'node:path'

// An absolute path is taken as it is, and a name without a folder is looked up in each folder of
// the PATH in turn, on Windows with the extensions that CreateProcessW runs when the name has none.
// The current folder is not searched, unlike CreateProcessW would, so that a file that happens to be
// there never runs instead. Throws with the code ENOENT when there is no such executable.
// Only the tests on Linux, which run in CI, reach what differs there, and the app always has a PATH.
// Stryker disable next-line StringLiteral
export function findExecutable(file: string, platform: NodeJS.Platform = process.platform, searchPath = process.env['PATH'] ?? ''): string {
    // Stryker disable next-line ConditionalExpression
    const path = platform === 'win32' ? win32 : posix
    if (path.basename(file) !== file && !path.isAbsolute(file)) throw new Error(`${file} is neither an absolute path nor a name to look up in the PATH`)
    // Stryker disable next-line ConditionalExpression
    const extensions = platform === 'win32' && path.extname(file) === '' ? ['.com', '.exe'] : ['']
    const candidates = path.isAbsolute(file)
        ? [file]
        : searchPath
              .split(path.delimiter)
              .filter((folder) => path.isAbsolute(folder))
              .flatMap((folder) => extensions.map((extension) => path.join(folder, file + extension)))
    const found = candidates.find((candidate) => runs(candidate, platform))
    if (found === undefined) throw Object.assign(new Error(`${file} was not found`), { code: 'ENOENT' })
    return found
}

// A file, and on Linux one that this user may run.
function runs(candidate: string, platform: NodeJS.Platform): boolean {
    // Stryker disable BlockStatement: undefined, like false, takes no candidate
    try {
        if (!statSync(candidate).isFile()) return false
        // Stryker disable next-line ConditionalExpression,EqualityOperator,StringLiteral,CallExpression
        if (platform !== 'win32') accessSync(candidate, constants.X_OK)
        return true
    } catch {
        return false
    }
    // Stryker restore BlockStatement
}
