import type { FSWatcher } from 'node:fs'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { watchModules } from './module-watch'

const folders: string[] = []
const watchers: FSWatcher[] = []

afterEach(() => {
    for (const watcher of watchers.splice(0)) watcher.close()
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true })
})

function modulesDir(): string {
    const folder = mkdtempSync(join(tmpdir(), 'rabbitdock-watch-'))
    folders.push(folder)
    return folder
}

describe('watchModules', () => {
    it('reports once which modules changed, after their files stop changing', async () => {
        const dir = modulesDir()
        const calls: string[][] = []
        watchers.push(watchModules(dir, (ids) => calls.push([...ids].sort()), 100))
        for (const id of ['finance', 'hello']) {
            mkdirSync(join(dir, id, 'nested'), { recursive: true })
            writeFileSync(join(dir, id, 'manifest.json'), '{}')
            writeFileSync(join(dir, id, 'nested', 'index.js'), '')
        }
        await vi.waitFor(() => expect(calls).toEqual([['finance', 'hello']]), { timeout: 5000 })
        // Quiet again, it reports the next change apart. Writing to a file that exists, two folders
        // down, leaves the folders as they were, so only a watch of the subfolders sees it.
        writeFileSync(join(dir, 'hello', 'nested', 'index.js'), 'changed')
        await vi.waitFor(() => expect(calls).toEqual([['finance', 'hello'], ['hello']]), { timeout: 5000 })
    })
})
