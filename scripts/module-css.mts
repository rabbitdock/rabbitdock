// Checks for a module's stylesheet, used by scripts/build-module.mts. A module's CSS loads next to
// the app's and to the other modules', so its rules may only reach the module's own elements. The
// exceptions are the module's own variables, keyframes and properties, which carry its prefix, and
// the global rules Tailwind writes for its internal --tw-* variables, which have to be exactly what
// the installed Tailwind writes for them in every stylesheet. The modules are the project's own, so
// the checks are there to catch mistakes, not to stop a module written to get around them.
import { Buffer } from 'node:buffer'
import { __unstable__loadDesignSystem, compile, optimize } from '@tailwindcss/node'
import { Scanner } from '@tailwindcss/oxide'
import { transform, type Declaration, type Rule, type Selector, type SelectorComponent } from 'lightningcss'

// The top of every module's stylesheet. Tailwind's theme and utilities come with the module's
// prefix and without Preflight, which stays in the app's stylesheet with the font, and the app's
// tokens give the classes the app's colors. tokensImport is relative to the module's src folder.
export function moduleCssHeader(prefix: string, tokensImport: string): string {
    return [
        '@layer theme, base, components, utilities;',
        `@import "tailwindcss/theme.css" layer(theme) prefix(${prefix});`,
        `@import "tailwindcss/utilities.css" layer(utilities) prefix(${prefix}) source("./");`,
        `@import ${JSON.stringify(tokensImport)};`,
    ].join('\n')
}

const TAILWIND = '@import "tailwindcss/theme.css";\n@import "tailwindcss/utilities.css" source(none);'

export interface TailwindFacts {
    // The keys, see key, of the @property and @keyframes rules Tailwind writes and of the
    // declarations in the fallback rule of its @layer properties, which give its variables their
    // first value.
    globals: Set<string>
    // Prefixes that would make a module's classes or variables the same as the app's.
    reservedPrefixes: Set<string>
}

// Compiles every class the installed Tailwind suggests, and every utility with an arbitrary value,
// because some take nothing else, like content-['x'], the only class that registers --tw-content.
// That takes about a second and teaches what global rules Tailwind writes. Tailwind writes a prefix
// like a variant (prefix:class) and at the start of a module's theme variables (--prefix-name), so a
// prefix may not be a variant, the first word of a theme variable or of one of the app's variables
// or keyframes in appCss, or tw, which Tailwind keeps for itself.
export async function loadTailwindFacts(base: string, appCss: string[]): Promise<TailwindFacts> {
    const system = await __unstable__loadDesignSystem(TAILWIND, { base })
    const classes = system.getClassList().map(([name]) => name)
    for (const root of system.utilities.keys('functional')) classes.push(`${root}-[red]`)
    const compiler = await compile(TAILWIND, { base, onDependency: () => {} })
    // The module's build does not minify, see build-module.mts, so neither does this, although the
    // rules Tailwind writes today parse the same either way.
    // Stryker disable next-line BooleanLiteral,ObjectLiteral
    const css = optimize(compiler.build(classes), { minify: false }).code
    const facts: TailwindFacts = { globals: new Set(), reservedPrefixes: new Set(['tw']) }
    for (const { rule, inProperties } of walk(parse(css).rules)) {
        if (rule.type === 'property' || rule.type === 'keyframes') facts.globals.add(key(rule))
        // Tailwind's @layer properties only holds its fallback rule, so a test of the rule's type or
        // selectors would change nothing. A rule there of another type fails in declarations.
        else if (inProperties) {
            for (const declaration of declarations(rule as Extract<Rule, { type: 'style' }>)) facts.globals.add(key(declaration))
        }
    }
    for (const variant of system.variants.keys()) facts.reservedPrefixes.add(variant)
    for (const [name] of system.theme.entries()) facts.reservedPrefixes.add(firstWord(name))
    for (const text of appCss) for (const match of text.matchAll(/(?:--|@keyframes\s+)([a-z]+)/g)) facts.reservedPrefixes.add(match[1]!)
    return facts
}

