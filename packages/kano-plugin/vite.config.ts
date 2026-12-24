import vue from '@vitejs/plugin-vue'
import { defineConfig } from 'vite'
import { kanoPlugin } from '@syncshio/kano-plugin-sdk/vite'

export default defineConfig({
  plugins: [vue(), kanoPlugin()]
})
