import { describe, expect, it } from 'vitest'
import { isModuleId, isNewerVersion, MODULE_CONTRACTS, parseManifest } from './module-manifest.mts'

const valid = { id: 'hello', name: 'Hello', description: 'Says hello.', version: '0.1.0', contract: 1, cssPrefix: 'hello' }

describe('parseManifest', () => {
    it('returns a valid manifest', () => {
        expect(parseManifest(valid)).toEqual(valid)
    })

    it('drops keys that the contract does not define', () => {
        expect(parseManifest({ ...valid, entry: '../../elsewhere.js' })).toEqual(valid)
    })

    it.each([null, undefined, 'hello', 42])('refuses %j, which is not an object', (value) => {
        expect(() => parseManifest(value)).toThrow('not an object')
    })

    it.each(['a', 'hello', 'hello-world', 'h2', 'console', 'com10', 'nul-module', 'falcon', 'xlpt1'])('accepts the id %j', (id) => {
        expect(parseManifest({ ...valid, id }).id).toBe(id)
    })

    // The id becomes a folder name and part of a URL.
    // A regular expression turns an array into its text, so ['hello'] would read as hello.
    it.each(['', 'Hello', '1hello', '-hello', 'hello_world', 'hello/../other', 'hello\\other', 'hel lo', 'héllo', 'hello\n', 42, ['hello']])(
        'refuses the id %j',
        (id) => {
            expect(() => parseManifest({ ...valid, id })).toThrow('id')
        },
    )

    it.each(['con', 'prn', 'aux', 'nul', 'com1', 'lpt9'])('refuses the id %j, which Windows reserves', (id) => {
        expect(() => parseManifest({ ...valid, id })).toThrow('Windows reserves')
    })

    it.each(['', '   ', undefined, 42])('refuses the name %j', (name) => {
        expect(() => parseManifest({ ...valid, name })).toThrow('name')
    })

    it.each(['', '   ', 'a'.repeat(121), undefined, 42])('refuses the description %j', (description) => {
        expect(() => parseManifest({ ...valid, description })).toThrow('the description must be a non-empty string of up to 120 characters')
    })

    it('accepts a description of up to 120 characters', () => {
        expect(parseManifest({ ...valid, description: 'a'.repeat(120) }).description).toBe('a'.repeat(120))
    })

    it('accepts a version with several digits in each part', () => {
        expect(parseManifest({ ...valid, version: '10.20.30' }).version).toBe('10.20.30')
    })

    it.each(['1', '1.2', '1.2.3-beta', 'v1.2.3', '1.2.3\n', 123, ['1.2.3']])('refuses the version %j', (version) => {
        expect(() => parseManifest({ ...valid, version })).toThrow('version')
    })

    it('takes a module of either contract that the app supports, so that a module of the first runs beside one of the second', () => {
        expect(MODULE_CONTRACTS).toEqual([1, 2])
        expect(parseManifest({ ...valid, contract: 1 }).contract).toBe(1)
        expect(parseManifest({ ...valid, contract: 2 }).contract).toBe(2)
    })

    it.each([0, 3, '2', 1.5, undefined])('refuses the contract %j', (contract) => {
        expect(() => parseManifest({ ...valid, contract })).toThrow('the contract must be 1 or 2')
    })

    it('refuses a module of the second contract in an app that only knows the first, like the apps before it', () => {
        expect(() => parseManifest({ ...valid, contract: 2 }, [1])).toThrow('the contract must be 1')
        expect(parseManifest({ ...valid, contract: 1 }, [1]).contract).toBe(1)
    })

    // Tailwind only takes lowercase letters as a prefix.
    it.each(['', 'Fin', 'fin-two', 'fin2', 'fin_two', 'fïn', undefined, 42])('refuses the cssPrefix %j', (cssPrefix) => {
        expect(() => parseManifest({ ...valid, cssPrefix })).toThrow('cssPrefix')
    })
})

describe('isModuleId', () => {
    it('takes the ids a manifest takes and nothing else', () => {
        expect(['finance', 'a', 'my-module-2'].every(isModuleId)).toBe(true)
        expect(['', 'Finance', '2fast', '-a', 'a_b', '.importing-finance', 'con', 'lpt1', undefined, 1].some(isModuleId)).toBe(false)
    })
})

describe('isNewerVersion', () => {
    it('compares each part as a number, from the first', () => {
        expect(isNewerVersion('1.10.0', '1.9.2')).toBe(true)
        expect(isNewerVersion('2.0.0', '1.99.99')).toBe(true)
        expect(isNewerVersion('1.2.4', '1.2.3')).toBe(true)
        expect(isNewerVersion('1.2.3', '1.2.3')).toBe(false)
        expect(isNewerVersion('1.9.2', '1.10.0')).toBe(false)
        expect(isNewerVersion('0.1.0', '0.2.0')).toBe(false)
    })

    it('takes a version in another form as newer than nothing', () => {
        expect(isNewerVersion('2', '1.0.0')).toBe(false)
        expect(isNewerVersion('2.0.0-beta', '1.0.0')).toBe(false)
        expect(isNewerVersion('2.0.0', '1.0')).toBe(false)
    })
})
