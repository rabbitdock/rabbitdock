import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, parse } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { linuxMoveError, moveNew, windowsMoveError } from './move-new'
import { kernel32 } from './windows-api'

// The tests run in the system's temporary folder, and again in each folder that
// RABBITDOCK_TEST_MOVE_DIRS lists, like one on a FAT32 or an exFAT drive.
const ROOTS = [tmpdir(), ...(process.env['RABBITDOCK_TEST_MOVE_DIRS'] ?? '').split(delimiter).filter(Boolean)]
const folders: string[] = []

afterEach(() => {
    vi.restoreAllMocks()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

// The root folder of a volume, like F:\, is there already, and Windows refuses to make it again.
function folderIn(root: string): string {
    if (!existsSync(root)) mkdirSync(root, { recursive: true })
    const folder = mkdtempSync(join(root, 'rabbitdock-move-'))
    folders.push(folder)
    return folder
}

describe.each(ROOTS)('moveNew in %s', (root) => {
    it('renames a file and a folder to a name that nothing has', async () => {
        const folder = folderIn(root)
        writeFileSync(join(folder, 'video.part'), 'video')
        await moveNew(join(folder, 'video.part'), join(folder, 'Video [id].mp4'))
        expect(readdirSync(folder)).toEqual(['Video [id].mp4'])
        expect(readFileSync(join(folder, 'Video [id].mp4'), 'utf8')).toBe('video')
        mkdirSync(join(folder, 'download'))
        await moveNew(join(folder, 'download'), join(folder, 'done'))
        expect(statSync(join(folder, 'done')).isDirectory()).toBe(true)
    })

    it('refuses a name that a file or a folder has, and leaves both as they were', async () => {
        const folder = folderIn(root)
        writeFileSync(join(folder, 'new'), 'new')
        writeFileSync(join(folder, 'old'), 'old')
        mkdirSync(join(folder, 'old folder'))
        await expect(moveNew(join(folder, 'new'), join(folder, 'old'))).rejects.toThrow(expect.objectContaining({ code: 'EEXIST', message: `${join(folder, 'old')} exists already, so ${join(folder, 'new')} stayed where it was` }))
        await expect(moveNew(join(folder, 'new'), join(folder, 'old folder'))).rejects.toThrow(expect.objectContaining({ code: 'EEXIST' }))
        expect([readFileSync(join(folder, 'new'), 'utf8'), readFileSync(join(folder, 'old'), 'utf8')]).toEqual(['new', 'old'])
    })

    it('lets exactly one of many moves to the same name at once win, and leaves the others where they were', async () => {
        for (let round = 0; round < 10; round++) {
            const folder = folderIn(root)
            const sources = Array.from({ length: 8 }, (_, index) => join(folder, `source-${index}`))
            sources.forEach((source, index) => writeFileSync(source, `content ${index}`))
            const results = await Promise.allSettled(sources.map((source) => moveNew(source, join(folder, 'target'))))
            const winners = results.flatMap((result, index) => (result.status === 'fulfilled' ? [index] : []))
            expect(winners).toHaveLength(1)
            expect(readFileSync(join(folder, 'target'), 'utf8')).toBe(`content ${winners[0]}`)
            results.forEach((result, index) => {
                if (index === winners[0]) return
                expect(result).toMatchObject({ status: 'rejected', reason: { code: 'EEXIST' } })
                expect(readFileSync(sources[index]!, 'utf8')).toBe(`content ${index}`)
            })
        }
    })

    it('says when what it moves is not there', async () => {
        const folder = folderIn(root)
        await expect(moveNew(join(folder, 'missing'), join(folder, 'target'))).rejects.toThrow(expect.objectContaining({ code: 'ENOENT' }))
        expect(existsSync(join(folder, 'target'))).toBe(false)
    })
})

// Another volume, when the repository is on one other than the temporary folder's.
const otherVolume = process.platform === 'win32' ? parse(process.cwd()).root !== parse(tmpdir()).root : statSync(process.cwd()).dev !== statSync(tmpdir()).dev

it.runIf(otherVolume)('copies nothing to another volume', async () => {
    const folder = folderIn(tmpdir())
    const there = folderIn(join(process.cwd(), 'test-results'))
    writeFileSync(join(folder, 'video'), 'video')
    await expect(moveNew(join(folder, 'video'), join(there, 'video'))).rejects.toThrow(expect.objectContaining({ code: 'EXDEV' }))
    expect(existsSync(join(folder, 'video'))).toBe(true)
})

describe('windowsMoveError', () => {
    it('says what each code of MoveFileExW means', () => {
        expect([80, 183, 17, 2, 3].map((code) => (windowsMoveError(code, 'a', 'b') as NodeJS.ErrnoException).code)).toEqual(['EEXIST', 'EEXIST', 'EXDEV', 'ENOENT', 'ENOENT'])
        expect(windowsMoveError(17, 'a', 'b').message).toBe('b is on another volume than a, which this does not copy')
        expect(windowsMoveError(2, 'a', 'b').message).toBe('Could not move a to b, since one of them is not there')
        expect(windowsMoveError(5, 'a', 'b').message).toBe('Could not move a to b: MoveFileExW failed with Windows error 5')
        expect(windowsMoveError(5, 'a', 'b')).not.toHaveProperty('code')
    })
})

describe('linuxMoveError', () => {
    it('says what each errno of renameat2 means', () => {
        expect([17, 18, 2].map((errno) => (linuxMoveError(errno, 'a', 'b') as NodeJS.ErrnoException).code)).toEqual(['EEXIST', 'EXDEV', 'ENOENT'])
        expect(linuxMoveError(22, 'a', 'b')).toMatchObject({ code: 'EINVAL', message: 'The file system of b cannot rename without the risk of replacing what is there, so a stayed where it was' })
        expect(linuxMoveError(13, 'a', 'b').message).toBe('Could not move a to b: renameat2 failed with errno 13')
        expect(linuxMoveError(13, 'a', 'b')).not.toHaveProperty('code')
    })
})

describe.runIf(process.platform === 'win32')('moveNew on Windows', () => {
    it('rejects with what koffi could not do, and with what Windows said', async () => {
        const failure = new Error('Cannot convert argument')
        const call = vi.spyOn(kernel32().MoveFileExW, 'async').mockImplementationOnce((...args: unknown[]) => (args.at(-1) as (error: Error) => void)(failure))
        await expect(moveNew('a', 'b')).rejects.toBe(failure)
        call.mockImplementationOnce((...args: unknown[]) => (args.at(-1) as (error: null, moved: number) => void)(null, 0))
        vi.spyOn(kernel32(), 'GetLastError').mockReturnValueOnce(5)
        await expect(moveNew('a', 'b')).rejects.toThrow('Could not move a to b: MoveFileExW failed with Windows error 5')
        expect(call).toHaveBeenCalledWith('a', 'b', 0, expect.any(Function))
    })
})
