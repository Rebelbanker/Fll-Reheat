import { createReadStream, existsSync, readdirSync, statSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, normalize, relative, resolve, sep } from 'node:path';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';

// Whole-country world data lives in ./world and expansion packs live in ./packs/<id>/world (too large to bundle).
function serveWorld(): Plugin {
  const modsRoot = resolve(process.env.SF2_MODS ?? 'mods');
  const roots: Array<[string, string]> = [
    ['/world/', resolve(process.env.SF2_WORLD ?? 'world')],
    ['/packs/', resolve(process.env.SF2_PACKS ?? 'packs')],
    ['/mods/', modsRoot],
  ];
  const listMods = (): string => JSON.stringify({
    files: existsSync(modsRoot)
      ? readdirSync(modsRoot, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => {
        const full = join(d.parentPath, d.name);
        return { path: relative(modsRoot, full).split(sep).join('/'), size: statSync(full).size };
      })
      : [],
  });
  const handler = (req: { url?: string }, res: { statusCode: number; setHeader(k: string, v: string): void; end(): void } & NodeJS.WritableStream, next: () => void) => {
    const url = (req.url ?? '').split('?')[0] ?? '';
    const match = roots.find(([prefix]) => url.startsWith(prefix));
    if (!match) return next();
    if (url === '/mods/index.json') {
      res.setHeader('Content-Type', 'application/json');
      res.write(listMods());
      res.end();
      return;
    }
    const [prefix, root] = match;
    const file = normalize(join(root, decodeURIComponent(url.slice(prefix.length))));
    if (!file.startsWith(root) || !existsSync(file) || !statSync(file).isFile()) {
      res.statusCode = 404;
      res.end();
      return;
    }
    res.setHeader('Content-Type', file.endsWith('.json') ? 'application/json' : 'text/javascript');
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
  assetsInclude: ['**/*.f32', '**/*.glb', '**/*.webp', '**/*.bin'],
  define: {
    __BUILD_ID__: JSON.stringify(buildId),
  },
  build: {
    target: 'es2022',
    chunkSizeWarningLimit: 1200,
  },
  test: {
    include: ['tests/**/*.test.ts'],
    setupFiles: ['tests/content.ts'], // the simulation gets its weapons, guns and aircraft from content/, as in the game
    environment: 'node',
    testTimeout: 15_000,
    poolOptions: {
      // Four at a time, or up to eight on a machine with cores to spare (an M2 Max has 12).
      forks: { maxForks: Math.max(4, Math.min(8, availableParallelism() - 4)) },
    },
  },
});
