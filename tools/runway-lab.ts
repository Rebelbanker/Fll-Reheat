// Flies runway strikes against a Soviet-held Icelandic airfield with the campaign's own defences on the real ground.
// WORLD=<world folder> CASES="jp233,62,280;lgb,6000,240;..." FIELD=BIEG N=6 npx vite-node tools/runway-lab.ts     (case: weapon, height m, speed m/s; END=1 comes in over the far end)
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { aircraftById } from '../src/data/aircraft';
import { airfieldById, allRunways } from '../src/data/airfields';
import { groundContent } from '../src/data/ground';
import { fitFor } from '../src/data/countermeasures';
import { weaponLibrary } from '../src/data/weapons';
import { createCampaignAtStage, spawnCampaignWorldTargets } from '../src/campaign/engine';
import { Engagement, NavalGunSystem, SIM_DT, attitudeFromEuler, clearStripM, flatWorld, forecastImpact, repairHours, runwayFrame, startAirborne } from '../src/sim';
import { WorldGrid } from '../src/world/grid';
import { TiledHeights, decodeHeights } from '../src/world/heights';
import { WorldLosTerrain } from '../src/world/losTerrain';
const E = process.env, W = E.WORLD ?? 'world', N = Number(E.N ?? 6);
const blob = (f: string) => { const s = readFileSync(`${W}/${f}`, 'utf8'); return new Uint8Array(Buffer.from(s.slice(s.indexOf(',"') + 2, s.lastIndexOf('"')), 'base64')); };
const index = JSON.parse(new TextDecoder().decode(blob('index.js')));
const grid = new WorldGrid(index), rows = grid.ny * index.coarseCells + 1, cols = grid.nx * index.coarseCells + 1;
const field = airfieldById(E.FIELD ?? 'BIEG')!, rw = field.runways[0]!, fr = runwayFrame(rw);
const mid = { x: fr.x0 + fr.ux * fr.length / 2, y: fr.y0 + fr.uy * fr.length / 2 };
const H = new TiledHeights(grid, await decodeHeights(blob('coarse.js'), rows, cols, index));
for (const f of readdirSync(`${W}/h`)) { const m = /h_(\d+)_(\d+)\.js/.exec(f); if (m) H.set(+m[1]!, +m[2]!, await decodeHeights(blob(`h/${f}`), index.posts, index.posts, index)); }
const los = new WorldLosTerrain(H, existsSync(`${W}/coarsemax.js`) ? await decodeHeights(blob('coarsemax.js'), rows, cols, index) : null);
const groundAt = (x: number, y: number) => Math.max(0, H.heightAt(x, y));
const lib = weaponLibrary(), tsr2 = aircraftById('tsr2'), flat = flatWorld();
const camp = createCampaignAtStage((E.STAGE ?? 'stage-3-beachhead') as never, 'normal', 1986);
const list = spawnCampaignWorldTargets(camp, groundAt, groundContent().types).filter((g) => g.type.faction !== 'nato');
console.log(field.id, `${fr.length.toFixed(0)} x ${rw.widthM} m`, camp.airfields.find((a) => a.id === field.id)?.airheadStage, 'near it:', Object.entries(list.filter((g) => Math.hypot(g.pos.x - mid.x, g.pos.y - mid.y) < 15_000).reduce<Record<string, number>>((o, g) => ((o[g.type.id] = (o[g.type.id] ?? 0) + 1), o), {})).map(([k, v]) => `${k} ${v}`).join(', '));
const dir = E.END ? -1 : 1, ux = fr.ux * dir, uy = fr.uy * dir, h = Math.atan2(ux, uy), RUN = Number(E.RUN ?? 35_000);
const IDS: Record<string, [string, number, number]> = { jp233: ['jp233', 6, 0], lgb: ['paveway-ii-1000', 4, 0.4], spread: ['paveway-ii-1000', 4, 0.4], iron: ['mc-1000', 6, 0.3], ret: ['mc-1000-ret', 6, 0.3] };
for (const c of (E.CASES ?? 'jp233,62,280;lgb,6000,240;iron,1000,260;ret,62,280').split(';')) {
  const [w, altS, vS] = c.split(','), A = +altS!, V = +vS!, [id, n, gap] = IDS[w!]!, spec = lib.get(id)!;
  const out: Array<{ cut: boolean; h: number; clear: number; lost: string; shots: number; hits: number; holes: number }> = [];
  for (let k = 0; k < N; k++) {
    const sim = startAirborne(tsr2, flat, { x: 0, y: 0, altitudeMslM: 3000, headingRad: h, speedMs: 250, fuelKg: 6000, throttle: 0.8 }), s = sim.state;
    const eng = new Engagement({ env: { los, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } }, player: s, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: 1, stores: [], groundAt, playerDamage: tsr2.damage, playerCountermeasures: fitFor(tsr2.countermeasures, 'TSR-2'), playerEngineCount: 2, playerAircraftId: 'tsr2', playerAircraftSpec: tsr2, hostileWeapons: lib, hostilitiesOpen: true, seed: 100 + k * 77 } as never);
    eng.samDefense.enabled = true; eng.samDefense.holdFire = false; eng.rwr.ecmOn = true;
    eng.strike.runways = allRunways(); eng.strike.addGround(structuredClone(list));
    const t = eng.strike.ground.find((g) => g.runway && Math.hypot(g.pos.x - mid.x, g.pos.y - mid.y) < 200)!;
    const side = (k - (N - 1) / 2) * 4; // a few metres off the centreline each time
    const guns = new NavalGunSystem(); let hits = 0;
    let shots = 0, lost = '', z = -1, away = -1, left = n;
    // PASS2=back: after the drop he turns round 7 km beyond the field and comes back over it. PASS2=round: a wide circle to the first run-in again.
    const P2 = E.PASS2, R = 2400, far = RUN + 7000, lap = Math.PI * R;
    const way = (d: number): { a: number; c: number; turn: number } => {
      if (!P2 || d < far) return { a: d - RUN, c: 0, turn: 0 };
      const q = d - far;
      if (P2 === 'back') { // a 270 to one side and 90 back, so that he rolls out on the line again
        if (q < 2 * R) return { a: 7000 + R * Math.sin(q / (2 * R) * Math.PI / 2), c: q * 0.35, turn: q / R };
        const back = q - 2 * R; const k = Math.max(0, 1 - back / 4000);
        return { a: 7000 + R - back, c: 2 * R * 0.35 * k * k, turn: Math.PI };
      }
      if (q < lap) return { a: 7000 + R * Math.sin(q / R), c: R * (1 - Math.cos(q / R)), turn: q / R };
      if (q < lap + 19000) return { a: 7000 - (q - lap), c: 2 * R, turn: Math.PI };
      const q2 = q - lap - 19000;
      if (q2 < lap) return { a: -12000 - R * Math.sin(q2 / R), c: R * (1 + Math.cos(q2 / R)), turn: Math.PI + q2 / R };
      return { a: -12000 + (q2 - lap), c: 0, turn: 0 };
    };
    const total = !P2 ? RUN + 9000 : P2 === 'back' ? far + 2 * R + 7000 + R + 25000 : far + 2 * lap + 19000 + 12000 + 9000;
    const backAt = !P2 ? Infinity : P2 === 'back' ? far + 2 * R + 2000 : far + 2 * lap + 19000;
    for (let i = 0; i * SIM_DT < total / V + 45; i++) {
      const d = i * SIM_DT * V, w0 = way(d), h = Math.atan2(ux, uy) + w0.turn, x = mid.x + ux * w0.a + uy * (side + w0.c), y = mid.y + uy * w0.a - ux * (side + w0.c);
      if (A < 400) { if (i % 10 === 0) { let top = 0; for (let q = 0; q <= 900; q += 60) top = Math.max(top, groundAt(x + Math.sin(h) * q, y + Math.cos(h) * q)); const want = top + A; z = z < 0 ? want : z + Math.max(-4, Math.min(8, want - z)); z = Math.max(z, groundAt(x, y) + 20); } } else z = A + t.pos.z;
      if (!lost) { s.pos = { x, y, z }; s.vel = { x: Math.sin(h) * V, y: Math.cos(h) * V, z: 0 }; s.q = attitudeFromEuler(h, 0, 0); s.data.nz = 1; s.data.mach = V / 335; }
      s.time = i * SIM_DT; s.crashed = (lost || null) as never;
      eng.syncPlayer(s, 2);
      if (!lost && away < 0) {
        if (w === 'jp233') { if (eng.strike.untilDispense(t, s, spec, n).inS <= 0) { away = s.time; for (let q = 0; q < n; q++) eng.strike.dispense(spec, () => (lost ? null : { pos: s.pos, vel: s.vel }), q * 5 / 6); left = 0; } }
        else if (RUN - d < 16_000) { const at = forecastImpact(spec, s.pos, s.vel, groundAt, () => ({ x: 0, y: 0, z: 0 }), s.time)?.pos; if (at && (mid.x - at.x) * ux + (mid.y - at.y) * uy <= V * gap * (n - 1) / 2) away = s.time; }
      }
      if (away >= 0 && !lost) while (left > 0 && s.time >= away + (n - left) * gap) {
        // Four Paveways on one spot, or (spread) in a line across the runway either side of the middle.
        const q = n - left; left--;
        if (spec.class === 'lgb') eng.strike.setAiLaserSpot(`lab${q}`, w === 'spread' ? { x: mid.x + uy * (q - 1.5) * 13, y: mid.y - ux * (q - 1.5) * 13, z: t.pos.z } : { ...mid, z: t.pos.z });
        eng.strike.dropFrom(spec, { ...s.pos, z: s.pos.z - 2 }, { ...s.vel }, `lab${q}`, t.uid, 'delay');
      }
      eng.step(SIM_DT);
      const fire = guns.step(SIM_DT, eng.strike.ground, { id: eng.localPilotId, pos: s.pos, vel: s.vel, nz: 1, alive: !lost, q: s.q, team: 'blue', damageSpec: eng.playerSpec, ecmDb: 0 } as never, [], true, los, groundAt, [], { air: null, cuedTargets: eng.iads.cuedTargetsForNavalGuns(s.time), alertSources: eng.strike.craters.map((q) => q.pos), natoCuedTargets: [], sunDir: { x: 0.4, y: 0.5, z: 0.75 } } as never);
      for (const q of fire.playerHits) { hits++; eng.applyExternalProjectileHit(q, eng.localPilotId); }
      for (const e of eng.events as unknown as Array<{ kind: string; _c?: 1 }>) if (!e._c) { e._c = 1; if (e.kind === 'samLaunch') shots++; }
      if (!lost && (eng.playerDamage!.destroyed || eng.playerDamage!.crippled)) lost = d > far ? (d < backAt ? 'turning' : 'pass2') : away < 0 ? 'before' : RUN - d > -300 ? 'over it' : 'after';
    }
    out.push({ cut: !!t.destroyed, h: t.destroyed ? repairHours(t.runway!) : 0, clear: clearStripM(t.runway!), lost, shots, hits, holes: t.runway!.craters.length });
  }
  const f = (g: (o: (typeof out)[0]) => string | number) => out.map(g).join(' ');
  console.log(`${c} | cut ${out.filter((o) => o.cut).length}/${N} | hours ${f((o) => o.h.toFixed(1))} | holes ${f((o) => o.holes)} | clear m ${f((o) => Math.round(o.clear))} | jet lost ${out.filter((o) => o.lost).length}/${N}: ${f((o) => o.lost || '-')} | missiles ${f((o) => o.shots)} | gun hits ${f((o) => o.hits)}`);
}
