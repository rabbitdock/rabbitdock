import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { packageFileName, packModule, unpackModule } from './module-package.mts'

const folders: string[] = []

afterEach(() => {
    vi.useRealTimers()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

const manifest = { id: 'finance', name: 'Finance', description: 'Money.', version: '0.2.0', contract: 1, cssPrefix: 'fin' }

// A folder like the one a module's build writes, with these files besides the manifest.
function built(files: Record<string, string>): string {
    const dir = mkdtempSync(join(tmpdir(), 'rabbitdock-package-'))
    folders.push(dir)
    writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest))
    for (const [name, content] of Object.entries(files)) writeFileSync(join(dir, name), content)
    return dir
}

describe('packModule', () => {
    it('packs the files a build writes, with the manifest it checked', async () => {
        const dir = built({ 'index.js': 'code', 'index.css': 'style', 'backend.cjs': 'backend', 'icon.svg': '<svg/>' })
        const { manifest: packed, content } = await packModule(dir)
        expect(packed).toEqual(manifest)
        const files = unzipSync(content)
        expect(Object.keys(files).toSorted()).toEqual(['backend.cjs', 'icon.svg', 'index.css', 'index.js', 'manifest.json'])
        expect(strFromU8(files['index.js']!)).toBe('code')
        expect(Object.keys(unzipSync((await packModule(built({ 'index.js': '', 'index.css': '' }))).content)).toSorted()).toEqual(['index.css', 'index.js', 'manifest.json'])
    })

    it('packs the same build into the same bytes at any time', async () => {
        const dir = built({ 'index.js': 'code', 'index.css': 'style' })
        vi.useFakeTimers({ now: new Date(2026, 10, 29, 10, 0, 0) })
        const first = (await packModule(dir)).content
        vi.setSystemTime(new Date(2027, 0, 1, 12, 30, 0))
        expect((await packModule(dir)).content).toEqual(first)
    })

    it('refuses a build that lacks a file the app needs or holds anything else', async () => {
        await expect(packModule(built({ 'index.js': '' }))).rejects.toThrow(/lacks index\.css$/)
        await expect(packModule(built({}))).rejects.toThrow(/lacks index\.js, index\.css$/)
        await expect(packModule(built({ 'index.js': '', 'index.css': '', 'b.txt': '', 'a.txt': '' }))).rejects.toThrow(/holds a\.txt, b\.txt, which/)
        await expect(packModule(built({ 'index.js': '', 'index.css': '', 'notes.txt': '' }))).rejects.toThrow(/holds notes\.txt, which a module's package cannot have$/)
        const withFolder = built({ 'index.js': '', 'index.css': '' })
        mkdirSync(join(withFolder, 'assets'))
        await expect(packModule(withFolder)).rejects.toThrow(/holds assets\/, which/)
        const withFolderNamedLikeAFile = built({ 'index.js': '' })
        mkdirSync(join(withFolderNamedLikeAFile, 'index.css'))
        await expect(packModule(withFolderNamedLikeAFile)).rejects.toThrow(/holds index\.css\/, which/)
        const broken = built({ 'index.js': '', 'index.css': '' })
        writeFileSync(join(broken, 'manifest.json'), JSON.stringify({ ...manifest, version: 'one' }))
        await expect(packModule(broken)).rejects.toThrow('the version must look like 1.2.3')
    })

    it('packs what unpackModule opens again', async () => {
        const { content } = await packModule(built({ 'index.js': 'code', 'index.css': 'style', 'icon.svg': '<svg/>' }))
        const { manifest: unpacked, files } = unpackModule(content)
        expect(unpacked).toEqual(manifest)
        expect([...files.keys()].toSorted()).toEqual(['icon.svg', 'index.css', 'index.js', 'manifest.json'])
        expect(strFromU8(files.get('index.css')!)).toBe('style')
    })

    it("names the package after the module's id and version", () => {
        expect(packageFileName({ ...manifest })).toBe('finance-0.2.0.rabbitdock-module')
    })
})

describe('unpackModule', () => {
    const zipped = (files: Record<string, string>) => zipSync(Object.fromEntries(Object.entries(files).map(([name, content]) => [name, strToU8(content)])))
    const valid = { 'manifest.json': JSON.stringify(manifest), 'index.js': '', 'index.css': '' }

    it('refuses what is not a package of a module', () => {
        expect(() => unpackModule(strToU8('not a zip'))).toThrow('invalid zip data')
        expect(() => unpackModule(zipped({ 'manifest.json': JSON.stringify(manifest), 'index.js': '' }))).toThrow('The package lacks index.css')
        expect(() => unpackModule(zipped({ ...valid, 'assets/logo.png': '' }))).toThrow("The package holds assets/logo.png, which a module's package cannot have")
        expect(() => unpackModule(zipped({ ...valid, 'manifest.json': JSON.stringify({ ...manifest, contract: 3 }) }))).toThrow('the contract must be 1 or 2')
    })
})
