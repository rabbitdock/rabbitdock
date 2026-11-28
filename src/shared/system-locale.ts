// The main process passes the system's regional format to the preload in this argument of the
// window, see additionalArguments in src/main/index.ts.
export const SYSTEM_LOCALE_ARGUMENT = '--rabbitdock-system-locale='

// The locale in the window's arguments, in its canonical form, or the fallback when the argument is
// missing or holds something that is not a locale.
export function systemLocaleFrom(argv: readonly string[], fallback: string): string {
    const value = argv.find((argument) => argument.startsWith(SYSTEM_LOCALE_ARGUMENT))?.slice(SYSTEM_LOCALE_ARGUMENT.length)
    try {
        return Intl.getCanonicalLocales(value)[0] ?? fallback
    } catch {
        return fallback
    }
}
