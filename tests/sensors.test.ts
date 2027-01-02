// W0: line of sight (terrain and the Earth's curve), weather on the line, radar cross section and heat, and the seeker that loses and
// regains its target. Plan: claude/WEAPONS-PLAN.md sections 3, 4, 4b and 4c. Synthetic hills and clouds keep the answers exact.
import { describe, expect, it } from 'vitest';
import {
  AirborneRadar, CLOUD_SIGMA, attitudeFromEuler, MaxPyramid, blankObject, entityRcsAt, lineOfSight,
  observeHeat, rcsAt, resolveLoadout, storesEffect, storesRcsAt, transmission,
  type AtmosphereField, type LosTerrain,
} from '../src/sim';
import { evaluateLoadoutPerformance } from '../src/mission/loadoutBuilder';
import { canRadarDetectAir } from '../src/sim/avionics/awacs';
import { ThreatMap } from '../src/cockpit/threatRings';
import { aircraftById } from '../src/data/aircraft';
import { flyableById } from '../src/data/flyable';
import { groundContent } from '../src/data/ground';
import { RwrSystem } from '../src/sim/avionics/rwr';
import { BLUE_VIXEN_SPEC, playerRadarProfileFor } from '../src/sim/avionics/radar';
import { WsoDirector } from '../src/sim/avionics/wso';
import { updateAgMissileTarget } from '../src/sim/combat/combatGuidance';
import { stepFoxhoundRelay } from '../src/sim/combat/engagementIadsStep';
import { createFighterAi, evaluateFighterIrst, evaluateFighterRadar, fighterAiSpecFor, registerFighterAiSpec } from '../src/sim/combat/fighterAi';
import { NavalRadarNetwork } from '../src/sim/combat/navalRadar';
import { SovietIads } from '../src/sim/combat/sovietIads';
import { gLimit } from '../src/sim/gLoad';
import { EXPANSION_FIGHTER_RADARS } from '../src/sim/combat/expansionSensors';
import { expansionCatalog } from '../src/data/expansionCatalog';
import type { GroundTarget } from '../src/sim/combat/groundTargets';
import { observeRadar } from '../src/sim/sensors/observe';
import { PadlockEyes, padlockBlockedBy, type PadlockTarget } from '../src/sim/sensors/padlock';
import { weaponLibrary } from '../src/data/weapons';
import { loadSpec } from './helpers';

const spec = loadSpec();
const sig = spec.signatures!;

// ---- A synthetic world: flat ground at 0 with one round hill ----

function hillTerrain(hx: number, hy: number, heightM: number, radiusM: number, step = 64, half = 40000): LosTerrain & { posts: Float32Array; cols: number } {
  const cols = Math.round((2 * half) / step) + 1;
  const posts = new Float32Array(cols * cols);
  const h = (x: number, y: number) => {
    const r = Math.hypot(x - hx, y - hy);
    return r < radiusM ? heightM * (0.5 + 0.5 * Math.cos((Math.PI * r) / radiusM)) : 0;
  };
  for (let r = 0; r < cols; r++) for (let c = 0; c < cols; c++) posts[r * cols + c] = h(-half + c * step, half - r * step);
  const heightAt = (x: number, y: number) => {
    const c = Math.min(Math.max((x + half) / step, 0), cols - 1.0001);
    const r = Math.min(Math.max((half - y) / step, 0), cols - 1.0001);
    const c0 = Math.floor(c);
    const r0 = Math.floor(r);
    const fc = c - c0;
    const fr = r - r0;
    const i = r0 * cols + c0;
    const top = posts[i]! + (posts[i + 1]! - posts[i]!) * fc;
    const bot = posts[i + cols]! + (posts[i + cols + 1]! - posts[i + cols]!) * fc;
    return top + (bot - top) * fr;
  };
  return { heightAt, postM: step, posts, cols, pyramid: new MaxPyramid(posts, cols, cols, -half, half, step) };
}

describe('line of sight', () => {
  const hill = hillTerrain(0, 0, 300, 1500);

  it('a line over the hill is clear, a line through it is blocked at the hill', () => {
    expect(lineOfSight(hill, { x: -10000, y: 0, z: 100 }, { x: 10000, y: 0, z: 800 }).clear).toBe(true);
    const through = lineOfSight(hill, { x: -10000, y: 0, z: 100 }, { x: 10000, y: 0, z: 100 });
    expect(through.clear).toBe(false);
    expect(through.blockedBy).toBe('terrain');
    expect(Math.abs(through.blockedAtM - 10000)).toBeLessThan(1500);
  });
});