// Theme variables start with --, like --spacing and --color-red-500.
function firstWord(variable: string): string {
    return variable.slice(2).split('-')[0]!
}

interface Parsed {
    rules: Rule[]
    urls: string[]
}

function parse(css: string): Parsed {
    const parsed: Parsed = {
        // The StyleSheet visitor always replaces them, so their first value only satisfies TypeScript.
        // Stryker disable next-line ArrayDeclaration
        rules: [],
        urls: [],
    }
    transform({
        // Only names the stylesheet in lightningcss's errors, which the check reports.
        // Stryker disable next-line StringLiteral
        filename: 'module.css',
        code: Buffer.from(css),
        visitor: {
            StyleSheet(sheet) {
                parsed.rules = sheet.rules as Rule[]
            },
            Url(url) {
                parsed.urls.push(url.url)
            },
        },
    })
    return parsed
}

// At-rules that only group other rules, which are checked one by one.
const GROUPING_RULES = new Set(['layer-block', 'media', 'supports', 'container', 'starting-style'])

// Every rule of a stylesheet, with the at-rules that group it flattened away, and whether it sits in
// @layer properties. Only a layer block has a list of names, which is ['properties'] for that layer.
function* walk(rules: Rule[], inProperties = false): Generator<{ rule: Rule; inProperties: boolean }> {
    for (const rule of rules) {
        if (rule.type === 'layer-statement') continue
        const inner = GROUPING_RULES.has(rule.type) && 'value' in rule ? (rule.value as { rules?: Rule[]; name?: unknown }) : undefined
        if (inner?.rules) yield* walk(inner.rules, inProperties || (Array.isArray(inner.name) && inner.name.includes('properties')))
        else yield { rule, inProperties }
    }
}

// A rule or declaration as text, without its place in the file, to compare it with Tailwind's.
function key(node: unknown): string {
    return JSON.stringify(node, (name, value: unknown) => (name === 'loc' ? undefined : value))
}

// lightningcss always fills both lists, an empty rule included, although its types mark them optional.
function declarations(rule: Extract<Rule, { type: 'style' }>): Declaration[] {
    const block = rule.value.declarations!
    return [...block.declarations!, ...block.importantDeclarations!]
}

// The selectors Tailwind gives its fallback rule in @layer properties, as a component type or the
// kind of a pseudo-element.
const FALLBACK_SELECTORS = new Set(['universal', 'before', 'after', 'backdrop'])

// True for the rule in @layer properties where Tailwind gives its variables their first value.
function isFallback(rule: Extract<Rule, { type: 'style' }>): boolean {
    return rule.value.selectors.every((selector) => {
        if (selector.length !== 1) return false
        const component = selector[0]!
        return FALLBACK_SELECTORS.has(component.type === 'pseudo-element' ? component.kind : component.type)
    })
}

// True when an element a selector matches has a class with the prefix or sits inside one that has.
// A selector list in :is() or :where() counts only when every selector in it does, and :not() or
// :has() never count, because they match elements without the class. Siblings count once the
// selector is inside a module element, because they share its parent. lightningcss keeps
// pseudo-elements, ::part() and ::slotted() included, in the compound before them, and parses no
// combinators other than descendant, child and the two siblings.
function reachesOnlyTheModule(selector: Selector, prefix: string): boolean {
    const scoped = (component: SelectorComponent): boolean =>
        component.type === 'pseudo-class'
            ? (component.kind === 'is' || component.kind === 'where') && component.selectors.every((inner) => reachesOnlyTheModule(inner, prefix))
            : component.type === 'class' && component.name.startsWith(`${prefix}:`)
    // Whether each compound, the parts between two combinators, has a scoped component.
    const compounds = [false]
    const combinators: string[] = []
    for (const component of selector) {
        if (component.type === 'combinator') {
            combinators.push(component.value)
            compounds.push(false)
        } else if (scoped(component)) {
            compounds[compounds.length - 1] = true
        }
    }
    if (compounds.at(-1)) return true
    const first = compounds.indexOf(true)
    if (first === -1) return false
    let inside = false
    for (const combinator of combinators.slice(first)) {
        if (combinator === 'descendant' || combinator === 'child') inside = true
        else if (!inside) return false
    }
    return true
}

