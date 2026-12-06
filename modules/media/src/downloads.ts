// What the page shows of Media's downloads, which the backend sends with each change, see
// backend/downloads.ts.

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
