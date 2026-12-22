import { describe, expect, it } from 'vitest'
import { buildOptions, formatDuration, formatSelector, labelOf, parseInspection, preferredOption, type Format, type FormatOption } from './formats'

// A format as yt-dlp's JSON writes it, a video one unless fields say otherwise.
const raw = (fields: Record<string, unknown>) => ({ format_id: '1', ext: 'mp4', vcodec: 'avc1.4d401e', acodec: 'none', ...fields })

// A format as Media reads it.
function format(fields: Partial<Format>): Format {
    return { id: '1', ext: 'mp4', hasVideo: true, hasAudio: false, height: null, filesize: null, abr: null, tbr: null, vcodec: null, protocol: null, language: null, languagePreference: null, ...fields }
}
const ids = (options: readonly FormatOption[]) => options.map((option) => option.id)

describe('parseInspection', () => {
    it('reads the title, the channel, the duration and every format that holds video or audio', () => {
        const inspection = parseInspection({
            title: ' Me at the zoo ',
            channel: 'jawed',
            uploader: 'someone else',
            duration: 19.4,
            formats: [
                raw({ format_id: 'sb0', ext: 'mhtml', vcodec: 'none', acodec: 'none' }),
                raw({ format_id: '160', height: 144, tbr: 80 }),
                raw({ format_id: '140', ext: 'm4a', vcodec: 'none', acodec: 'mp4a.40.2', abr: 129.8 }),
                raw({ format_id: '18', acodec: 'mp4a.40.2', height: 360 }),
            ],
        })
        expect(inspection).toMatchObject({ title: 'Me at the zoo', videoId: '', channel: 'jawed', duration: 19, preferred: '160+140' })
        expect(parseInspection({ id: ' jNQXAC9IVRw ', formats: [raw({})] }).videoId).toBe('jNQXAC9IVRw')
        expect(ids(inspection.options)).toEqual(['160+140', '18', '160', '140'])
        expect(inspection.options.find((option) => option.id === '160')).toMatchObject({ height: 144, tbr: 80 })
        expect(parseInspection({ duration: 0, formats: [raw({})] }).duration).toBe(0)
    })

    it('takes the uploader for a channel, and gives what is missing or odd as nothing', () => {
        expect(parseInspection({ uploader: 'jawed', formats: [raw({})] })).toMatchObject({ title: 'Untitled', channel: 'jawed', duration: null })
        expect(parseInspection({ title: '  ', channel: 7, duration: -1, formats: [raw({})] })).toMatchObject({ title: 'Untitled', channel: null, duration: null })
        expect(parseInspection({ duration: '19', formats: [raw({})] }).duration).toBeNull()
    })

    it('reads the site, the id of the channel and the day of publication, and what is missing or odd as nothing', () => {
        const inspection = (fields: Record<string, unknown>) => parseInspection({ formats: [raw({})], ...fields })
        expect(inspection({ extractor_key: 'Youtube', channel_id: 'UC4QobU6STFB0P71PMvOGN5A', uploader_id: '@jawed', upload_date: '20050424' })).toMatchObject({
            site: 'Youtube',
            channelId: 'UC4QobU6STFB0P71PMvOGN5A',
            publishedOn: '2005-04-24',
        })
        expect(inspection({ uploader_id: '@jawed' })).toMatchObject({ site: null, channelId: '@jawed', publishedOn: null })
        // A day that is not on the calendar, one in another form and what only holds a day are none.
        const days = [' 20240229 ', '20050231', '20051301', '2005', '2005-04-24', 20050424, 'x20050424', '200504241']
        expect(days.map((upload_date) => inspection({ upload_date }).publishedOn)).toEqual(['2024-02-29', ...Array(7).fill(null)])
    })

    it('reads each field of a format, and an odd one as nothing, without losing the format', () => {
        const [option] = parseInspection({
            formats: [
                {
                    format_id: ' 251-drc ',
                    ext: ' WEBM ',
                    vcodec: 'NONE',
                    acodec: 'opus',
                    height: 'tall',
                    filesize: -5,
                    filesize_approx: 1000.6,
                    abr: 50.5,
                    tbr: Infinity,
                    protocol: ' HTTPS ',
                    language: ' en ',
                    language_preference: 9.6,
                },
            ],
        }).options
        expect(option).toEqual({
            id: '251-drc',
            ext: 'webm',
            hasVideo: false,
            hasAudio: true,
            height: null,
            filesize: 1001,
            abr: 50.5,
            tbr: null,
            vcodec: 'NONE',
            protocol: 'https',
            language: 'en',
            languagePreference: 10,
            kind: 'audio',
            label: 'Audio only · WEBM · 50.5 kbps · en (original) · DRC · HTTPS',
        })
        const [plain] = parseInspection({ formats: [{ format_id: '1', vcodec: 'vp9', filesize: 10, filesize_approx: 20, ext: 3, language_preference: 'original' }] }).options
        expect(plain).toMatchObject({ ext: 'bin', filesize: 10, languagePreference: null, hasAudio: false })
    })

    it('leaves out a format whose id yt-dlp could not select as it is', () => {
        const options = parseInspection({ formats: [raw({ format_id: 'hls-1080p' }), raw({ format_id: 'dash-video=1500' }), raw({ format_id: 'a b' }), raw({ format_id: '251-drc.v2_x' }), raw({ format_id: 'x[0]' })] }).options
        expect(ids(options)).toEqual(['251-drc.v2_x', 'hls-1080p'])
    })

    it('leaves out a format with no id or no codec, and refuses what holds nothing to download', () => {
        const options = parseInspection({ formats: [null, 'x', raw({ format_id: '' }), raw({ format_id: 7 }), raw({ vcodec: ' ', acodec: undefined }), raw({ format_id: '5' })] }).options
        expect(ids(options)).toEqual(['5'])
        expect(() => parseInspection({ formats: [raw({ vcodec: 'none' })] })).toThrow('yt-dlp found nothing to download at this URL')
        expect(() => parseInspection({ formats: 'many' })).toThrow('yt-dlp found nothing to download at this URL')
        for (const value of [null, 'text', [raw({})], 3]) expect(() => parseInspection(value)).toThrow('yt-dlp said nothing that Media can read about this URL')
    })
})

