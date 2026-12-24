<p align="center">
    <picture>
        <source media="(prefers-color-scheme: dark)" srcset="brand/svg/rabbitdock-logo-dark.svg">
        <img src="brand/svg/rabbitdock-logo.svg" alt="RabbitDock" width="360">
    </picture>
</p>

<p align="center">A modular desktop app for Windows and Linux.</p>

> [!NOTE]
> RabbitDock is in early development. It starts empty and installs modules from its own list, which
> for now holds one, `finance`.

## Development

Requires Node.js 26 or later.

```sh
npm install
npm run dev
```

| Command | What it does |
|---|---|
| `npm run dev` | Starts the app, with HMR in the renderer |
| `npm run build` | Type-checks and builds into `out/` |
| `npm run build:module -- <folder>` | Builds the module in that folder into `out/modules/<id>/`, apart from the app |
| `npm run install:module -- <folder>` | Builds the module in that folder and installs it in the development profile, where `npm run dev` loads it without a restart. With `--watch` before the folder, it does that again on every save |
| `npm run pack:module -- <folder>` | Builds the module in that folder and packs it into `out/packages/<id>-<version>.rabbitdock-module`, the file the app installs, and prints its size and SHA-256. The same build always packs into the same bytes |
| `npm run preview` | Builds the app and starts the built version |
| `npm run typecheck` | Type-checks without building |
| `npm run lint` | Checks the code with Oxlint |
| `npm run test:unit` | Runs the unit tests with Vitest |
| `npm run test:mutation` | Changes the code the unit tests cover in small ways with Stryker and reports each change the tests miss, in `reports/mutation/mutation.html`. Later runs only test what changed, so add `-- --force` after adding a test for code that did not change or after updating Tailwind or the app's CSS |
| `npm run test:smoke` | Opens the built app and checks that its window loads, that it loads an installed example module, that the finance module's form and sorting work, that a module of each version of the contract runs beside the other, that Media keeps its library folder through an import of its data and its uninstall, shows its tools and lists its library, that the theme and the export and import of the data work, that modules install, update and uninstall from a list the tests serve and sign, that a second start with the same profile only brings the first window forward, and that the app stays locked down. Run `npm run build` first |
| `npm run dist` | Builds and packages the app for the current system into `dist/`, as an installer on Windows and an AppImage on Linux |
| `npm run brand` | Regenerates the logo and icon files in `brand/` |

The first command that starts the app downloads the Electron binary. `npm run dev` and
`npm run preview` keep the app's data in a development profile, a `RabbitDock Dev` folder next to
the installed app's, so they never touch it. To run the smoke test against the packaged app, set
`RABBITDOCK_EXECUTABLE` to its executable, such as `dist/win-unpacked/RabbitDock.exe`.

## Modules

