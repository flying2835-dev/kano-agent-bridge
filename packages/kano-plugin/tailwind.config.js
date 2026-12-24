import { kanoTailwindPreset } from '@syncshio/kano-plugin-sdk/tailwind'

/** @type {import('tailwindcss').Config} */
export default {
  presets: [kanoTailwindPreset],
  content: {
    relative: true,
    files: ['./src/**/*.{ts,vue}']
  }
}
