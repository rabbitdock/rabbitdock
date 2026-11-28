import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join, relative } from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { checkModuleCss, compileModuleCss, loadTailwindFacts, type TailwindFacts } from './module-css.mts'

const repository = join(import.meta.dirname, '..')
const appCssDir = join(repository, 'src', 'renderer', 'src')
const folders: string[] = []
let tailwind: TailwindFacts

beforeAll(async () => {
    const appCss = readdirSync(appCssDir)
        .filter((name) => name.endsWith('.css'))
        .map((name) => readFileSync(join(appCssDir, name), 'utf8'))
    tailwind = await loadTailwindFacts(repository, appCss)
})

afterAll(() => {
    for (const folder of folders) rmSync(folder, { recursive: true, force: true })
})

// Compiles a module's stylesheet with Tailwind the way its build does, from a src folder inside the
// repository, where tailwindcss resolves, that uses the given classes.
async function moduleCss(classes: string, css = ''): Promise<string> {
    mkdirSync(join(repository, 'out'), { recursive: true })
    const folder = mkdtempSync(join(repository, 'out', 'module-css-test-'))
    folders.push(folder)
    writeFileSync(join(folder, 'index.tsx'), `export default () => <p className="${classes}" />\n`)
    return compileModuleCss('p', folder, relative(folder, join(appCssDir, 'tokens.css')).replaceAll('\\', '/'), css)
}

const check = (css: string, prefix = 'p') => checkModuleCss(css, prefix, tailwind)

// Variants that put the prefixed class in different places of a selector, siblings inside the
// module, and classes that make Tailwind write global rules.
const VARIANTS = [
    'p:p-2 p:border p:leading-tight p:hover:bg-accent p:animate-spin p:shadow-md p:ring-2 p:translate-x-1',
    'p:peer p:peer-checked:italic p:in-focus:italic p:group p:group-hover:underline p:*:mt-1 p:[&_li+li]:mt-2',
    "p:has-checked:font-bold p:before:content-['→'] p:space-y-2 p:@container p:@md:flex p:starting:opacity-0",
    'p:supports-[display:grid]:grid p:bg-linear-to-r p:from-accent p:motion-safe:animate-pulse p:dark:underline',
].join(' ')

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

    it("accepts the module's own keyframes, properties, theme variables and siblings", async () => {
        const own = [
            '@keyframes p-wiggle { to { opacity: 0 } }',
            '@property --p-angle { syntax: "<angle>"; inherits: false; initial-value: 0deg }',
            ':root { --p-brand: red }',
            '.p\\:list li + li { margin-top: 1px }',
        ].join('\n')
        expect(check(`${await moduleCss('p:p-2')}\n${own}`)).toEqual([])
    })

    it('refuses arbitrary variants that reach beyond the module', async () => {
        expect(check(await moduleCss('p:[body:has(&)_aside]:bg-[red]'))).not.toEqual([])
        expect(check(await moduleCss('p:[&~*]:italic'))).not.toEqual([])
    })

    it.each([
        ['a selector list with an element of the app', ':is(.p\\:x, aside) { color: red }'],
        ['a sibling of a module element', '.p\\:x ~ * { color: red }'],
        ['the next sibling of a module element', '.p\\:x + aside { color: red }'],
        ['an element that has a module element', 'aside:has(.p\\:x) { color: red }'],
        ['every element without the class', ':not(.p\\:x) { color: red }'],
        ['a nested rule', '.p\\:x { body:has(&) aside { color: red } }'],
        ['a Tailwind variable on every element', '* { --tw-leading: 3 }'],
        ['a different fallback for a Tailwind variable', '@layer properties { *, :before, :after, ::backdrop { --tw-leading: 3 } }'],
        ["Tailwind's fallback on an element of the app", 'aside { --tw-leading: initial }'],
        ['a variable of the app on :root', ':root { --background: red }'],
        ['a different registration of a Tailwind property', '@property --tw-border-style { syntax: "*"; inherits: false; initial-value: dashed }'],
        ['a property without the prefix', '@property --angle { syntax: "<angle>"; inherits: false; initial-value: 0deg }'],
        ['different keyframes under a Tailwind name', '@keyframes spin { to { opacity: 0 } }'],
        ['keyframes without the prefix', '@keyframes wobble { to { opacity: 0 } }'],
        ['a counter style', '@counter-style x { system: cyclic }'],
        ['a font', '@font-face { font-family: X; src: local(Arial) }'],
        ['a url()', '.p\\:x { background-image: url(https://example.com/a.png) }'],
    ])('refuses %s', async (_name, rule) => {
        expect(check(`${await moduleCss('p:p-2 p:leading-tight p:border')}\n${rule}`)).not.toEqual([])
    })

    it('refuses an @import', async () => {
        expect(check(`@import url("https://example.com/a.css");\n${await moduleCss('p:p-2')}`)).not.toEqual([])
    })

    it.each([
        ['a Tailwind variant', 'hover'],
        ['the start of a Tailwind theme variable', 'font'],
        ['the start of a variable of the app', 'muted'],
        ["Tailwind's own prefix", 'tw'],
    ])('refuses a prefix that is %s', (_name, prefix) => {
        expect(check('', prefix)).not.toEqual([])
    })
})
