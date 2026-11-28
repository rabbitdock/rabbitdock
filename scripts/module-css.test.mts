import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkModuleCss, compileModuleCss, findUnprefixedClasses, loadTailwindFacts, moduleCssHeader, type TailwindFacts } from './module-css.mts'

const repository = join(import.meta.dirname, '..')
const appCssDir = join(repository, 'src', 'renderer', 'src')
const folders: string[] = []
let tailwind: TailwindFacts

function appCss(): string[] {
    return readdirSync(appCssDir)
        .filter((name) => name.endsWith('.css'))
        .map((name) => readFileSync(join(appCssDir, name), 'utf8'))
}

beforeAll(async () => {
    tailwind = await loadTailwindFacts(repository, appCss())
})

afterAll(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

// A module's src folder inside the repository, where tailwindcss resolves, that uses the given
// classes, and the path from it to the app's tokens.
function moduleFolder(classes: string): { folder: string; tokensImport: string } {
    mkdirSync(join(repository, 'out'), { recursive: true })
    const folder = mkdtempSync(join(repository, 'out', 'module-css-test-'))
    folders.push(folder)
    writeFileSync(join(folder, 'index.tsx'), `export default () => <p className="${classes}" />\n`)
    return { folder, tokensImport: relative(folder, join(appCssDir, 'tokens.css')).replaceAll('\\', '/') }
}

// Compiles a module's stylesheet with Tailwind the way its build does.
async function moduleCss(classes: string, css = ''): Promise<string> {
    const { folder, tokensImport } = moduleFolder(classes)
    return compileModuleCss('p', folder, tokensImport, css)
}

const check = (css: string, prefix = 'p') => checkModuleCss(css, prefix, tailwind)

// Exactly one problem, which says what it is about.
const oneProblem = (about: string) => [expect.stringContaining(about)]

// Variants that put the prefixed class in different places of a selector, siblings inside the
// module, and classes that make Tailwind write global rules.
const VARIANTS = [
    'p:p-2 p:border p:leading-tight p:hover:bg-accent p:animate-spin p:shadow-md p:ring-2 p:translate-x-1',
    'p:peer p:peer-checked:italic p:in-focus:italic p:group p:group-hover:underline p:*:mt-1 p:[&_li+li]:mt-2',
    "p:has-checked:font-bold p:before:content-['→'] p:space-y-2 p:@container p:@md:flex p:starting:opacity-0",
    'p:supports-[display:grid]:grid p:bg-linear-to-r p:from-accent p:motion-safe:animate-pulse p:dark:underline',
].join(' ')

describe('moduleCssHeader', () => {
    it("puts Tailwind with the module's prefix and the app's tokens above the module's stylesheet", () => {
        expect(moduleCssHeader('p', '../tokens.css').split('\n')).toEqual([
            '@layer theme, base, components, utilities;',
            '@import "tailwindcss/theme.css" layer(theme) prefix(p);',
            '@import "tailwindcss/utilities.css" layer(utilities) prefix(p) source("./");',
            '@import "../tokens.css";',
        ])
    })

    it("gives the module's classes the app's colors", async () => {
        expect(await moduleCss('p:bg-accent')).toContain('var(--accent)')
    })
})

describe('checkModuleCss', () => {
    it('accepts what Tailwind writes for a module that uses many variants', async () => {
        expect(check(await moduleCss(VARIANTS))).toEqual([])
    })

    it('accepts @theme, @utility, @custom-variant, @apply and @source inline in the module', async () => {
        const css = [
            '@theme { --shadow-glow: 0 0 4px red; }',
            '@utility card { padding: 1rem; }',
            '@custom-variant inside-list (ul &);',
            '@layer components { .p\\:panel { @apply p:p-6 p:shadow-md; } }',
            '@source inline("p:{font-bold,font-normal}");',
        ].join('\n')
        expect(check(await moduleCss('p:shadow-glow p:card p:inside-list:italic p:panel', css))).toEqual([])
    })

    it("accepts the module's own keyframes, properties, variables anywhere and siblings", async () => {
        const own = [
            '@keyframes p-wiggle { to { opacity: 0 } }',
            '@property --p-angle { syntax: "<angle>"; inherits: false; initial-value: 0deg }',
            ':root { --p-brand: red }',
            'aside { --p-brand: blue }',
            '.p\\:list li + li { margin-top: 1px }',
            'aside + .p\\:list span { margin-top: 1px }',
        ].join('\n')
        expect(check(`${await moduleCss('p:p-2')}\n${own}`)).toEqual([])
    })

    it('refuses arbitrary variants that reach beyond the module', async () => {
        expect(check(await moduleCss('p:[body:has(&)_aside]:bg-[red]'))).toEqual(oneProblem('outside the module'))
        expect(check(await moduleCss('p:[&~*]:italic'))).toEqual(oneProblem('outside the module'))
    })

    it.each([
        ['a class of the app', '.flex { color: red }', 'outside the module'],
        ['a variable of its own next to a style', 'aside { --p-brand: blue; color: red }', 'outside the module'],
        ['a selector list with an element of the app', ':is(.p\\:x, aside) { color: red }', 'outside the module (1 of its selectors)'],
        ['a sibling of a module element', '.p\\:x ~ * { color: red }', 'outside the module'],
        ['the next sibling of a module element', '.p\\:x + aside { color: red }', 'outside the module'],
        ['a sibling of a module element inside an element of the app', 'aside .p\\:x ~ span { color: red }', 'outside the module'],
        ['an element that has a module element', 'aside:has(.p\\:x) { color: red }', 'outside the module'],
        ['every element without the class', ':not(.p\\:x) { color: red }', 'outside the module'],
        ['a nested rule', '.p\\:x { body:has(&) aside { color: red } }', 'a nested rule'],
        ['a Tailwind variable on every element', '* { --tw-leading: 3 }', 'outside the module'],
        ['a different fallback for a Tailwind variable', '@layer properties { *, :before, :after, ::backdrop { --tw-leading: 3 } }', 'outside the module'],
        ["Tailwind's fallback on an element of the app", 'aside { --tw-leading: initial }', 'outside the module'],
        ["Tailwind's fallback in its layer on an element of the app", '@layer properties { aside { --tw-leading: initial } }', 'outside the module'],
        ["Tailwind's fallback in its layer inside every element", '@layer properties { * aside { --tw-leading: initial } }', 'outside the module'],
        ["Tailwind's fallback in its layer on another pseudo-element", '@layer properties { ::marker { --tw-leading: initial } }', 'outside the module'],
        ["Tailwind's fallback in its layer on a list with an element of the app", '@layer properties { *, aside { --tw-leading: initial } }', 'outside the module'],
        ["Tailwind's fallback in its layer next to a style", '@layer properties { * { --tw-leading: initial; color: red } }', 'outside the module'],
        // Outside any layer it would beat the app's utilities, which sit in a layer.
        ["Tailwind's fallback outside its layer", '* { --tw-leading: initial }', 'outside the module'],
        ["Tailwind's fallback in a layer without a name", '@layer { * { --tw-leading: initial } }', 'outside the module'],
        ["Tailwind's fallback in another layer", '@layer utilities { * { --tw-leading: initial } }', 'outside the module'],
        ["Tailwind's fallback in a container named like its layer", '@container properties (min-width: 1px) { * { --tw-leading: initial } }', 'outside the module'],
        ['a style of Tailwind in its layer of fallbacks', '@layer properties { * { color: red } }', 'outside the module'],
        ['a variable of its own next to an important style', 'aside { --p-brand: blue; color: red !important }', 'outside the module'],
        ['a variable of the app on :root', ':root { --background: red }', 'outside the module'],
        ['a different registration of a Tailwind property', '@property --tw-border-style { syntax: "*"; inherits: false; initial-value: dashed }', '@property --tw-border-style'],
        ['a property without the prefix', '@property --angle { syntax: "<angle>"; inherits: false; initial-value: 0deg }', '@property --angle'],
        ['different keyframes under a Tailwind name', '@keyframes spin { to { opacity: 0 } }', '@keyframes spin'],
        ['keyframes without the prefix', '@keyframes wobble { to { opacity: 0 } }', '@keyframes wobble'],
        ['a counter style', '@counter-style x { system: cyclic }', 'an @counter-style rule'],
        ['a font', '@font-face { font-family: X; src: local(Arial) }', 'an @font-face rule'],
        ['a url()', '.p\\:x { background-image: url(https://example.com/a.png) }', 'url(https://example.com/a.png), which the Content-Security-Policy blocks'],
    ])('refuses %s', async (_name, rule, about) => {
        expect(check(`${await moduleCss('p:p-2 p:leading-tight p:border')}\n${rule}`)).toEqual(oneProblem(about))
    })

    it('refuses an @import, and a stylesheet that does not parse', async () => {
        const css = await moduleCss('p:p-2')
        expect(check(`@import url("https://example.com/a.css");\n${css}`)).toEqual(oneProblem('an @import rule'))
        // An @import after other rules is not CSS.
        expect(check(`${css}\n@import url("https://example.com/a.css");`)).toEqual(oneProblem('a stylesheet that does not parse'))
    })

    it.each([
        ['a Tailwind variant', 'hover'],
        ['the start of a Tailwind theme variable', 'spacing'],
        ['the start of a theme variable of the app', 'font'],
        ['the start of a variable of the app', 'muted'],
        ["Tailwind's own prefix", 'tw'],
    ])('refuses a prefix that is %s', (_name, prefix) => {
        expect(check('', prefix)).toEqual(oneProblem(`the prefix ${prefix}, which Tailwind or the app also uses`))
    })

    it("refuses a prefix that starts one of the app's keyframes", async () => {
        const facts = await loadTailwindFacts(repository, ['@keyframes  accordion-down { to { opacity: 0 } }'])
        expect(checkModuleCss('', 'accordion', facts)).toEqual(oneProblem('the prefix accordion'))
        expect(checkModuleCss('', 'down', facts)).toEqual([])
    })
})

describe('findUnprefixedClasses', () => {
    // p-2 needs Tailwind's theme, bg-accent the app's tokens, and the rule of space-y-2 does not
    // start with its class.
    it('finds the classes Tailwind knows that a module uses without its prefix', async () => {
        const { folder, tokensImport } = moduleFolder('p:p-2 flex p-2 bg-accent space-y-2 not-a-class')
        expect((await findUnprefixedClasses(folder, tokensImport)).sort()).toEqual(['bg-accent', 'flex', 'p-2', 'space-y-2'])
    })
})
