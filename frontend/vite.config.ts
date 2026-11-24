import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react()],
  optimizeDeps: { include: ['jspdf', 'jspdf-autotable'] },
  server: {
    proxy: { '/api': process.env.NOVAERP_API_TARGET ?? 'http://127.0.0.1:8000' },
  },
})
