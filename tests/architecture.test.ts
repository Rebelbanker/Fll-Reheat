// The simulation core must stay pure: no browser, no three.js, no clock, no randomness. That is what
// lets the same code run in the browser, in tests, and later on a multiplayer server.
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const dir = fileURLToPath(new URL('../src/sim/', import.meta.url));
// Every file under src/sim, including the sensors/ and battle/ folders (W0).
const files = (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

describe('src/sim stays pure', () => {
  it('has source files to check', () => expect(files.length).toBeGreaterThan(8));
  for (const f of files) {
    it(`${f} has no browser, three.js, clock or random calls`, () => {
      const code = strip(readFileSync(dir + f, 'utf8'));
      expect(code).not.toMatch(/from\s+['"]three/);
      expect(code).not.toMatch(/\b(document|window|navigator|requestAnimationFrame|localStorage)\b/);
      expect(code).not.toMatch(/Math\.random|Date\.now|performance\.now|new Date\(/);
    });
  }
});
