// The main process passes the system's regional format to the preload in this argument of the
// window, see additionalArguments in src/main/index.ts.
export const SYSTEM_LOCALE_ARGUMENT = '--rabbitdock-system-locale='

// The locale in the window's arguments, see canonicalLocale.
export function systemLocaleFrom(argv: readonly string[], fallback: string): string {
    return canonicalLocale(argv.find((argument) => argument.startsWith(SYSTEM_LOCALE_ARGUMENT))?.slice(SYSTEM_LOCALE_ARGUMENT.length), fallback)
}

// A locale in its canonical form, or the fallback for one that is missing or is not a locale, like
// the C locale that Linux can report, which Intl refuses.
export function canonicalLocale(value: string | undefined, fallback: string): string {
    try {
        return Intl.getCanonicalLocales(value)[0] ?? fallback
    } catch {
        return fallback
    }
}