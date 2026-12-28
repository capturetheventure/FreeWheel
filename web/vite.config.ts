import { defineConfig } from 'vitest/config';

export default defineConfig({
  // Relative, so that the built page works from any address and folder.
  base: './',
  server: {
    port: 5173,
    // The bridge accepts any localhost port, but bookmarks and
    // editor settings name this one: fail loudly instead of moving to 5174.
    strictPort: true,
    // The mock rides the routes the bridge ships, from `routes/data`.
    fs: { allow: ['.', '../routes/data'] },
  },
  build: {
    target: 'es2023',
    // three.js alone is larger than Vite's default 500 kB warning limit.
    chunkSizeWarningLimit: 1500,
  },
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
  },
});
