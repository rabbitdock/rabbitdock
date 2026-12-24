import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { cp, mkdir, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { launchApp, userDataDir } from './app'
import { answerDialogs, dialogsShown } from './dialogs'

// Media's library, from the page, with more items than a page holds, which the test notes in Media's
// database itself, since each of them would take a download. The sizes have the decimals of the
// regional format of the system that runs the tests.

interface Item {
    title: string
    channel?: string
    kind?: 'video' | 'audio'
    duration?: number
    height?: number
    size?: number
}

async function openMedia(window: Page) {
    await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Media' }).click()
}

// Media with a library of these items, the last of them the newest, each with a file in the folder.
// The app can be prepared before Media opens.
async function withItems(items: Item[], prepare = async (_app: ElectronApplication) => {}) {
    await cp(join('out', 'modules', 'media'), join(userDataDir(), 'modules', 'media'), { recursive: true })
    const library = test.info().outputPath('Videos')
    await mkdir(library, { recursive: true })
    let app = await launchApp()
    try {
        const window = await app.firstWindow()
        await answerDialogs(app, { open: [library] })
        await openMedia(window)
        await window.getByRole('button', { name: 'Choose a folder' }).click()
        await expect(window.getByRole('region', { name: 'Library' })).toContainText('No videos yet. What you download shows here.')
    } finally {
        await app.close()
    }
    const database = new DatabaseSync(join(userDataDir(), 'module-data', 'media', 'data.sqlite'))
    const insert = database.prepare(`INSERT INTO downloads (path, url, title, channel, video_id, format, size, sha256, downloaded_at, duration, height, kind)
        VALUES (?, 'https://example.com/ok', ?, ?, ?, '18', ?, 'abc', ?, ?, ?, ?)`)
    database.exec('BEGIN')
    for (const [index, { title, channel = 'jawed', kind = 'video', duration = 60, height = 240, size = 1_000_000 }] of items.entries()) {
        const path = join(library, `${index}.mp4`)
        insert.run(path, title, channel, String(index), size, new Date(Date.UTC(2026, 0, 1, 12, index)).toISOString(), duration, kind === 'audio' ? null : height, kind)
        await writeFile(path, title)
    }
    database.exec('COMMIT')
    database.close()
    app = await launchApp()
    const window = await app.firstWindow()
    await prepare(app)
    await openMedia(window)
    return { app, window, library }
}

// Keeps what Media finds of the files from the page, like a drive that takes long to answer, until
// releaseFiles. The main process hands the page each event of a backend, see src/main/index.ts.
async function holdFiles(app: ElectronApplication) {
    await app.evaluate(({ BrowserWindow }) => {
        const contents = BrowserWindow.getAllWindows()[0]!.webContents
        const send = contents.send.bind(contents)
        const held: Parameters<typeof send>[] = []
        contents.send = (...message) => {
            if (message[2] === 'files') held.push(message)
            else send(...message)
        }
        const releaseFiles = () => {
            contents.send = send
            for (const message of held.splice(0)) send(...message)
        }
        Object.assign(globalThis, { releaseFiles })
    })
}
const releaseFiles = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { releaseFiles(): void }).releaseFiles())

