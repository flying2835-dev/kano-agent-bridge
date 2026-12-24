import { defineConfig } from 'vite'
import path from 'node:path'

export default defineConfig({
  build: {
    outDir: 'web',
    emptyOutDir: true,
    minify: 'esbuild',
    lib: {
      entry: path.resolve(__dirname, 'src/entry.ts'),
      formats: ['es'],
      fileName: () => 'kano_agent_canvas.js'
    },
    rollupOptions: {
      external: ['../../scripts/app.js', '../../scripts/api.js']
    }
  }
})
