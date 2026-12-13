import { createReadStream, existsSync, statSync } from 'node:fs';
import { join, normalize, resolve } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

// The whole-country world data lives in ./world (too big to bundle). While developing or previewing, serve it from there.
function serveWorld(): Plugin {
  const root = resolve(process.env.SF2_WORLD ?? 'world');
  const handler = (req: { url?: string }, res: { statusCode: number; setHeader(k: string, v: string): void; end(): void } & NodeJS.WritableStream, next: () => void) => {
    const url = (req.url ?? '').split('?')[0] ?? '';
    if (!url.startsWith('/world/')) return next();
    const file = normalize(join(root, decodeURIComponent(url.slice('/world/'.length))));
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader('Content-Type', 'text/javascript');
    createReadStream(file).pipe(res);
  };
  return {
    name: 'serve-world',
    configureServer: (server) => void server.middlewares.use(handler),
    configurePreviewServer: (server) => void server.middlewares.use(handler),
  };
}

// A short id shown on screen so Alex can tell which build he is looking at.
const buildId = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

export default defineConfig({
  plugins: [serveWorld()],
  // Relative paths so the built folder works from any address (a preview link, GitHub Pages, a USB stick).
  base: './',
  // Terrain height tiles and the 3D aircraft are plain binary files; treat them as assets so `?url` imports work.
  assetsInclude: ['**/*.f32', '**/*.glb'],
  define: {
    __BUILD_ID__: JSON.stringify(buildId),
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15_000,
    poolOptions: {
      forks: { maxForks: 4 },
    },
  },
});
