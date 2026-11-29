import { describe, expect, it } from 'vitest'
import { taskQueue } from './task-queue'

describe('taskQueue', () => {
    it('starts each task once the one before it ends, even when that one fails', async () => {
        const oneAtATime = taskQueue()
        const steps: string[] = []
        let finishFirst = () => {}
        const first = oneAtATime(async () => {
            steps.push('first starts')
            await new Promise<void>((resolve) => (finishFirst = resolve))
            steps.push('first fails')
            throw new Error('first failed')
        })
        const second = oneAtATime(async () => {
            steps.push('second runs')
            return 2
        })
        await Promise.resolve()
        expect(steps).toEqual(['first starts'])
        finishFirst()
        await expect(first).rejects.toThrow('first failed')
        await expect(second).resolves.toBe(2)
        expect(steps).toEqual(['first starts', 'first fails', 'second runs'])
        await expect(oneAtATime(async () => 3)).resolves.toBe(3)
    })

    it('says whether a task runs or waits, and when the tasks queued so far have ended', async () => {
        const oneAtATime = taskQueue()
        expect(oneAtATime.busy()).toBe(false)
        await oneAtATime.idle()
        let finish = () => {}
        const first = oneAtATime(() => new Promise<void>((resolve) => (finish = resolve)))
        const second = oneAtATime(async () => {
            throw new Error('second failed')
        })
        expect(oneAtATime.busy()).toBe(true)
        let idle = false
        const settled = oneAtATime.idle().then(() => (idle = true))
        await Promise.resolve()
        expect(idle).toBe(false)
        finish()
        await first
        await expect(second).rejects.toThrow('second failed')
        await settled
        expect(oneAtATime.busy()).toBe(false)
    })
})