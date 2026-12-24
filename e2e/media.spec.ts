import { expect, test, type Page } from '@playwright/test'
import { existsSync } from 'node:fs'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { cp, mkdir, readFile, rename, rm, symlink, writeFile } from 'node:fs/promises'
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

// Media's own settings, apart from the app's, with the folder and the tools.
async function openSettings(window: Page) {
    await window.getByRole('button', { name: 'Media settings' }).click()
    return window.getByRole('dialog', { name: 'Media settings' })
}

async function expectLibrary(window: Page, folder: string) {
    const settings = await openSettings(window)
    await expect(settings.getByRole('region', { name: 'Library folder' })).toContainText(folder)
    await settings.getByRole('button', { name: 'Done' }).click()
    await expect(settings).toBeHidden()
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
            await expect(refused).toHaveText(`Could not use that folder. ${path} is in the folder where RabbitDock keeps its own files, ${userDataDir()}, so choose a folder outside it`)
        }

        // A folder chosen becomes the library, and the settings, where it is from then on, get the
        // focus that the welcome's button had.
        await welcome.getByRole('button', { name: 'Choose a folder' }).click()
        const library = window.getByRole('region', { name: 'Library' })
        await expect(library).toContainText('No videos yet. What you download shows here.')
        await expect(refused).toHaveCount(0)
        await expect(window.getByRole('button', { name: 'Media settings' })).toBeFocused()
        // Without the tools, the button that installs them comes in place of the address.
        const download = window.getByRole('region', { name: 'Download' })
        await expect(download.getByRole('button', { name: 'Install tools' })).toBeEnabled()
        await expect(download.getByLabel('Video address')).toHaveCount(0)
        await window.reload()
        await openMedia(window)
        await expectLibrary(window, first)

        // Another folder only changes the setting, and the videos of the first stay. One that is
        // refused says so where it was chosen.
        await answerDialogs(app, { open: [inProfile, second] })
        const settings = await openSettings(window)
        const folder = settings.getByRole('region', { name: 'Library folder' })
        await expect(folder).toContainText('Changing the folder leaves the videos in this one where they are.')
        await folder.getByRole('button', { name: 'Change folder' }).click()
        await expect(folder.getByRole('alert')).toContainText(`Could not use that folder. ${inProfile} is in the folder where RabbitDock keeps its own files`)
        await folder.getByRole('button', { name: 'Change folder' }).click()
        await expect(folder).toContainText(second)
        await expect(folder.getByRole('alert')).toHaveCount(0)
        await window.keyboard.press('Escape')
        await expect(settings).toBeHidden()
        expect(await readFile(join(first, 'video.mp4'), 'utf8')).toBe('a video')

        // A folder that is gone, like a drive that is not connected, says so where the videos show,
        // with the button that chooses another.
        await rm(second, { recursive: true })
        await window.reload()
        await openMedia(window)
        await expect(library.getByRole('status')).toHaveText(`Media cannot reach ${second}. Connect its drive, or choose another folder.`)
        await answerDialogs(app, { open: [first] })
        await library.getByRole('button', { name: 'Change folder' }).click()
        await expect(library.getByRole('status')).toHaveCount(0)
        await expect(window.getByRole('button', { name: 'Media settings' })).toBeFocused()
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('Media checks the whole address of a video, with every tool in its place', async () => {
    await install('media')
    // The tools as an update left them, whose files went missing since.
    for (const tool of ['yt-dlp', 'ffmpeg', 'deno']) {
        const dir = join(userDataDir(), 'module-cache', 'media', 'tools', tool)
        await mkdir(dir, { recursive: true })
        await writeFile(join(dir, 'tool.json'), JSON.stringify({ version: '1.0', sha256: 'a'.repeat(64) }))
    }
    const folder = await libraryFolder('library')
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await openMedia(window)
        await answerDialogs(app, { open: [folder] })
        await window.getByRole('button', { name: 'Choose a folder' }).click()
        // An address is checked only once there is one, and editing it drops what was said of the one
        // before.
        const download = window.getByRole('region', { name: 'Download' })
        const address = download.getByLabel('Video address')
        await expect(download.getByRole('button', { name: 'Check' })).toBeDisabled()
        await address.fill('youtube.com/watch?v=jNQXAC9IVRw')
        await download.getByRole('button', { name: 'Check' }).click()
        await expect(download.getByRole('alert')).toHaveText('Write the whole address of a video, starting with https://')
        await expect(address).toHaveAccessibleDescription('Write the whole address of a video, starting with https://')
        await address.fill('https://www.youtube.com/watch?v=jNQXAC9IVRw')
        await expect(download.getByRole('alert')).toHaveCount(0)
        await address.press('Enter')
        await expect(download.getByRole('alert')).toHaveText("Install the tools first, in Media's settings")
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test("Media's tools say their versions, and an update that fails keeps them, saying why", async () => {
    await install('media')
    const folder = await libraryFolder('library')
    // A tool installed before, whose version the page reads.
    const deno = join(userDataDir(), 'module-cache', 'media', 'tools', 'deno')
    await mkdir(deno, { recursive: true })
    await writeFile(join(deno, 'tool.json'), JSON.stringify({ version: '2.9.8', sha256: 'a'.repeat(64) }))
    // GitHub's API, which answers that it is busy.
    const server = createServer((_request, response) => {
        response.writeHead(503)
        response.end('busy')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    const app = await launchApp({ env: { RABBITDOCK_GITHUB_API: api } })
    try {
        const window = await app.firstWindow()
        await openMedia(window)
        await answerDialogs(app, { open: [folder] })
        await window.getByRole('button', { name: 'Choose a folder' }).click()
        // Deno, installed before, keeps its version, and the others are not installed yet.
        const failures = [
            ...['yt-dlp/yt-dlp', 'yt-dlp/FFmpeg-Builds'].map((repo, index) => `Could not install ${['yt-dlp', 'FFmpeg and FFprobe'][index]}. ${api}/repos/${repo}/releases/latest answered 503`),
            `Could not update Deno, so the version before stays. ${api}/repos/denoland/deno/releases/latest answered 503`,
        ]
        // Without every tool, the page installs them where the address goes.
        const download = window.getByRole('region', { name: 'Download' })
        await download.getByRole('button', { name: 'Install tools' }).click()
        await expect(download.getByRole('alert')).toHaveText(failures)
        await expect(download.getByRole('button', { name: 'Install tools' })).toBeEnabled()

        const tools = (await openSettings(window)).getByRole('region', { name: 'Tools' })
        await expect(tools.getByRole('row')).toHaveText(['ToolVersionLicense', 'yt-dlpNot installedGPL 3.0 or later', 'FFmpeg and FFprobeNot installedGPL 3.0 or later', 'Deno2.9.8MIT'])
        await expect(tools).toContainText("Downloaded from each project's own releases, checked against the checksums they publish, and kept out of backups.")
        await tools.getByRole('button', { name: 'Update tools' }).click()
        await expect(tools.getByRole('alert')).toHaveText(failures)
        await expect(tools.getByRole('button', { name: 'Update tools' })).toBeEnabled()
        await expect(tools.getByRole('row').nth(3)).toHaveText('Deno2.9.8MIT')
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
        server.close()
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
        await expectLibrary(window, folder)
        expect(existsSync(cache)).toBe(true)

        const settings = window.getByRole('dialog', { name: 'Settings' })
        await window.getByRole('button', { name: 'Settings', exact: true }).click()
        await settings.getByRole('button', { name: 'Export Media' }).click()
        await expect(settings.getByRole('status')).toHaveText(/^Exported Media/)
        await answerDialogs(app, { open: [exported], message: [0] })
        await settings.getByRole('button', { name: 'Import Media' }).click()
        await expect(settings.getByRole('status')).toHaveText(/^Imported Media/)
        expect(await readFile(join(folder, 'video.mp4'), 'utf8')).toBe('a video')

        // Media still looks at the library, chosen on this computer before, which the folder being
        // gone for a while tells. Another program may have it open for a moment, like an antivirus.
        const move = (from: string, to: string) => expect.poll(() => rename(from, to).then(() => true, () => false)).toBe(true)
        await move(folder, `${folder} elsewhere`)
        await window.reload()
        await openMedia(window)
        const library = window.getByRole('region', { name: 'Library' })
        await expect(library.getByRole('status')).toHaveText(`Media cannot reach ${folder}. Connect its drive, or choose another folder.`)
        await move(`${folder} elsewhere`, folder)
        await window.getByRole('button', { name: 'Settings', exact: true }).click()

        // Uninstalled with its data kept, its cache goes, and the library stays.
        await answerDialogs(app, { message: [0] })
        await settings.getByRole('button', { name: 'Uninstall Media' }).click()
        await expect(window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Media' })).toHaveCount(0)
        // The list of modules changes before the uninstall finishes removing the folders.
        await expect.poll(() => [existsSync(cache), existsSync(data)], { timeout: 15_000 }).toEqual([false, true])
        expect(await readFile(join(folder, 'video.mp4'), 'utf8')).toBe('a video')
        await app.close()

        // Installed again, it knows its library, and looks at it once the user chooses it again, since
        // the cache said that it was chosen here. Uninstalled with its data deleted, the library still
        // stays.
        await install('media')
        app = await launchApp()
        window = await app.firstWindow()
        await openMedia(window)
        const again = window.getByRole('region', { name: 'Library' })
        await expect(again.getByRole('status')).toHaveText(`Media looks at ${folder} only once you choose it on this computer. Choose it again, or another folder.`)
        await answerDialogs(app, { open: [folder], message: [1] })
        await again.getByRole('button', { name: 'Change folder' }).click()
        await expect(again.getByRole('status')).toHaveCount(0)
        await expectLibrary(window, folder)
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