import type { ElectronApplication } from '@playwright/test'

// What the main process's dialogs answer, in order, since a test cannot click a dialog of the
// system. A file dialog answers with a path, or as canceled for null, and a message box with the
// index of its button.
interface Answers {
    save?: (string | null)[]
    open?: (string | null)[]
    message?: number[]
}

// Replaces the dialogs, which then count how many times each one showed, and keep the message of
// each message box and where each dialog to open something started, or null for wherever the system
// chooses. The message that the app shows as it starts waits for these, since the tests set
// RABBITDOCK_HOLD_NOTICES, see src/main/index.ts.
export async function answerDialogs(app: ElectronApplication, answers: Answers) {
    await app.evaluate(({ dialog }, { save, open, message }) => {
        const shown = { save: 0, open: 0, message: 0, messages: [] as string[], starts: [] as (string | null)[] }
        Object.assign(globalThis, { dialogsShown: shown })
        Object.assign(dialog, {
            showSaveDialog: async () => {
                const filePath = save![shown.save++]
                return { canceled: filePath === null, filePath: filePath ?? '' }
            },
            showOpenDialog: async (...args: { defaultPath?: string }[]) => {
                shown.starts.push(args.at(-1)!.defaultPath ?? null)
                const filePath = open![shown.open++]
                return { canceled: filePath === null, filePaths: filePath === null ? [] : [filePath] }
            },
            // Called with the window first when one has the focus.
            showMessageBox: async (...args: { message?: string }[]) => {
                shown.messages.push(args.at(-1)!.message!)
                return { response: message![shown.message++], checkboxChecked: false }
            },
        })
        ;(globalThis as { releaseNotices?: () => void }).releaseNotices?.()
    }, { save: answers.save ?? [], open: answers.open ?? [], message: answers.message ?? [] })
}

interface Shown {
    save: number
    open: number
    message: number
    messages: string[]
    starts: (string | null)[]
}

export function dialogsShown(app: ElectronApplication): Promise<Shown> {
    return app.evaluate(() => (globalThis as unknown as { dialogsShown: Shown }).dialogsShown)
}
