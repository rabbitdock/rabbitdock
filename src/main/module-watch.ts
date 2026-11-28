import { watch, type FSWatcher } from 'node:fs'
import { sep } from 'node:path'

// Calls onChange with the ids of the modules whose folders in modulesDir changed, once their files
// stop changing for quietMs, because installing a module removes its folder and copies the new one
// file by file. Node watches the subfolders too, on Windows and on Linux.
export function watchModules(modulesDir: string, onChange: (ids: Set<string>) => void, quietMs = 300): FSWatcher {
    let changed = new Set<string>()
    let timer: NodeJS.Timeout | undefined
    return watch(modulesDir, { recursive: true }, (_event, filename) => {
        // Node gives the file's name on Windows and on Linux. Without one the windows still reload.
        changed.add(String(filename).split(sep)[0]!)
        clearTimeout(timer)
        timer = setTimeout(() => {
            const ids = changed
            changed = new Set()
            onChange(ids)
        }, quietMs)
    })
}
