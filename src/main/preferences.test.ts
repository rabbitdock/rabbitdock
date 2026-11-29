import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { THEMES } from '../shared/theme'
import { parsePreferences, readPreferences, writePreferences } from './preferences'

const folders: string[] = []

afterEach(() => {
    vi.restoreAllMocks()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function preferencesFile(): string {
    const folder = mkdtempSync(join(tmpdir(), 'rabbitdock-preferences-'))
    folders.push(folder)
    return join(folder, 'preferences.json')
}

describe('preferences', () => {
    it('follows the system until a theme is written, and reads back each one', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const file = preferencesFile()
        expect(readPreferences(file)).toEqual({ theme: 'system' })
        expect(warn).not.toHaveBeenCalled()
        for (const theme of THEMES) {
            writePreferences(file, { theme })
            expect(readPreferences(file)).toEqual({ theme })
        }
        expect(existsSync(`${file}.tmp`)).toBe(false)
        expect(readFileSync(file, 'utf8')).toBe('{\n    "theme": "dark"\n}\n')
    })

    it('falls back to the system theme for a file it cannot use, with a warning when it is not JSON', () => {
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
        const file = preferencesFile()
        for (const content of ['null', '"dark"', '{}', '{"theme":"blue"}', '{"theme":1}']) {
            writeFileSync(file, content)
            expect(readPreferences(file), content).toEqual({ theme: 'system' })
        }
        expect(warn).not.toHaveBeenCalled()
        writeFileSync(file, 'not json')
        expect(readPreferences(file)).toEqual({ theme: 'system' })
        expect(warn).toHaveBeenCalledOnce()
        expect(warn.mock.calls[0]![0]).toBe(`Could not read ${file}, so the app uses its default preferences:`)
    })

    it('reads the text of a preferences.json, and throws for text that is not JSON', () => {
        expect(parsePreferences('{ "theme": "light" }')).toEqual({ theme: 'light' })
        expect(parsePreferences('{ "theme": "blue" }')).toEqual({ theme: 'system' })
        expect(parsePreferences('null')).toEqual({ theme: 'system' })
        expect(() => parsePreferences('not json')).toThrow(SyntaxError)
    })
})
