import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createComputers } from './computers'

const folders: string[] = []

afterEach(() => {
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function cacheDir(): string {
    const path = mkdtempSync(join(tmpdir(), 'rabbitdock-computers-'))
    folders.push(path)
    return path
}

describe('createComputers', () => {
    it('lets Media look at any path of this computer, and notes none', () => {
        const dir = cacheDir()
        const computers = createComputers(dir)
        for (const path of ['E:\\Videos', 'e:/Videos', 'C:\\a\\\\nas\\videos', '/home/me/Videos', '/home//me']) {
            expect(computers.mayLookAt(path), path).toBe(true)
            computers.choose(path)
        }
        expect(readdirSync(dir)).toEqual([])
    })

    it('lets it look at another computer once a folder there is chosen, also after the app starts again', () => {
        const dir = cacheDir()
        const computers = createComputers(dir)
        expect(computers.mayLookAt('\\\\nas\\videos')).toBe(false)
        computers.choose('\\\\NAS\\Videos')
        computers.choose('\\\\192.0.2.9\\videos')
        for (const { mayLookAt } of [computers, createComputers(dir)]) {
            for (const path of ['\\\\nas\\videos', '\\\\Nas\\old\\music', '//nas/videos', '/\\nas/videos', '\\\\192.0.2.9\\old']) expect(mayLookAt(path), path).toBe(true)
            for (const path of ['\\\\nas2\\videos', '\\\\n\\videos', '\\\\nas.example.com\\videos', '\\\\nas@80\\videos', '//example.com/videos']) expect(mayLookAt(path), path).toBe(false)
        }
        // In small letters, whichever way the user wrote it.
        expect(JSON.parse(readFileSync(join(dir, 'computers.json'), 'utf8'))).toEqual(['\\\\nas', '\\\\192.0.2.9'])
        // Another computer, or this one after an uninstall, has a cache of its own.
        expect(createComputers(cacheDir()).mayLookAt('\\\\nas\\videos')).toBe(false)
    })

    it('takes a path without the name of a computer only as it was chosen', () => {
        const { choose, mayLookAt } = createComputers(cacheDir())
        choose('\\\\nas\\videos')
        choose('\\\\?\\C:\\Videos')
        expect(mayLookAt('\\\\?\\c:\\videos')).toBe(true)
        for (const path of ['\\\\?\\C:\\Other', '\\\\?\\UNC\\nas\\videos', '\\\\?\\UNC\\\\nas\\videos', '\\\\.\\UNC\\nas\\videos', '\\\\.\\pipe\\nas']) expect(mayLookAt(path), path).toBe(false)
        // Nor any other form, which something that reads paths its own way could take for one there.
        for (const path of ['\\??\\UNC\\nas\\videos', '/??/UNC/nas/videos', '\\nas\\videos', 'file://nas/videos', 'nas']) expect(mayLookAt(path), path).toBe(false)
    })

    it('has the user choose again when its note is broken', () => {
        const dir = cacheDir()
        writeFileSync(join(dir, 'computers.json'), '')
        const computers = createComputers(dir)
        expect(computers.mayLookAt('\\\\nas\\videos')).toBe(false)
        computers.choose('\\\\nas\\videos')
        expect(createComputers(dir).mayLookAt('\\\\nas\\videos')).toBe(true)
    })
})
