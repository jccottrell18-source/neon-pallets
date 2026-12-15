import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import { VitePWA } from 'vite-plugin-pwa';

const base = process.env.VITE_BASE_PATH || '/neon-pallets/';

export default defineConfig({
  base,
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: 'autoUpdate',
      includeAssets: [
        'icons/favicon.svg',
        'icons/apple-touch-icon.png',
        'icons/icon-192.png',
        'icons/icon-512.png',
        'icons/maskable-512.png',
      ],
      manifest: {
        id: base,
        name: 'Neon Pallets — Wholesale Liquidation & Booth Tracker',
        short_name: 'Neon Pallets',
        description:
          '100% free, local-first PWA for wholesale pallet liquidation, multi-booth inventory, QR audits, and Trader Bucks CSV reconciliation.',
        start_url: base,
        scope: base,
        display: 'standalone',
        orientation: 'any',
        theme_color: '#0b1020',
        background_color: '#0b1020',
        categories: ['business', 'finance', 'productivity'],
        icons: [
          {
            src: 'icons/icon-192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'icons/icon-512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'icons/maskable-512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable',
          },
        ],
      },
      workbox: {
        maximumFileSizeToCacheInBytes: 5 * 1024 * 1024,
        navigateFallback: `${base}index.html`,
        navigateFallbackDenylist: [/\/catalog\.json$/],
        globPatterns: ['**/*.{js,css,html,ico,png,svg,mjs,woff2}'],
        cleanupOutdatedCaches: true,
        clientsClaim: true,
        skipWaiting: true,
      },
    }),
  ],
  build: {
    target: 'esnext',
    rollupOptions: {
      output: {
        manualChunks(id) {
          const normalized = id.replace(/\\/g, '/');
          if (normalized.includes('/node_modules/pdfjs-dist/')) return 'pdfjs';
          if (normalized.includes('/node_modules/xlsx/')) return 'xlsx';
          if (normalized.includes('/node_modules/jspdf/')) return 'jspdf';
          if (
            normalized.includes('/node_modules/@zxing/') ||
            normalized.includes('/node_modules/jsqr/')
          ) {
            return 'zxing';
          }
          if (normalized.includes('/node_modules/@google/genai/')) return 'genai';
        },
      },
    },
  },
});
