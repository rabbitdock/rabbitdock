<p align="center">
    <picture>
        <source media="(prefers-color-scheme: dark)" srcset="brand/svg/rabbitdock-logo-dark.svg">
        <img src="brand/svg/rabbitdock-logo.svg" alt="RabbitDock" width="360">
    </picture>
</p>

<p align="center">A modular desktop app for Windows and Linux.</p>

> [!NOTE]
> RabbitDock is in early development. For now it opens a window and little else.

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
| `npm run test:smoke` | Opens the built app and checks that its window loads, that it loads an installed example module, that the finance module's form and sorting work, that the theme and the export and import of the data work and that the app stays locked down. Run `npm run build` first |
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
currency. To try it, run `npm run install:module -- modules/finance` and start the app with
`npm run dev`. To work on it, keep `npm run install:module -- --watch modules/finance` running next
to `npm run dev`, and the app shows each saved change. A module can bring an `icon.svg` next to its
manifest, whose shape the sidebar shows in its own text color, and its manifest has a one-sentence
`description`. The app's settings list the installed modules and uninstall them, keeping their data
for a later install or deleting it after a backup.

## Data

The app's settings, at the foot of the sidebar, export all of the app's data, or one module's, into
a `.rabbitdock` file. It is a zip with an index, the data folder of each module it holds and, for
all of the app's data, its preferences, like the theme. Importing a file replaces the data it holds
after a confirmation. All of the app's data replaces every module's, so a module that is not in the
file loses its data, and a file with one module's data only imports from that module's row. Before it replaces anything, the import keeps a backup of what it replaces in
the profile's `backups` folder, which holds the last ten.

## Stack

Electron, React and TypeScript, built with electron-vite and styled with Tailwind CSS, with
components from shadcn/ui on Base UI and icons from Lucide.

## License

MIT, see [LICENSE](LICENSE). The RabbitDock name, logo, icons and the drawings that generate them
are not covered by it, and the Inter font is under the SIL Open Font License. See
[brand/README.md](brand/README.md).
