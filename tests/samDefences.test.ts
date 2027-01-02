import { describe, expect, it } from 'vitest';
import { AirborneRadar, aaaShellDragPerM, attitudeFromEuler, evaluateSamWez, NATO_SAM_CATALOG, NavalGunSystem, NavigatorCalls, Rng, RwrSystem, SAM_CATALOG, SIM_DT, SamDefenseDirector, solveAaaBallisticLead, WsoDirector, type GroundTarget, type NavigatorView } from '../src/sim';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { fitFor } from '../src/data/countermeasures';
import { jammingLossDb } from '../src/sim/sensors/jamming';
import { NAVAL_RADAR_SPECS } from '../src/sim/combat/navalRadar';
import { ejectDecoy, stepDecoy, type Decoy } from '../src/sim/countermeasures';

// Defending against a SAM has to be worth something, and never be a certainty (claude/SAM-COMBAT-CHECK.md).
const spec = aircraftById('tsr2');
const fit = fitFor(spec.countermeasures, 'TSR-2')!;
const ENV = { los: null, air: null, sunDir: { x: 0.4, y: -0.5, z: 0.7 } };
const V = 250;

/** Share of missiles that burst on a TSR-2 flying in at `altM` by day, over `passes` passes. */
function hitShare(typeId: string, defend: { ecmDb?: number; decoys?: boolean; breakG?: number }, passes = 12, altM = 600): number {
  const s = SAM_CATALOG[typeId]!;
  let fired = 0;
  let hits = 0;
  for (let p = 0; p < passes; p++) {
    const sam = new SamDefenseDirector();
    sam.enabled = true;
    const site: GroundTarget = { uid: 'tel', type: groundContent().types.find((t) => t.id === typeId)!, pos: { x: 0, y: 0, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    const rng = new Rng(500 + p * 7919);
    const decoys: Decoy[] = [];
    const kind = s.guidanceMode === 'ir' ? 'flare' : 'chaff';
    let heading = Math.PI;
    let nextDecoyS = 0;
    const target = {
      id: 'me', pos: { x: (((p * 0.618) % 1) - 0.5) * s.maxRangeM * 0.6, y: s.maxRangeM * 1.15, z: altM }, vel: { x: 0, y: -V, z: 0 },
      q: attitudeFromEuler(heading, 0, 0), signatures: spec.signatures ?? null, engine: { power: 0.9, reheat: 0 }, mach: 0.75,
      gearDown: 0, bayOpen: 0, storesRcsM2: 0, ecmDb: defend.ecmDb ?? 0, seed: 11 + p,
    };
    const dt = 0.04;
    for (let i = 0; i < 6_000; i++) {
      const time = i * dt;
      const near = Math.min(Infinity, ...sam.missiles.map((m) => Math.hypot(m.st.pos.x - target.pos.x, m.st.pos.y - target.pos.y, m.st.pos.z - target.pos.z)));
      const turning = defend.breakG !== undefined && near < 4_000;
      if (turning) heading += ((9.81 * Math.sqrt(defend.breakG! ** 2 - 1)) / V) * dt;
      else heading += Math.max(-0.1, Math.min(0.1, Math.atan2(Math.sin(Math.PI - heading), Math.cos(Math.PI - heading)))) * dt;
      target.vel = { x: Math.sin(heading) * V, y: Math.cos(heading) * V, z: 0 };
      target.pos = { x: target.pos.x + target.vel.x * dt, y: target.pos.y + target.vel.y * dt, z: altM };
      target.q = attitudeFromEuler(heading, 0, turning ? Math.acos(1 / defend.breakG!) : 0);
      if (defend.decoys && near < (kind === 'flare' ? 5_000 : 7_500) && time >= nextDecoyS) {
        const [f, r] = [{ x: Math.sin(heading), y: Math.cos(heading) }, { x: Math.cos(heading), y: -Math.sin(heading) }];
        for (const d of fit.dispensers.filter((q) => q.kind === kind)) {
          decoys.push(ejectDecoy(`${kind}:${i}${d.id}`, 'me', d, target.pos, target.vel, (v) => ({ x: f.x * v.x + r.x * v.y, y: f.y * v.x + r.y * v.y, z: -v.z })));
        }
        nextDecoyS = time + 1.3;
      }
      for (const d of decoys) stepDecoy(d, dt, { x: 0, y: 0, z: 0 });
      for (let k = decoys.length - 1; k >= 0; k--) if (decoys[k]!.done) decoys.splice(k, 1);
      for (const e of sam.step(dt, time, target, [site], decoys, ENV, () => 0, rng, undefined, spec.damage!)) {
        if (e.kind === 'samLaunch') fired++;
        else if (e.kind === 'samHit') hits++;
      }
      if (target.pos.y < -s.maxRangeM && sam.missiles.length === 0) break;
    }
  }
  expect(fired).toBeGreaterThan(passes);
  return hits / fired;
}

describe('SAMs against a target that defends', () => {
  it('Kiev and Kirov: flying level at 10,000 m gets a jet hit even with chaff', () => {
    expect(hitShare('ship-kiev', { decoys: true }, 4, 10_000)).toBeGreaterThan(0.4);
    expect(hitShare('ship-kirov', { decoys: true }, 4, 10_000)).toBeGreaterThan(0.4);
  });

  it('SA-8 by day: deadly to a passive target, but jamming, chaff and a hard turn together usually beat it', () => {
    const passive = hitShare('sa-8-telar', {});
    const defended = hitShare('sa-8-telar', { ecmDb: 9, decoys: true, breakG: 5 });
    expect(passive).toBeGreaterThan(0.7);
    expect(defended).toBeLessThan(0.5);
    expect(defended).toBeGreaterThan(0.05);
  });

  it('SA-11: a hard turn alone does not make it harmless', () => {
    expect(hitShare('sa-11-telar', { breakG: 5 })).toBeGreaterThan(0.12);
  });

  it('Kirov: low over the sea many of its missiles follow the reflection in the water', () => {
    expect(hitShare('ship-kirov', {}, 4, 60)).toBeLessThan(0.7 * hitShare('ship-kirov', {}, 4, 600));
  });

  it('active ECM degrades Soviet SA-11 accuracy, and NATO I-HAWK outperforms it against a jamming, turning target', () => {
    const clean = hitShare('sa-11-telar', {}, 12, 600);
    const jammed = hitShare('sa-11-telar', { ecmDb: 9 }, 12, 600);
    expect(jammed).toBeLessThan(clean);

    const ihawk = NATO_SAM_CATALOG['ihawk-launcher']!;
    const site: GroundTarget = { uid: 'hk', type: groundContent().types.find((t) => t.id === 'ihawk-launcher')!, pos: { x: 0, y: 0, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    const rdr: GroundTarget = { uid: 'hkr', type: groundContent().types.find((t) => t.id === 'ihawk-radar')!, pos: { x: 100, y: 0, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    let fired = 0;
    let hits = 0;
    for (let p = 0; p < 10; p++) {
      const sam = new SamDefenseDirector();
      sam.enabled = true;
      const rng = new Rng(500 + p * 7919);
      let heading = Math.PI;
      const redObj = {
        id: 'bandit', pos: { x: (((p * 0.618) % 1) - 0.5) * ihawk.maxRangeM * 0.5, y: ihawk.maxRangeM * 1.1, z: 600 },
        vel: { x: 0, y: -V, z: 0 }, q: attitudeFromEuler(heading, 0, 0), signatures: spec.signatures ?? null,
        engine: { power: 0.9, reheat: 0 }, mach: 0.75, gearDown: 0, bayOpen: 0, storesRcsM2: 0, ecmDb: 9, seed: 11 + p,
      };
      const dt = 0.04;
      for (let i = 0; i < 6_000; i++) {
        const time = i * dt;
        const near = Math.min(Infinity, ...sam.friendlyMissiles.map((m) => Math.hypot(m.st.pos.x - redObj.pos.x, m.st.pos.y - redObj.pos.y, m.st.pos.z - redObj.pos.z)));
        const turning = near < 4_000;
        if (turning) heading += ((9.81 * Math.sqrt(5 ** 2 - 1)) / V) * dt;
        else heading += Math.max(-0.1, Math.min(0.1, Math.atan2(Math.sin(Math.PI - heading), Math.cos(Math.PI - heading)))) * dt;
        redObj.vel = { x: Math.sin(heading) * V, y: Math.cos(heading) * V, z: 0 };
        redObj.pos = { x: redObj.pos.x + redObj.vel.x * dt, y: redObj.pos.y + redObj.vel.y * dt, z: 600 };
        redObj.q = attitudeFromEuler(heading, 0, turning ? Math.acos(1 / 5) : 0);
        for (const e of sam.stepFriendlySams(dt, time, [{ id: 'bandit', obj: redObj, damageSpec: spec.damage! }], [site, rdr], ENV, () => 0, rng)) {
          if (e.kind === 'natoSamLaunch') fired++;
          else if (e.kind === 'natoSamHit') hits++;
        }
        if (redObj.pos.y < -ihawk.maxRangeM && sam.friendlyMissiles.length === 0) break;
      }
    }
    expect(fired).toBeGreaterThan(8);
    expect(hits / fired).toBeGreaterThan(hitShare('sa-11-telar', { ecmDb: 9, breakG: 5 }, 10, 600));
  });

  it('Kiev at 10,000 m still scores hits against a TSR-2 with its built-in 9 dB jammer', () => {
    // Clean PO-fused TSR-2 has lower frontal/ventral RCS (2.78 / 1.67 m²) than the legacy 12 m² estimate; SA-N-3 still scores hits through 9 dB ECM.
    expect(hitShare('ship-kiev', { ecmDb: 9 }, 6, 10_000)).toBeGreaterThan(0.12);
  });

  it('SA-13 hits low-altitude targets directly and WEZ checks AGL floor and overhead cone of silence', () => {
    expect(hitShare('sa-13-telar', {}, 6, 300)).toBeGreaterThan(0.60);
    const sa10 = SAM_CATALOG['sa-10-tel']!;
    expect(evaluateSamWez(sa10, { x: 0, y: 0, z: 405 }, { x: 0, y: 15_000, z: 420 }, { x: 0, y: -250, z: 0 }, 400).inWez).toBe(false);
    expect(evaluateSamWez(sa10, { x: 0, y: 0, z: 405 }, { x: 0, y: 15_000, z: 440 }, { x: 0, y: -250, z: 0 }, 400).inWez).toBe(true);
    const sa6 = SAM_CATALOG['sa-6-tel']!;
    expect(evaluateSamWez(sa6, { x: 0, y: 0, z: 5 }, { x: 0, y: 500, z: 10_000 }, { x: 0, y: -250, z: 0 }, 0).inWez).toBe(false);
  });

  it('ARM blink suppresses dedicated FCR radars, command-eo acquires optically by day, and SAM missiles drift with wind', () => {
    const types = groundContent().types;
    // 1. stepArmBlink suppresses dedicated sa-6-radar FCR even without a prior sites entry
    const tel: GroundTarget = { uid: 'sa6-tel', type: types.find((t) => t.id === 'sa-6-tel')!, pos: { x: 0, y: 0, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    const rdr: GroundTarget = { uid: 'sa6-rdr', type: types.find((t) => t.id === 'sa-6-radar')!, pos: { x: 80, y: 0, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    let fcrSuppressed = false;
    for (let seed = 1; seed <= 12 && !fcrSuppressed; seed++) {
      const sam = new SamDefenseDirector();
      sam.enabled = true;
      const rng = new Rng(seed);
      for (let t = 0; t < 6; t += 0.5) {
        sam.stepArmBlink([{ pos: { x: 0, y: 12_000, z: 3_000 }, vel: { x: 0, y: -400, z: 0 } }], t, 0.5, [tel, rdr], rng, null);
      }
      if (sam.isSuppressed('sa6-tel', 10)) {
        expect(sam.isSuppressed('sa6-rdr', 10)).toBe(true);
        fcrSuppressed = true;
      }
    }
    expect(fcrSuppressed).toBe(true);

    // 2. SA-8 command-eo acquires a beaming/jammed target in the Doppler notch optically in daylight, but not at night
    const osa: GroundTarget = { uid: 'osa', type: types.find((t) => t.id === 'sa-8-telar')!, pos: { x: 0, y: 0, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    const beamTarget = {
      id: 'me', pos: { x: 0, y: 5_000, z: 100 }, vel: { x: 250, y: 0, z: 0 }, q: attitudeFromEuler(Math.PI / 2, 0, 0),
      signatures: spec.signatures ?? null, engine: { power: 0.9, reheat: 0 }, mach: 0.75, gearDown: 0, bayOpen: 0, storesRcsM2: 0, ecmDb: 18, seed: 3,
    };
    const samDay = new SamDefenseDirector();
    samDay.enabled = true;
    for (let t = 0; t < 1.5; t += 0.5) samDay.step(0.5, t, beamTarget, [osa], [], ENV, () => 0, new Rng(7));
    expect(samDay.sites.get('osa')?.locking).toBe(true);
    const samNight = new SamDefenseDirector();
    samNight.enabled = true;
    const nightEnv = { ...ENV, sunDir: { x: 0.4, y: -0.5, z: -0.5 } };
    for (let t = 0; t < 1.5; t += 0.5) samNight.step(0.5, t, beamTarget, [osa], [], nightEnv, () => 0, new Rng(7));
    expect(samNight.sites.get('osa')?.locking).toBe(false);

    // 3. Crosswind shifts an in-flight SAM trajectory
    const flySamX = (windX: number) => {
      const sam = new SamDefenseDirector();
      sam.enabled = true;
      sam.enableDefects = false;
      const sa11: GroundTarget = { uid: 's11', type: types.find((t) => t.id === 'sa-11-telar')!, pos: { x: 0, y: 0, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
      const tgt = {
        id: 'me', pos: { x: 0, y: 15_000, z: 3_000 }, vel: { x: 0, y: -250, z: 0 }, q: attitudeFromEuler(Math.PI, 0, 0),
        signatures: spec.signatures ?? null, engine: { power: 0.9, reheat: 0 }, mach: 0.75, gearDown: 0, bayOpen: 0, storesRcsM2: 0, ecmDb: 0, seed: 5,
      };
      const wEnv = { ...ENV, windAt: () => ({ x: windX, y: 0, z: 0 }) };
      const rng = new Rng(9);
      let launched = false;
      let sampleX = 0;
      for (let i = 0; i < 800; i++) {
        const ev = sam.step(0.05, i * 0.05, tgt, [sa11], [], wEnv, () => 0, rng);
        if (ev.some((e) => e.kind === 'samLaunch')) launched = true;
        if (launched && sam.missiles[0] && sam.missiles[0].st.t >= 2.0) {
          sampleX = sam.missiles[0].st.pos.x;
          break;
        }
      }
      expect(launched).toBe(true);
      return sampleX;
    };
    expect(Math.abs(flySamX(45) - flySamX(0))).toBeGreaterThan(10);
  });
});

describe('the TSR-2 built-in jammer', () => {
  it('is aboard with nothing carried, shortens a missile radar more head-on than side-on, and leaves long-range search radars alone', () => {
    const rwr = new RwrSystem(spec);
    expect(rwr.ensureEcmOn([])).toBe(true);
    const ecmDb = rwr.activeEcmDb([]);
    const jet = (vel: { x: number; y: number; z: number }) => ({ pos: { x: 0, y: 20_000, z: 3_000 }, vel });
    const loss = (radar: number | undefined, vel: { x: number; y: number; z: number }) => jammingLossDb(ecmDb, jet(vel).pos, vel, { x: 0, y: 0, z: 0 }, radar);
    const sa6 = SAM_CATALOG['sa-6-tel']!.radar.radar!.jamFactor;
    const sa10 = SAM_CATALOG['sa-10-tel']!.radar.radar!.jamFactor;
    expect(loss(sa6, { x: 0, y: -V, z: 0 })).toBeGreaterThan(loss(sa6, { x: V, y: 0, z: 0 }));
    expect(loss(sa6, { x: 0, y: -V, z: 0 })).toBeGreaterThan(loss(sa10, { x: 0, y: -V, z: 0 }));
    expect(NAVAL_RADAR_SPECS['ewr-bar-lock']!.jamFactor ?? 0).toBe(0);
  });
});

describe('what the navigator warns of', () => {
  it('hears a lock only from a Soviet battery that is tracking the jet', () => {
    const at = (typeId: string, y: number): GroundTarget => ({ uid: typeId, type: groundContent().types.find((t) => t.id === typeId)!, pos: { x: 0, y, z: 0 }, headingRad: 0, damage: 0, destroyed: false });
    const ground = [at('radar-van', 5_000), at('sam-launcher', 5_000), at('ihawk-radar', 4_000), at('nato-radome', 4_000), at('sa-11-radar', 15_000), at('sa-11-telar', 15_100), at('sa-6-radar', 12_000), at('sa-6-tel', 12_100)];
    const rwr = new RwrSystem();
    const heard = (locking: string[]) => {
      const sam = new SamDefenseDirector();
      sam.activeLockingShooters = () => new Set(locking);
      const state = sam.rwrState(ground, 0);
      rwr.step(1, { pos: { x: 0, y: 0, z: 500 }, q: attitudeFromEuler(0, 0, 0) }, [], ground, [], ENV, true, state.launching, false, state);
      return rwr.threats.map((t) => `${t.id} ${t.level}`).sort();
    };
    expect(heard([])).toEqual(['sa-11-radar search', 'sa-11-telar search', 'sa-6-radar search', 'sa-6-tel search']);
    expect(heard(['sa-11-telar', 'sa-6-tel'])).toEqual(['sa-11-radar search', 'sa-11-telar lock', 'sa-6-radar lock', 'sa-6-tel lock']);
  });

  it('calls a break only from a fighter that is attacking, and towards it', () => {
    /** The jet flies north at 300 m/s; the stranger is 1.8 to 3 km behind, to the right. */
    const calls = (rangeM: number, velY: number, o: { isFighter?: boolean; war?: boolean } = {}) => {
      const wso = new WsoDirector('tsr2');
      const b = { id: 'b', name: 'MiG-29', pos: { x: rangeM * 0.3, y: -rangeM, z: 3_000 }, vel: { x: 0, y: velY, z: 0 }, isFighter: o.isFighter ?? true };
      wso.step(0.1, { pos: { x: 0, y: 0, z: 3_000 }, vel: { x: 0, y: 300, z: 0 }, q: attitudeFromEuler(0, 0, 0) }, {
        stores: [], ground: [], designatedUid: null, selectedAgWeapon: null, lgbInFlight: false,
        radar: new AirborneRadar('tsr2'), rwr: new RwrSystem(), env: ENV, airThreats: [b], hostilitiesOpen: o.war ?? true,
      });
      return wso.drainMessages().join(' ');
    };
    expect(calls(3_000, 400)).toMatch(/break right/i);
    expect(calls(1_800, 300)).toMatch(/break right/i);
    for (const quiet of [calls(3_000, -60), calls(3_000, 200), calls(1_800, -300), calls(3_000, 400, { isFighter: false }), calls(3_000, 400, { war: false })]) {
      expect(quiet).toMatch(/Bandit|Bogey/);
      expect(quiet).not.toContain('break');
    }
  });

  it('steers round a missile site, turns at a corner of the route and turns for home while the fuel still reaches', () => {
    const base: NavigatorView = {
      timeS: 0, onGround: false, casMs: 250, aglM: 300, altM: 300, pos: { x: 0, y: 0 }, vel: { x: 0, y: 250 }, gearDown: false,
      steer: { kind: 'turn', name: 'WP 1', x: 0, y: 60_000, next: { x: 60_000, y: 60_000 }, speedMs: 250 }, home: { x: 0, y: -200_000, name: 'Home' }, nearest: { x: 0, y: -200_000, name: 'Home' },
      fuelKg: 8_000, fuelCapacityKg: 11_500, cruiseKgPerM: 0.005, decoys: { chaff: 60, flare: 30 }, weaponsLeft: 4, sites: [], overSea: false, busy: false, quiet: false,
    };
    const fly = (change: Partial<NavigatorView>) => {
      const nav = new NavigatorCalls('WSO');
      let said = '';
      let turnedAt = Infinity;
      for (let t = 0; t < 260; t += 0.25) {
        nav.step({ ...base, ...change, timeS: t, pos: { x: 0, y: 250 * t }, fuelKg: (change.fuelKg ?? base.fuelKg) - 2 * t });
        said += nav.drain().map((c) => c.text).join(' ');
        if (nav.takeAdvance()) turnedAt = Math.min(turnedAt, 250 * t);
      }
      return { said, turnedAt };
    };
    const quiet = fly({});
    expect(quiet.said).toContain('next turn right 90 degrees');
    // Heading and speed for the leg, once.
    expect(quiet.said.match(/heading 000, 490 knots/g)).toHaveLength(1);
    expect(quiet.turnedAt).toBeGreaterThan(57_000);
    expect(quiet.turnedAt).toBeLessThan(60_000);
    expect(quiet.said).not.toMatch(/fuel|SA-/i);
    expect(fly({ sites: [{ uid: 'a', name: 'SA-6 Gainful TEL (2P25)', x: 8_000, y: 45_000, reachM: 20_000, inside: false }] }).said).toMatch(/SA-6 ahead.*Come left \d+ degrees to go round it/);
    expect(fly({ fuelKg: 2_600 }).said).toContain('Bingo fuel');
  });

  it('never lets a ship shoot through another ship of its group at a Sea Eagle', () => {
    const at: Array<[string, number, number]> = [['kirov', 0, 0], ['slava', 1200, -950], ['sovremenny', -1400, 800], ['sovremenny', -1400, -800], ['kashin', -3600, 0]];
    let shells = 0;
    let throughFriend = 0;
    for (let k = 0; k < 6; k++) {
      const ships = at.map(([t, x, y], i): GroundTarget => ({ uid: `${t}${i}`, type: groundContent().types.find((q) => q.id === `ship-${t}`)!, pos: { x, y, z: 0 }, headingRad: Math.PI * 1.5, damage: 0, destroyed: false } as GroundTarget));
      const guns = new NavalGunSystem();
      const [sx, sy] = [Math.sin((k / 6) * 2 * Math.PI), Math.cos((k / 6) * 2 * Math.PI)];
      const vel = { x: -sx * 290, y: -sy * 290, z: 0 };
      for (let r = 5_000; r > 0; r -= 290 * SIM_DT) {
        const ord = [{ id: 'm', pos: { x: sx * r, y: sy * r, z: 7 }, vel, visualCiwsOnly: true }];
        shells += guns.step(SIM_DT, ships, { id: 'me', pos: { x: 9e5, y: 0, z: 100 }, vel, nz: 1, alive: false }, ord, true, null, () => 0, []).newShots;
        throughFriend += guns.projectiles.filter((p) => ships.some((s) => s.uid !== p.shipUid && p.pos.z < s.type.sizeM[2]
          && Math.abs(p.pos.x - s.pos.x) < s.type.sizeM[0] / 2 && Math.abs(p.pos.y - s.pos.y) < s.type.sizeM[1] / 2)).length;
      }
    }
    expect(shells).toBeGreaterThan(300);
    expect(throughFriend).toBe(0);
  });

  it('applies caliber- and altitude-density-scaled AAA shell drag, wind drift, and drag-compensated ballistic lead', () => {
    expect(aaaShellDragPerM(23)).toBeGreaterThan(aaaShellDragPerM(30));
    expect(aaaShellDragPerM(30)).toBeGreaterThan(aaaShellDragPerM(130));

    const flyProjectile = (caliberMm: number, altM: number, v0: number, dir: { x: number; y: number; z: number }, durationS: number, windY = 0) => {
      const guns = new NavalGunSystem();
      guns.projectiles.push({
        id: 1,
        shipUid: 'test',
        faction: 'soviet',
        weapon: 'test',
        kind: caliberMm >= 100 ? 'dp-flak' : 'autocannon',
        caliberMm,
        pos: { x: 0, y: 0, z: altM },
        vel: { x: dir.x * v0, y: dir.y * v0, z: dir.z * v0 },
        ageS: 0,
        maxLifeS: durationS + 5,
        flakRadiusM: 0,
        damagePoints: 5,
      });
      const dead = { id: 'me', pos: { x: 9e5, y: 0, z: 100 }, vel: { x: 0, y: 0, z: 0 }, nz: 1, alive: false };
      const steps = Math.round(durationS / SIM_DT);
      for (let i = 0; i < steps; i++) {
        guns.step(SIM_DT, [], dead, [], true, null, () => -100, [], { windAt: () => ({ x: 0, y: windY, z: 0 }) });
      }
      const p = guns.projectiles[0]!;
      return { pos: p.pos, speed: Math.hypot(p.vel.x, p.vel.y, p.vel.z) };
    };

    // Over 1.8 s at sea level, 23 mm Shilka sheds much more speed than 130 mm AK-130; 23 mm at 4 km retains more speed than at sea level; crosswind drifts the shell
    const shilkaSl = flyProjectile(23, 50, 970, { x: 1, y: 0, z: 0 }, 1.8);
    const flak130Sl = flyProjectile(130, 50, 970, { x: 1, y: 0, z: 0 }, 1.8);
    const shilkaHi = flyProjectile(23, 4000, 970, { x: 1, y: 0, z: 0 }, 1.8);
    const shilkaWind = flyProjectile(23, 50, 970, { x: 1, y: 0, z: 0 }, 1.8, 25);
    expect(shilkaSl.speed).toBeLessThan(650);
    expect(flak130Sl.speed).toBeGreaterThan(shilkaSl.speed + 200);
    expect(shilkaHi.speed).toBeGreaterThan(shilkaSl.speed + 80);
    expect(shilkaWind.pos.y).toBeGreaterThan(10);

    // Drag-compensated lead takes longer than vacuum distance/v0 and places a stepped shell onto a straight-and-level crossing target
    const lead23 = solveAaaBallisticLead({ x: 0, y: 0, z: 50 }, { x: 2000, y: 0, z: 250 }, { x: -180, y: 200, z: 0 }, 970, 23);
    expect(lead23.tof).toBeGreaterThan(2000 / 970);
    const hit23 = flyProjectile(23, 50, 970, lead23.dir, lead23.tof);
    const tgt23 = { x: 2000 - 180 * lead23.tof, y: 200 * lead23.tof, z: 250 };
    expect(Math.hypot(hit23.pos.x - tgt23.x, hit23.pos.y - tgt23.y, hit23.pos.z - tgt23.z)).toBeLessThan(5);

    const lead100 = solveAaaBallisticLead({ x: 0, y: 0, z: 15 }, { x: 7000, y: 0, z: 4500 }, { x: 0, y: 260, z: 0 }, 880, 100);
    expect(lead100.tof).toBeGreaterThan(Math.hypot(7000, 4485) / 880 + 1.5);
    const hit100 = flyProjectile(100, 15, 880, lead100.dir, lead100.tof);
    const tgt100 = { x: 7000, y: 260 * lead100.tof, z: 4500 };
    expect(Math.hypot(hit100.pos.x - tgt100.x, hit100.pos.y - tgt100.y, hit100.pos.z - tgt100.z)).toBeLessThan(8);
  });
});
