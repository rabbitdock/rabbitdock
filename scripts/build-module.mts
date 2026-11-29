// Builds one module into out/modules/<id>/, apart from the app. Usage:
//     node scripts/build-module.mts <module folder>
//
// A module uses the app's React, cn and components instead of bundling its own, because hooks break
// when a page runs two copies of React and the components' classes only exist in the app's
// stylesheet. Its imports of react, react/jsx-runtime, react-dom, cn and @rabbitdock/ui resolve to
// generated modules that read the app's copies from globalThis.__rabbitdockHost, which
// src/renderer/src/host.ts sets before the app loads any module.
//
// The module's src/index.css becomes its own stylesheet, compiled by Tailwind with the module's
// cssPrefix. The build fails when the stylesheet holds a rule that could reach beyond the module,
// see scripts/module-css.mts. A module cannot bring images or fonts, because library mode inlines
// them as `data:` URLs, which the Content-Security-Policy blocks.
//
// An icon.svg next to the manifest is copied as it is, for the sidebar, which uses it as a mask and
// paints it in the text color, so only its shape counts. Without one the sidebar shows a generic
// icon.
//
// A module with a src/backend/index.ts also gets a backend.cjs, bundled with everything it imports
// except Node's own modules, because an installed module has no node_modules. The app runs it in a
// process of its own, see src/main/module-backends.ts.
import { access, copyFile, readdir, readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { join, relative, resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { build, normalizePath, type Plugin } from 'vite'
import { parseManifest } from '../src/main/module-manifest.mts'
import { checkModuleCss, findUnprefixedClasses, loadTailwindFacts, moduleCssHeader } from './module-css.mts'

const repository = join(import.meta.dirname, '..')
const HOST_GLOBAL = '__rabbitdockHost'
const HOST_UI = '@rabbitdock/ui'
const HOST_UI_SOURCE = join(repository, 'src', 'renderer', 'src', 'host-ui.ts')
const APP_CSS_DIR = join(repository, 'src', 'renderer', 'src')
const TOKENS_CSS = join(APP_CSS_DIR, 'tokens.css')

// Each shared package and the property of the host object that holds the app's copy of it.
const SHARED_PACKAGES: Record<string, string> = {
    react: 'react',
    'react/jsx-runtime': 'jsxRuntime',
    'react-dom': 'reactDom',
    cn: 'cn',
}

const require = createRequire(import.meta.url)

// Each export goes through a call marked as pure, so the bundler drops the ones the module does not
// use, which it cannot do for a plain property read. A name the app lacks throws when the module
// loads, so the module shows as failed instead of breaking later.
function shim(property: string, names: string[]): string {
    return [
        `const shared = globalThis.${HOST_GLOBAL}.${property}`,
        "const pick = (key) => { if (!(key in shared)) throw new Error('The app does not provide ' + key); return shared[key] }",
        'export default shared',
        ...names.map((name) => `export const ${name} = /* @__PURE__ */ pick('${name}')`),
    ].join('\n')
}

// host-ui.ts may only hold `export { ... } from` statements, so the names can be read without a
// parser. Anything else in it stops the build instead of going unnoticed.
async function hostUiNames(): Promise<string[]> {
    const source = (await readFile(HOST_UI_SOURCE, 'utf8')).replace(/^\s*\/\/.*$/gm, '')
    const statement = /export\s+(type\s+)?\{([^}]*)\}\s*from\s*'[^']+'\s*;?/g
    const rest = source.replace(statement, '').trim()
    if (rest) throw new Error(`${HOST_UI_SOURCE} may only hold export { ... } from statements, found ${rest.slice(0, 80)}`)
    return [...source.matchAll(statement)]
        .filter((match) => !match[1])
        .flatMap((match) => match[2]!.split(','))
        .map((specifier) => specifier.trim())
        .filter((specifier) => specifier !== '' && !specifier.startsWith('type '))
        .map((specifier) => specifier.split(/\s+as\s+/).pop()!)
}

