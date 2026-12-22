// What the page shows of Media's downloads, which the backend sends with each change, see
// backend/downloads.ts.
import { formatDuration } from './formats'

// A download goes through three phases. In downloading, yt-dlp receives the video, and the audio
// apart when they are joined. In processing, FFmpeg joins or fixes what it received. In finishing,
// Media checks the file and moves it into the library, and only after that is it in the library.
export type DownloadPhase = 'downloading' | 'processing' | 'finishing'

export interface ActiveDownload {
    id: string
    title: string
    phase: DownloadPhase
    // Of what the phase does, between 0 and 1, or null when it cannot tell, like while FFmpeg works.
    fraction: number | null
    // In downloading a joined format, which of its two parts arrives, the video first.
    part: { index: number; count: number } | null
    // In downloading, how fast it arrives, in bytes a second, and the seconds yt-dlp expects it to
    // take still, or null when yt-dlp does not say.
    speed: number | null
    eta: number | null
}

// A download whose file is ready in Media's cache but did not reach the library, which stays until
// the user tries again or discards it, also after the app starts again.
export interface WaitingDownload {
    id: string
    title: string
    reason: string
}

// How the last download ended, until the next one starts.
export type DownloadResult = { id: string; title: string } & ({ outcome: 'saved'; name: string } | { outcome: 'failed'; error: string } | { outcome: 'canceled' })

export interface DownloadsState {
    active: ActiveDownload | null
    waiting: WaitingDownload[]
    last: DownloadResult | null
}

// What the running download does, as the page says it, how far it got, and while it downloads, how
// fast and for how long still, like "Downloading the video (1 of 2) · 45% · 2.5 MB/s · 1:05 left".
// A joined format downloads its video first and then its audio.
export function progressOf(download: ActiveDownload, locale: string): string {
    const phase =
        download.phase === 'processing' ? 'Processing'
        : download.phase === 'finishing' ? 'Finishing'
        : !download.part ? 'Downloading'
        : `Downloading the ${download.part.index === 1 ? 'video' : 'audio'} (${download.part.index} of ${download.part.count})`
    const parts = [phase]
    if (download.fraction !== null) parts.push(`${Math.round(download.fraction * 100)}%`)
    if (download.speed !== null) parts.push(`${sizeOf(download.speed, locale)}/s`)
    if (download.eta !== null) parts.push(`${formatDuration(download.eta)} left`)
    return parts.join(' · ')
}

// A size the way a person reads it, like 1.5 GB, with the decimals of the system's regional format on
// the page, while the backend, which does not know that, writes them in English like its messages.
export function sizeOf(bytes: number, locale = 'en-US'): string {
    const units = ['bytes', 'KB', 'MB', 'GB', 'TB']
    let value = bytes
    let unit = 0
    while (value >= 1000 && unit < units.length - 1) {
        value /= 1000
        unit++
    }
    const decimals = unit === 0 ? 0 : 1
    const number = new Intl.NumberFormat(locale, { numberingSystem: 'latn', useGrouping: false, minimumFractionDigits: decimals, maximumFractionDigits: decimals })
    return `${number.format(value)} ${units[unit]}`
}
