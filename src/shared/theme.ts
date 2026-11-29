// The app's theme, which the main process applies to every window through nativeTheme.themeSource,
// so the prefers-color-scheme media query follows it in the shell and in every module alike.
export const THEMES = ['system', 'light', 'dark'] as const

export type Theme = (typeof THEMES)[number]

export function isTheme(value: unknown): value is Theme {
    return THEMES.includes(value as Theme)
}
