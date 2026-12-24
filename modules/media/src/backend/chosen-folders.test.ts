import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, sep } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createChosenFolders } from './chosen-folders'

const folders: string[] = []

afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

// A folder by its real path, which the temporary folder of the system may not be.
function folder(): string {
    const path = realpathSync.native(mkdtempSync(join(tmpdir(), 'rabbitdock-chosen-')))
    folders.push(path)
    return path
}

const noteOf = (cacheDir: string) => join(cacheDir, 'chosen-folders.json')

// The folders of a computer where these were chosen before, which no test looks at.
function chosenBefore(platform: NodeJS.Platform, ...paths: string[]) {
    const cacheDir = folder()
    writeFileSync(noteOf(cacheDir), JSON.stringify(paths.map((path) => ({ folder: path, realPath: null }))))
    return createChosenFolders(cacheDir, platform)
}

describe('createChosenFolders', () => {
    it('has a folder once it is chosen, also after the app starts again, and no other', () => {
        const [cacheDir, library, second] = [folder(), folder(), folder()]
        const chosen = createChosenFolders(cacheDir)
        expect(chosen.has(library)).toBe(false)
        chosen.add(library)
        chosen.add(second)
        for (const { has } of [chosen, createChosenFolders(cacheDir)]) {
            expect([library, second].map(has)).toEqual([true, true])
            for (const other of [dirname(library), join(library, 'inner'), library + sep, `${library}2`]) expect(has(other), other).toBe(false)
        }
        // Another computer, or this one after an uninstall, has a cache of its own.
        expect(createChosenFolders(folder()).has(library)).toBe(false)
    })

    it('takes no other way to write a path for the folder chosen, wherever it leads', () => {
        const { has } = chosenBefore('win32', '\\\\nas\\videos\\', 'E:\\Videos')
        for (const path of ['\\\\nas\\videos\\', 'E:\\Videos']) expect(has(path), path).toBe(true)
        for (const path of ['\\\\nas\\videos', '//nas/videos/', '\\/nas\\videos\\', '\\\\nas\\videos\\old', '\\\\nas\\music\\', '\\\\nas.example.com\\videos\\', '\\\\nas@8080\\videos\\', '\\\\?\\UNC\\nas\\videos\\', '\\\\.\\UNC\\nas\\videos\\', '\\??\\UNC\\nas\\videos\\', '\\\\?\\GLOBALROOT\\Device\\Mup\\nas\\videos\\', 'file://nas/videos/', 'E:/Videos', 'E:\\Videos\\', '\\\\?\\E:\\Videos', 'E:Videos', 'Z:\\', '/net/nas/videos']) {
            expect(has(path), path).toBe(false)
        }
    })

    it('reads a path in any case on Windows alone, and only for the letters of ASCII', () => {
        const windows = chosenBefore('win32', '\\\\NAS\\Kinó')
        for (const path of ['\\\\nas\\kinó', '\\\\Nas\\KINó']) expect(windows.has(path), path).toBe(true)
        // Other letters that become the same as small ones, like the sign of the kelvin, are not.
        for (const path of ['\\\\nas\\KINÓ', '\\\\nas\\\u212ainó']) expect(windows.has(path), path).toBe(false)
        const linux = chosenBefore('linux', '/home/me/Videos')
        expect(['/home/me/Videos', '/home/me/videos'].map(linux.has)).toEqual([true, false])
    })

    it('notes where each folder led when it was chosen', () => {
        const [cacheDir, first, second] = [folder(), folder(), folder()]
        const link = join(folder(), 'link')
        const missing = join(folder(), 'missing')
        symlinkSync(first, link, 'junction')
        const noted = () => JSON.parse(readFileSync(noteOf(cacheDir), 'utf8')) as unknown
        const chosen = createChosenFolders(cacheDir)
        chosen.add(link)
        chosen.add(missing)
        expect(noted()).toEqual([{ folder: link, realPath: first }, { folder: missing, realPath: null }])
        // Chosen again, also after the app starts again, each has where it leads now.
        rmSync(link, { recursive: true })
        symlinkSync(second, link, 'junction')
        mkdirSync(missing)
        const later = createChosenFolders(cacheDir)
        later.add(link)
        later.add(missing)
        expect(noted()).toEqual([{ folder: link, realPath: second }, { folder: missing, realPath: missing }])
    })

    it('has the user choose again when its note is broken', () => {
        for (const broken of ['', '{"folder"', 'null', '[null]']) {
            const [cacheDir, library] = [folder(), folder()]
            writeFileSync(noteOf(cacheDir), broken)
            const chosen = createChosenFolders(cacheDir)
            expect(chosen.has(library), broken).toBe(false)
            chosen.add(library)
            expect(createChosenFolders(cacheDir).has(library), broken).toBe(true)
        }
    })
})
