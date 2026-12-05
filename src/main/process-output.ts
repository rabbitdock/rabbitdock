// Hands what a process writes to the functions of a ProcessOutput, see the module contract.
import type { Readable } from 'node:stream'
import type { ProcessOutput } from '../shared/module-contract'

export interface OutputRelay {
    // Reads the stream to its end, which the promise waits for, handing each chunk to the function
    // of output for it, or dropping it when there is none or one already threw.
    take(stream: 'stdout' | 'stderr', readable: Readable): Promise<void>
    // Throws what a function of output threw, if one did.
    rethrow(): void
}

// The first function that throws stops the handing over, and onFailure, which ends the process,
// runs once.
export function relayOutput(output: ProcessOutput, onFailure: () => void): OutputRelay {
    let failure: { error: unknown } | undefined
    return {
        take: (stream, readable) =>
            new Promise((resolve) => {
                readable.on('data', (chunk: Buffer) => {
                    if (failure) return
                    try {
                        output[stream]?.(chunk)
                    } catch (error) {
                        failure = { error }
                        onFailure()
                    }
                })
                // A pipe that breaks, as one can when its process is killed, ends like one that closes.
                readable.on('error', () => {})
                readable.on('close', () => resolve())
            }),
        rethrow: () => {
            if (failure) throw failure.error
        },
    }
}