test('the library lists what was downloaded a page at a time, and finds it by its words and by each column', async () => {
    const { app, window } = await withItems([
        { title: 'Café da manhã', channel: 'Cozinha', kind: 'audio', duration: 3725, size: 5_000_000 },
        ...Array.from({ length: 128 }, (_, index) => ({ title: `Video ${index + 1}` })),
        { title: 'The longest', channel: 'Outro canal', duration: 36_000, height: 1080, size: 2_000_000_000 },
    ])
    try {
        const library = window.getByRole('region', { name: 'Library' })
        const rows = library.getByRole('table').getByRole('row')
        const titles = async (count: number) => (await rows.allInnerTexts()).slice(1, count + 1).map((text) => text.split('\n')[0]!.trim())
        await expect(library).toContainText(/129 videos, 1 audio file, 2[.,]1 GB/)
        // The last download first, a hundred of them, and the header.
        await expect(rows).toHaveCount(101)
        await expect(rows.nth(1)).toHaveText(/^The longestOutro canal10:00:001080p2[.,]0 GB/)
        expect(await titles(3)).toEqual(['The longest', 'Video 128', 'Video 127'])
        await expect(library.getByRole('columnheader', { name: 'Downloaded' })).toHaveAttribute('aria-sort', 'descending')

        // The rest is on the second page, where the button keeps the focus at the end of them, and the
        // list starts in view again.
        const pages = library.getByRole('navigation', { name: 'Pages of the library' })
        await expect(pages).toContainText('1 to 100 of 130')
        await expect(pages.getByRole('button', { name: 'Previous' })).toBeDisabled()
        await pages.getByRole('button', { name: 'Next' }).click()
        await expect(pages).toContainText('101 to 130 of 130')
        await expect(rows).toHaveCount(31)
        await expect(rows.last()).toHaveText(/^Café da manhãCozinha1:02:05Audio5[.,]0 MB/)
        await expect(pages.getByRole('button', { name: 'Next' })).toBeDisabled()
        await expect(pages.getByRole('button', { name: 'Next' })).toBeFocused()
        await expect(library.getByRole('heading', { name: 'Library' })).toBeInViewport()

        // A search goes through every page, without minding case or accents, in the title and in the
        // channel, and starts at its first page.
        const search = library.getByRole('searchbox', { name: 'Search by title or channel' })
        await search.fill('CAFE cozinha')
        await expect(library).toContainText('1 of 130 found')
        await expect(rows).toHaveCount(2)
        await expect(pages).toHaveCount(0)
        await search.fill('nada')
        await expect(library).toContainText('Nothing in the library has these words in its title or channel.')
        await search.fill('video')
        await expect(pages).toContainText('1 to 100 of 128')
        await search.fill('')
        await expect(library).toContainText('129 videos, 1 audio file')

        // Each column puts what one looks for first, and turns around on a second click.
        const header = (name: string) => library.getByRole('columnheader', { name }).getByRole('button')
        await pages.getByRole('button', { name: 'Next' }).click()
        await header('Title').click()
        await expect(pages).toContainText('1 to 100 of 130')
        expect(await titles(4)).toEqual(['Café da manhã', 'The longest', 'Video 1', 'Video 2'])
        await expect(library.getByRole('columnheader', { name: 'Title' })).toHaveAttribute('aria-sort', 'ascending')
        await header('Title').press('Enter')
        expect(await titles(2)).toEqual(['Video 128', 'Video 127'])
        await header('Size').click()
        expect(await titles(3)).toEqual(['The longest', 'Café da manhã', 'Video 128'])
        await header('Quality').click()
        expect(await titles(2)).toEqual(['The longest', 'Video 128'])
        await header('Quality').click()
        expect(await titles(2)).toEqual(['Café da manhã', 'Video 128'])
        await header('Length').click()
        expect(await titles(3)).toEqual(['The longest', 'Café da manhã', 'Video 128'])
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('the library keeps every item whose file it does not find, and tells a file that is gone from a folder that is', async () => {
    const { app, window, library: folder } = await withItems([{ title: 'First' }, { title: 'Second' }, { title: 'Third' }])
    try {
        const library = window.getByRole('region', { name: 'Library' })
        const rows = library.getByRole('table').getByRole('row')
        const notice = library.getByRole('status')
        // Another program may have the folder open for a moment as it moves, like an antivirus.
        const move = (from: string, to: string) => expect.poll(() => rename(from, to).then(() => true, () => false)).toBe(true)
        // The window hears that it is used again, which is when Media looks for the files.
        const useAgain = () => window.evaluate("void window.dispatchEvent(new Event('focus'))")
        await expect(rows).toHaveCount(4)
        await expect(library).not.toContainText('Not found')

        await rm(join(folder, '1.mp4'))
        await useAgain()
        await expect(rows.nth(2)).toHaveText(new RegExp(`^SecondjawedNot found in ${folder.replaceAll(/[\\^$.*+?()[\]{}|]/g, '\\$&')}`))
        await expect(library.getByText('Not found in')).toHaveCount(1)
        await expect(notice).toHaveCount(0)

        // Without its folder nothing tells what became of a file, so none of them is missing.
        const elsewhere = `${folder} elsewhere`
        await move(folder, elsewhere)
        await useAgain()
        await expect(notice).toHaveText(`Media cannot reach ${folder}, so its 3 items are out of reach for now. They stay in the library. Connect its drive, or choose another folder.`)
        await expect(library.getByText('Out of reach', { exact: true })).toHaveCount(3)
        await expect(library.getByText('Not found in')).toHaveCount(0)
        await expect(rows).toHaveCount(4)

        // Nor does another folder in its place, like that of a drive that is not mounted.
        await mkdir(folder)
        await useAgain()
        await expect(notice).toHaveText(`${folder} has none of its 3 items now. They were moved or deleted, or another drive is in its place. They stay in the library.`)
        await expect(library.getByText('Out of reach', { exact: true })).toHaveCount(3)
        await expect(library.getByText('Not found in')).toHaveCount(0)

        // Back in its place, it says again which file is gone, also after the page opens again.
        await rm(folder, { recursive: true })
        await move(elsewhere, folder)
        await useAgain()
        await expect(library.getByText('Not found in')).toHaveCount(1)
        await expect(notice).toHaveCount(0)
        await window.reload()
        await openMedia(window)
        await expect(library.getByText('Not found in')).toHaveCount(1)
        await expect(rows).toHaveCount(4)

        // The videos of the folder before stay in the list when another one is chosen.
        const other = test.info().outputPath('Others')
        await mkdir(other)
        await answerDialogs(app, { open: [other] })
        await window.getByRole('button', { name: 'Media settings' }).click()
        const settings = window.getByRole('dialog', { name: 'Media settings' })
        await settings.getByRole('button', { name: 'Change folder' }).click()
        await expect(settings).toContainText(other)
        await settings.getByRole('button', { name: 'Done' }).click()
        await expect(rows).toHaveCount(4)
        await expect(library.getByText('Not found in')).toHaveCount(1)
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('an item says that its file was not checked yet until its folder answers', async () => {
    const { app, window, library: folder } = await withItems([{ title: 'First' }, { title: 'Second' }], holdFiles)
    try {
        const library = window.getByRole('region', { name: 'Library' })
        const rows = library.getByRole('table').getByRole('row')
        await expect(rows).toHaveText([/^TitleLength/, /^Secondjawed · Not checked yet1:00240p/, /^Firstjawed · Not checked yet1:00240p/])
        const height = async () => (await rows.nth(1).boundingBox())!.height
        const before = await height()
        // The file goes while nothing was said of it, and the one that stays keeps the height of its row.
        await rm(join(folder, '0.mp4'))
        await releaseFiles(app)
        await expect(rows.nth(1)).toHaveText(/^Secondjawed1:00240p/)
        expect(await height()).toBe(before)
        await expect(library.getByText('Not checked yet')).toHaveCount(0)
        await window.evaluate("void window.dispatchEvent(new Event('focus'))")
        await expect(library.getByText('Not found in')).toHaveCount(1)
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})

test('the folders that came with the data of another computer are left alone until the user chooses them here', async () => {
    const { app: before, library: folder } = await withItems([{ title: 'First' }, { title: 'Second' }, { title: 'Third' }])
    await before.close()
    // The cache, which no data brings, is where Media notes the folders chosen.
    await rm(join(userDataDir(), 'module-cache', 'media'), { recursive: true })
    await rm(join(folder, '1.mp4'))
    // The last one went to a computer whose name none can have.
    const elsewhere = '\\\\rabbitdock.invalid\\media\\videos'
    const database = new DatabaseSync(join(userDataDir(), 'module-data', 'media', 'data.sqlite'))
    database.prepare("UPDATE downloads SET path = ? WHERE title = 'Third'").run(`${elsewhere}\\2.mp4`)
    database.close()
    const app = await launchApp()
    try {
        const window = await app.firstWindow()
        await openMedia(window)
        const library = window.getByRole('region', { name: 'Library' })
        const notices = library.getByRole('status')
        const ofElsewhere = `Media looks at ${elsewhere} only once you choose it on this computer, so its only item is out of reach until then. It stays in the library.`
        await expect(notices).toHaveText([
            `Media looks at ${folder} only once you choose it on this computer, so its 2 items are out of reach until then. They stay in the library. Choose it again, or another folder.`,
            ofElsewhere,
        ])
        await expect(library.getByText('Out of reach', { exact: true })).toHaveCount(3)
        await expect(library.getByText('Not found in')).toHaveCount(0)
        // The dialog is not told of the folder either, since it would look there too.
        await answerDialogs(app, { open: [folder] })
        await library.getByRole('button', { name: 'Change folder' }).click()
        await expect(notices).toHaveText([ofElsewhere])
        expect((await dialogsShown(app)).starts).toEqual([null])
        await expect(library.getByText('Not found in')).toHaveCount(1)
        await expect(library.getByText('Out of reach', { exact: true })).toHaveCount(1)
        expect(await window.pageErrors()).toEqual([])
    } finally {
        await app.close()
    }
})
