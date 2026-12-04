// Architectural guardrails enforced on every test run:
//  1. src/sim/ stays 100% pure: no Three.js, no browser/DOM globals, no wall clock, no Math.random.
//  2. src/campaign/ and src/mission/ never import Three.js, src/render/, or src/ui/.
//  3. Referential integrity across content/: every package aircraft, loadout weapon, and countermeasure exists on disk.
//  4. Preserved core airframe invariants (e.g. BAC TSR-2 vmoKias: 900, fuelCapacityKg: 11500).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { OPERATION_NORTHERN_WATCH_DOCTRINE } from '../src/campaign/packages';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const simDir = fileURLToPath(new URL('../src/sim/', import.meta.url));
const campaignDir = fileURLToPath(new URL('../src/campaign/', import.meta.url));
const missionDir = fileURLToPath(new URL('../src/mission/', import.meta.url));

const tsFiles = (dir: string) => (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

const simFiles = tsFiles(simDir);
const campaignFiles = tsFiles(campaignDir);
const missionFiles = tsFiles(missionDir);

describe('src/sim stays pure', () => {
  it('has source files to check', () => expect(simFiles.length).toBeGreaterThan(8));
  for (const f of simFiles) {
    it(`${f} has no browser, three.js, clock or random calls`, () => {
      const code = strip(readFileSync(simDir + f, 'utf8'));
      expect(code).not.toMatch(/from\s+['"]three/);
      expect(code).not.toMatch(/from\s+['"][^'"]*\/(render|ui|campaign)\//);
      expect(code).not.toMatch(/\b(document|window|navigator|requestAnimationFrame|localStorage)\b/);
      expect(code).not.toMatch(/Math\.random|Date\.now|performance\.now|new Date\(/);
    });
  }
});

describe('src/campaign & src/mission respect layer boundaries', () => {
  for (const f of campaignFiles) {
    it(`campaign/${f} never imports three, render, or ui`, () => {
      const code = strip(readFileSync(campaignDir + f, 'utf8'));
      expect(code).not.toMatch(/from\s+['"]three/);
      expect(code).not.toMatch(/from\s+['"][^'"]*\/(render|ui)\//);
    });
  }
  for (const f of missionFiles) {
    it(`mission/${f} never imports three, render, or ui`, () => {
      const code = strip(readFileSync(missionDir + f, 'utf8'));
      expect(code).not.toMatch(/from\s+['"]three/);
      expect(code).not.toMatch(/from\s+['"][^'"]*\/(render|ui)\//);
    });
  }
});

describe('content/ referential integrity & preserved invariants', () => {
  const aircraftIds = new Set(readdirSync(rootDir + 'content/aircraft').filter((d) => existsSync(`${rootDir}content/aircraft/${d}/aircraft.json`)));
  const weaponIds = new Set(readdirSync(rootDir + 'content/weapons').filter((d) => existsSync(`${rootDir}content/weapons/${d}/weapon.json`)));
  const cmIds = new Set(readdirSync(rootDir + 'content/countermeasures').filter((d) => !d.startsWith('.')));

  it('every aircraft referenced by Operation Northern Watch package doctrine exists in content/aircraft/', () => {
    for (const slot of Object.values(OPERATION_NORTHERN_WATCH_DOCTRINE.roles)) {
      if (!slot) continue;
      expect(aircraftIds.has(slot.aircraftId), `Missing aircraft "${slot.aircraftId}"`).toBe(true);
    }
  });

  it('every loadout weapon and countermeasure referenced across all aircraft.json files exists in content/', () => {
    for (const acId of aircraftIds) {
      const spec = JSON.parse(readFileSync(`${rootDir}content/aircraft/${acId}/aircraft.json`, 'utf8')) as {
        loadouts?: Array<{ id: string; stores?: Array<{ station?: string; weapon?: string }> | Record<string, string | null> }>;
        countermeasures?: { dispensers?: Array<{ decoy?: string; cartridge?: string; store?: string }> };
      };
      for (const lo of spec.loadouts ?? []) {
        const rawStores = lo.stores;
        const wids: string[] = Array.isArray(rawStores)
          ? rawStores.map((s) => s.weapon).filter((w): w is string => typeof w === 'string' && w.length > 0)
          : Object.values(rawStores ?? {}).filter((w): w is string => typeof w === 'string' && w.length > 0);
        for (const wid of wids) {
          expect(weaponIds.has(wid), `Aircraft "${acId}" loadout "${lo.id}" references missing weapon "${wid}"`).toBe(true);
        }
      }
      for (const disp of spec.countermeasures?.dispensers ?? []) {
        const cid = disp.decoy ?? disp.cartridge ?? disp.store;
        if (!cid) continue;
        expect(cmIds.has(cid), `Aircraft "${acId}" dispenser references missing countermeasure "${cid}"`).toBe(true);
      }
    }
  });

  it('preserves BAC TSR-2 core specifications (vmoKias: 900, fuelCapacityKg: 11500)', () => {
    const tsr2 = JSON.parse(readFileSync(`${rootDir}content/aircraft/tsr2/aircraft.json`, 'utf8')) as {
      limits?: { vmoKias?: number };
      mass?: { fuelCapacityKg?: number };
    };
    expect(tsr2.limits?.vmoKias).toBe(900);
    expect(tsr2.mass?.fuelCapacityKg).toBe(11500);
  });
});
