// Starts a process for a module's backend, see spawn in the module contract, spawn-windows.ts and
// spawn-linux.ts.
import type { ModuleProcess, ProcessOutput } from '../shared/module-contract'
import { findExecutable } from './find-executable'
import type { ProcessRecords } from './process-records'
import { spawnLinux } from './spawn-linux'
import { spawnWindows } from './spawn-windows'

// How long ending a process and what it started may take before stop and exited reject.
export const PROCESS_TIMEOUT_MS = 10_000

export async function spawnContained(file: string, args: readonly string[], output: ProcessOutput, records: ProcessRecords, platform: NodeJS.Platform = process.platform): Promise<ModuleProcess> {
    const executable = findExecutable(file, platform)
    return platform === 'win32' ? spawnWindows(executable, args, output, PROCESS_TIMEOUT_MS) : spawnLinux(executable, args, output, records, PROCESS_TIMEOUT_MS)
}
