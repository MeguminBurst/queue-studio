import { defineConfig } from 'vite'
import vue from '@vitejs/plugin-vue'

export default defineConfig({
  plugins: [vue()],
  root: 'web',
  build: { outDir: '../public', emptyOutDir: true, assetsInlineLimit: 0 },
})
