// Runs each task after the one before it ends, however that one ends. The exports, imports,
// installs and uninstalls share one, so that none of them reads or moves a folder that another one
// is moving.
export interface TaskQueue {
    <T>(task: () => Promise<T>): Promise<T>
    // Whether a task runs or waits.
    busy(): boolean
    // Settles once the tasks queued so far have ended.
    idle(): Promise<void>
}

export function taskQueue(): TaskQueue {
    let working: Promise<unknown> = Promise.resolve()
    let pending = 0
    const queue = <T>(task: () => Promise<T>): Promise<T> => {
        pending++
        const run = working.then(task, task)
        working = run.catch(() => {}).finally(() => pending--)
        return run
    }
    return Object.assign(queue, { busy: () => pending > 0, idle: () => working.then(() => {}) })
}