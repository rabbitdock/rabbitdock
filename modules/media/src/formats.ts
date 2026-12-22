// What yt-dlp says of a URL and the formats Media offers for it, with the same rules as Kavynex's
// picker. It offers each video-only format joined to the best audio, the formats that hold both,
// the video-only ones and the audio-only ones, each group from the best down, and chooses the best
// joined one unless the user chooses another. Media joins a video and an audio into MP4, which holds
// every codec YouTube uses and which the app's Chromium plays, so a joined option says MP4.

// A format of the URL as Media reads it from yt-dlp's JSON, which keeps only what the choice uses.
export interface Format {
    id: string
    ext: string
    hasVideo: boolean
    hasAudio: boolean
    height: number | null
    // In bytes, the exact size when yt-dlp knows it, or else its estimate.
    filesize: number | null
    // Audio and total bitrate, in kbps.
    abr: number | null
    tbr: number | null
    vcodec: string | null
    protocol: string | null
    // The audio's language, and yt-dlp's rank of it, 10 for the original track on YouTube, 5 for the
    // default one, -1 for a dubbed one and -10 for an audio description.
    language: string | null
    languagePreference: number | null
}

export type FormatKind = 'merged' | 'native' | 'video' | 'audio'

export interface FormatOption extends Format {
    kind: FormatKind
    label: string
}

// What Media shows of a URL before the download.
export interface Inspection {
    title: string
    // The site's id of the video, which goes in the name of the file, or empty when it has none, and
    // the site as yt-dlp names it, like Youtube, among whose videos the id is the only one.
    videoId: string
    site: string | null
    channel: string | null
    // The site's id of the channel, which stays when the channel changes its name.
    channelId: string | null
    // In seconds.
    duration: number | null
    // The day the site published the video, in UTC, like 2005-04-24.
    publishedOn: string | null
    options: FormatOption[]
    // The option chosen unless the user chooses another.
    preferred: string
}

// A URL that Media checked, with the token by which a download names it, so that it takes the
// format from what yt-dlp said of that URL and not of another.
export interface Inspected extends Inspection {
    token: number
    url: string
}

// Reads yt-dlp's JSON of a single video, refusing what is not an object. A field of an unexpected
// kind reads as absent, so that one odd value never costs the whole video or a whole format.
export function parseInspection(value: unknown): Inspection {
    if (typeof value !== 'object' || value === null || Array.isArray(value)) throw new Error('yt-dlp said nothing that Media can read about this URL')
    const info = value as Record<string, unknown>
    // Anything in place of the list reads like a list of nothing, which has nothing to download.
    // Stryker disable next-line ArrayDeclaration
    const formats = (Array.isArray(info['formats']) ? info['formats'] : []).map(parseFormat).filter((format) => format !== undefined)
    const options = buildOptions(formats)
    if (options.length === 0) throw new Error('yt-dlp found nothing to download at this URL')
    return {
        title: text(info['title']) ?? 'Untitled',
        videoId: text(info['id']) ?? '',
        site: text(info['extractor_key']),
        channel: text(info['channel']) ?? text(info['uploader']),
        channelId: text(info['channel_id']) ?? text(info['uploader_id']),
        duration: count(info['duration']),
        publishedOn: day(info['upload_date']),
        options,
        preferred: preferredOption(options),
    }
}

// A format with an id that yt-dlp can select as it is, see formatSelector, of which anything else,
// like a text, has none. A format with neither video nor audio, like a storyboard, buildOptions
// leaves out.
function parseFormat(value: unknown): Format | undefined {
    const format = Object(value) as Record<string, unknown>
    const id = text(format['format_id'])
    if (!id || !LITERAL_ID.test(id)) return undefined
    return {
        id,
        ext: text(format['ext'])?.toLowerCase() ?? 'bin',
        hasVideo: codecIsPresent(format['vcodec']),
        hasAudio: codecIsPresent(format['acodec']),
        height: count(format['height']),
        filesize: count(format['filesize']) ?? count(format['filesize_approx']),
        abr: finite(format['abr']),
        tbr: finite(format['tbr']),
        vcodec: text(format['vcodec']),
        protocol: text(format['protocol'])?.toLowerCase() ?? null,
        language: text(format['language']),
        languagePreference: whole(format['language_preference']),
    }
}

