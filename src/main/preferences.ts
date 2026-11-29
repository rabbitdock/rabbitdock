import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { isTheme, type Theme } from '../shared/theme'

// The app's own choices, kept in preferences.json in the profile.
export interface Preferences {
    theme: Theme
}

// Reads the preferences, with the default for each one that the file lacks or holds in a form the
// app does not know, and every default when the file is missing or is not JSON. Synchronous, so that
// the theme applies before the first window shows. A file that cannot be read gets a warning, while
// a missing one is only the state before the first choice.
export function readPreferences(file: string): Preferences {
    try {
        return parsePreferences(readFileSync(file).toString())
    } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') console.warn(`Could not read ${file}, so the app uses its default preferences:`, error)
        return { theme: 'system' }
    }
}

// The preferences in the text of a preferences.json, like one in a .rabbitdock file, with the
// default for each one it lacks or holds in a form the app does not know. Throws for text that is
// not JSON.
export function parsePreferences(text: string): Preferences {
    const theme = (JSON.parse(text) as { theme?: unknown } | null)?.theme
    return { theme: isTheme(theme) ? theme : 'system' }
}

// Writes the preferences to a file beside the real one first and then moves it into place, so that
// a crash halfway never leaves a broken file.
export function writePreferences(file: string, preferences: Preferences): void {
    const draft = `${file}.tmp`
    writeFileSync(draft, `${JSON.stringify(preferences, null, 4)}\n`)
    renameSync(draft, file)
}
