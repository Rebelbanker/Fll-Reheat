import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import '../../src/data/aircraft'; // first: the campaigns are checked against its ships and weapons
import * as E from '../../src/campaign/engine';
import type { CampaignFile } from '../../src/campaign/campaignFile';
import { aircraftLibrary } from '../../src/data/aircraft';
import { builtInCampaigns, rawCampaigns } from '../../src/data/campaigns';
import { groundContent } from '../../src/data/ground';
import { weaponLibrary } from '../../src/data/weapons';
import type { ModFolder } from '../../src/mods/modFiles';
import { loadMod } from '../../src/mods/modLoader';
import { Rng } from '../../src/sim';
import { climatePreset } from '../../src/sim/season';
import { flyByScript } from './war-script';

// Checks a campaign and plays it a few times without graphics.
//   npx vite-node tools/lab/campaign-audit.ts                          every campaign of the game
//   npx vite-node tools/lab/campaign-audit.ts iceland-1986             one of them
//   npx vite-node tools/lab/campaign-audit.ts mods/example-campaign    the campaigns of a mod
// Problems stop the campaign from loading. Warnings are only worth a look: the game allows any mix of dates and weapons.

const aircraft = aircraftLibrary();
const weapons = weaponLibrary();
const builtIn = builtInCampaigns();

function modOnDisk(root: string): ModFolder {
  const files = readdirSync(root, { recursive: true, withFileTypes: true }).filter((d) => d.isFile()).map((d) => {
    const full = join(d.parentPath, d.name);
    return { path: full.slice(join(root, '/').length).replace(/\\/g, '/'), size: statSync(full).size, read: async () => new Uint8Array(readFileSync(full)) };
  });
  return { name: basename(root), files };
}

/** Every text the player can read, with where it is. */
function texts(at: string, v: unknown, out: Array<[string, string]> = []): Array<[string, string]> {
  if (typeof v === 'string') out.push([at, v]);
  else if (typeof v === 'object' && v !== null) for (const [k, x] of Object.entries(v)) if (!/^(sources|id|date|climate|map)$/.test(k)) texts(at ? `${at}.${k}` : k, x, out);
  return out;
}

