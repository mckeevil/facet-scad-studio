import { defineConfig } from 'vite';

// The project may live on a network / mapped drive (e.g. S:) whose filesystem
// doesn't emit native watch events — that crashes Vite's default watcher with
// "UNKNOWN: ... watch". Polling sidesteps it for dev. For normal *use* of the
// app, prefer `npm run build` + `npm run preview` (served statically, no watch).
export default defineConfig({
  server: {
    port: 5180,
    host: '127.0.0.1',
    watch: { usePolling: true, interval: 300 },
  },
  preview: {
    port: 5180,
    host: '127.0.0.1',
  },
  worker: {
    format: 'es',
  },
  build: {
    target: 'esnext',
    chunkSizeWarningLimit: 1200,
  },
});
