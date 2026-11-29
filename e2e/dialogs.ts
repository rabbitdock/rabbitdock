import type { ElectronApplication } from '@playwright/test'

// What the main process's dialogs answer, in order, since a test cannot click a dialog of the
// system. A file dialog answers with a path, or as canceled for null, and a message box with the
// index of its button.
interface Answers {
    save?: (string | null)[]
    open?: (string | null)[]
    message?: number[]
}

// Replaces the dialogs, which then count how many times each one showed.
export async function answerDialogs(app: ElectronApplication, answers: Answers) {
    await app.evaluate(({ dialog }, { save, open, message }) => {
        const shown = { save: 0, open: 0, message: 0 }
        Object.assign(globalThis, { dialogsShown: shown })
        Object.assign(dialog, {
            showSaveDialog: async () => {
                const filePath = save![shown.save++]
                return { canceled: filePath === null, filePath: filePath ?? '' }
            },
            showOpenDialog: async () => {
                const filePath = open![shown.open++]
                return { canceled: filePath === null, filePaths: filePath === null ? [] : [filePath] }
            },
            showMessageBox: async () => ({ response: message![shown.message++], checkboxChecked: false }),
        })
    }, { save: answers.save ?? [], open: answers.open ?? [], message: answers.message ?? [] })
}

export function dialogsShown(app: ElectronApplication): Promise<{ save: number; open: number; message: number }> {
    return app.evaluate(() => (globalThis as unknown as { dialogsShown: { save: number; open: number; message: number } }).dialogsShown)
}
