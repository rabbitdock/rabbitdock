// This file is .mts so that scripts/build-module.mts can import it with Node, which would otherwise
// treat a .ts file in this package as CommonJS and warn when it finds ES module syntax.

// The versions of the module contract this app supports, oldest first. Each module declares the one
// it was written for, and a module written for another version is not loaded. The contract covers
// the host object (React, cn and the components in src/renderer/src/host-ui.ts), the tokens in
// src/renderer/src/tokens.css, the Tailwind version, whose @property registrations and keyframes
// every stylesheet on the page shares, and the types in src/shared/module-contract.ts. A change to
// any of them that breaks a module built before it needs a new version that the app no longer
// supports the old one beside, so that a module updated on its own never runs against an app it
// does not fit. A change that only adds, like 2, which gives the page a folder picker and the
// backend a cache folder, processes that end with it and a rename that never replaces, keeps the
// older version, whose modules run unchanged, while an app that only knows the older one refuses a
// module written for the new.
export const MODULE_CONTRACTS: readonly number[] = [1, 2]

export interface ModuleManifest {
    id: string
    name: string
    // One short sentence on what the module does, which the list of modules to install shows.
    description: string
    version: string
    contract: number
    // Every class in the module's stylesheet starts with it, and the module's build refuses rules
    // that reach beyond those classes, so the module's styles cannot touch the app or another
    // module. No two installed modules may share one.
    cssPrefix: string
}

// The id becomes a folder name and part of a URL, so it holds nothing that could change either.
const ID_PATTERN = /^[a-z][a-z0-9-]*$/
// Device names that Windows does not allow as a folder name. The pattern above already rules out
// the forms with an extension or a superscript digit.
const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/
const VERSION_PATTERN = /^\d+\.\d+\.\d+$/
// Long enough for a sentence, short enough to fit a line of the list of modules.
const MAX_DESCRIPTION_LENGTH = 120
// Tailwind only takes lowercase letters as a prefix.
const CSS_PREFIX_PATTERN = /^[a-z]+$/

// Whether version, like 1.10.0, comes after than, like 1.9.2, both in a manifest's form. A version
// in another form comes after nothing.
export function isNewerVersion(version: string, than: string): boolean {
    if (!VERSION_PATTERN.test(version) || !VERSION_PATTERN.test(than)) return false
    const [a, b] = [version, than].map((text) => text.split('.').map(Number))
    const difference = a!.findIndex((part, index) => part !== b![index])
    // With no part different both sides are undefined, which is not greater. Where the parts differ,
    // > and >= agree.
    // Stryker disable next-line EqualityOperator
    return a![difference]! > b![difference]!
}

// Whether a module could have this id, which also names its folders, like in a .rabbitdock file.
export function isModuleId(value: unknown): value is string {
    return typeof value === 'string' && ID_PATTERN.test(value) && !WINDOWS_RESERVED_NAME.test(value)
}

// The fields that a module's manifest and its entry in the list of modules share, see catalog.mts.
export type ModuleFields = Pick<ModuleManifest, 'id' | 'name' | 'description' | 'version'>

// Checks those fields and throws with the reason when one is not valid.
export function parseModuleFields(value: Record<string, unknown>): ModuleFields {
    const { id, name, description, version } = value
    if (typeof id !== 'string' || !ID_PATTERN.test(id)) {
        throw new Error('the id must be lowercase letters, digits and hyphens, starting with a letter')
    }
    if (WINDOWS_RESERVED_NAME.test(id)) throw new Error(`the id ${id} is a device name that Windows reserves`)
    if (typeof name !== 'string' || name.trim() === '') throw new Error('the name must be a non-empty string')
    if (typeof description !== 'string' || description.trim() === '' || description.length > MAX_DESCRIPTION_LENGTH) {
        throw new Error(`the description must be a non-empty string of up to ${MAX_DESCRIPTION_LENGTH} characters`)
    }
    if (typeof version !== 'string' || !VERSION_PATTERN.test(version)) throw new Error('the version must look like 1.2.3')
    return { id, name, description, version }
}

// Checks the parsed manifest.json of a module, against the versions of the contract that an app
// supports, and throws with the reason when it is not valid.
export function parseManifest(value: unknown, contracts = MODULE_CONTRACTS): ModuleManifest {
    if (typeof value !== 'object' || value === null) throw new Error('the manifest is not an object')
    const fields = parseModuleFields(value as Record<string, unknown>)
    const { cssPrefix } = value as Record<string, unknown>
    const contract = contracts.find((item) => item === (value as Record<string, unknown>)['contract'])
    if (contract === undefined) throw new Error(`the contract must be ${contracts.join(' or ')}`)
    if (typeof cssPrefix !== 'string' || !CSS_PREFIX_PATTERN.test(cssPrefix)) {
        throw new Error('the cssPrefix must be lowercase letters only')
    }
    return { ...fields, contract, cssPrefix }
}
