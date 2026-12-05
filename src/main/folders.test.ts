import { closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { rename, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strToU8 } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { isAppFolder, isInside, recoverFolders, replaceFolder, retrying } from './folders'

// The real functions, which a test can make fail for one path, like Windows does for a file that
// another program holds.
vi.mock(import('node:fs/promises'), async (importOriginal) => {
    const fs = await importOriginal()
    return { ...fs, rename: vi.fn(fs.rename), rm: vi.fn(fs.rm) }
})
const fs = await vi.importActual<typeof import('node:fs/promises')>('node:fs/promises')

function failure(code: string): Error {
    return Object.assign(new Error(code), { code })
}

const folders: string[] = []

afterEach(() => {
    vi.restoreAllMocks()
    vi.mocked(rename).mockImplementation(fs.rename)
    vi.mocked(rm).mockImplementation(fs.rm)
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function folder(): string {
    const path = mkdtempSync(join(tmpdir(), 'rabbitdock-folders-'))
    folders.push(path)
    return path
}
describe('isInside', () => {
    const root = join(tmpdir(), 'RabbitDock')

    it('takes the folder itself and every folder inside it, also one whose name starts or ends with two dots', () => {
        expect([root, join(root, 'module-data'), join(root, 'module-data', 'media', 'videos'), join(root, '..videos'), join(root, 'videos..')].map((path) => isInside(path, root))).toEqual([true, true, true, true, true])
    })

    it('leaves out the folders around it, also one whose name starts with its own', () => {
        expect([join(root, '..'), `${root}-videos`, join(tmpdir(), 'videos')].map((path) => isInside(path, root))).toEqual([false, false, false])
    })

    it.runIf(process.platform === 'win32')('minds neither the case of the letters on Windows nor takes a folder on another drive', () => {
        expect(isInside(join(root.toUpperCase(), 'Module-Data'), root.toLowerCase())).toBe(true)
        expect(isInside('D:\\RabbitDock', 'C:\\RabbitDock')).toBe(false)
    })
})

describe('isAppFolder', () => {
    it('finds a folder of the profile, also through a link or a junction, or not there yet', () => {
        const profile = folder()
        const outside = folder()
        mkdirSync(join(profile, 'module-data', 'media'), { recursive: true })
        symlinkSync(join(profile, 'module-data'), join(outside, 'link'), 'junction')
        expect([profile, join(profile, 'module-data', 'media'), join(outside, 'link'), join(outside, 'link', 'media'), join(profile, 'missing', 'folder')].map((path) => isAppFolder(path, profile))).toEqual([true, true, true, true, true])
        expect([outside, join(outside, 'missing')].map((path) => isAppFolder(path, profile))).toEqual([false, false])
        // Also from a profile that is itself reached through a link.
        symlinkSync(profile, join(outside, 'profile'), 'junction')
        expect(isAppFolder(join(profile, 'module-data'), join(outside, 'profile'))).toBe(true)
        // A folder not there yet counts from the folders before it that are, also through a link, or
        // a short name on Windows, like C:\Users\RUNNER~1, which the profile's own path spells out.
        expect([join(outside, 'link', 'new'), join(outside, 'link', 'new', 'folder'), join(outside, 'profile', 'new')].map((path) => isAppFolder(path, profile))).toEqual([true, true, true])
    })

    it.runIf(process.platform === 'win32')('takes a path on a drive that is not there as not in the profile', () => {
        expect(isAppFolder('Q:\\missing\\folder', folder())).toBe(false)
    })
})

describe('replaceFolder', () => {
    const tree = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir, { recursive: true }).map(String).toSorted() : [])
    const withOldData = () => {
        const moduleDataDir = join(folder(), 'module-data')
        mkdirSync(join(moduleDataDir, 'finance'), { recursive: true })
        writeFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'old')
        return moduleDataDir
    }

    it('replaces a folder whole, leaving nothing of the old one or of the work beside it', async () => {
        const moduleDataDir = withOldData()
        mkdirSync(join(moduleDataDir, 'finance', 'old'))
        writeFileSync(join(moduleDataDir, 'finance', 'old', 'gone.txt'), 'old')
        // What a crash during an earlier import would leave.
        mkdirSync(join(moduleDataDir, '.importing-finance', 'half'), { recursive: true })
        mkdirSync(join(moduleDataDir, '.replaced-finance', 'old'), { recursive: true })
        await replaceFolder(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')], ['files/note.txt', strToU8('note')]]))
        expect(tree(moduleDataDir)).toEqual(['finance', join('finance', 'data.sqlite'), join('finance', 'files'), join('finance', 'files', 'note.txt')])
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('new')
    })

    it('creates the folder of a module that had none, an empty one for no files, and removes it for null', async () => {
        const moduleDataDir = join(folder(), 'module-data')
        await replaceFolder(moduleDataDir, 'finance', new Map())
        expect(tree(moduleDataDir)).toEqual(['finance'])
        await replaceFolder(moduleDataDir, 'finance', null)
        expect(tree(moduleDataDir)).toEqual([])
        await replaceFolder(moduleDataDir, 'gone', null)
        expect(tree(moduleDataDir)).toEqual([])
    })

    it('moves the old folder back when the new one cannot move in, after trying again', async () => {
        const moduleDataDir = withOldData()
        vi.mocked(rename).mockImplementation(async (from, to) => (String(from).endsWith('.importing-finance') ? Promise.reject(failure('EPERM')) : fs.rename(from, to)))
        await expect(replaceFolder(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')]]))).rejects.toMatchObject({ code: 'EPERM' })
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('old')
        expect(existsSync(join(moduleDataDir, '.replaced-finance'))).toBe(false)
        expect(vi.mocked(rename).mock.calls.filter(([from]) => String(from).endsWith('.importing-finance'))).toHaveLength(5)
    })

    it('passes on the failure when the new folder of a module that had none cannot move in', async () => {
        const moduleDataDir = join(folder(), 'module-data')
        vi.mocked(rename).mockImplementation(async (from, to) => (String(from).endsWith('.importing-finance') ? Promise.reject(failure('EPERM')) : fs.rename(from, to)))
        await expect(replaceFolder(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')]]))).rejects.toMatchObject({ code: 'EPERM' })
        expect(existsSync(join(moduleDataDir, 'finance'))).toBe(false)
    })

    it('gets past a file that another program holds for a moment', async () => {
        const moduleDataDir = withOldData()
        vi.mocked(rename).mockRejectedValueOnce(failure('EBUSY'))
        await replaceFolder(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')]]))
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('new')
    })

    it('keeps the new data when the old folder will not go away, with a warning', async () => {
        const moduleDataDir = withOldData()
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        vi.mocked(rm).mockImplementation(async (path, options) => (String(path).endsWith('.replaced-finance') && existsSync(path) ? Promise.reject(failure('EBUSY')) : fs.rm(path, options)))
        await replaceFolder(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')]]))
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('new')
        expect(warn).toHaveBeenCalledOnce()
        expect(warn.mock.calls[0]![0]).toBe(`Could not remove ${join(moduleDataDir, '.replaced-finance')}, which the next swap or start removes:`)
    })

    it('removes a folder for good, even when a crash or another program cuts its deletion short', async () => {
        const moduleDataDir = withOldData()
        // What an earlier removal or swap could have left.
        mkdirSync(join(moduleDataDir, '.removed-finance', 'old'), { recursive: true })
        mkdirSync(join(moduleDataDir, '.replaced-finance', 'old'), { recursive: true })
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        let deletions = 0
        vi.mocked(rm).mockImplementation(async (path, options) =>
            String(path).endsWith('.removed-finance') && existsSync(path) && ++deletions > 1 ? Promise.reject(failure('EBUSY')) : fs.rm(path, options),
        )
        await replaceFolder(moduleDataDir, 'finance', null)
        expect(tree(moduleDataDir)).toEqual(['.removed-finance', join('.removed-finance', 'data.sqlite')])
        expect(warn.mock.calls[0]![0]).toBe(`Could not remove ${join(moduleDataDir, '.removed-finance')}, which the next swap or start removes:`)
        vi.mocked(rm).mockImplementation(fs.rm)
        // The next start finishes the removal instead of bringing the folder back.
        await recoverFolders(moduleDataDir)
        expect(tree(moduleDataDir)).toEqual([])
    })

    it('keeps the folder when it cannot move aside to be removed', async () => {
        const moduleDataDir = withOldData()
        vi.mocked(rename).mockRejectedValue(failure('EPERM'))
        await expect(replaceFolder(moduleDataDir, 'finance', null)).rejects.toMatchObject({ code: 'EPERM' })
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('old')
    })

    // A folder with a file open in it, which Windows does not let move, like one the antivirus reads.
    it.runIf(process.platform === 'win32')('keeps the old folder when it cannot be moved aside', async () => {
        const moduleDataDir = withOldData()
        const handle = openSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'r')
        try {
            await expect(replaceFolder(moduleDataDir, 'finance', new Map([['data.sqlite', strToU8('new')]]))).rejects.toMatchObject({ code: 'EPERM' })
        } finally {
            closeSync(handle)
        }
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('old')
    })
})

describe('recoverFolders', () => {
    it('moves back the old folder of a module left without one, and removes the rest an import left', async () => {
        const moduleDataDir = join(folder(), 'module-data')
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const names = ['.replaced-finance', '.replaced-hello', 'hello', '.importing-hello', '.importing-gone', '.replaced-Bad', '.removed-gone', '.removed-hello', 'other', 'old.replaced-other']
        for (const name of names) mkdirSync(join(moduleDataDir, name), { recursive: true })
        writeFileSync(join(moduleDataDir, '.replaced-finance', 'data.sqlite'), 'old')
        await recoverFolders(moduleDataDir)
        expect(readdirSync(moduleDataDir).toSorted()).toEqual(['finance', 'hello', 'old.replaced-other', 'other'])
        expect(readFileSync(join(moduleDataDir, 'finance', 'data.sqlite'), 'utf8')).toBe('old')
        expect(warn.mock.calls.map(([message]) => message)).toEqual([`Putting back finance, which a swap left in ${join(moduleDataDir, '.replaced-finance')}`])
    })

    it('does nothing before the first module stores anything, and fails on a folder it cannot read', async () => {
        const root = folder()
        await recoverFolders(join(root, 'module-data'))
        writeFileSync(join(root, 'module-data'), '')
        await expect(recoverFolders(join(root, 'module-data'))).rejects.toMatchObject({ code: 'ENOTDIR' })
    })
})

describe('retrying', () => {
    it('tries an action again on the errors of a file that is busy, a few times, a little later each time', async () => {
        let calls = 0
        const busyTwice = async () => (++calls <= 2 ? Promise.reject(failure(['EPERM', 'EACCES'][calls - 1]!)) : 'done')
        expect(await retrying(busyTwice, 3, 1)).toBe('done')
        expect(calls).toBe(3)
        calls = 0
        const busy = async () => {
            calls++
            throw failure('EBUSY')
        }
        await expect(retrying(busy, 3, 1)).rejects.toMatchObject({ code: 'EBUSY' })
        expect(calls).toBe(3)
    })

    it('gives up at once on any other error, and waits longer after each try', async () => {
        let calls = 0
        const missing = async () => {
            calls++
            throw failure('ENOENT')
        }
        await expect(retrying(missing, 5, 1)).rejects.toMatchObject({ code: 'ENOENT' })
        expect(calls).toBe(1)
        const started = Date.now()
        await expect(retrying(async () => Promise.reject(failure('EBUSY')), 3, 50)).rejects.toThrow()
        // 50 and then 100 ms.
        expect(Date.now() - started).toBeGreaterThanOrEqual(140)
    })
})
