import type { PartialStrykerOptions } from '@stryker-mutator/api/core'

// Mutation testing for the code the unit tests cover, which `npm run test:mutation` runs locally
// and CI does not, because it takes minutes. Code that only runs inside Electron, like the module
// backends' processes, is left to the smoke tests. windows-api.ts only declares to koffi the Win32
// types and functions, whose names and fields only koffi reads, and the tests of process-job.ts call
// each of them, and libc.ts does the same for Linux, whose tests run in CI, like those of
// spawn-linux.ts, which runs only on Linux, while this runs on Windows.
export default {
    testRunner: 'vitest',
    vitest: { configFile: 'vitest.config.mts' },
    mutate: ['modules/*/src/**/*.ts', '!modules/*/src/**/*.test.ts', 'src/main/backend-containment.ts', 'src/main/catalog.mts', 'src/main/catalog-signature.mts', 'src/main/data-archive.ts', 'src/main/find-executable.ts', 'src/main/folders.ts', 'src/main/import-journal.ts', 'src/main/module-database.ts', 'src/main/module-manifest.mts', 'src/main/module-package.mts', 'src/main/module-process.ts', 'src/main/move-new.ts', 'src/main/module-watch.ts', 'src/main/preferences.ts', 'src/main/process-job.ts', 'src/main/process-output.ts', 'src/main/process-records.ts', 'src/main/spawn-windows.ts', 'src/main/task-queue.ts', 'src/shared/system-locale.ts', 'src/shared/theme.ts', 'scripts/module-css.mts'],
    // Stryker copies the repository into .stryker-tmp, and the unit tests need none of these, while
    // dist holds the whole packaged app.
    ignorePatterns: ['/brand', '/dist', '/out', '/test-results'],
    // Stryker rewrites tsconfig.json in its copy with the TypeScript compiler's JavaScript API, which
    // TypeScript 7 no longer has. The rewrite only fixes paths that leave the repository, which
    // these tsconfigs do not have, and a tsconfigFile that does not exist skips it.
    tsconfigFile: 'no-tsconfig-for-stryker.json',
    // Runs again only the mutants in code or tests that changed since reports/stryker-incremental.json.
    // It does not see a new test for code that did not change, nor changes in what the code reads,
    // like Tailwind or the app's CSS, so run with --force after those.
    incremental: true,
    // A test runner for each of four cores, which runs every mutant still, in the memory of a machine
    // of 16 GB that other programs use too.
    concurrency: 4,
    reporters: ['clear-text', 'progress', 'html'],
} satisfies PartialStrykerOptions