// What a format id may hold for yt-dlp to select it as it is, see formatSelector, which never holds
// a quote either.
const LITERAL_ID = /^[A-Za-z0-9._-]+$/

// The selector that yt-dlp's -f takes for an option, a format by its id, or a video and an audio
// joined, or undefined for an id that is not an option's. Each format is picked by a condition on
// format_id in brackets, since a bare id like mp4, best or ba would mean something else, with the id
// in quotes, which yt-dlp compares as text, while it compares an id of digits alone, like 140, as a
// number, which no format_id equals. A condition alone means best, which needs both video and
// audio, hence b*, which takes either.
export function formatSelector(optionId: string): string | undefined {
    const ids = optionId.split('+')
    if (ids.length > 2 || !ids.every((id) => LITERAL_ID.test(id))) return undefined
    return ids.map((id) => `b*[format_id='${id}']`).join('+')
}

// Trimmed text, or null for anything else or nothing.
function text(value: unknown): string | null {
    return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

// A day that yt-dlp writes like 20050424, as 2005-04-24, or null for anything else, like one that is
// not on the calendar, which a Date turns into another day or into none.
function day(value: unknown): string | null {
    const parts = /^(\d{4})(\d\d)(\d\d)$/.exec(String(text(value)))?.slice(1)
    if (!parts) return null
    const date = new Date(Date.UTC(Number(parts[0]), Number(parts[1]) - 1, Number(parts[2])))
    return date.toISOString().startsWith(parts.join('-')) ? parts.join('-') : null
}

// Number.isFinite is false for anything that is not a number.
function finite(value: unknown): number | null {
    return Number.isFinite(value) ? (value as number) : null
}

// A count, rounded, which a negative number is not.
function count(value: unknown): number | null {
    const number = finite(value)
    return number !== null && number >= 0 ? Math.round(number) : null
}

function whole(value: unknown): number | null {
    const number = finite(value)
    return number === null ? null : Math.round(number)
}

function codecIsPresent(value: unknown): boolean {
    const codec = text(value)?.toLowerCase()
    return codec !== undefined && codec !== 'none'
}

// The options, joined first, then those with both, video only and audio only, each by resolution,
// bitrate and size, from the best down, and by id when all of them tie, without two of the same id.
// The audio joined to the videos is the best by compareAudio.
export function buildOptions(formats: readonly Format[]): FormatOption[] {
    const videoOnly = formats.filter((format) => format.hasVideo && !format.hasAudio)
    const audioOnly = formats.filter((format) => !format.hasVideo && format.hasAudio).toSorted(compareAudio)
    const audio = audioOnly[0]
    const merged = audio
        ? videoOnly.map((video): Ranked => ({
              ...video,
              id: `${video.id}+${audio.id}`,
              ext: 'mp4',
              hasAudio: true,
              // Known only when both sides are, since a missing one would understate it by a whole track.
              filesize: video.filesize !== null && audio.filesize !== null && video.filesize + audio.filesize > 0 ? video.filesize + audio.filesize : null,
              abr: audio.abr,
              language: audio.language,
              languagePreference: audio.languagePreference,
              kind: 'merged',
              rank: 0,
          }))
        : []
    const ranked: Ranked[] = [
        ...merged,
        ...formats.filter((format) => format.hasVideo && format.hasAudio).map((format) => ({ ...format, kind: 'native' as const, rank: 1 })),
        ...videoOnly.map((format) => ({ ...format, kind: 'video' as const, rank: 2 })),
        ...audioOnly.map((format) => ({ ...format, kind: 'audio' as const, rank: 3 })),
    ]
    const seen = new Set<string>()
    return ranked
        .filter((option) => !seen.has(option.id) && seen.add(option.id))
        .toSorted((a, b) => a.rank - b.rank || compareBy(a, b, [height, abr, tbr, filesize]))
        .map(({ rank: _rank, ...option }) => ({ ...option, label: labelOf(option) }))
}

// An option before its label, with the rank of its group.
type Ranked = Omit<FormatOption, 'label'> & { rank: number }

// The best joined option, or else the best with both, or else the first.
export function preferredOption(options: readonly FormatOption[]): string {
    return (options.find((option) => option.kind === 'merged') ?? options.find((option) => option.kind === 'native') ?? options[0]!).id
}

type Score = (format: Format) => number
const height: Score = (format) => format.height ?? 0
const abr: Score = (format) => format.abr ?? 0
const tbr: Score = (format) => format.tbr ?? 0
const filesize: Score = (format) => format.filesize ?? 0
// The original language first, so that a video with dubbed tracks is not saved with one of them.
const languagePreference: Score = (format) => format.languagePreference ?? 0
// The regular audio over its DRC copy, whose loud and quiet parts YouTube brought closer together.
const notDrc: Score = (format) => (format.id.toLowerCase().endsWith('-drc') ? 0 : 1)
// M4A joins MP4 without a conversion.
const m4a: Score = (format) => (format.ext === 'm4a' ? 1 : 0)

const compareAudio = (a: Format, b: Format) => compareBy(a, b, [languagePreference, notDrc, m4a, abr, filesize])

// Higher first by each score in turn, then by id, with its numbers read as numbers.
function compareBy(a: Format, b: Format, scores: readonly Score[]): number {
    for (const score of scores) {
        const difference = score(b) - score(a)
        if (difference !== 0) return difference
    }
    return a.id.localeCompare(b.id, undefined, { numeric: true, sensitivity: 'base' })
}

const KIND_NAMES: Record<FormatKind, string> = { merged: 'Merged', native: 'Native', video: 'Video only', audio: 'Audio only' }

// Like Merged · 1080p · MP4 · AV1 · 2500 kbps · DASH, or Audio only · M4A · 129.5 kbps · en (original).
export function labelOf(option: Omit<FormatOption, 'label'>): string {
    const parts = [KIND_NAMES[option.kind]]
    if (option.kind !== 'audio') parts.push(option.height ? `${option.height}p` : 'Unknown')
    parts.push(option.ext.toUpperCase())
    if (option.kind === 'audio') {
        if (option.abr) parts.push(kbps(option.abr))
        if (option.language) parts.push(option.languagePreference === 10 ? `${option.language} (original)` : option.language)
    } else {
        const codec = codecName(option.vcodec)
        if (codec) parts.push(codec)
        if (option.tbr) parts.push(kbps(option.tbr))
    }
    if (option.id.toLowerCase().split('+').some((part) => part.endsWith('-drc'))) parts.push('DRC')
    const protocol = protocolName(option.protocol)
    if (protocol) parts.push(protocol)
    return parts.join(' · ')
}

// A duration in seconds the way a player writes it, like 3:07 or 1:02:05.
export function formatDuration(seconds: number): string {
    const whole = Math.round(seconds)
    const [hours, minutes, rest] = [Math.floor(whole / 3600), Math.floor((whole % 3600) / 60), whole % 60]
    const pad = (value: number) => String(value).padStart(2, '0')
    return hours > 0 ? `${hours}:${pad(minutes)}:${pad(rest)}` : `${minutes}:${pad(rest)}`
}

function kbps(value: number): string {
    return `${Number.isInteger(value) ? value : value.toFixed(1)} kbps`
}

function codecName(vcodec: string | null): string | null {
    const codec = vcodec?.toLowerCase()
    if (!codec || codec === 'none') return null
    if (codec.startsWith('avc1')) return 'AVC (H.264)'
    if (codec.startsWith('av01')) return 'AV1'
    if (codec.startsWith('vp9') || codec.startsWith('vp09')) return 'VP9'
    if (codec.startsWith('hev1') || codec.startsWith('hvc1')) return 'HEVC (H.265)'
    return vcodec
}

function protocolName(protocol: string | null): string | null {
    if (!protocol) return null
    if (protocol === 'http') return 'HTTPS'
    if (protocol.includes('m3u8')) return 'M3U8'
    if (protocol.includes('dash')) return 'DASH'
    return protocol.toUpperCase()
}
