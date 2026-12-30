// Flies a TSR-2 across the real Iceland terrain at the campaign's own Soviet ships, missile sites and columns, at a chosen height.
// WORLD=<world folder> CASES="alt,speed,agl|msl;..." N=6 npx vite-node tools/theatre-lab.ts
import { readFileSync, existsSync, readdirSync } from 'node:fs';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { fitFor } from '../src/data/countermeasures';
import { weaponLibrary } from '../src/data/weapons';
import { createCampaignAtStage, spawnCampaignWorldTargets } from '../src/campaign/engine';
import { Engagement, SIM_DT, attitudeFromEuler, flatWorld, startAirborne } from '../src/sim';
import { WorldGrid } from '../src/world/grid';
import { TiledHeights, decodeHeights } from '../src/world/heights';
import { WorldLosTerrain } from '../src/world/losTerrain';
const E = process.env, W = E.WORLD!, N = Number(E.N ?? 6);
const blob = (f: string) => { const s = readFileSync(`${W}/${f}`, 'utf8'); return new Uint8Array(Buffer.from(s.slice(s.indexOf(',"') + 2, s.lastIndexOf('"')), 'base64')); };
const index = JSON.parse(new TextDecoder().decode(blob('index.js')));
const grid = new WorldGrid(index), rows = grid.ny * index.coarseCells + 1, cols = grid.nx * index.coarseCells + 1;
const H = new TiledHeights(grid, await decodeHeights(blob('coarse.js'), rows, cols, index));
for (const f of readdirSync(`${W}/h`)) { const m = /h_(\d+)_(\d+)\.js/.exec(f); if (m) H.set(+m[1]!, +m[2]!, await decodeHeights(blob(`h/${f}`), index.posts, index.posts, index)); }
const los = new WorldLosTerrain(H, existsSync(`${W}/coarsemax.js`) ? await decodeHeights(blob('coarsemax.js'), rows, cols, index) : null);
const groundAt = (x: number, y: number) => Math.max(0, H.heightAt(x, y));
const tsr2 = aircraftById('tsr2'), flat = flatWorld(), camp: any = createCampaignAtStage((E.STAGE ?? 'stage-3-beachhead') as any, 'normal', 1986);
const list = spawnCampaignWorldTargets(camp, groundAt, groundContent().types).filter((g) => g.type.faction !== 'nato');
if (E.LIST) { for (const g of list) if (/sa-|ship|zsu/.test(g.type.id)) console.log(g.type.id, g.uid, (g.pos.x / 1000).toFixed(0), (g.pos.y / 1000).toFixed(0), g.pos.z.toFixed(0)); process.exit(0); }
for (const c of (E.CASES ?? '').split(';')) {
  const [name, altS, vS, ref, x0, y0, x1, y1] = c.split(','); const A = +altS!, V = +vS!;
  const out: any[] = [];
  for (let k = 0; k < N; k++) {
    const a = [+x0! * 1000, +y0! * 1000 + (k - N / 2) * 1500], b = [+x1! * 1000, +y1! * 1000], h = Math.atan2(b[0]! - a[0]!, b[1]! - a[1]!), D = Math.hypot(b[0]! - a[0]!, b[1]! - a[1]!);
    const sim = startAirborne(tsr2, flat, { x: a[0]!, y: a[1]!, altitudeMslM: 3000, headingRad: h, speedMs: 250, fuelKg: 6000, throttle: 0.8 }), s = sim.state as any;
    const eng = new Engagement({ env: { los, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } }, player: s, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: 1, stores: [], groundAt, playerDamage: tsr2.damage, playerCountermeasures: fitFor(tsr2.countermeasures, 'TSR-2'), playerEngineCount: 2, playerAircraftId: 'tsr2', playerAircraftSpec: tsr2, hostileWeapons: weaponLibrary(), hostilitiesOpen: true, seed: 100 + k * 77 } as any);
    eng.samDefense.enabled = true; eng.samDefense.holdFire = false; eng.rwr.ecmOn = true; eng.strike.addGround(structuredClone(list));
    let sams = 0, first = '', lost = '', z = -1;
    for (let i = 0; i * SIM_DT * V < D + 3000; i++) {
      const d = i * SIM_DT * V, x = a[0]! + Math.sin(h) * d, y = a[1]! + Math.cos(h) * d;
      if (ref === 'agl') { let top = 0; if (i % 10 === 0) { for (let q = 0; q <= 1200; q += 60) top = Math.max(top, groundAt(x + Math.sin(h) * q, y + Math.cos(h) * q)); const want = top + A; z = z < 0 ? want : z + Math.max(-4, Math.min(8, want - z)); z = Math.max(z, groundAt(x, y) + 20); } } else z = A;
      s.pos = { x, y, z }; s.vel = { x: Math.sin(h) * V, y: Math.cos(h) * V, z: 0 }; s.q = attitudeFromEuler(h, 0, 0); s.data.nz = 1; s.data.mach = V / 335; s.time = i * SIM_DT; s.crashed = false;
      eng.syncPlayer(s, 2); eng.step(SIM_DT);
      for (const e of eng.events as any[]) if (!e._c) { e._c = 1; if (e.kind === 'samLaunch') { sams++; first ||= `${e.systemName.split(' ')[0]} at ${(Math.hypot(e.pos.x - x, e.pos.y - y) / 1000).toFixed(0)} km`; if (E.LOG) console.log(name, k, e.systemName, 'jet to go', ((D - d) / 1000).toFixed(0), 'range', (Math.hypot(e.pos.x - x, e.pos.y - y) / 1000).toFixed(0)); } }
      if (eng.playerDamage!.destroyed || eng.playerDamage!.crippled) { lost = `${((D - d) / 1000).toFixed(0)} km short`; break; }
    }
    out.push({ sams, first, lost });
  }
  console.log(`${c} | lost ${out.filter((o) => o.lost).length}/${N} | SAMs ${(out.reduce((q, o) => q + o.sams, 0) / N).toFixed(1)} | first ${out.map((o) => o.first || '-').join('; ')} | ${out.map((o) => o.lost || 'through').join('; ')}`);
}