The app opens with no modules, and each one is built and installed on its own. The project's
modules live in `modules/`. For now there is `finance`, which keeps track of income and recurring
expenses, like a salary, subscriptions or a checkup every six months, and of what remains, in any
currency, and follows investments, like CDBs, from the balance that the bank shows, typed in each
day or whenever there is time. There is also `media`, which downloads videos into a library folder
of the user's choice with the tools it installs, see [Media's tools](#medias-tools), in a format
chosen among those of the video's address the way Kavynex chooses, see
[Media's downloads](#medias-downloads), and lists what it downloaded, see
[Media's library](#medias-library). To try one, run
`npm run install:module -- modules/finance` and start the app with
`npm run dev`. To work on it, keep `npm run install:module -- --watch modules/finance` running next
to `npm run dev`, and the app shows each saved change. A module can bring an `icon.svg` next to its
manifest, whose shape the sidebar shows in its own text color, and its manifest has a one-sentence
`description` and the version of the module contract it was written for. The app runs modules of
every version in `MODULE_CONTRACTS`, in `src/main/module-manifest.mts`, which says what each adds.

A module's backend runs in a process of its own, which the app starts at the module's first call,
and starts executables with the `spawn` of the module contract, which ends each one and what it
starts, when the backend asks, when the executable exits and when the backend ends in any way, even
by a crash of the app. The executable runs only once that holds. On Windows each backend's process
is in a job object, which the main process holds, and each executable starts suspended in a job
of its own, nested in the backend's, and runs only once it is in it. On Linux each executable
starts in a process group of its own under a shell that kills the group once the backend's end of
a pipe closes, and carries a random token in its environment, which every process it starts
inherits, so that a group that outlived its backend is still found and ended. An executable gets
none of the handles or descriptors of the backend's process but its standard streams. Before an
import, an update or an uninstall touches a module's files, the app waits up to ten seconds for
those processes to end, and when it cannot confirm that they did, it leaves the files as they were
and says so. A module's backend starts again only once the one before is confirmed gone, closing
the app stops every backend and waits for their processes, for at most twenty seconds, and a start
after a crash ends what backends left running before it puts back any folder the crash left halfway. The contract's `moveNew` renames a file to a name that nothing has, and never replaces
what is there, even on FAT32 and exFAT, since the file system itself checks the name as it renames.
`RABBITDOCK_TEST_MOVE_DIRS`, a list of folders, repeats its tests in each, like on such a drive, and
the `file-systems` workflow, which runs only when asked from the Actions tab, repeats them on a
FAT32 and an exFAT volume on Linux and on Windows.

The app installs modules from a list that each release publishes as `catalog.json`, beside the
packages that `npm run pack:module` makes. While no module is installed, the app offers the list in
its main area, and the settings install the rest, update a module when the list has a newer
version and uninstall one, keeping its data for a later install or deleting it after a backup. The
project's Ed25519 key signs the list, and the app reads only a list that this key signed and
installs only a package whose SHA-256 is the one the list gives. The public key is in
`src/main/catalog-signature.mts`, and the private one stays out of the repository.
`node scripts/make-catalog-key.mts <file>` makes a new pair. `RABBITDOCK_CATALOG` and
`RABBITDOCK_CATALOG_KEY` point the app to another list and another public key, as the smoke tests
do with their own.

### Media's tools

Media runs tools that it downloads, when the user asks, from the releases of each project into
its cache folder, so that no backup and no package of RabbitDock holds an executable. It checks
each download against the SHA-256 that the release publishes, writes each executable itself from
what the archive holds under the name it expects, so that no path or link in an archive reaches
the disk, with a limit on the size of each, and runs each executable for its version, for at most
a minute, before it swaps it in place of the version before, which stays when anything fails.
It runs every tool with the contract's `spawn`, so that none, and nothing a tool starts, outlives
Media's backend.
The checksums come from the same release, over HTTPS, so they catch a download that is damaged or
changed on the way, but not a release that is itself compromised. yt-dlp also signs its
checksums, which Media does not check yet.

| Tool | From | License |
| --- | --- | --- |
| yt-dlp, which downloads | [yt-dlp's releases](https://github.com/yt-dlp/yt-dlp/releases), its standalone executable | GPL 3.0 or later, since the executable bundles code under the GPL, though yt-dlp's own code is under the [Unlicense](https://github.com/yt-dlp/yt-dlp/blob/master/LICENSE), see [its licensing](https://github.com/yt-dlp/yt-dlp#licensing) |
| FFmpeg and FFprobe, which join, convert and read what it downloads | [The builds that yt-dlp recommends](https://github.com/yt-dlp/FFmpeg-Builds/releases), the GPL ones, with their `LICENSE.txt`, which Media keeps beside them | GPL 3.0 or later |
| Deno, which runs the JavaScript that YouTube needs | [Deno's releases](https://github.com/denoland/deno/releases) | [MIT](https://github.com/denoland/deno/blob/main/LICENSE.md) |

Each is in a version for Windows and for Linux, on x64 and on ARM64. The `tools` workflow, which
runs only when asked from the Actions tab, installs the real ones on Ubuntu with Media's own code.

### Media's downloads

Media downloads one video at a time, into a folder of its own in its cache, and then moves it into
the library, named like `Me at the zoo [jNQXAC9IVRw] 240p.mp4`, or without the resolution for an
audio, with `(2)` and so on when the name is taken, since it never replaces a file there, nor takes
the name of an item of the library, also while the file of that one is not there. It reads
the file for its SHA-256 before the move, and when the library is on another volume, copies it
beside its name first, as `<download id>.rabbitdock-part`, and reads the copy back from the disk,
which has to have the SHA-256, so that a file in the library is always whole. A journal in the
cache notes each move before it starts, so that a start after a crash takes a move for done only
once its source is gone and the file it went to has the SHA-256, which a file from an earlier
download of the same video has too. Media removes only the copies that it made, and the files of a
download only once the processes of its yt-dlp are confirmed gone. When they are not, the files
stay, and no other download and no update of the tools starts, until the app starts again. The page
shows each phase, yt-dlp downloading, with its speed and the time left, FFmpeg processing and Media
finishing. yt-dlp waits at most 30 seconds for a connection that sends nothing, and then tries
again, ten times at most, so that a download that stalls fails instead of hanging. A file that
cannot reach the library, like when its drive is gone, waits in the cache until the user tries again
or discards it, also after the app starts again, and goes into another library once one is chosen,
which leaves the video in both should it have reached the first. Another try reads the file again,
and goes on only while it still has the SHA-256. An import or an update of Media stops a download
like closing the app does, and the next start goes on from the journal. A copy that the app stopped
right as it made it, before the journal said so, or that an uninstall stopped, which takes the cache
with it, stays in the library, since nothing tells it for Media's then. yt-dlp selects each format
by a condition on its id, in quotes, so that an id is never read as anything else, and Media offers
only formats whose ids allow that.

### Media's library

Each download that reaches the library is an item of its own, also of a video that is there in
another format, which Media's database keeps with the title, the channel, the length, the quality,
the size and the SHA-256 of its file, and with what the site alone knows, the day it was published
and the ids of the site, the video and the channel. The page lists them a hundred at a time, the
last one first, sorts them by each column, and finds them by the words of the title and the channel,
without minding case or accents.

The list comes from the database, and Media looks for the files in the background, when the page
opens, when the window is used again, when another download arrives and when a folder is chosen. It
reads the list of each folder, and then, one by one, the files that the list does not have, two
folders at a time at most. Each of these readings has ten seconds, and not the folder as a whole, so
one with many files gone can take longer. When a reading takes more than that, the items of its
folder are out of reach. Nothing can stop the reading, so its folder keeps its turn and is not read
again until it ends, after which Media checks once more. While two folders are held up like this, no
other is read, and none waits for them either.

No item leaves the list on its own, and one says what Media knows of its file.

- **Not checked yet**, until its folder answers, and also when the folder had no turn in the last
  check, since two others did not answer.
- **Not found**, when the system says that nothing is there, and the folder has the file of another
  of its items.
- **Out of reach**, when that cannot be told, since the folder does not answer, was not chosen on
  this computer, or has the file of none of its items, like where a drive is not mounted or another
  one took its letter, or since the system fails to read the file, or has a link in its place, which
  Media does not follow.
- Nothing more, when the file is in its place.

Media looks only at folders that the user chose on this computer. Imported data can bring any path,
and Windows signs in to another computer as soon as anything looks at a path there, like
`\\nas\videos`, or at a drive letter or a link that leads there, which tells that computer who the
user is. So Media tells the folders chosen by the text of their paths, before it touches the disk,
from a note in its cache, which no backup holds and no import changes, and which also has where each
folder led when it was chosen. The library of the data that comes from another computer, or that
stayed after an uninstall, has to be chosen again, and until then its items are out of reach and
stay in the list.

Before each download, and before a file goes in the library, Media looks at the folder itself, and
its backend does nothing else until the system answers, for which no system guarantees a limit. The
tests behind this, of the paths that lead to another computer, of how long a look can wait and of
what the system's trash does with a file, are in [docs/media-library.md](docs/media-library.md).

## Releases

1. Raise the version in `package.json`, and in the manifest of each module that changed, since an
   installed module only updates to a newer version.
2. Commit, then push a tag with the app's version, such as `git tag v0.2.0` and
   `git push origin v0.2.0`.
3. The release workflow runs the checks of the CI, which package the app for Windows and Linux, and
   `node scripts/make-catalog.mts`, which packs every module in `modules/` and lists them. A job of
   its own signs the list with `node scripts/sign-catalog.mts`, and installs no package, so the
   private key never meets code from outside the project. The workflow ends with a draft release
   that holds the installers, the packages and `catalog.json`.
4. Publishing the draft makes it the latest release, whose list the apps read.

The signing job takes the private key from the repository's `CATALOG_SIGNING_KEY` secret, and stops
when that key does not pair with the public key in the app. The new list keeps the versions of the
published one for each module and contract that the release gives no version for, so an app that
is not up to date still finds the modules it can run after the contract changes, and never sees a
module written for a contract it does not know. Their packages stay in the releases that
published them, so old releases are never deleted.

## Data

The app's settings, at the foot of the sidebar, export all of the app's data, or one module's, into
a `.rabbitdock` file, which replaces a file of the same name only once it is written whole. It is a zip with an index, the data folder of each module it holds and, for
all of the app's data, its preferences, like the theme. A module's cache folder, in the profile's
`module-cache`, holds what the module can download again, so no file holds it, and it goes away
when the module is uninstalled. Importing a file replaces the data it holds
after a confirmation. All of the app's data replaces every module's, so a module that is not in the
file loses its data, and a file with one module's data only imports from that module's row. Before it replaces anything, the import keeps a backup of what it replaces in
the profile's `backups` folder, as does an uninstall that deletes a module's data. The folder holds
the last ten. An import notes what it replaces in the profile's `import-journal.json` until it is
done, so that a start after a crash in the middle puts the data back from the backup, as it was
before the import, and says so. When the data cannot come back, the journal stays, and the modules
it touched stay closed, with no other import and no export of their data, until a later start puts
it back or the data is left as it is. Meanwhile no backup is removed, so the one it needs stays.

## Stack

Electron, React and TypeScript, built with electron-vite and styled with Tailwind CSS, with
components from shadcn/ui on Base UI and icons from Lucide. koffi calls the few functions of the
system that Node does not offer, like Windows' job objects.

## License

MIT, see [LICENSE](LICENSE). The RabbitDock name, logo, icons and the drawings that generate them
are not covered by it, and the Inter font is under the SIL Open Font License. See
[brand/README.md](brand/README.md).