/** Ships that gave their name to a class, which texts speak of. */
const CLASSES = new Set(['Sovremenny', 'Udaloy', 'Slava']);
const hull = (name: string): string => name.replace(/ \(.*$/, '').trim();
const shipsOf = (f: CampaignFile): Set<string> => new Set(Object.values(f.forces.fleet).flatMap((t) => t.ships.map((s) => hull(s.name))));

function warnings(f: CampaignFile): string[] {
  const out: string[] = [];
  const year = Number(f.date.slice(0, 4));
  const pack = E.theaterPackById(f.id);
  const { forces, words, story, ...rest } = f;
  const said = texts('', { campaign: rest, forces, words: pack.words, story });
  const otherYears = said.flatMap(([at, t]) => [...t.matchAll(/\b((?:18|19|20)\d\d)\b|\b[A-Z]{4,}-(\d\d)\b/g)].filter((m) => (m[1] ? Number(m[1]) !== year : Number(m[2]) !== year % 100)).map((m) => `${at} says "${m[0]}"`));
  if (otherYears.length > 0) out.push(`The campaign is in ${year}, but ${[...new Set(otherYears)].join('; ')}.`);

  const mine = shipsOf(f);
  const gone = [...new Set(builtIn.flatMap((b) => [...shipsOf(b)]))].filter((n) => n.length > 3 && !CLASSES.has(n) && !mine.has(n));
  for (const n of gone) {
    const where = said.filter(([at, t]) => !at.startsWith('forces') && new RegExp(`(^|[^\\p{L}])${n}([^\\p{L}]|$)`, 'u').test(t)).map(([at]) => at);
    if (where.length > 0) out.push(`${n} is not in this fleet, but is named in ${where.join(', ')}.`);
  }

  const air = forces.airheadAir;
  const flown = new Set([...Object.values(forces.strikePackage.roles).flatMap((r) => (r ? [r.aircraftId] : [])),
    ...Object.entries(forces.natoAir).filter(([, a]) => a.count > 0).map(([id]) => id),
    ...Object.entries(forces.sovietAir).filter(([, a]) => a.count > 0).map(([id]) => id), ...[...air.supplying, ...air.fighterOps, ...air.siege].map(([id]) => id)]);
  const early = new Map<string, string[]>();
  for (const id of flown) for (const st of (aircraft.get(id)?.loadouts ?? []).flatMap((l) => l.stores)) {
    const w = weapons.get(st.weapon);
    if (w?.inServiceYear && w.inServiceYear > year) early.set(`${w.name} (${w.inServiceYear})`, [...new Set([...(early.get(`${w.name} (${w.inServiceYear})`) ?? []), aircraft.get(id)!.name])]);
  }
  if (early.size > 0) out.push(`Weapons that came into service later: ${[...early].map(([w, by]) => `${w} on ${by.join(', ')}`).join('; ')}. The game lets them fly all the same.`);
  return out;
}

/** Whole wars flown by script: does it run to its end, and can it be both won and lost? */
function wars(f: CampaignFile): string {
  const ends: string[] = [];
  for (const good of [false, true]) for (let s = 0; s < 3; s++) {
    const r = new Rng(40 + s);
    let c = E.newCampaignForPack(f.id, { difficulty: 'normal', seed: 500 + s * 37 } as never);
    E.spawnCampaignWorldTargets(c, () => 0, groundContent().types);
    for (let i = 0; i < 80 && c.status === 'active'; i++) {
      const ms = E.generateMissions(c);
      if (ms.length === 0) throw new Error(`no missions on day ${c.day}`);
      c = E.resolveCampaignTurn(c, flyByScript(c, ms[Math.floor(r.next() * ms.length)]!, r, good));
    }
    ends.push(`${good ? 'very good' : 'ordinary'} pilot: ${c.status} on day ${c.day}`);
  }
  return ends.join('\n             ');
}

async function main(): Promise<void> {
  const asked = process.argv.slice(2).filter((a) => !a.startsWith('-'));
  const list: CampaignFile[] = [];
  let bad = 0;
  for (const a of asked) {
    const own = builtIn.find((f) => f.id === a);
    if (own) { list.push(own); continue; }
    if (!existsSync(a)) { console.log(`There is no campaign or mod folder "${a}". Campaigns: ${builtIn.map((f) => f.id).join(', ')}.`); bad++; continue; }
    const mod = await loadMod(modOnDisk(a), { aircraft, weapons, campaigns: rawCampaigns() });
    for (const p of mod.problems) { console.log(`PROBLEM  ${p}`); bad++; }
    for (const n of mod.notes) console.log(`note     ${n}`);
    for (const c of mod.campaigns) { E.addModCampaign(c.file); list.push(c.file); }
  }
  for (const f of asked.length > 0 ? list : builtIn) {
    const pack = E.theaterPackById(f.id);
    const climate = climatePreset(pack.climateId)!;
    console.log(`\n=== ${f.id}: ${pack.title} ===`);
    console.log(`first day    ${E.dateLabel(pack.start)}, map ${f.map}`);
    console.log(`climate      ${climate.label}: ${climate.seaLevelTempC.toFixed(1)} °C at the sea, snow above ${Math.round(climate.snowlineM)} m`);
    console.log(`fleet        ${Object.values(f.forces.fleet).map((t) => `${t.ships.length} ships ${E.nmOffshore(pack, t.start[0], t.start[1])} NM out`).join(', ')}`);
    try {
      console.log(`wars         ${wars(f)}`);
    } catch (e) {
      console.log(`PROBLEM  The war does not run: ${(e as Error).message}`);
      bad++;
    }
    for (const w of warnings(f)) console.log(`warning  ${w}`);
  }
  console.log(bad > 0 ? `\n${bad} problem(s).` : '\nNo problems.');
  process.exitCode = bad > 0 ? 1 : 0;
}

void main();
