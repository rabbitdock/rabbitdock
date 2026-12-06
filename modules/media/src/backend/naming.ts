// The name of a downloaded video in the library, like Me at the zoo [jNQXAC9IVRw] 240p.mp4, with the
// resolution for a video, and only the title and the id for an audio, which has none. A name that is
// taken gets (2), (3) and so on before its extension.

// Each character that Windows refuses in a name, as its fullwidth look-alike, like yt-dlp's
// --windows-filenames does, so that a library on a drive shared with Windows works there too.
const LOOK_ALIKES: Record<string, string> = { '<': '＜', '>': '＞', ':': '：', '"': '＂', '/': '⧸', '\\': '⧹', '|': '｜', '?': '？', '*': '＊' }
// Names that Windows keeps for devices, which it reads up to the first dot, so whatever follows.
const DEVICES = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i
// Linux and Windows both take names of up to 255 bytes or characters, and the bytes of UTF-8 are
// the stricter, so the title is cut to what the rest of the name leaves of 240 bytes. An id and an
// extension are short, and longer ones are cut, so that the rest always leaves the title room.
const MAX_NAME_BYTES = 240
const MAX_ID_LENGTH = 32
const MAX_EXTENSION_LENGTH = 10

// The extension keeps only its letters and digits, so it can be given with its dot.
export function fileName(title: string, videoId: string, height: number | null, extension: string, attempt = 1): string {
    const ext = extension.toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, MAX_EXTENSION_LENGTH) || 'bin'
    const id = clean([...videoId].slice(0, MAX_ID_LENGTH).join(''))
    const tail = `${id ? ` [${id}]` : ''}${height ? ` ${height}p` : ''}${attempt > 1 ? ` (${attempt})` : ''}.${ext}`
    let head = cut(clean(title) || 'Untitled', MAX_NAME_BYTES - Buffer.byteLength(tail))
    if (DEVICES.test(head.split('.')[0]!.trim())) head = `_${head}`
    return head + tail
}

// With control characters as spaces, with the look-alikes, with each run of spaces as one, and
// without the dots and spaces that Windows drops from the end of a name.
function clean(text: string): string {
    const replaced = [...text.replace(/\p{Cc}/gu, ' ')].map((char) => LOOK_ALIKES[char] ?? char).join('')
    return trimEnd(replaced.replace(/\s+/g, ' ').trim())
}

// The longest start of text, in whole characters, that takes at most bytes of UTF-8.
function cut(text: string, bytes: number): string {
    let result = ''
    for (const char of text) {
        if (Buffer.byteLength(result + char) > bytes) break
        result += char
    }
    return trimEnd(result)
}

function trimEnd(text: string): string {
    return text.replace(/[. ]+$/, '')
}
