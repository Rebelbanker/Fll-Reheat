import { describe, expect, it } from 'vitest';
import { AirborneRadar, attitudeFromEuler, NavalGunSystem, NavigatorCalls, Rng, RwrSystem, SAM_CATALOG, SIM_DT, SamDefenseDirector, WsoDirector, type GroundTarget, type NavigatorView } from '../src/sim';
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
      timeS: 0, onGround: false, casMs: 200, aglM: 300, pos: { x: 0, y: 0 }, vel: { x: 0, y: 250 }, gearDown: false,
      steer: { kind: 'turn', name: 'WP 1', x: 0, y: 60_000, next: { x: 60_000, y: 60_000 } }, home: { x: 0, y: -200_000, name: 'Home' }, nearest: { x: 0, y: -200_000, name: 'Home' },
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
});
