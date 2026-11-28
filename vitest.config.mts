import { defineConfig } from 'vitest/config'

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
