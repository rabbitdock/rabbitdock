// Checks for a module's stylesheet, used by scripts/build-module.mts. A module's CSS loads next to
// the app's and to the other modules', so its rules may only reach the module's own elements. The
// exceptions are the module's own theme variables, keyframes and properties, which carry its prefix,
// and the global rules Tailwind writes for its internal --tw-* variables, which have to be exactly
// what the installed Tailwind writes for them in every stylesheet. The modules are the project's
// own, so the checks are there to catch mistakes, not to stop a module written to get around them.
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
    // What Tailwind writes for its global names, keyed by name.
    properties: Map<string, string>
    keyframes: Map<string, string>
    // The value each --tw-* variable gets in the fallback rule of @layer properties.
    fallbacks: Map<string, string>
    // Prefixes that would make a module's classes or variables the same as the app's.
    reservedPrefixes: Set<string>
}

// Compiles every class the installed Tailwind suggests, every utility with an arbitrary value, which
// some only take, and every variant, which can write global rules too, like before: does. That takes
// about a second and teaches what global rules Tailwind writes. Tailwind writes a prefix like a
// variant (prefix:class) and at the start of a module's theme variables (--prefix-name), so a prefix
// may not be a variant, the first word of a theme variable or of one of the app's variables or
// keyframes in appCss, or tw, which Tailwind keeps for itself.
export async function loadTailwindFacts(base: string, appCss: string[]): Promise<TailwindFacts> {
    const system = await __unstable__loadDesignSystem(TAILWIND, { base })
    const classes = system.getClassList().map(([name]) => name)
    for (const root of system.utilities.keys('functional')) classes.push(`${root}-[1px]`, `${root}-[red]`)
    for (const { name, values } of system.getVariants()) classes.push(`${name}${values.length > 0 ? `-${values[0]}` : ''}:block`)
    const compiler = await compile(TAILWIND, { base, onDependency: () => {} })
    const css = optimize(compiler.build(classes), { minify: false }).code
    const facts: TailwindFacts = { properties: new Map(), keyframes: new Map(), fallbacks: new Map(), reservedPrefixes: new Set(['tw']) }
    for (const { rule, layers } of walk(parse(css).rules)) {
        if (rule.type === 'property') facts.properties.set(rule.value.name, key(rule))
        if (rule.type === 'keyframes') facts.keyframes.set(keyframesName(rule), key(rule))
        if (rule.type === 'style' && layers.includes('properties') && isFallback(rule)) {
            for (const declaration of declarations(rule)) {
                if (declaration.property === 'custom') facts.fallbacks.set(declaration.value.name, key(declaration))
            }
        }
    }
    for (const variant of system.variants.keys()) facts.reservedPrefixes.add(variant)
    for (const [name] of system.theme.entries()) facts.reservedPrefixes.add(firstWord(name))
    for (const text of appCss) for (const match of text.matchAll(/(?:--|@keyframes\s+)([a-z]+)/g)) facts.reservedPrefixes.add(match[1]!)
    return facts
}

function firstWord(variable: string): string {
    return variable.replace(/^--/, '').split('-')[0]!
}

interface Parsed {
    rules: Rule[]
    urls: string[]
}

