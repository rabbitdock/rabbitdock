import { expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { chmod, cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { toolSource, TOOLS } from '../modules/media/src/tools'
import { launchApp, userDataDir } from './app'
import { answerDialogs } from './dialogs'

// Media's downloads, from the page. A download that waited for the library since before the app
// started needs no tool to go on, while the rest needs yt-dlp, which a script plays on Linux, see
// FAKE_YT_DLP. On Windows a tool has to be an executable of its own, so there the unit tests of
// downloads.ts, with the app's spawn, and a run with the real tools cover it.

const cacheDir = () => join(userDataDir(), 'module-cache', 'media')

async function start(): Promise<{ app: ElectronApplication; window: Page; library: string }> {
    await cp(join('out', 'modules', 'media'), join(userDataDir(), 'modules', 'media'), { recursive: true })
    const library = test.info().outputPath('Videos')
    await mkdir(library, { recursive: true })
    const app = await launchApp()
    const window = await app.firstWindow()
    await answerDialogs(app, { open: [library] })
    await window.getByRole('navigation', { name: 'Modules' }).getByRole('button', { name: 'Media' }).click()
    await window.getByRole('button', { name: 'Choose a folder' }).click()
    await expect(window.getByRole('region', { name: 'Library' })).toContainText('No videos yet. What you download shows here.')
    return { app, window, library }
}

// A download whose file waits in the cache, as one whose library was gone left it.
async function waitingDownload(id: string, title: string, reason: string) {
    const dir = join(cacheDir(), 'downloads', id)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'media.mp4'), `video ${id}`)
    await writeFile(join(dir, 'download.json'), JSON.stringify({ id, url: 'https://example.com/ok', title, channel: 'jawed', videoId: 'jNQXAC9IVRw', format: '18', height: 360, file: 'media.mp4', reason }))
}

test('a download that waits for the library goes into it on another try, or is discarded', async () => {
    await waitingDownload('first', 'Me at the zoo', 'There is no folder at E:\\Videos, so connect its drive or choose the library again')
    await waitingDownload('second', 'Another video', 'There is no folder at E:\\Videos, so connect its drive or choose the library again')
    const { app, window, library } = await start()
    try {
        const download = window.getByRole('region', { name: 'Download' })
        const waiting = download.getByRole('list', { name: 'Waiting for the library' })
        await expect(waiting.getByRole('listitem')).toHaveText([/^Me at the zooThere is no folder at E:\\Videos/, /^Another videoThere is no folder at E:\\Videos/])
        await waiting.getByRole('listitem').filter({ hasText: 'Me at the zoo' }).getByRole('button', { name: 'Try again' }).click()
        await expect(download.getByRole('status')).toHaveText('Saved Me at the zoo [jNQXAC9IVRw] 360p.mp4 in the library.')
        expect(await readFile(join(library, 'Me at the zoo [jNQXAC9IVRw] 360p.mp4'), 'utf8')).toBe('video first')
        // The library lists it as it arrives, without the length, which its journal did not have.
        const items = window.getByRole('region', { name: 'Library' }).getByRole('row')
        await expect(items).toHaveCount(2)
        await expect(items.nth(1)).toHaveText(/^Me at the zoojawed360p11 bytes/)
        await waiting.getByRole('button', { name: 'Discard' }).click()
        await expect(waiting).toHaveCount(0)
        expect(await readdir(join(cacheDir(), 'downloads'))).toEqual([])
    } finally {
        await app.close()
    }
})

// Plays yt-dlp for the page, see downloads.test.ts for the downloads. It answers a check with a
// video of 1080p and an audio, and a download as the path of the URL says, ok, hang or fail.
const FAKE_YT_DLP = `import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
const args = process.argv.slice(2)
if (args.includes('--dump-single-json')) {
    process.stdout.write(JSON.stringify({ id: 'jNQXAC9IVRw', extractor_key: 'Youtube', title: 'Me at the zoo', channel: 'jawed', channel_id: 'UC4QobU6STFB0P71PMvOGN5A', upload_date: '20050424', duration: 19, formats: [
        { format_id: '137', ext: 'mp4', vcodec: 'avc1.640028', acodec: 'none', height: 1080, tbr: 2500 },
        { format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 129 },
    ] }))
    process.exit(0)
}
const value = (flag) => args[args.indexOf(flag) + 1]
const mode = new URL(args.at(-1)).pathname.slice(1)
if (mode === 'fail') {
    console.error('ERROR: [youtube] x: Video unavailable')
    process.exit(1)
}
for (const format of [...value('-f').matchAll(/format_id='([^']+)'/g)].map((match) => match[1])) console.log('rabbitdock-download ' + format + ' 50 100 NA 2500000 65')
if (mode === 'hang') setInterval(() => {}, 1000)
else {
    const file = join(value('-P'), 'media.mp4')
    writeFileSync(file, 'video of ' + mode)
    console.log('rabbitdock-file ' + JSON.stringify(file))
}
`