describe('buildOptions', () => {
    it('joins each video to the audio of the original language, then without DRC, then M4A, by bitrate and size', () => {
        const video = format({ id: '137', height: 1080 })
        const audios = [
            format({ id: 'dub', hasVideo: false, hasAudio: true, ext: 'm4a', abr: 300, languagePreference: -1 }),
            format({ id: '140-drc', hasVideo: false, hasAudio: true, ext: 'm4a', abr: 129, languagePreference: 10 }),
            format({ id: '251', hasVideo: false, hasAudio: true, ext: 'webm', abr: 160, languagePreference: 10 }),
            format({ id: '140', hasVideo: false, hasAudio: true, ext: 'm4a', abr: 129, languagePreference: 10 }),
        ]
        expect(buildOptions([video, ...audios])[0]!.id).toBe('137+140')
        // The list itself shows them like the rest, by bitrate and then size, and by id on a tie.
        expect(ids(buildOptions([video, ...audios]).filter((option) => option.kind === 'audio'))).toEqual(['dub', '251', '140', '140-drc'])
        // A track with no rank neither wins nor loses on it.
        expect(buildOptions([video, format({ id: 'a', hasVideo: false, hasAudio: true, languagePreference: -1 }), format({ id: 'b', hasVideo: false, hasAudio: true })])[0]!.id).toBe('137+b')
        // Then by bitrate, and then by size.
        const pair = (first: Partial<Format>, second: Partial<Format>) => buildOptions([video, format({ id: 'x', hasVideo: false, hasAudio: true, ...first }), format({ id: 'y', hasVideo: false, hasAudio: true, ...second })])[0]!.id
        // The regular audio over its DRC copy, even where the id would put the copy first.
        expect(buildOptions([video, format({ id: '140-drc', hasVideo: false, hasAudio: true }), format({ id: '141', hasVideo: false, hasAudio: true })])[0]!.id).toBe('137+141')
        expect(pair({ abr: 100 }, { abr: 120 })).toBe('137+y')
        expect(pair({ abr: 100, filesize: 9 }, { abr: 100, filesize: 10 })).toBe('137+y')
        expect(pair({ ext: 'webm' }, { ext: 'm4a' })).toBe('137+y')
    })

    it('orders the videos by resolution, then bitrate, then size, then by id read as numbers', () => {
        const videos = [
            format({ id: 'a', height: 720, tbr: 100 }),
            format({ id: 'b', height: 1080, tbr: 50 }),
            format({ id: 'c', height: 720, tbr: 200 }),
            format({ id: 'd', height: 720, tbr: 100, filesize: 5 }),
            format({ id: '10', height: 240 }),
            format({ id: '9', height: 240 }),
            format({ id: 'e' }),
        ]
        expect(ids(buildOptions(videos))).toEqual(['b', 'c', 'd', 'a', '9', '10', 'e'])
    })

    it('lists the joined ones, those with both, video only and audio only, without two of the same id', () => {
        const options = buildOptions([
            format({ id: '18', hasAudio: true, height: 360, abr: 96 }),
            format({ id: '22', hasAudio: true, height: 720 }),
            format({ id: '137', height: 1080 }),
            format({ id: '140', hasVideo: false, hasAudio: true, language: 'first' }),
            format({ id: '140', hasVideo: false, hasAudio: true, language: 'second' }),
        ])
        expect(options.map((option) => `${option.kind} ${option.id}`)).toEqual(['merged 137+140', 'native 22', 'native 18', 'video 137', 'audio 140'])
        expect(options.at(-1)!.language).toBe('first')
    })

    it('makes a joined option of the video and the audio, an MP4, whose size it knows only from both', () => {
        const video = format({ id: '137', ext: 'webm', height: 1080, tbr: 2500, vcodec: 'vp9', protocol: 'https', filesize: 1000 })
        const audio = format({ id: '140', hasVideo: false, hasAudio: true, ext: 'm4a', abr: 129, tbr: 130, language: 'en', languagePreference: 10, protocol: 'dash', filesize: 200 })
        expect(buildOptions([video, audio])[0]).toEqual({
            id: '137+140',
            ext: 'mp4',
            hasVideo: true,
            hasAudio: true,
            height: 1080,
            filesize: 1200,
            abr: 129,
            tbr: 2500,
            vcodec: 'vp9',
            protocol: 'https',
            language: 'en',
            languagePreference: 10,
            kind: 'merged',
            label: 'Merged · 1080p · MP4 · VP9 · 2500 kbps · HTTPS',
        })
        expect(buildOptions([{ ...video, filesize: null }, audio])[0]!.filesize).toBeNull()
        expect(buildOptions([video, { ...audio, filesize: null }])[0]!.filesize).toBeNull()
        expect(buildOptions([{ ...video, filesize: 0 }, { ...audio, filesize: 0 }])[0]!.filesize).toBeNull()
        expect(buildOptions([{ ...video, filesize: 100 }, { ...audio, filesize: 200 }])[0]!.filesize).toBe(300)
    })

    it('joins nothing without an audio', () => {
        expect(buildOptions([format({ id: '137' })]).map((option) => option.kind)).toEqual(['video'])
    })
})