// ---- A synthetic sky: one round cloud of chosen density, optional rain and haze ----

function blobSky(cx: number, cy: number, cz: number, radiusM: number, density: number, rainMmH = 0, haze = 0): AtmosphereField {
  return {
    cloudBands: () => [{ baseM: cz - radiusM, topM: cz + radiusM }],
    cloudExtinctionAt: (x, y, z) => (Math.hypot(x - cx, y - cy, z - cz) < radiusM ? CLOUD_SIGMA * density : 0),
    rainMmH: (x, y) => (Math.hypot(x - cx, y - cy) < radiusM ? rainMmH : 0),
    rainTopM: () => cz + radiusM,
    hazeDensity: () => haze,
  };
}

describe('weather on the line', () => {
  it('thick cloud blinds infrared, light and lasers but hardly touches radar', () => {
    const sky = blobSky(0, 5000, 1000, 600, 1);
    const a = { x: 0, y: 0, z: 1000 };
    const b = { x: 0, y: 10000, z: 1000 };
    const ir = transmission(sky, a, b, 'ir');
    expect(ir.cloudPathM).toBeGreaterThan(1100);
    expect(ir.t).toBeLessThan(1e-4);
    expect(transmission(sky, a, b, 'visible').t).toBeLessThan(1e-4);
    expect(transmission(sky, a, b, 'laser').t).toBeLessThan(1e-4);
    const radar = transmission(sky, a, b, 'radar-x');
    expect(radar.cloudDb).toBeGreaterThan(0.05);
    expect(radar.cloudDb).toBeLessThan(0.5); // ITU-R P.840 at 10 GHz: about 0.09 dB/km per g/m3, 1.2 km of 1 g/m3
  });
});

// ---- The seeker ----

const W = weaponLibrary();
const aim9 = W.get('aim-9l')!.seeker!;

