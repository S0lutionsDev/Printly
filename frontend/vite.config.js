import { resolve } from 'path'
import { fileURLToPath } from 'url'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

const __dirname = fileURLToPath(new URL('.', import.meta.url))

function superadminEntryPlugin() {
  const rewriteMiddleware = (req, _res, next) => {
    const rawUrl = req.url || '/'
    const pathname = rawUrl.split('?')[0]
    const host = (req.headers.host || '').split(':')[0].toLowerCase()
    const esAdminHost = host.startsWith('admin.')
    const esRutaEstatica =
      pathname.startsWith('/api/') ||
      pathname.startsWith('/assets/') ||
      pathname.startsWith('/@') ||
      pathname.startsWith('/src/') ||
      pathname.startsWith('/node_modules/') ||
      pathname === '/favicon.svg'

    if (!esRutaEstatica && (pathname === '/superadmin' || pathname.startsWith('/superadmin/') || esAdminHost)) {
      req.url = '/admin.html'
    }
    next()
  }

  return {
    name: 'printly-superadmin-entry',
    configureServer(server) {
      server.middlewares.use(rewriteMiddleware)
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewriteMiddleware)
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), superadminEntryPlugin()],
  build: {
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        admin: resolve(__dirname, 'admin.html'),
      },
    },
  },
  server: {
    watch: {
      usePolling: true,
    },
    proxy: {
      '/api': {
        target: process.env.VITE_BACKEND_URL || 'http://backend:8000',
        changeOrigin: false,
      },
    },
  },
  preview: {
    allowedHosts: true,
    proxy: {
      '/api': {
        target: process.env.VITE_BACKEND_URL || 'http://backend:8000',
        changeOrigin: false,
      },
    },
  },
})
