import { defineConfig } from 'vitest/config'

// Every test runs in New York, whose clock changes twice a year, so that the tests mean the same on
// any machine and the ones about days cross a change of the clock. Set here, before the workers
// start, since a worker thread, like the ones Stryker uses, does not see a later change.
process.env['TZ'] = 'America/New_York'

// Unit tests sit next to the code, as *.test.ts in src and modules and *.test.mts in scripts. The
// default pattern also matches *.spec.ts, which would pick up the Playwright smoke tests in e2e/.
export default defineConfig({
    test: {
        include: ['src/**/*.test.ts', 'modules/**/*.test.ts', 'scripts/**/*.test.mts'],
        // The tests of the module stylesheet check compile Tailwind, which takes about two seconds,
        // and more on a busy machine or under Stryker, past the default of five. A timeout there
        // would also count a mutant as killed.
        testTimeout: 30_000,
        hookTimeout: 30_000,
    },
})
