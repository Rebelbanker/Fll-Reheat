// Flies whole campaign strikes without graphics: the player's TSR-2 (scripted, low, never shoots back, mended when hit), the wingman and
// two escorting Lightnings, over the real terrain, against the units and fighters the war has at that stage.
// WORLD=world N=6 STAGES=stage-3-beachhead npx vite-node tools/lab/missions.ts     (SHARD=0/4 splits the work)
// V=380 lets the TSR-2 speed up to 380 m/s (about 740 knots); K0=1 flies another set of random numbers.
import { readFileSync, readdirSync } from 'node:fs';
import { aircraftById } from '../../src/data/aircraft';
import { airfields } from '../../src/data/airfields';
import { groundContent } from '../../src/data/ground';
import { fitFor } from '../../src/data/countermeasures';
import { weaponLibrary } from '../../src/data/weapons';
import { createCampaignAtStage } from '../../src/campaign/presets';
import { generateMissions, spawnCampaignWorldTargets } from '../../src/campaign/engine';
import { activeSovietAirhead, activeSovietFighterAirhead, isKievAlive, natoAirLiveCounts, sovietAirLiveCounts } from '../../src/campaign/state';
import { computeAwacsOrbits, computeSovietCapZones } from '../../src/campaign/capZones';
import { kievJetsUp } from '../../src/campaign/sovietReaction';
import { buildDefaultMissionRoute } from '../../src/mission/routePlan';
import { buildCampaignAirTraffic } from '../../src/sim/combat/aiTraffic';
import { Engagement, SIM_DT, WINGMAN, WingmanDirector, attitudeFromEuler, flatWorld, loadoutEffect, startAirborne } from '../../src/sim';
import { newDamageState } from '../../src/sim/combat/damage';
import { runwayFrame } from '../../src/sim/world';
import { WorldGrid } from '../../src/world/grid';
import { TiledHeights, decodeHeights } from '../../src/world/heights';
import { WorldLosTerrain } from '../../src/world/losTerrain';

const E = process.env, W = E.WORLD ?? 'world', N = Number(E.N ?? 4);
const [shard, shards] = (E.SHARD ?? '0/1').split('/').map(Number) as [number, number];
const blob = (f: string) => { const s = readFileSync(`${W}/${f}`, 'utf8'); return new Uint8Array(Buffer.from(s.slice(s.indexOf(',"') + 2, s.lastIndexOf('"')), 'base64')); };
const index = JSON.parse(new TextDecoder().decode(blob('index.js')));
const grid = new WorldGrid(index), rows = grid.ny * index.coarseCells + 1, cols = grid.nx * index.coarseCells + 1;
const H = new TiledHeights(grid, await decodeHeights(blob('coarse.js'), rows, cols, index));
for (const f of readdirSync(`${W}/h`)) { const m = /h_(\d+)_(\d+)\.js/.exec(f); if (m) H.set(+m[1]!, +m[2]!, await decodeHeights(blob(`h/${f}`), index.posts, index.posts, index)); }
const los = new WorldLosTerrain(H, await decodeHeights(blob('coarsemax.js'), rows, cols, index));
const groundAt = (x: number, y: number) => Math.max(0, H.heightAt(x, y));
const tsr2 = aircraftById('tsr2'), weapons = weaponLibrary(), cm = fitFor(tsr2.countermeasures, tsr2.name);
const home = airfields().find((a) => a.id === 'BIKF')!;
const ALT = Number(E.ALT ?? 60);
const START = Number(E.START ?? 65_000);

