/// <reference types="vitest/config" />
import { defineConfig } from 'vite';

// Tauri の画面（src-tauri/tauri.conf.json の devUrl・frontendDist と合わせる）
export default defineConfig({
  clearScreen: false,
  server: { port: 1421, strictPort: true },
  envPrefix: ['VITE_', 'TAURI_ENV_'],
  build: {
    // Mac の Safari（WKWebView）で動く
    target: ['safari15'],
    outDir: 'dist',
  },
  test: {
    environment: 'jsdom',
    include: ['tests/**/*.test.ts'],
  },
});