function parse(css: string): Parsed {
    const parsed: Parsed = { rules: [], urls: [] }
    transform({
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

// Every rule of a stylesheet, with the at-rules that group it flattened away and the names of the
// layers it sits in.
function* walk(rules: Rule[], layers: string[] = []): Generator<{ rule: Rule; layers: string[] }> {
    for (const rule of rules) {
        if (rule.type === 'layer-statement') continue
        const inner = GROUPING_RULES.has(rule.type) && 'value' in rule ? (rule.value as { rules?: Rule[]; name?: string[] }) : undefined
        if (inner?.rules) yield* walk(inner.rules, rule.type === 'layer-block' ? [...layers, ...(inner.name ?? [])] : layers)
        else yield { rule, layers }
    }
}

function key(node: unknown): string {
    return JSON.stringify(node, (name, value: unknown) => (name === 'loc' ? undefined : value))
}

function keyframesName(rule: Extract<Rule, { type: 'keyframes' }>): string {
    return 'value' in rule.value.name ? rule.value.name.value : ''
}

function declarations(rule: Extract<Rule, { type: 'style' }>): Declaration[] {
    return [...(rule.value.declarations?.declarations ?? []), ...(rule.value.declarations?.importantDeclarations ?? [])]
}

// The selectors of the rule in @layer properties where Tailwind gives its variables their first value.
function isFallback(rule: Extract<Rule, { type: 'style' }>): boolean {
    return rule.value.selectors.every(
        ([component, ...rest]) =>
            rest.length === 0 &&
            (component?.type === 'universal' || (component?.type === 'pseudo-element' && ['before', 'after', 'backdrop'].includes(component.kind))),
    )
}

// True when an element a selector matches has a class with the prefix or sits inside one that has.
// A selector list in :is() or :where() counts only when every selector in it does, and :not() or
// :has() never count, because they match elements without the class. Siblings count once the
// selector is inside a module element, because they share its parent.
function reachesOnlyTheModule(selector: Selector, prefix: string): boolean {
    const compounds: SelectorComponent[][] = [[]]
    const combinators: string[] = []
    for (const component of selector) {
        if (component.type === 'combinator') {
            combinators.push(component.value)
            compounds.push([])
        } else {
            compounds.at(-1)!.push(component)
        }
    }
    const scoped = (compound: SelectorComponent[]) =>
        compound.some(
            (component) =>
                (component.type === 'class' && component.name.startsWith(`${prefix}:`)) ||
                (component.type === 'pseudo-class' &&
                    (component.kind === 'is' || component.kind === 'where') &&
                    component.selectors.every((inner) => reachesOnlyTheModule(inner, prefix))),
        )
    if (scoped(compounds.at(-1)!)) return true
    const first = compounds.findIndex(scoped)
    if (first === -1) return false
    let inside = false
    for (const combinator of combinators.slice(first)) {
        if (combinator === 'descendant' || combinator === 'child') inside = true
        else if (combinator === 'next-sibling' || combinator === 'later-sibling') {
            if (!inside) return false
        } else if (combinator !== 'pseudo-element') {
            return false
        }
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
    for (const { rule, layers } of walk(built.rules)) {
        if (rule.type === 'style') {
            // Tailwind flattens nesting, so nested rules come from CSS it did not process.
            if (rule.value.rules && rule.value.rules.length > 0) problems.push('a nested rule, which the checks cannot follow')
            const outside = rule.value.selectors.filter((selector) => !reachesOnlyTheModule(selector, prefix))
            if (outside.length === 0) continue
            const all = declarations(rule)
            const ownVariables = all.every((declaration) => declaration.property === 'custom' && declaration.value.name.startsWith(`--${prefix}-`))
            const onRoot = outside.every(([component, ...rest]) => rest.length === 0 && component?.type === 'pseudo-class' && ['root', 'host'].includes(component.kind))
            const tailwindFallback =
                layers.includes('properties') &&
                isFallback(rule) &&
                all.every((declaration) => declaration.property === 'custom' && tailwind.fallbacks.get(declaration.value.name) === key(declaration))
            if ((onRoot && ownVariables) || tailwindFallback) continue
            problems.push(`a rule for elements outside the module (${outside.length} of its selectors)`)
        } else if (rule.type === 'keyframes') {
            const name = keyframesName(rule)
            if (!name.startsWith(`${prefix}-`) && tailwind.keyframes.get(name) !== key(rule)) {
                problems.push(`@keyframes ${name}, whose name does not start with ${prefix}-`)
            }
        } else if (rule.type === 'property') {
            const name = rule.value.name
            if (!name.startsWith(`--${prefix}-`) && tailwind.properties.get(name) !== key(rule)) {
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
// not minify the stylesheet. The tests use it to check real Tailwind output.
export async function compileModuleCss(prefix: string, sourceDir: string, tokensImport: string, css = ''): Promise<string> {
    const compiler = await compile(`${moduleCssHeader(prefix, tokensImport)}\n${css}`, { base: sourceDir, onDependency: () => {} })
    return optimize(compiler.build(scan(sourceDir)), { minify: false }).code
}

// Returns the classes in a module's sources that Tailwind knows but that lack the module's prefix.
// The module's stylesheet has no rule for them, so they only look right if the app's happens to.
// Words in text can look like classes too, so the result is a warning rather than an error.
export async function findUnprefixedClasses(sourceDir: string, tokensImport: string): Promise<string[]> {
    const compiler = await compile(
        [
            '@import "tailwindcss/theme.css" theme(reference);',
            '@import "tailwindcss/utilities.css" source(none);',
            `@import ${JSON.stringify(tokensImport)};`,
        ].join('\n'),
        { base: sourceDir, onDependency: () => {} },
    )
    const classes = new Set<string>()
    for (const { rule } of walk(parse(compiler.build(scan(sourceDir))).rules)) {
        if (rule.type !== 'style') continue
        for (const selector of rule.value.selectors) {
            const first = selector.find((component) => component.type === 'class')
            if (first?.type === 'class') classes.add(first.name)
        }
    }
    return [...classes].sort()
}
