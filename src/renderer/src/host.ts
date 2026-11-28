import * as cn from 'cn'
import * as React from 'react'
import * as ReactDOM from 'react-dom'
import * as jsxRuntime from 'react/jsx-runtime'
import * as ui from './host-ui'

declare global {
    // Modules use these copies instead of bundling their own, see scripts/build-module.mts. The
    // components come from here so that their classes are the ones in the shell's stylesheet.
    var __rabbitdockHost: {
        react: typeof React
        jsxRuntime: typeof jsxRuntime
        reactDom: typeof ReactDOM
        cn: typeof cn
        ui: typeof ui
    }
}

globalThis.__rabbitdockHost = { react: React, jsxRuntime, reactDom: ReactDOM, cn, ui }
