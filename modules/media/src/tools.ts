// The tools Media runs, which it downloads from the releases of each project, or the builds that
// yt-dlp recommends for FFmpeg, into its cache folder, so that no backup and no package of
// RabbitDock holds them. yt-dlp downloads, FFmpeg joins and converts what it downloads, with FFprobe
// to read it, and Deno runs the JavaScript that YouTube needs, see yt-dlp's wiki on EJS. The README
// says where each comes from and under which license.
export type ToolId = 'yt-dlp' | 'ffmpeg' | 'deno'

export const TOOLS: readonly { id: ToolId; name: string; license: string }[] = [
    // The code of yt-dlp is under the Unlicense, but its executables bundle code under the GPL, so as a
    // whole they are under the GPL, see Licensing in yt-dlp's README.
    { id: 'yt-dlp', name: 'yt-dlp', license: 'GPL 3.0 or later' },
    { id: 'ffmpeg', name: 'FFmpeg and FFprobe', license: 'GPL 3.0 or later' },
    { id: 'deno', name: 'Deno', license: 'MIT' },
]

export interface InstalledTool {
    // As the tool says it, like 2026.11.23 for yt-dlp.
    version: string
    // The SHA-256 of the file downloaded, which a newer release changes.
    sha256: string
}

// What the page shows of the tools, which the backend sends again whenever it changes.
export interface ToolsState {
    installed: Partial<Record<ToolId, InstalledTool>>
    // The tool being installed or updated, if one is.
    working: ToolId | null
    // Why the last update of a tool failed, which left its version before in place.
    failures: Partial<Record<ToolId, string>>
}

// Whether Media has every tool, all of which it takes to download a video.
export function hasEveryTool({ installed }: ToolsState): boolean {
    return TOOLS.every(({ id }) => installed[id] !== undefined)
}

// Where a tool comes from on one system and processor, and what of it Media keeps.
export interface ToolSource {
    // The GitHub repository, whose latest release holds the tool.
    repo: string
    // The file of the release to download, and the file of the release that gives its SHA-256.
    asset: string
    checksums: string
    archive: 'none' | 'zip' | 'tar.xz'
    // What Media keeps, each file by its path in the archive, or the downloaded file itself for
    // null, and its name in the tool's folder.
    files: { from: string | null; to: string }[]
    // The executables that say their version, each with its arguments and a pattern whose first
    // group is the version, the first of which is the tool's.
    checks: { file: string; args: string[]; version: RegExp }[]
}

const ARCHES: Record<string, Record<string, { ytDlp: string; ffmpeg: string; deno: string }>> = {
    win32: {
        x64: { ytDlp: 'yt-dlp.exe', ffmpeg: 'win64', deno: 'x86_64-pc-windows-msvc' },
        arm64: { ytDlp: 'yt-dlp_arm64.exe', ffmpeg: 'winarm64', deno: 'aarch64-pc-windows-msvc' },
    },
    linux: {
        x64: { ytDlp: 'yt-dlp_linux', ffmpeg: 'linux64', deno: 'x86_64-unknown-linux-gnu' },
        arm64: { ytDlp: 'yt-dlp_linux_aarch64', ffmpeg: 'linuxarm64', deno: 'aarch64-unknown-linux-gnu' },
    },
}

// Where the tool comes from on a system and a processor, like process.platform and process.arch
// say them, or an error for one that its project publishes nothing for.
export function toolSource(id: ToolId, platform: string, arch: string): ToolSource {
    const names = ARCHES[platform]?.[arch]
    if (!names) throw new Error(`Media has no ${TOOLS.find((tool) => tool.id === id)!.name} for ${platform} on ${arch}`)
    const exe = platform === 'win32' ? '.exe' : ''
    if (id === 'yt-dlp') {
        return {
            repo: 'yt-dlp/yt-dlp',
            asset: names.ytDlp,
            checksums: 'SHA2-256SUMS',
            archive: 'none',
            files: [{ from: null, to: `yt-dlp${exe}` }],
            checks: [{ file: `yt-dlp${exe}`, args: ['--version'], version: /^(\S+)/ }],
        }
    }
    if (id === 'ffmpeg') {
        const base = `ffmpeg-master-latest-${names.ffmpeg}-gpl`
        return {
            repo: 'yt-dlp/FFmpeg-Builds',
            asset: `${base}${exe ? '.zip' : '.tar.xz'}`,
            checksums: 'checksums.sha256',
            archive: exe ? 'zip' : 'tar.xz',
            files: [
                { from: `${base}/bin/ffmpeg${exe}`, to: `ffmpeg${exe}` },
                { from: `${base}/bin/ffprobe${exe}`, to: `ffprobe${exe}` },
                { from: `${base}/LICENSE.txt`, to: 'LICENSE.txt' },
            ],
            checks: [
                { file: `ffmpeg${exe}`, args: ['-version'], version: /^ffmpeg version (\S+)/ },
                { file: `ffprobe${exe}`, args: ['-version'], version: /^ffprobe version (\S+)/ },
            ],
        }
    }
    const asset = `deno-${names.deno}.zip`
    return {
        repo: 'denoland/deno',
        asset,
        checksums: `${asset}.sha256sum`,
        archive: 'zip',
        files: [{ from: `deno${exe}`, to: `deno${exe}` }],
        checks: [{ file: `deno${exe}`, args: ['--version'], version: /^deno (\S+)/ }],
    }
}

// The SHA-256 that a checksums file gives for asset, in lowercase, or undefined when it gives none.
// The file lists a hash and a name a line, like sha256sum writes them, or holds the hash and the
// file's path on lines of their own, like PowerShell's Get-FileHash writes them, as Deno's Windows
// packages do.
export function checksumOf(text: string, asset: string): string | undefined {
    for (const line of text.split(/\r?\n/)) {
        const match = /^([0-9a-f]{64}) [ *](.+)/i.exec(line)
        if (match?.[2] === asset) return match[1]!.toLowerCase()
    }
    const hash = /^Hash\s*:\s*([0-9a-f]{64})\s*$/im.exec(text)
    const path = /^Path\s*:\s*(.+?)\s*$/im.exec(text)
    return hash && path?.[1]!.split(/[\\/]/).at(-1) === asset ? hash[1]!.toLowerCase() : undefined
}
