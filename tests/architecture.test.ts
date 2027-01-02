// Architectural guardrails enforced on every test run:
//  1. src/sim/ stays 100% pure: no Three.js, no browser/DOM globals, no wall clock, no Math.random.
//  2. src/campaign/ and src/mission/ never import Three.js, src/render/, or src/ui/.
//  3. Referential integrity across content/: every package aircraft, loadout weapon, and countermeasure exists on disk.
//  4. Preserved core airframe invariants (e.g. BAC TSR-2 vmoKias: 900, fuelCapacityKg: 11500).
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { theaterPacks } from '../src/campaign/theaterPacks';

const rootDir = fileURLToPath(new URL('../', import.meta.url));
const simDir = fileURLToPath(new URL('../src/sim/', import.meta.url));
const campaignDir = fileURLToPath(new URL('../src/campaign/', import.meta.url));
const missionDir = fileURLToPath(new URL('../src/mission/', import.meta.url));

const tsFiles = (dir: string) => (readdirSync(dir, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
const strip = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');

/** The files under `dir` whose code (comments removed) matches any of the patterns, as "file: match". */
const offenders = (dir: string, banned: RegExp[]) => tsFiles(dir).flatMap((f) => {
  const code = strip(readFileSync(dir + f, 'utf8'));
  return banned.flatMap((re) => code.match(re)?.[0] ?? []).map((m) => `${f}: ${m}`);
});

const THREE = /from\s+['"]three/;

describe('layer boundaries (every source file is read)', () => {
  it('finds the source folders', () => {
    for (const dir of [simDir, campaignDir, missionDir]) expect(tsFiles(dir).length, dir).toBeGreaterThan(8);
  });

  it('src/sim has no browser, three.js, clock or random calls', () => {
    expect(offenders(simDir, [
      THREE,
      /from\s+['"][^'"]*\/(render|ui|campaign)\//,
      /\b(document|window|navigator|requestAnimationFrame|localStorage)\b/,
      /Math\.random|Date\.now|performance\.now|new Date\(/,
    ])).toEqual([]);
  });

  it('src/campaign and src/mission never import three, render or ui', () => {
    const banned = [THREE, /from\s+['"][^'"]*\/(render|ui)\//];
    expect(offenders(campaignDir, banned)).toEqual([]);
    expect(offenders(missionDir, banned)).toEqual([]);
  });
});

describe('content/ referential integrity & preserved invariants', () => {
  const aircraftIds = new Set(readdirSync(rootDir + 'content/aircraft').filter((d) => existsSync(`${rootDir}content/aircraft/${d}/aircraft.json`)));
  const weaponIds = new Set(readdirSync(rootDir + 'content/weapons').filter((d) => existsSync(`${rootDir}content/weapons/${d}/weapon.json`)));
  const cmIds = new Set(readdirSync(rootDir + 'content/countermeasures').filter((d) => !d.startsWith('.')));

  it('no weapon, gun or rack is named in the program: only its files know it', () => {
    const ids = ['weapons', 'guns', 'launchers'].flatMap((d) => readdirSync(`${rootDir}content/${d}`).filter((f) => !f.includes('.')));
    // The drawings have names of their own; the last two wait for Alex's radar signature work (ADR-138).
    const allowed = /^(render\/weaponModels|mission\/loadoutBuilder|mods\/sf2\/aircraft)\.ts:/;
    expect(offenders(`${rootDir}src/`, ids.map((id) => new RegExp(`['"\`]${id}['"\`]`))).filter((m) => !allowed.test(m))).toEqual([]);
  });

  it('every aircraft in the strike package exists in content/aircraft/', () => {
    for (const slot of theaterPacks().flatMap((p) => Object.values(p.forces.strikePackage.roles))) {
      if (!slot) continue;
      expect(aircraftIds.has(slot.aircraftId), `Missing aircraft "${slot.aircraftId}"`).toBe(true);
    }
  });

  it('every loadout weapon and countermeasure referenced across all aircraft files exists in content/', () => {
    for (const acId of aircraftIds) {
      const spec = JSON.parse(readFileSync(`${rootDir}content/aircraft/${acId}/aircraft.json`, 'utf8')) as {
        loadouts?: Array<{ id: string; stores?: Array<{ station?: string; weapon?: string }> | Record<string, string | null> }>;
        countermeasures?: { dispensers?: Array<{ decoy?: string; cartridge?: string; store?: string }> };
      };
      const modLoadoutsPath = `${rootDir}content/aircraft/${acId}/loadouts.json`;
      const modLoadouts = existsSync(modLoadoutsPath)
        ? (JSON.parse(readFileSync(modLoadoutsPath, 'utf8')) as { loadouts?: typeof spec.loadouts }).loadouts ?? []
        : [];
      for (const lo of [...(spec.loadouts ?? []), ...modLoadouts]) {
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
