import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, delimiter, join, relative } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { findExecutable } from './find-executable'

const folders: string[] = []

afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

// Folders with the files given, executable on Linux, and the folders whose names end with a slash,
// in a folder of the system's temporary one, or of the one given.
function makeFolders(layout: Record<string, string[]>, parent = tmpdir()): Record<string, string> {
    mkdirSync(parent, { recursive: true })
    const root = mkdtempSync(join(parent, 'rabbitdock-path-'))
    folders.push(root)
    return Object.fromEntries(
        Object.entries(layout).map(([name, files]) => {
            mkdirSync(join(root, name))
            for (const file of files) {
                if (file.endsWith('/')) mkdirSync(join(root, name, file))
                else writeFileSync(join(root, name, file), '')
                if (!file.endsWith('/')) chmodSync(join(root, name, file), 0o755)
            }
            return [name, join(root, name)]
        }),
    )
}

describe('findExecutable', () => {
    it('takes an absolute path as it is, when it is a file', () => {
        const { tools } = makeFolders({ tools: ['yt-dlp.exe'] })
        expect(findExecutable(join(tools!, 'yt-dlp.exe'))).toBe(join(tools!, 'yt-dlp.exe'))
        expect(() => findExecutable(join(tools!, 'missing.exe'))).toThrow(expect.objectContaining({ code: 'ENOENT', message: `${join(tools!, 'missing.exe')} was not found` }))
    })

    it("looks a name up in the PATH of the app's own environment", () => {
        expect(basename(findExecutable(process.platform === 'win32' ? 'cmd.exe' : 'sh')).toLowerCase()).toBe(process.platform === 'win32' ? 'cmd.exe' : 'sh')
    })

    it('never looks in a folder of the PATH that is not absolute, like the current one', () => {
        const { here } = makeFolders({ here: ['tool.exe', 'tool'] }, join(process.cwd(), 'test-results'))
        const name = process.platform === 'win32' ? 'tool.exe' : 'tool'
        expect(() => findExecutable(name, process.platform, relative(process.cwd(), here!))).toThrow(`${name} was not found`)
        expect(findExecutable(name, process.platform, here!)).toBe(join(here!, name))
    })

    it('refuses a path that is not absolute', () => {
        expect(() => findExecutable(join('tools', 'tar'))).toThrow(`${join('tools', 'tar')} is neither an absolute path nor a name to look up in the PATH`)
    })

    it.runIf(process.platform === 'win32')('looks a name up in the PATH in order, with .com and .exe when it has no extension', () => {
        const { first, second, third } = makeFolders({ first: ['tar.com/', 'tar.exe/'], second: ['tar.exe', 'tar.com'], third: ['tar.exe', 'tool.cmd', 'exe-only.exe'] })
        const path = ['.', 'relative', first, second, third].join(delimiter)
        expect(findExecutable('tar', 'win32', path)).toBe(join(second!, 'tar.com'))
        expect(findExecutable('exe-only', 'win32', path)).toBe(join(third!, 'exe-only.exe'))
        expect(findExecutable('tar.exe', 'win32', path)).toBe(join(second!, 'tar.exe'))
        expect(() => findExecutable('tool', 'win32', path)).toThrow('tool was not found')
        expect(findExecutable('tool.cmd', 'win32', path)).toBe(join(third!, 'tool.cmd'))
        expect(() => findExecutable('tar', 'win32', '')).toThrow(expect.objectContaining({ code: 'ENOENT' }))
    })

    it.runIf(process.platform === 'linux')('looks a name up in the PATH in order, taking only what this user may run', () => {
        const { first, second } = makeFolders({ first: ['tar/', 'tool'], second: ['tar', 'tool'] })
        chmodSync(join(first!, 'tool'), 0o644)
        const path = ['.', 'relative', first, second].join(delimiter)
        expect(findExecutable('tar', 'linux', path)).toBe(join(second!, 'tar'))
        expect(findExecutable('tool', 'linux', path)).toBe(join(second!, 'tool'))
        expect(() => findExecutable('tar.exe', 'linux', path)).toThrow('tar.exe was not found')
    })
})