// The tools in Media's cache, with the fake yt-dlp, which the shell starts with Node.
async function fakeTools() {
    const tools = join(cacheDir(), 'tools')
    for (const { id } of TOOLS) {
        for (const { to } of toolSource(id, 'linux', process.arch).files) {
            await mkdir(join(tools, id), { recursive: true })
            await writeFile(join(tools, id, to), '')
        }
        await writeFile(join(tools, id, 'tool.json'), JSON.stringify({ version: '1.0', sha256: 'a'.repeat(64) }))
    }
    const script = test.info().outputPath('yt-dlp.mjs')
    await writeFile(script, FAKE_YT_DLP)
    await writeFile(join(tools, 'yt-dlp', 'yt-dlp'), `#!/bin/sh\nexec "${process.execPath}" "${script}" "$@"\n`)
    await chmod(join(tools, 'yt-dlp', 'yt-dlp'), 0o755)
}

test('a video downloads into the library, and a download can be canceled or fail', async () => {
    test.skip(process.platform !== 'linux', 'On Windows a tool has to be an executable of its own, see the top of the file')
    await fakeTools()
    const { app, window, library } = await start()
    try {
        const download = window.getByRole('region', { name: 'Download' })
        const check = async (url: string) => {
            await download.getByLabel('Video address').fill(url)
            await download.getByRole('button', { name: 'Check' }).click()
            await expect(download.getByRole('combobox', { name: 'Format' })).toHaveText('Merged · 1080p · MP4 · AVC (H.264) · 2500 kbps')
        }

        await check('https://example.com/ok')
        await download.getByRole('button', { name: 'Download' }).click()
        await expect(download.getByRole('status')).toHaveText('Saved Me at the zoo [jNQXAC9IVRw] 1080p.mp4 in the library.')
        expect(await readFile(join(library, 'Me at the zoo [jNQXAC9IVRw] 1080p.mp4'), 'utf8')).toBe('video of ok')
        const items = window.getByRole('region', { name: 'Library' }).getByRole('row')
        await expect(items).toHaveCount(2)
        await expect(items.nth(1)).toHaveText(/^Me at the zoojawed0:191080p11 bytes/)

        await check('https://example.com/hang')
        await download.getByRole('button', { name: 'Download' }).click()
        await expect(download.getByRole('progressbar', { name: 'Download of Me at the zoo' })).toHaveAttribute('aria-valuenow', '50')
        await expect(download).toContainText(/Downloading the audio \(2 of 2\) · 50% · 2[.,]5 MB\/s · 1:05 left/)
        await expect(download.getByRole('button', { name: 'Download' })).toBeDisabled()
        await download.getByRole('button', { name: 'Cancel' }).click()
        await expect(download.getByRole('status')).toHaveText('Canceled the download of Me at the zoo.')
        await expect(download.getByRole('progressbar')).toHaveCount(0)

        await check('https://example.com/fail')
        await download.getByRole('button', { name: 'Download' }).click()
        await expect(download.getByRole('alert')).toHaveText('Could not download Me at the zoo. [youtube] x: Video unavailable')
        // What was canceled or failed never reached the library.
        await expect(items).toHaveCount(2)
        expect(await readdir(library)).toEqual(['Me at the zoo [jNQXAC9IVRw] 1080p.mp4'])
        expect(existsSync(join(cacheDir(), 'downloads'))).toBe(true)
        expect(await readdir(join(cacheDir(), 'downloads'))).toEqual([])
    } finally {
        await app.close()
    }
})
