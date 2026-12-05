import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import { relayOutput } from './process-output'

describe('relayOutput', () => {
    it('hands each chunk to the function for its stream, drops those that have none, and ends with the stream', async () => {
        const stdout = vi.fn()
        const relay = relayOutput({ stdout }, () => {})
        const [out, err] = [new PassThrough(), new PassThrough()]
        const taken = Promise.all([relay.take('stdout', out), relay.take('stderr', err)])
        out.write('one')
        err.write('dropped')
        out.end('two')
        err.end()
        await taken
        expect(stdout.mock.calls.map(([chunk]) => String(chunk))).toEqual(['one', 'two'])
        expect(() => relay.rethrow()).not.toThrow()
    })

    it('stops at the first function that throws, which ends the process once, and throws what it threw', async () => {
        const failure = new Error('No room for more')
        const stdout = vi.fn(() => {
            throw failure
        })
        const stderr = vi.fn()
        const onFailure = vi.fn()
        const relay = relayOutput({ stdout, stderr }, onFailure)
        const [out, err] = [new PassThrough(), new PassThrough()]
        const taken = Promise.all([relay.take('stdout', out), relay.take('stderr', err)])
        out.write('one')
        await new Promise((resolve) => setImmediate(resolve))
        out.end('two')
        err.end('three')
        await taken
        expect(stdout).toHaveBeenCalledOnce()
        expect(stderr).not.toHaveBeenCalled()
        expect(onFailure).toHaveBeenCalledOnce()
        expect(() => relay.rethrow()).toThrow(failure)
    })

    it('ends a stream that breaks like one that closes', async () => {
        const relay = relayOutput({}, () => {})
        const out = new PassThrough()
        const taken = relay.take('stdout', out)
        out.destroy(new Error('EPIPE'))
        await expect(taken).resolves.toBeUndefined()
    })
})
