// Runs each task after the one before it ends, however that one ends. The exports, imports,
// installs and uninstalls share one, so that none of them reads or moves a folder that another one
// is moving.
export type TaskQueue = <T>(task: () => Promise<T>) => Promise<T>

export function taskQueue(): TaskQueue {
    let working: Promise<unknown> = Promise.resolve()
    return (task) => {
        const run = working.then(task, task)
        working = run.catch(() => {})
        return run
    }
}