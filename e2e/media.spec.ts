import { expect, test, type Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { cp, mkdir, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { launchApp, userDataDir } from './app'
import { answerDialogs, dialogsShown } from './dialogs'

async function install(id: string) {
    await cp(join('out', 'modules', id), join(userDataDir(), 'modules', id), { recursive: true })
}

// A folder for a library, holding a video so that a test can see it stays.
async function libraryFolder(name: string): Promise<string> {
    const path = test.info().outputPath(name)
    await mkdir(path, { recursive: true })
    await writeFile(join(path, 'video.mp4'), 'a video')
    return path
}

async function openMedia(window: Page) {
    await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Media' }).click()
}

test('a module of the first contract runs beside Media, of the second, which asks for its library first', async () => {
    await install('finance')
    await install('media')
    const first = await libraryFolder('first')
    const second = await libraryFolder('second')
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Finance' }).click()
        await expect(window.getByRole('heading', { name: 'Which currency are your amounts in?' })).toBeVisible()
        await openMedia(window)
        const welcome = window.getByRole('region', { name: 'Where should the videos go?' })
        await expect(welcome).toContainText('Media keeps them in a folder of your choice, which it never deletes, not even when it is uninstalled.')

        // Closing the dialog changes nothing, and a folder of the app's profile, which an uninstall
        // or an import may delete, is refused, also through a link to it.
        const inProfile = join(userDataDir(), 'module-data', 'media')
        const link = test.info().outputPath('link-to-profile')
        await symlink(join(userDataDir(), 'module-data'), link, 'junction')
        await answerDialogs(app, { open: [null, inProfile, link, first, second] })
        await welcome.getByRole('button', { name: 'Choose a folder' }).click()
        await expect.poll(async () => (await dialogsShown(app)).open).toBe(1)
        await expect(welcome).toBeVisible()
        const refused = window.getByRole('alert')
        for (const path of [inProfile, link]) {
            await welcome.getByRole('button', { name: 'Choose a folder' }).click()
            await expect(refused).toHaveText(`Could not use that folder: ${path} is in the folder where RabbitDock keeps its own files, ${userDataDir()}, so choose a folder outside it`)
        }

        // A folder chosen becomes the library, whose button gets the focus that the welcome's had.
        await welcome.getByRole('button', { name: 'Choose a folder' }).click()
        const library = window.getByRole('region', { name: 'Library' })
        await expect(library).toContainText(first)
        await expect(refused).toHaveCount(0)
        await expect(library.getByRole('button', { name: 'Change folder' })).toBeFocused()
        await window.reload()
        await openMedia(window)
        await expect(library).toContainText(first)

        // Another folder only changes the setting, and the videos of the first stay.
        await library.getByRole('button', { name: 'Change folder' }).click()
        await expect(library).toContainText(second)
        await expect(library).toContainText('Changing the folder leaves the videos in this one where they are.')
        expect(await readFile(join(first, 'video.mp4'), 'utf8')).toBe('a video')

        // A folder that is gone, like a drive that is not connected, says so.
        await rm(second, { recursive: true })
        await window.reload()
        await openMedia(window)
        await expect(library).toContainText('This folder is not there, or its drive is not connected. Connect it, or choose another folder.')
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test("Media's library outlasts an import of its data and its uninstall, which takes its cache with it", async () => {
    await install('media')
    const folder = await libraryFolder('library')
    const exported = test.info().outputPath('media.rabbitdock')
    const cache = join(userDataDir(), 'module-cache', 'media')
    const data = join(userDataDir(), 'module-data', 'media')
    let app = await launchApp()
    try {
        let window = await app.firstWindow()
        await openMedia(window)
        await answerDialogs(app, { open: [folder], save: [exported] })
        await window.getByRole('button', { name: 'Choose a folder' }).click()
        await expect(window.getByRole('region', { name: 'Library' })).toContainText(folder)
        expect(existsSync(cache)).toBe(true)

        const settings = window.getByRole('dialog', { name: 'Settings' })
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await settings.getByRole('button', { name: 'Export Media' }).click()
        await expect(settings.getByRole('status')).toHaveText(/^Exported Media/)
        await answerDialogs(app, { open: [exported], message: [0] })
        await settings.getByRole('button', { name: 'Import Media' }).click()
        await expect(settings.getByRole('status')).toHaveText(/^Imported Media/)
        expect(await readFile(join(folder, 'video.mp4'), 'utf8')).toBe('a video')

        // Uninstalled with its data kept, its cache goes, and the library stays.
        await answerDialogs(app, { message: [0] })
        await settings.getByRole('button', { name: 'Uninstall Media' }).click()
        await expect(window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Media' })).toHaveCount(0)
        // The list of modules changes before the uninstall finishes removing the folders.
        await expect.poll(() => [existsSync(cache), existsSync(data)], { timeout: 15_000 }).toEqual([false, true])
        expect(await readFile(join(folder, 'video.mp4'), 'utf8')).toBe('a video')
        await app.close()

        // Installed again, it finds its library, and uninstalled with its data deleted, the library
        // still stays.
        await install('media')
        app = await launchApp()
        window = await app.firstWindow()
        await openMedia(window)
        await expect(window.getByRole('region', { name: 'Library' })).toContainText(folder)
        await answerDialogs(app, { message: [1] })
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await window.getByRole('dialog', { name: 'Settings' }).getByRole('button', { name: 'Uninstall Media' }).click()
        await expect(window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Media' })).toHaveCount(0)
        await expect.poll(() => [existsSync(cache), existsSync(data)], { timeout: 15_000 }).toEqual([false, false])
        expect(await readFile(join(folder, 'video.mp4'), 'utf8')).toBe('a video')
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})