// Returns what in a module's built stylesheet could reach beyond the module.
export function checkModuleCss(css: string, prefix: string, tailwind: TailwindFacts): string[] {
    const problems: string[] = []
    if (tailwind.reservedPrefixes.has(prefix)) {
        problems.push(`the prefix ${prefix}, which Tailwind or the app also uses, so the module's classes or variables could be the app's`)
    }
    let built: Parsed
    try {
        built = parse(css)
    } catch (error) {
        return [...problems, `a stylesheet that does not parse: ${(error as Error).message}`]
    }
    problems.push(...built.urls.map((url) => `url(${url}), which the Content-Security-Policy blocks`))
    for (const { rule, inProperties } of walk(built.rules)) {
        if (rule.type === 'style') {
            // Tailwind flattens nesting, so nested rules come from CSS it did not process.
            if (rule.value.rules && rule.value.rules.length > 0) problems.push('a nested rule, which the checks cannot follow')
            const outside = rule.value.selectors.filter((selector) => !reachesOnlyTheModule(selector, prefix))
            if (outside.length === 0) continue
            const all = declarations(rule)
            // The app never reads a variable with the module's prefix, which reservedPrefixes keeps
            // off the app's variables, so the module may set its own anywhere, like its theme on :root.
            const ownVariables = all.every((declaration) => declaration.property === 'custom' && declaration.value.name.startsWith(`--${prefix}-`))
            const tailwindFallback = inProperties && isFallback(rule) && all.every((declaration) => tailwind.globals.has(key(declaration)))
            if (ownVariables || tailwindFallback) continue
            problems.push(`a rule for elements outside the module (${outside.length} of its selectors)`)
        } else if (rule.type === 'keyframes') {
            const name = rule.value.name.value
            if (!name.startsWith(`${prefix}-`) && !tailwind.globals.has(key(rule))) {
                problems.push(`@keyframes ${name}, whose name does not start with ${prefix}-`)
            }
        } else if (rule.type === 'property') {
            const name = rule.value.name
            if (!name.startsWith(`--${prefix}-`) && !tailwind.globals.has(key(rule))) {
                problems.push(`@property ${name}, which registers a property for the whole page`)
            }
        } else {
            problems.push(`an @${rule.type} rule`)
        }
    }
    return problems
}

function scan(sourceDir: string): string[] {
    return new Scanner({ sources: [{ base: sourceDir, pattern: '**/*', negated: false }] }).scan()
}

// Compiles a module's src folder the way @tailwindcss/vite does in the module's build, which does
// not minify the stylesheet, like optimize by default. The tests use it to check real Tailwind output.
export async function compileModuleCss(prefix: string, sourceDir: string, tokensImport: string, css: string): Promise<string> {
    const compiler = await compile(`${moduleCssHeader(prefix, tokensImport)}\n${css}`, { base: sourceDir, onDependency: () => {} })
    return optimize(compiler.build(scan(sourceDir))).code
}

// Returns the classes in a module's sources that Tailwind knows but that lack the module's prefix.
// The module's stylesheet has no rule for them, so they only look right if the app's happens to.
// Words in text can look like classes too, so the result is a warning rather than an error.
export async function findUnprefixedClasses(sourceDir: string, tokensImport: string): Promise<string[]> {
    const system = await __unstable__loadDesignSystem(`${TAILWIND}\n@import ${JSON.stringify(tokensImport)};`, { base: sourceDir })
    const candidates = scan(sourceDir)
    const css = system.candidatesToCss(candidates)
    return candidates.filter((_, index) => css[index] !== null)
}