describe('what seekers see of real geometry', () => {
  const target = (pos: { x: number; y: number; z: number }): ReturnType<typeof blankObject> => {
    const o = blankObject('T', sig, pos);
    o.q = qFlying({ x: 0, y: 1, z: 0 });
    return o;
  };
  const env = { los: null, air: null, sunDir: { x: 0, y: -0.9, z: 0.42 } };

  it('the jet\'s own radar picks up a big bomber at 60 km and a fighter at 30 km, and holds a lock', () => {
    const radar = new AirborneRadar();
    const host = { pos: { x: 0, y: 0, z: 3000 }, vel: { x: 0, y: 240, z: 0 }, q: qFlying({ x: 0, y: 1, z: 0 }) };
    const obj = { ...blankObject('bear', aircraftById('tu-95').signatures!, { x: 1000, y: 60_000, z: 3000 }), vel: { x: 0, y: -120, z: 0 }, q: qFlying({ x: 0, y: -1, z: 0 }) };
    const look = () => radar.step(0.3, host, [{ id: 'bear', name: 'Bear', obj }], [], env, true);
    radar.setMode('TWS');
    const mig = { ...blankObject('mig', aircraftById('mig-29').signatures!, { x: 0, y: 30_000, z: 3000 }), vel: { x: 0, y: -240, z: 0 }, q: obj.q };
    radar.step(0.3, host, [{ id: 'mig', name: 'MiG', obj: mig }], [], env, true);
    expect(radar.contacts.map((c) => c.id)).toEqual(['mig']);
    for (let i = 0; i < 40; i++) radar.step(0.3, host, [], [], env, true);
    look();
    expect(radar.contacts.map((c) => c.id)).toEqual(['bear']);
    expect(radar.lockSelected()?.id).toBe('bear');
    look();
    expect(radar.isIlluminating('bear')).toBe(true);
  });

  it('terrain between them blocks the seeker and says so', () => {
    const terr = hillTerrain(0, 4000, 900, 1500);
    const o = observeHeat(aim9, { x: 0, y: 0, z: 300 }, target({ x: 0, y: 8000, z: 300 }), { ...env, los: terr });
    expect(o.obs.blocked).toBe('terrain');
    expect(o.obs.snr).toBe(0);
  });

  it('the navigator and a Sea Eagle in flight find no ship behind a mountain', () => {
    const ship = { uid: 'kirov', type: groundContent().types.find((t) => t.id === 'ship-kirov')!, pos: { x: 0, y: 16_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false } as GroundTarget;
    for (const [heightM, found] of [[1500, false], [1, true]] as const) {
      const los = hillTerrain(0, 8000, heightM, 1500);
      const wso = new WsoDirector();
      wso.step(0.1, { pos: { x: 0, y: 0, z: 200 }, vel: { x: 0, y: 240, z: 0 }, q: qFlying({ x: 0, y: 1, z: 0 }), weightOnWheels: false } as never, {
        stores: [], ground: [ship], designatedUid: null, selectedAgWeapon: weaponLibrary().get('sea-eagle')!, lgbInFlight: false, radar: new AirborneRadar(), rwr: new RwrSystem(), env: { ...env, los },
      });
      expect(wso.status.weaponLock.locked).toBe(found);
      const m = { weapon: weaponLibrary().get('sea-eagle')!, groundTargetUid: 'sunk', st: { pos: { x: 0, y: 0, z: 10 }, vel: { x: 0, y: 280, z: 0 } }, guide: {}, seeker: { state: {} } } as never;
      const sees = (g: GroundTarget) => lineOfSight(los, { x: 0, y: 0, z: 10 }, { ...g.pos, z: 15 }).clear;
      expect(updateAgMissileTarget(m, [ship], undefined, sees)?.uid ?? null).toBe(found ? 'kirov' : null);
    }
  });

  it('airborne look-down notch hides beamers, keeps tail-chases, rain attenuates fighter radar, and RWR checks radar cone', () => {
    const beamTgt = { ...blankObject('beam', sig, { x: 0, y: 20_000, z: 600 }), vel: { x: 250, y: 0, z: 0 }, q: qFlying({ x: 1, y: 0, z: 0 }) };
    const tailTgt = { ...blankObject('tail', sig, { x: 0, y: 12_000, z: 6_000 }), vel: { x: 0, y: 250, z: 0 }, q: qFlying({ x: 0, y: 1, z: 0 }) };
    expect(observeRadar(BLUE_VIXEN_SPEC, { x: 0, y: 0, z: 4_000 }, { x: 0, y: 250, z: 0 }, beamTgt, env, false).obs.blocked).toBe('notch');
    expect(observeRadar(BLUE_VIXEN_SPEC, { x: 0, y: 0, z: 7_000 }, { x: 0, y: 250, z: 0 }, tailTgt, env, false).obs.blocked).toBeNull();

    const f15Ai = fighterAiSpecFor('f-15c')!;
    const heavyRain = blobSky(0, 35_000, 3_000, 30_000, 0.8, 50, 0);
    const clearDet = evaluateFighterRadar(f15Ai.radar!, { x: 0, y: 0, z: 4_000 }, { x: 0, y: 250, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 65_000, z: 4_000 }, { x: 0, y: -250, z: 0 }, { los: null, groundAt: () => 0 });
    const rainDet = evaluateFighterRadar(f15Ai.radar!, { x: 0, y: 0, z: 4_000 }, { x: 0, y: 250, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 65_000, z: 4_000 }, { x: 0, y: -250, z: 0 }, { los: null, groundAt: () => 0, air: heavyRain });
    expect(clearDet.detected).toBe(true);
    expect(rainDet.snr).toBeLessThan(clearDet.snr * 0.25);

    const rwr = new RwrSystem();
    rwr.step(0.3, { pos: { x: 0, y: 0, z: 3_000 }, q: qFlying({ x: 0, y: 1, z: 0 }) }, [], [], [
      { id: 'away', name: 'Away', pos: { x: 0, y: 30_000, z: 3_000 }, symbol: '27', fwd: { x: 0, y: 1, z: 0 }, fovDeg: 60 },
      { id: 'toward', name: 'Toward', pos: { x: 0, y: 35_000, z: 3_000 }, symbol: '29', fwd: { x: 0, y: -1, z: 0 }, fovDeg: 60 },
    ], env, true);
    expect(rwr.threats.map((t) => t.id)).toEqual(['toward']);
  });

  it('gives the flyable MiG-29 its N019 Rubin AA-only radar profile', () => {
    const profile = playerRadarProfileFor('mig-29', flyableById('mig-29'));
    expect(profile.name).toContain('N019 Rubin');
    expect(profile.maxRangeIndex).toBe(3);
    expect(profile.supportedModes).toEqual(['RWS', 'TWS', 'STT', 'OFF']);
  });

  it('MiG-23MLD N008 radar detects high-alt tail-on and low-alt land targets cleanly, and TP-23M scales with IR/cloud', () => {
    const mig23Ai = fighterAiSpecFor('mig-23mld')!;
    const n008 = mig23Ai.radar!;
    const hiTail = evaluateFighterRadar(n008, { x: 0, y: 0, z: 8_000 }, { x: 0, y: 250, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 46_000, z: 8_000 }, { x: 0, y: 250, z: 0 }, { targetRcsM2: 3, los: null, groundAt: () => 50 });
    expect(hiTail.detected).toBe(true);
    const loLand = evaluateFighterRadar(n008, { x: 0, y: 0, z: 3_000 }, { x: 0, y: 250, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 16_000, z: 250 }, { x: 0, y: -250, z: 0 }, { targetRcsM2: 3, los: null, groundAt: () => 50 });
    expect(loLand.detected).toBe(true);

    const tp23m = mig23Ai.irst!;
    const fighterClear = evaluateFighterIrst(tp23m, { x: 0, y: 0, z: 10_000 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 22_000, z: 10_000 }, { x: 0, y: 250, z: 0 }, { targetIrScale: 1.0, los: null });
    const bomberClear = evaluateFighterIrst(tp23m, { x: 0, y: 0, z: 10_000 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 22_000, z: 10_000 }, { x: 0, y: 250, z: 0 }, { targetIrScale: 1.4, los: null });
    const sunlitCloud = blobSky(0, 22_000, 10_000, 2_000, 0.8);
    const bomberCloud = evaluateFighterIrst(tp23m, { x: 0, y: 0, z: 10_000 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 22_000, z: 10_000 }, { x: 0, y: 250, z: 0 }, { targetIrScale: 1.4, los: null, air: sunlitCloud, sunDir: { x: 0, y: -0.9, z: 0.42 } });
    expect(fighterClear.detected).toBe(false);
    expect(bomberClear.detected).toBe(true);
    expect(bomberCloud.detected).toBe(false);
  });

  it('expansion-pack reference catalog links resolve cleanly and custom fighters register via registerFighterAiSpec', () => {
    const cat = expansionCatalog();
    for (const f of Object.values(cat.fighters)) {
      if (f.engineId) expect(cat.engines[f.engineId]).toBeDefined();
      if (f.radarId) expect(cat.radars[f.radarId]).toBeDefined();
      if (f.irstId) expect(cat.irsts[f.irstId]).toBeDefined();
    }
    for (const radar of Object.values(EXPANSION_FIGHTER_RADARS)) {
      const hit = evaluateFighterRadar(radar, { x: 0, y: 0, z: 8_000 }, { x: 0, y: 250, z: 0 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 10_000, z: 8_000 }, { x: 0, y: -250, z: 0 }, { targetRcsM2: 5, los: null, groundAt: () => 0 });
      expect(hit.detected).toBe(true);
      expect(Number.isFinite(hit.snr)).toBe(true);
    }
    const mig23Ai = fighterAiSpecFor('mig-23mld')!;
    const mig21Ai = fighterAiSpecFor('mig-21bis')!;
    registerFighterAiSpec({ ...mig23Ai, aircraftId: 'mig-21bis', radar: EXPANSION_FIGHTER_RADARS['rp-22sm'] });
    expect(fighterAiSpecFor('mig-21bis')?.radar?.name).toBe('RP-22SM Sapfir-21M');
    registerFighterAiSpec(mig21Ai);
  });

  it('enforces Mach G-limits, equips MiG-31 8TP + expansion specs, and caps Zaslon APD-518 relay at 10 tracks', () => {
    const mig31 = aircraftById('mig-31');
    const mig23 = aircraftById('mig-23mld');
    const mig31Ai = fighterAiSpecFor('mig-31')!;
    expect(gLimit(mig31, 0, 0.5)).toBeCloseTo(5.0, 2);
    expect(gLimit(mig31, 0, 1.1)).toBeCloseTo(4.5, 2);
    expect(gLimit(mig31, 0, 1.8)).toBeCloseTo(5.0, 2);
    expect(gLimit(mig23, 0, 0.5)).toBeCloseTo(8.5, 2);
    expect(gLimit(mig23, 0, 1.2)).toBeCloseTo(7.5, 2);

    expect(mig31Ai.irst?.name).toBe('8TP IRST');
    for (const id of ['mig-25pd', 'mig-21bis', 'f-16a', 'ja-37', 'f-14a']) {
      expect(fighterAiSpecFor(id)?.aircraftId).toBe(id);
    }

    const ai = createFighterAi({ x: 0, y: 0, z: 10_000 }, 0, 300, { x: 0, y: 0, z: 10_000 }, false, mig31Ai, mig31);
    ai.radarEmitting = true;
    const redFox = {
      id: 'fox-1',
      team: 'red',
      data: { id: 'mig-31', name: 'MiG-31', signatures: mig31.signatures!, power: { power: 1, reheat: 1 }, cruiseMs: 300 },
      entity: { id: 'fox-1', name: 'MiG-31', pos: { x: 0, y: 0, z: 10_000 }, vel: { x: 0, y: 300, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 }, engine: { power: 0.9, reheat: 0 } },
      fighterAi: ai,
    } as never;
    const playerEnt = { id: 'me', name: 'Player', pos: { x: 0, y: 55_000, z: 10_000 }, vel: { x: 0, y: -250, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 }, gearDown: 0, bayOpen: 0, storesRcsM2: 0, signatures: mig23.signatures } as never;
    const blueTargets = Array.from({ length: 11 }, (_, i) => ({
      id: `b-${i}`,
      team: 'blue',
      data: { id: 'f-15c', name: `Eagle ${i}`, signatures: mig23.signatures!, power: { power: 1, reheat: 0 }, cruiseMs: 250 },
      entity: { id: `b-${i}`, name: `Eagle ${i}`, pos: { x: (i - 5) * 1_200, y: 60_000 + i * 1_500, z: 10_000 }, vel: { x: 0, y: -250, z: 0 }, q: { x: 0, y: 0, z: 0, w: 1 }, engine: { power: 0.8, reheat: 0 }, signatures: mig23.signatures },
    } as never));

    const iads = new SovietIads();
    const navalRadar = new NavalRadarNetwork();
    stepFoxhoundRelay({
      time: 0,
      localPilotId: 'me',
      playerEnt,
      playerAlive: true,
      env: { los: null, air: null } as never,
      groundAt: () => 0,
      targets: [redFox, ...blueTargets],
      isAlive: () => true,
      iads,
      navalRadar,
    });
    expect(navalRadar.tracks.size).toBe(10);
    expect(iads.tracksForBranch('pvo', 1.5).length).toBe(10);
  });

  it('models clean/bay TSR-2 stealth, weapon-class & MER external RCS, ventral masking, and aspect-aware radar detection', () => {
    const tsr2 = flyableById('tsr2');
    const weapons = weaponLibrary();
    const stations = tsr2.stations!;
    const pylon = stations.find((s) => s.kind === 'pylon')!;
    const bay = stations.find((s) => s.kind === 'bay')!;

    // 1. Clean & internal-bay-only loadouts keep TSR-2 frontal X-band RCS low (< 3.2 m²) with zero store penalty
    const clean = evaluateLoadoutPerformance(tsr2, [], weapons);
    const bayOnly = evaluateLoadoutPerformance(tsr2, [{ station: bay.id, weapon: 'mc-1000' }], weapons);
    expect(clean.cleanFrontalRcsM2).toBeLessThan(3.2);
    expect(bayOnly.internalCount).toBeGreaterThan(0);
    expect(bayOnly.externalCount).toBe(0);
    expect(bayOnly.loadedFrontalRcsM2).toBeCloseTo(clean.cleanFrontalRcsM2, 4);

    // 2. Heavy 24× AGM-65D MER loadout sharply increases frontal/ventral RCS & detection range
    const merLo = tsr2.loadouts!.find((l) => l.id === 'mer-tankbuster')!;
    const merPerf = evaluateLoadoutPerformance(tsr2, merLo.stores, weapons);
    expect(merPerf.loadedFrontalRcsM2).toBeGreaterThan(clean.cleanFrontalRcsM2 * 4);
    expect(merPerf.loadedVentralRcsM2).toBeGreaterThan(merPerf.loadedFrontalRcsM2 * 0.8);
    expect(merPerf.radarRangeFactor).toBeGreaterThan(1.45);

    // 3. External weapon classes differ distinctly & underwing stores mask more in steep look-down than ventral SAM geometry
    const effFor = (wid: string, st = pylon) =>
      storesEffect(resolveLoadout({ id: 't', name: 't', blurb: '', stores: [{ station: st.id, weapon: wid }] }, stations, weapons), 0);
    const ir = effFor('aim-9l');
    const sarh = effFor('skyflash');
    const lgb = effFor('paveway-ii-1000');
    const ashm = effFor('sea-eagle');
    const bayJp233 = effFor('jp233', bay);
    expect(bayJp233.rcsM2).toBe(0);
    expect(ir.rcsM2).toBeLessThan(sarh.rcsM2);
    expect(sarh.rcsM2).toBeLessThan(lgb.rcsM2);
    expect(lgb.rcsM2).toBeLessThan(ashm.rcsM2);
    const ventralStore = storesRcsAt(ashm.rcsProfile!, { x: 0.707, y: 0.383, z: 0.591 }, 'x'); // radar below
    const lookDownStore = storesRcsAt(ashm.rcsProfile!, { x: 0.707, y: 0.383, z: -0.591 }, 'x'); // radar above
    expect(ventralStore).toBeGreaterThan(lookDownStore);

    // 4. Aspect-aware entityRcsAt gives beam aspect much larger RCS and radar SNR than clean nose-on
    const ent = { pos: { x: 0, y: 0, z: 8_000 }, q: qFlying({ x: 0, y: 1, z: 0 }), signatures: tsr2.signatures!, gearDown: 0, bayOpen: 0, storesRcsM2: 0 };
    const rcsNose = entityRcsAt(ent, { x: 0, y: 40_000, z: 8_000 }, 'x');
    const rcsBeam = entityRcsAt(ent, { x: 40_000, y: 0, z: 8_000 }, 'x');
    expect(rcsBeam).toBeGreaterThan(rcsNose * 10);
    const radar = fighterAiSpecFor('mig-23mld')!.radar!;
    const hitNose = evaluateFighterRadar(radar, { x: 0, y: 50_000, z: 8_000 }, { x: 0, y: -250, z: 0 }, { x: 0, y: -1, z: 0 }, ent.pos, { x: 0, y: 250, z: 0 }, { targetRcsM2: rcsNose, los: null, groundAt: () => 0 });
    const hitBeam = evaluateFighterRadar(radar, { x: 50_000, y: 0, z: 8_000 }, { x: -250, y: 0, z: 0 }, { x: -1, y: 0, z: 0 }, ent.pos, { x: 0, y: 250, z: 0 }, { targetRcsM2: rcsBeam, los: null, groundAt: () => 0 });
    expect(hitBeam.snr).toBeGreaterThan(hitNose.snr);

    // 5. Variable-sweep F-14A Mach shifts leading-edge specular flash angle
    const f14 = aircraftById('f-14a');
    expect(f14.signatures!.radar.shaping?.variableSweepDeg).toEqual([20, 68]);
    const dir70 = { x: Math.cos((70 * Math.PI) / 180), y: Math.sin((70 * Math.PI) / 180), z: 0 };
    const rcsSlow70 = rcsAt(f14.signatures!.radar, 'x', dir70, { mach: 0.45 });
    const rcsFast70 = rcsAt(f14.signatures!.radar, 'x', dir70, { mach: 1.30 });
    expect(rcsSlow70).toBeGreaterThan(rcsFast70);

    // 6. Live HSD ThreatMap SAM burn-through expands steeply with 24× AGM-65D MER vs clean TSR-2
    const sa10Type = groundContent().types.find((t) => t.id === 'sa-10-tel')!;
    const sa10: GroundTarget = { uid: 'sa10-1', type: sa10Type, pos: { x: 0, y: 0, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    const tm = new ThreatMap();
    const posJet = { x: 0, y: -35_000, z: 8_000 };
    const qJet = qFlying({ x: 0, y: 1, z: 0 });
    const cleanRing = tm.update([sa10], [], posJet, 8_000, undefined, { ecmDb: 15, vel: { x: 0, y: 260, z: 0 } }, {
      pos: posJet, q: qJet, signatures: tsr2.signatures!, gearDown: 0, bayOpen: 0, storesRcsM2: 0,
    })[0]!;
    const merRing = tm.update([sa10], [], posJet, 8_000, undefined, { ecmDb: 15, vel: { x: 0, y: 260, z: 0 } }, {
      pos: posJet, q: qJet, signatures: tsr2.signatures!, gearDown: 0, bayOpen: 0, storesRcsM2: merPerf.effect.rcsM2, storesRcs: merPerf.effect.rcsProfile,
    })[0]!;
    expect(merRing.burnThroughM!).toBeGreaterThan(cleanRing.burnThroughM! + 10_000);

    // 7. S-band AWACS sees beaming TSR-2 beyond nose-on range & >40 m² Tu-95 without clamping at 40
    const tu95 = aircraftById('tu-95');
    const awacsPos = { x: 0, y: -420_000, z: 15_000 };
    const noseTarget = { id: 't1', name: 'T', aircraftId: 'tsr2', team: 'red' as const, pos: { x: 0, y: 180_000, z: 15_000 }, vel: { x: 0, y: -250, z: 0 }, alive: true, q: qFlying({ x: 0, y: -1, z: 0 }), signatures: tsr2.signatures! };
    const beamTarget = { ...noseTarget, vel: { x: 250, y: 0, z: 0 }, q: qFlying({ x: 1, y: 0, z: 0 }) };
    const awacsOpts = { isAwacs: true, maxRangeM: 550_000, los: null };
    expect(canRadarDetectAir(awacsPos, noseTarget, awacsOpts)).toBe(false);
    expect(canRadarDetectAir(awacsPos, beamTarget, awacsOpts)).toBe(true);
    const bearTarget = { id: 'b1', name: 'Bear', aircraftId: 'tu-95', team: 'red' as const, pos: { x: 0, y: 500_000, z: 15_000 }, vel: { x: 0, y: -200, z: 0 }, alive: true, q: qFlying({ x: 0, y: -1, z: 0 }), signatures: tu95.signatures! };
    expect(canRadarDetectAir(awacsPos, bearTarget, { isAwacs: true, maxRangeM: 500_000, los: null })).toBe(true);
  });
});

/** Body-to-world rotation for a level jet flying along a horizontal unit vector. */
const qFlying = (dir: { x: number; y: number; z: number }) => attitudeFromEuler(Math.atan2(dir.x, dir.y), 0, 0);

describe('the padlock sees only what the pilot could (ADR-114)', () => {
  it('follows a jet behind a ridge for a few seconds, then lets go, and never holds what is too far, in cloud or behind us', () => {
    const me = { pos: { x: 0, y: 0, z: 1000 }, q: attitudeFromEuler(0, 0, 0) };
    const jet = (y: number, x = 0): PadlockTarget => ({ id: 'mig', pos: { x, y, z: 1000 }, vel: { x: 200, y: 0, z: 0 } });
    const ridge: LosTerrain = { heightAt: (x, y) => (x > 400 && y > 3000 && y < 4000 ? 2500 : 0) };
    const scene = { los: ridge, air: null, sunDir: { x: 0, y: -0.7, z: 0.7 } };
    expect(padlockBlockedBy(me, jet(6000), scene)).toBeNull();
    expect(padlockBlockedBy(me, jet(-6000), scene)).toBe('airframe');
    expect(padlockBlockedBy(me, jet(40_000), { ...scene, los: null })).toBe('range');
    const murk: AtmosphereField = { cloudBands: () => [{ baseM: 0, topM: 3000 }], cloudExtinctionAt: () => CLOUD_SIGMA, rainMmH: () => 0, rainTopM: () => 0, hazeDensity: () => 0 };
    expect(padlockBlockedBy(me, jet(6000), { ...scene, air: murk })).toBe('cloud');

    const eyes = new PadlockEyes();
    expect(eyes.step(0.1, me, jet(6000), scene).state).toBe('held');
    let heldOnS = 0;
    let end = eyes.step(0.1, me, jet(6000, 2000), scene);
    for (; end.state !== 'lost' && heldOnS < 20; heldOnS += 0.1) end = eyes.step(0.1, me, jet(6000, 2000), scene);
    expect(end).toEqual({ state: 'lost', why: 'terrain', seen: true });
    expect(heldOnS).toBeGreaterThan(6);
    expect(heldOnS).toBeLessThan(10);
  });
});
