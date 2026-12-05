// Renames a file or folder to a name that nothing has, see moveNew in the module contract. The file
// system checks that the name is free and renames in one step, so a file that appears under the name
// in the meantime is never replaced. On Windows that is MoveFileExW without MOVEFILE_REPLACE_EXISTING,
// which NTFS, FAT32 and exFAT all do. On Linux it is renameat2 with RENAME_NOREPLACE, which the
// kernel's own file systems do, FAT32 and exFAT among them, and a file system that cannot, like some
// that FUSE mounts, refuses. Node's rename replaces what is there on both, which is why this calls
// the system itself, on a thread of its own, so that concurrent calls do run at the same time.
import koffi from 'koffi'
import { kernel32 } from './windows-api'

export function moveNew(from: string, to: string, platform: NodeJS.Platform = process.platform): Promise<void> {
    // Stryker disable next-line ConditionalExpression: only the tests on Linux, which run in CI, take the other way
    return platform === 'win32' ? moveNewWindows(from, to) : moveNewLinux(from, to)
}

function moveNewWindows(from: string, to: string): Promise<void> {
    const api = kernel32()
    return new Promise((resolve, reject) => {
        api.MoveFileExW.async(from, to, 0, (error: Error | null, moved: number) => {
            if (error) reject(error)
            else if (moved) resolve()
            else reject(windowsMoveError(api.GetLastError() as number, from, to))
        })
    })
}

// The error for the code that GetLastError gives after MoveFileExW failed.
export function windowsMoveError(code: number, from: string, to: string): Error {
    const ERROR_FILE_NOT_FOUND = 2
    const ERROR_PATH_NOT_FOUND = 3
    const ERROR_NOT_SAME_DEVICE = 17
    const ERROR_FILE_EXISTS = 80
    const ERROR_ALREADY_EXISTS = 183
    if (code === ERROR_FILE_EXISTS || code === ERROR_ALREADY_EXISTS) return moveError('EEXIST', from, to)
    if (code === ERROR_NOT_SAME_DEVICE) return moveError('EXDEV', from, to)
    if (code === ERROR_FILE_NOT_FOUND || code === ERROR_PATH_NOT_FOUND) return moveError('ENOENT', from, to)
    return new Error(`Could not move ${from} to ${to}: MoveFileExW failed with Windows error ${code}`)
}

// Only the tests on Linux, which run in CI, reach this.
// Stryker disable all
const AT_FDCWD = -100
const RENAME_NOREPLACE = 1

function bindRenameat2() {
    return koffi.load('libc.so.6').func('int renameat2(int fromDir, const char *from, int toDir, const char *to, unsigned int flags)')
}

let renameat2: ReturnType<typeof bindRenameat2> | undefined

function moveNewLinux(from: string, to: string): Promise<void> {
    const rename = (renameat2 ??= bindRenameat2())
    return new Promise((resolve, reject) => {
        rename.async(AT_FDCWD, from, AT_FDCWD, to, RENAME_NOREPLACE, (error: Error | null, result: number) => {
            if (error) reject(error)
            else if (result === 0) resolve()
            else reject(linuxMoveError(koffi.errno(), from, to))
        })
    })
}
// Stryker restore all

// The error for the errno that renameat2 set.
export function linuxMoveError(errno: number, from: string, to: string): Error {
    const ENOENT = 2
    const EEXIST = 17
    const EXDEV = 18
    const EINVAL = 22
    if (errno === EEXIST) return moveError('EEXIST', from, to)
    if (errno === EXDEV) return moveError('EXDEV', from, to)
    if (errno === ENOENT) return moveError('ENOENT', from, to)
    if (errno === EINVAL) return Object.assign(new Error(`The file system of ${to} cannot rename without the risk of replacing what is there, so ${from} stayed where it was`), { code: 'EINVAL' })
    return new Error(`Could not move ${from} to ${to}: renameat2 failed with errno ${errno}`)
}

function moveError(code: 'EEXIST' | 'EXDEV' | 'ENOENT', from: string, to: string): Error {
    const messages = {
        EEXIST: `${to} exists already, so ${from} stayed where it was`,
        EXDEV: `${to} is on another volume than ${from}, which this does not copy`,
        ENOENT: `Could not move ${from} to ${to}, since one of them is not there`,
    }
    return Object.assign(new Error(messages[code]), { code })
}