describe('formatSelector', () => {
    it('selects each format by a condition on its id, which yt-dlp compares as text', () => {
        expect(formatSelector('18')).toBe("b*[format_id='18']")
        expect(formatSelector('137+251-drc')).toBe("b*[format_id='137']+b*[format_id='251-drc']")
        expect(formatSelector('mp4')).toBe("b*[format_id='mp4']")
    })

    it('refuses what is not one or two ids of the kind an option has', () => {
        expect(['', '1+2+3', '137+', 'best/18', 'b*[height<720]', '18,22', 'a b', '137+140]', "18'"].map(formatSelector)).toEqual(Array(9).fill(undefined))
    })
})

describe('preferredOption', () => {
    it('takes the best joined option, or else the best with both, or else the first', () => {
        const option = (id: string, kind: FormatOption['kind']) => ({ ...format({ id }), kind, label: '' })
        expect(preferredOption([option('a', 'native'), option('b', 'merged')])).toBe('b')
        expect(preferredOption([option('a', 'video'), option('b', 'native'), option('c', 'native')])).toBe('b')
        expect(preferredOption([option('a', 'audio'), option('b', 'video')])).toBe('a')
    })
})

describe('labelOf', () => {
    const option = (fields: Partial<FormatOption>) => ({ ...format({}), kind: 'video' as const, ...fields })

    it('names the kind, the resolution, the container, the codec and the bitrate, like Kavynex', () => {
        expect(labelOf(option({ kind: 'native', height: 360, vcodec: 'avc1.42001E', tbr: 500 }))).toBe('Native · 360p · MP4 · AVC (H.264) · 500 kbps')
        expect(labelOf(option({ vcodec: 'av01.0.05M.08', tbr: 94.62 }))).toBe('Video only · Unknown · MP4 · AV1 · 94.6 kbps')
        expect(labelOf(option({ vcodec: 'vp09.00.10.08' }))).toBe('Video only · Unknown · MP4 · VP9')
        expect(labelOf(option({ vcodec: 'vp9' }))).toBe('Video only · Unknown · MP4 · VP9')
        expect(labelOf(option({ vcodec: 'vp9.2' }))).toBe('Video only · Unknown · MP4 · VP9')
        expect(labelOf(option({ vcodec: 'hev1.1.6' }))).toBe('Video only · Unknown · MP4 · HEVC (H.265)')
        expect(labelOf(option({ vcodec: 'hvc1.1.6' }))).toBe('Video only · Unknown · MP4 · HEVC (H.265)')
        expect(labelOf(option({ vcodec: 'theora' }))).toBe('Video only · Unknown · MP4 · theora')
        expect(labelOf(option({ vcodec: 'None' }))).toBe('Video only · Unknown · MP4')
    })

    it('names an audio by its container, bitrate and language, the original one as such, and marks DRC', () => {
        expect(labelOf(option({ kind: 'audio', ext: 'm4a', abr: 129.8, language: 'pt', languagePreference: 5 }))).toBe('Audio only · M4A · 129.8 kbps · pt')
        expect(labelOf(option({ kind: 'audio', ext: 'opus', abr: 0, language: 'en', languagePreference: 10, vcodec: 'avc1' }))).toBe('Audio only · OPUS · en (original)')
        expect(labelOf(option({ kind: 'audio', ext: 'm4a', abr: 129 }))).toBe('Audio only · M4A · 129 kbps')
        expect(labelOf(option({ kind: 'merged', id: '137+251-DRC', height: 1080 }))).toBe('Merged · 1080p · MP4 · DRC')
        expect(labelOf(option({ id: '251-drc-x' }))).toBe('Video only · Unknown · MP4')
    })

    it('names the protocol', () => {
        expect(['https', 'http', 'm3u8_native', 'http_dash_segments', 'rtmp'].map((protocol) => labelOf(option({ protocol })).split(' · ').at(-1))).toEqual(['HTTPS', 'HTTPS', 'M3U8', 'DASH', 'RTMP'])
    })
})

describe('formatDuration', () => {
    it('writes a duration the way a player does', () => {
        expect([0, 19.4, 187, 3600, 3725, 36_000].map(formatDuration)).toEqual(['0:00', '0:19', '3:07', '1:00:00', '1:02:05', '10:00:00'])
    })
})
