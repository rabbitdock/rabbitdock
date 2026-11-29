import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'electron-vite'

export default defineConfig({
    main: {},
    preload: {},
    renderer: {
        plugins: [react(), tailwindcss()],
        // The Content-Security-Policy blocks data URLs, so no asset is inlined as one, however small.
        build: { assetsInlineLimit: 0 },
        resolve: {
            alias: { '@': resolve('src/renderer/src') },
        },
    },
})
