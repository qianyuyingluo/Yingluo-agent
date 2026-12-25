import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

function localAPI(): Plugin {
  const load = async () => (await import(pathToFileURL(resolve('server/api.mjs')).href)).createAPI()
  return {
    name: 'yingluo-local',
    async configureServer(server) {
      server.middlewares.use(await load())
    },
    async configurePreviewServer(server) {
      server.middlewares.use(await load())
    },
  }
}

export default defineConfig({
  plugins: [react(), localAPI()],
  server: {
    host: '127.0.0.1',
    watch: { ignored: ['**/release/**', '**/.playwright/**'] },
    port: 5180,
    cors: false,
    fs: {
      deny: [
        '.env',
        '.env.*',
        '*.{crt,pem,key}',
        '**/.git/**',
        '**/apikey.txt',
        '**/.yingluo/**',
        '**/server/**',
      ],
    },
  },
  preview: { host: '127.0.0.1', cors: false },
})