function sharedPackages(uiNames: string[]): Plugin {
    // Plain text instead of the usual \0, which ended up in a comment of the built file.
    const prefix = 'rabbitdock-shared:'
    return {
        name: 'rabbitdock-shared-packages',
        enforce: 'pre',
        resolveId(source) {
            return source === HOST_UI || Object.hasOwn(SHARED_PACKAGES, source) ? prefix + source : null
        },
        load(id) {
            if (!id.startsWith(prefix)) return null
            const name = id.slice(prefix.length)
            if (name === HOST_UI) return shim('ui', uiNames)
            // The list follows the installed version of the package.
            return shim(SHARED_PACKAGES[name]!, Object.keys(require(name) as object))
        },
    }
}

// Puts the header from module-css.mts at the top of the module's index.css.
function moduleStyles(entryCss: string, cssPrefix: string, tokensImport: string): Plugin {
    const header = moduleCssHeader(cssPrefix, tokensImport)
    return {
        name: 'rabbitdock-module-styles',
        enforce: 'pre',
        transform(code, id) {
            return normalizePath(id.split('?')[0]!) === normalizePath(entryCss) ? `${header}\n${code}` : null
        },
    }
}

const [folder] = process.argv.slice(2)
if (!folder) throw new Error('Usage: node scripts/build-module.mts <module folder>')
const moduleDir = resolve(folder)
// The same check the app runs, so a module that builds also loads.
const manifest = parseManifest(JSON.parse(await readFile(join(moduleDir, 'manifest.json'), 'utf8')))
const sourceDir = join(moduleDir, 'src')
const tokensImport = normalizePath(relative(sourceDir, TOKENS_CSS))
const outDir = join(repository, 'out', 'modules', manifest.id)

await build({
    configFile: false,
    root: moduleDir,
    logLevel: 'warn',
    plugins: [moduleStyles(join(sourceDir, 'index.css'), manifest.cssPrefix, tokensImport), sharedPackages(await hostUiNames()), react(), tailwindcss()],
    // Library mode leaves process.env in the code, and the page has no process to read it from.
    define: { 'process.env.NODE_ENV': JSON.stringify('production') },
    build: {
        outDir,
        emptyOutDir: true,
        // A module's public folder would be copied without any check.
        copyPublicDir: false,
        // Unminified, Tailwind's global rules come out the way loadTailwindFacts compiles them.
        cssMinify: false,
        lib: { entry: join(sourceDir, 'index.tsx'), formats: ['es'], fileName: () => 'index.js', cssFileName: 'index' },
    },
})

const css = await readFile(join(outDir, 'index.css'), 'utf8').catch(() => {
    throw new Error(`${manifest.id} has no stylesheet. Its src/index.tsx must import ./index.css`)
})
const appCss = await Promise.all(
    (await readdir(APP_CSS_DIR)).filter((name) => name.endsWith('.css')).map((name) => readFile(join(APP_CSS_DIR, name), 'utf8')),
)
const problems = checkModuleCss(css, manifest.cssPrefix, await loadTailwindFacts(repository, appCss))
if (problems.length > 0) {
    throw new Error(`The stylesheet of ${manifest.id} could reach beyond the module:\n    ${problems.join('\n    ')}`)
}
const unprefixed = await findUnprefixedClasses(sourceDir, tokensImport)
if (unprefixed.length > 0) {
    console.warn(`${manifest.id} seems to use classes without its prefix, which get no styles: ${unprefixed.join(' ')}`)
}

const backendEntry = join(sourceDir, 'backend', 'index.ts')
if (await access(backendEntry).then(() => true, () => false)) {
    await build({
        configFile: false,
        root: moduleDir,
        logLevel: 'warn',
        ssr: { noExternal: true },
        build: {
            ssr: backendEntry,
            outDir,
            emptyOutDir: false,
            target: 'node24',
            // Strict mode makes a method that loses its this throw instead of reading globalThis.
            rolldownOptions: { output: { format: 'cjs', entryFileNames: 'backend.cjs', strict: true } },
        },
    })
}

await copyFile(join(moduleDir, 'manifest.json'), join(outDir, 'manifest.json'))
const icon = join(moduleDir, 'icon.svg')
if (await access(icon).then(() => true, () => false)) await copyFile(icon, join(outDir, 'icon.svg'))
console.log(`Built module ${manifest.id} into ${outDir}`)
