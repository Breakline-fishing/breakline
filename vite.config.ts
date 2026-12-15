import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig({
  base: './',
  plugins: [
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: ['icon.png'],
      manifest: {
        name: 'Breakline',
        short_name: 'Breakline',
        display: 'standalone',
        orientation: 'landscape',
        background_color: '#0b1520',
        theme_color: '#0b1520',
        start_url: './',
        icons: [{ src: 'icon.png', sizes: '512x512', type: 'image/png' }],
      },
      workbox: {
        // App shell, fonts and seamarks. The base map and temperature data go to IndexedDB via the download button.
        globPatterns: ['**/*.{js,mjs,css,html,png,pbf,geojson,bin,webmanifest,woff2}'],
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
      },
    }),
  ],
});