const seen = new WeakMap<object, Map<string, { d: number; w: string }>>();
let job = 0;
for (const stage of (E.STAGES ?? 'stage-2-hot-bieg,stage-3-beachhead,stage-4-akureyri').split(',')) {
  const c0 = createCampaignAtStage(stage as never, 'normal', 1986);
  const missions = generateMissions(c0).filter((m) => m.kind !== 'EVACUATION' && (!E.ONLY || m.id.includes(E.ONLY)));
  for (const m of missions) for (let k = Number(E.K0 ?? 0); k < Number(E.K0 ?? 0) + N; k++) {
    if (job++ % shards !== shard) continue;
    const c = createCampaignAtStage(stage as never, 'normal', 1986);
    const route = buildDefaultMissionRoute(m, home as never), tgt = route.find((w) => w.kind === 'target') ?? route[Math.floor(route.length / 2)]!;
    const wps = route.filter((w) => w.kind !== 'home');
    // Start 90 km short of the target along the route.
    const pts = route.map((w) => ({ x: w.x, y: w.y })), ti = route.indexOf(tgt);
    let back = 0, i0 = ti, at = pts[ti]!;
    while (i0 > 0 && back < START) { const a = pts[i0 - 1]!, L = Math.hypot(at.x - a.x, at.y - a.y); if (back + L > START) { const f = (START - back) / L; at = { x: at.x + (a.x - at.x) * f, y: at.y + (a.y - at.y) * f }; break; } back += L; at = a; i0--; }
    const path = [at, ...pts.slice(i0)];
    const h0 = Math.atan2(path[1]!.x - at.x, path[1]!.y - at.y);
    const { effect } = loadoutEffect(tsr2, E.LOAD ?? ((tsr2.loadouts ?? []).some((l) => l.id === m.recommendedLoadout) ? m.recommendedLoadout : 'strike-lgb'), weapons);
    const sim = startAirborne(tsr2, flatWorld(), { x: at.x, y: at.y, altitudeMslM: 3000, headingRad: h0, speedMs: 250, fuelKg: 9000, throttle: 0.8, stores: effect }), s = sim.state as any;
    const eng = new Engagement({ env: { los, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } }, player: s, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: effect.rcsM2, stores: effect.stores, groundAt, playerDamage: tsr2.damage, playerCountermeasures: cm, playerEngineCount: 2, playerAircraftId: 'tsr2', playerAircraftSpec: tsr2, hostileWeapons: weapons, hostilitiesOpen: true, seed: 100 + k * 77 } as never);
    eng.samDefense.enabled = true; eng.samDefense.holdFire = false; eng.rwr.ecmOn = true;
    const rws = airfields().map((af) => { const ca = c.airfields.find((q) => q.id === af.id); return { airfieldId: af.id, name: af.name, faction: ca?.owner === 'soviet' ? 'soviet' as const : 'nato' as const, operational: ca ? ca.operational && ca.owner !== 'contested' : true, runway: af.runways.reduce((a, b) => (runwayFrame(b).length > runwayFrame(a).length ? b : a)) }; });
    (eng as any).runways = rws;
    eng.strike.addGround(spawnCampaignWorldTargets(c, groundAt, groundContent().types));
    const fAh = activeSovietFighterAirhead(c), ah = fAh ?? activeSovietAirhead(c), fleet = c.taskForces.find((t) => t.role === 'carrier' && t.ships.some((q) => !q.destroyed)) ?? null;
    const flights = buildCampaignAirTraffic({
      phase: c.phase, turn: c.turn, hostilitiesOpen: true, objectivePos: { x: m.targetX, y: m.targetY }, playerPos: at, playerAircraftId: 'tsr2',
      eastContested: c.fronts.some((f) => f.active), kievAlive: isKievAlive(c), kievJets: kievJetsUp(c), fleetPos: fleet ? { x: fleet.x, y: fleet.y } : null,
      sovietAirheadPos: ah ? { x: ah.x, y: ah.y } : null, sovietAirheadStage: ah ? ah.airheadStage as never : 'none', sovietAir: sovietAirLiveCounts(c), natoAir: natoAirLiveCounts(c), natoReliefArrived: c.natoReliefArrived,
      sovietCapZones: computeSovietCapZones(c), packageFlights: [{ role: 'escort', aircraftId: 'lightning-f6', callsign: 'SWORD 1', cruiseKt: 440, altM: 6700, count: 2, weaponIdOverride: 'aim-9l' }],
      seed: c.seed + k * 997, awacsOrbits: computeAwacsOrbits(c) as never, sovietHomeAirfieldId: ah?.id, aircraftLookup: (id: string) => aircraftById(id), countermeasureLookup: (sp: any) => fitFor(sp.countermeasures, sp.name),
    } as never).filter((f) => !['c-141b', 'c-130h', 'vc10-c1', 'p-3c'].includes(f.data.id));
    for (const f of flights) eng.addTarget(f.data, f.track, f.s0, f.team, { escortPlayer: f.escortPlayer, weaponIdOverride: f.weaponIdOverride, initialFuelFrac: f.initialFuelFrac, rtbAirfieldId: f.rtbAirfieldId, casRole: f.casRole });
    const wm = new WingmanDirector({ spec: tsr2, weapons, countermeasures: cm });
    wm.setRunways(rws as never, 'BIKF'); wm.setLoadout(effect.stores);
    wm.setRoute(wps.map((w) => ({ code: w.code, label: w.label, kind: w.kind, x: w.x, y: w.y, altitudeFt: w.altitudeFt })));
    // The player at his own low height; back out again the way he came for 100 km.
    let leg = 1, x = at.x, y = at.y, z = groundAt(x, y) + ALT, hdg = h0, hits = 0, spawned = false; let V = 255; const VMAX = Number(E.V ?? 255);
    const outbound = pts.slice(i0, ti + 1), inbound = pts.slice(ti + 1);
    const track = [at, ...outbound, ...inbound];
    const lost: string[] = []; const ev = { i: 0 }; const trace: string[] = []; const shot: Record<string, number> = {}; let gone = 0;
    const say = E.LOG ? (t: string) => console.log(`   ${eng.time.toFixed(0)}s ${t}`) : () => {};
    const nm = (id: string) => (id === WINGMAN ? 'wingman' : eng.targets.find((t) => t.id === id)?.data.name ?? id);
    const escorts = eng.targets.filter((t) => t.fighterAi?.escortPlayer).map((t) => t.id); let atkS = 0, busyS = 0, onStrikeS = 0; const redTypes = new Set<string>();
    const deadBlue = new Set<string>();
    for (let i = 0; i * SIM_DT < Number(E.MAXS ?? 560); i++) {
      const wp = track[Math.min(leg, track.length - 1)]!; const dx = wp.x - x, dy = wp.y - y;
      V = Math.min(VMAX, V + 6 * SIM_DT); if (Math.hypot(dx, dy) < 2500) { if (leg < track.length - 1) leg++; else break; }
      let dh = Math.atan2(dx, dy) - hdg; while (dh > Math.PI) dh -= 2 * Math.PI; while (dh < -Math.PI) dh += 2 * Math.PI;
      hdg += Math.max(-0.08, Math.min(0.08, dh)) * Math.min(1, SIM_DT * 60) * SIM_DT * 1; x += Math.sin(hdg) * V * SIM_DT; y += Math.cos(hdg) * V * SIM_DT;
      if (ALT > 1000) z = ALT; else if (i % 10 === 0) { let top = 0; for (let q = 0; q <= 1200; q += 100) top = Math.max(top, groundAt(x + Math.sin(hdg) * q, y + Math.cos(hdg) * q)); const want = top + ALT; z = Math.max(z + Math.max(-4, Math.min(8, want - z)), groundAt(x, y) + 20); }
      s.pos = { x, y, z }; s.vel = { x: Math.sin(hdg) * V, y: Math.cos(hdg) * V, z: 0 }; s.q = attitudeFromEuler(hdg, 0, 0); s.time = i * SIM_DT; s.crashed = false;
      Object.assign(s.data, { nz: 1, mach: V / 335, tas: V, groundSpeed: V, heading: hdg, altitudeAgl: z - groundAt(x, y), altitudeMsl: z, weightOnWheels: false });
      if (!spawned) { wm.spawnInFormation(s); spawned = true; }
      eng.syncPlayer(s, effect.rcsM2);
      wm.step(SIM_DT, s, eng, groundAt, true); eng.step(SIM_DT); if (E.LOG) for (const q of wm.drainCallouts()) say(`VULCAN 2: ${q.text}`); else wm.drainCallouts();
      if (eng.playerDamage!.destroyed || eng.playerDamage!.crippled) { hits++; say('PLAYER HIT, mended'); (eng as any).playerDamage = newDamageState(tsr2.damage!); }
      if (wm.state.targetId) atkS += SIM_DT;
      for (const q of eng.targets) if (q.team === 'red' && q.fighterAi?.targetId && !q.down && !q.fall) { redTypes.add(q.data.id); if (escorts.includes(q.fighterAi.targetId)) busyS += SIM_DT; else if (q.fighterAi.targetId === 'me' || q.fighterAi.targetId === WINGMAN) onStrikeS += SIM_DT; }
      for (; ev.i < eng.events.length; ev.i++) {
        const e = eng.events[ev.i] as any;
        if (e.kind === 'samLaunch') { say(`SAM ${e.systemName} at ${nm(e.targetId ?? '')}`); shot.sam = (shot.sam ?? 0) + 1; }
        if (e.kind === 'escortCallout') say(`${e.shooterName}: ${e.text}`);
        if ((e.kind === 'kill' || e.kind === 'crash') && eng.targets.some((t) => t.id === e.targetId)) {
          const t = eng.targets.find((q) => q.id === e.targetId)!; const role = t.id === WINGMAN ? 'WINGMAN' : escorts.includes(t.id) ? 'ESCORT' : t.team === 'blue' ? `blue ${t.data.id}` : `red ${t.data.id}`;
          if (deadBlue.has(t.id)) continue; deadBlue.add(t.id);
          const p = t.entity.pos; const w = lastWeapon(eng, t.id);
          lost.push(`${role}@${eng.time.toFixed(0)}s by ${e.kind === 'crash' ? 'ground' : w} agl ${(p.z - groundAt(p.x, p.y)).toFixed(0)} tgt ${(Math.hypot(p.x - tgt.x, p.y - tgt.y) / 1000).toFixed(0)}km me ${(Math.hypot(p.x - x, p.y - y) / 1000).toFixed(0)}km`); say(lost[lost.length - 1]!);
        }
      }
      for (const q of [...eng.missiles, ...eng.samDefense.missiles] as any[]) { const tid = q.seeker?.targetId ?? q.targetId; if (tid) near(eng, tid, q); }
      if (E.LOG && i % Math.round(20 / SIM_DT) === 0) { const t = eng.targets.filter((q) => escorts.includes(q.id) && !q.down && !q.fall); console.log(`   ${eng.time.toFixed(0)}s me→tgt ${(Math.hypot(x - tgt.x, y - tgt.y) / 1000).toFixed(0)} wm ${wm.state.alive ? `${(Math.hypot(wm.state.pos.x - x, wm.state.pos.y - y) / 1000).toFixed(1)}km agl ${wm.state.aglM.toFixed(0)} ${wm.state.order} ${wm.state.evading ? 'EVADE' : ''} ${wm.state.targetName ?? ''}` : 'dead'} | ${t.map((q) => `${q.fighterAi!.mode} ${(Math.hypot(q.entity.pos.x - x, q.entity.pos.y - y) / 1000).toFixed(0)}km z${q.entity.pos.z.toFixed(0)} f${q.fighterAi!.fuelKg.toFixed(0)} m${q.fighterAi!.missilesLeft} ${q.fighterAi!.targetId ?? ''}`).join(' / ')}`); }
      gone = eng.time;
    }
    const kills = eng.targets.filter((t) => t.team === 'red' && (t.down || t.fall)).map((t) => t.data.id);
    const wmK = eng.strike.ground.filter((g) => g.destroyed && (g as any).killedBy === 'wingman').length;
    console.log(JSON.stringify({ stage, m: m.id, kind: m.kind, k, endS: Math.round(gone), hits, wmLost: lost.some((l) => l.startsWith('WINGMAN')), esc: escorts.length, escLost: lost.filter((l) => l.startsWith('ESCORT')).length, redAir: kills, atkS: Math.round(atkS), wmK, busyS: Math.round(busyS), onStrikeS: Math.round(onStrikeS), redTypes: [...redTypes], agm: wm.state.agmLeft, lost: lost.filter((l) => !l.startsWith('red')) }));
  }
}
function near(eng: Engagement, tid: string, q: any) {
  let mm = seen.get(eng); if (!mm) seen.set(eng, (mm = new Map()));
  const t = eng.targets.find((o) => o.id === tid); if (!t) return;
  const p = q.st.pos, d = Math.hypot(p.x - t.entity.pos.x, p.y - t.entity.pos.y, p.z - t.entity.pos.z);
  if (d < 600) mm.set(tid, { d, w: q.weapon?.id ?? q.spec?.id ?? q.spec?.name ?? '?' });
}
function lastWeapon(eng: Engagement, tid: string) { return seen.get(eng)?.get(tid)?.w ?? 'gun/other'; }
