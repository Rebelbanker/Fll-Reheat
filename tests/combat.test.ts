import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  Engagement, Rng, applyBurst, attitudeFromEuler, blastKpa, chaffCorridorAttenuation, computeAaDlz, computeAgDlz, computeLcosAimPoint, newDamageState, targetDataFromAircraft,
  type CombatEvent, type LosTerrain, type Racetrack, type SimState, type Vec3,
} from '../src/sim';
import { ThreatMap } from '../src/cockpit/threatRings';
import { groundContent } from '../src/data/ground';
import { fitFor } from '../src/data/countermeasures';
import { ejectDecoy } from '../src/sim/countermeasures';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import { parseTarget } from '../src/data/targetLoader';
import { resolveLoadout } from '../src/sim/weapons';
import { stepAiCrews } from '../src/sim/combat/aiCrewCm';
import { updateAgMissileTarget } from '../src/sim/combat/combatGuidance';
import { loadSpec } from './helpers';

// Build W3: the Sidewinder flies, steers, fuzes and damages; the Bear flies its racetrack and comes apart part by part.

const weapons = weaponLibrary();
const aim9 = weapons.get('aim-9l')!;
const bear = parseTarget(JSON.parse(readFileSync(new URL('../content/targets/tu-95/target.json', import.meta.url), 'utf8')), 'tu-95');
const spec = loadSpec();

describe('warhead damage', () => {
  it('blast and splinters both hurt an aircraft close by, and barely touch one far off', () => {
    expect(blastKpa(2, 4)).toBeGreaterThan(500);
    expect(blastKpa(8, 4)).toBeLessThan(40);
    const lost = (z: number, w = aim9.warhead!): number => {
      let sum = 0;
      for (let seed = 1; seed <= 10; seed++) {
        const st = newDamageState(bear.damage!);
        sum += applyBurst(bear.damage!, st, w, { x: 0, y: 5, z }, { x: 1, y: 0, z: 0 }, 1.0, new Rng(seed)).hits.filter((h) => h.fragments > 0).reduce((a, h) => a + h.points, 0);
      }
      return sum / 10;
    };
    expect(lost(5)).toBeGreaterThan(50);
    expect(lost(60)).toBeLessThan(0.2 * lost(5));
  });
});

// ---- Whole engagements, with a stand-in for the player's jet flying straight ----

interface Stub { state: SimState; step(dt: number): void }
function stubPlayer(pos: Vec3, headingRad: number, speed: number): Stub {
  const vel = { x: Math.sin(headingRad) * speed, y: Math.cos(headingRad) * speed, z: 0 };
  const state = {
    pos: { ...pos }, vel, q: attitudeFromEuler(headingRad, 0, 0), data: { mach: speed / 320, heading: headingRad, weightOnWheels: false },
    engines: [{ n: 0.95, reheat: 0 }, { n: 0.95, reheat: 0 }], gearPos: 0,
  } as unknown as SimState;
  return { state, step: (dt) => { state.pos = { x: state.pos.x + vel.x * dt, y: state.pos.y + vel.y * dt, z: state.pos.z }; } };
}

const bearData = { id: bear.id, name: bear.name, signatures: bear.signatures, power: bear.power, speedKias: bear.speedKias, cruiseMs: bear.cruiseMs, damage: bear.damage, enginesM: bear.enginesM };
const tipStores = (weapon: string) => resolveLoadout({ id: 't', name: 't', blurb: '', stores: [{ station: 'tip-l', weapon }, { station: 'tip-r', weapon }] }, spec.stations!, weapons);

function run(o: { player: Stub; track: Racetrack; weapon?: string; los?: LosTerrain | null; sunDir?: Vec3; maxS?: number; fireWhen?: (e: Engagement) => boolean; seed?: number }) {
  const eng = new Engagement({
    env: { los: o.los ?? null, air: null, sunDir: o.sunDir ?? { x: 0, y: 0, z: 1 } }, player: o.player.state, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: 0,
    stores: tipStores(o.weapon ?? 'aim-9l'), groundAt: () => 0, seed: o.seed ?? 3, perfectShots: true,
  });
  const t = eng.addTarget(bearData, o.track, o.track.legM / 2);
  eng.selectNext();
  eng.designateNext(true);
  const events: CombatEvent[] = [];
  const modes: string[] = [];
  let fired = false;
  let lockedAtM = Infinity;
  for (let i = 0; i < (o.maxS ?? 80) * 100; i++) {
    o.player.step(0.01);
    eng.syncPlayer(o.player.state, 0);
    eng.step(0.01);
    if (!fired && eng.rail?.state.mode === 'tracking' && lockedAtM === Infinity) lockedAtM = eng.b.range('me', t.id);
    if (!fired && (o.fireWhen ? o.fireWhen(eng) : eng.rail?.state.mode === 'tracking')) {
      expect(eng.fire().ok).toBe(true);
      fired = true;
    }
    const m = eng.missiles[0];
    if (m && modes[modes.length - 1] !== m.seeker.state.mode) modes.push(m.seeker.state.mode);
    events.push(...eng.events.splice(0));
    if (fired && eng.missiles.length === 0 && events.some((e) => e.kind === 'burst' || e.kind === 'miss')) break;
  }
  return { eng, t, events, fired, modes, lockedAtM };
}

describe('Sidewinder engagements', () => {
  it('locks a Bear from behind, fires, and the missile goes off close to it and damages it', () => {
    const z = 6000;
    const player = stubPlayer({ x: 0, y: -9000, z }, 0, 250);
    const track: Racetrack = { px: 0, py: 0, headingRad: 0, legM: 200000, turnRadiusM: 8000, z, right: true };
    const r = run({ player, track });
    expect(r.fired).toBe(true);
    expect(r.lockedAtM).toBeGreaterThan(8000); // tail-on, a big heat signature: locked at once
    const burst = r.events.find((e) => e.kind === 'burst');
    expect(burst, JSON.stringify(r.events.map((e) => e.kind === 'miss' ? e : e.kind))).toBeTruthy();
    if (burst?.kind === 'burst') {
      expect(burst.missM).toBeLessThanOrEqual(aim9.fuze!.proximityM!);
      expect(burst.hits.length).toBeGreaterThan(0);
    }
    expect(r.events[0]!.kind).toBe('launch');
  });

  // A tall, thin hill beside the line of flight: the line of sight from the missile to a crossing Bear sweeps across it.

  it('NATO Sky Flash outperforms Soviet R-27R against a maneuvering target with active ECM', () => {
    const mig = targetDataFromAircraft(aircraftById('mig-29'), 250, 'MIG');
    const pylonId = spec.stations!.find((s) => s.kind === 'pylon')!.id;
    const shoot = (weapon: string, seed: number) => {
      const player = stubPlayer({ x: 0, y: -12_000, z: 4000 }, 0, 260);
      const stores = resolveLoadout({ id: 't', name: 't', blurb: '', stores: [{ station: pylonId, weapon }] }, spec.stations!, weapons);
      const eng = new Engagement({
        env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, player: player.state, playerSignatures: spec.signatures ?? null,
        playerStoresRcsM2: 0, stores, groundAt: () => 0, seed, perfectShots: false,
      });
      const t = eng.addTarget(mig, { px: 1500, py: 0, headingRad: Math.PI * 1.08, legM: 90_000, turnRadiusM: 4000, z: 4000, right: true }, 0);
      t.externalPilot = true;
      t.entity.path = undefined;
      t.entity.pos = { x: 1500, y: 0, z: 4000 };
      t.entity.ecmDb = 9;
      eng.radar.setMode('TWS');
      eng.selectNext();
      let heading = Math.PI * 1.08;
      let fired = false;
      const vT = 250;
      for (let i = 0; i < 40 * 100; i++) {
        player.step(0.01);
        const m = eng.missiles[0];
        const mRange = m ? Math.hypot(m.st.pos.x - t.entity.pos.x, m.st.pos.y - t.entity.pos.y, m.st.pos.z - t.entity.pos.z) : Infinity;
        const breaking = mRange < 2_500;
        const n = breaking ? 6.0 : 1;
        if (breaking) heading += ((9.81 * Math.sqrt(n * n - 1)) / vT) * 0.01;
        t.entity.vel = { x: Math.sin(heading) * vT, y: Math.cos(heading) * vT, z: 0 };
        t.entity.pos = { x: t.entity.pos.x + t.entity.vel.x * 0.01, y: t.entity.pos.y + t.entity.vel.y * 0.01, z: 4000 };
        t.entity.q = attitudeFromEuler(heading, 0, breaking ? Math.acos(1 / n) : 0);
        eng.syncPlayer(player.state, 0);
        eng.step(0.01);
        if (!fired && eng.radar.contacts.some((c) => c.id === t.id)) {
          eng.designateNext(true);
          eng.radar.selectedId = t.id;
          fired = eng.fire().ok;
        }
        if (fired && eng.missiles.length === 0) break;
      }
      return eng.events.some((e) => e.kind === 'burst');
    };
    let natoHits = 0;
    let sovHits = 0;
    for (let s = 1; s <= 12; s++) {
      if (shoot('skyflash', 100 + s * 97)) natoHits++;
      if (shoot('r-27r', 100 + s * 97)) sovHits++;
    }
    expect(natoHits).toBeGreaterThan(sovHits);
    expect(natoHits).toBeGreaterThanOrEqual(6);
  });

  it('computes real kinematic DLZ brackets (aspect, altitude, NEZ, and standoff A/G vs short-range IR)', () => {
    const skyflash = weapons.get('skyflash')!;
    const seaEagle = weapons.get('sea-eagle')!;
    const headOnHi = computeAaDlz({
      weapon: skyflash, weaponLabel: 'SKYFL',
      shooterPos: { x: 0, y: 0, z: 9000 }, shooterVel: { x: 0, y: 310, z: 0 },
      targetPos: { x: 0, y: 25_000, z: 9000 }, targetVel: { x: 0, y: -290, z: 0 },
      locked: true,
    });
    const headOnLo = computeAaDlz({
      weapon: skyflash, weaponLabel: 'SKYFL',
      shooterPos: { x: 0, y: 0, z: 500 }, shooterVel: { x: 0, y: 290, z: 0 },
      targetPos: { x: 0, y: 25_000, z: 500 }, targetVel: { x: 0, y: -290, z: 0 },
      locked: true,
    });
    const tailChase = computeAaDlz({
      weapon: skyflash, weaponLabel: 'SKYFL',
      shooterPos: { x: 0, y: 0, z: 9000 }, shooterVel: { x: 0, y: 310, z: 0 },
      targetPos: { x: 0, y: 25_000, z: 9000 }, targetVel: { x: 0, y: 290, z: 0 },
      locked: true,
    });
    expect(headOnHi.rMinM).toBeLessThan(headOnHi.rNeM);
    expect(headOnHi.rNeM).toBeLessThan(headOnHi.rMaxM);
    expect(headOnHi.rMaxM).toBeGreaterThan(headOnLo.rMaxM);
    expect(headOnHi.rMaxM).toBeGreaterThan(tailChase.rMaxM);
    expect(headOnHi.zone).toBe('max');

    const aim9HeadOn = computeAaDlz({
      weapon: aim9, weaponLabel: 'AIM-9L',
      shooterPos: { x: 0, y: 0, z: 5000 }, shooterVel: { x: 0, y: 290, z: 0 },
      targetPos: { x: 0, y: 8000, z: 5000 }, targetVel: { x: 0, y: -260, z: 0 },
      locked: true,
    });
    expect(aim9HeadOn.rMaxM).toBeLessThan(22_000);
    expect(aim9HeadOn.rMaxM).toBeGreaterThan(6_000);

    const ashm = computeAgDlz({
      weapon: seaEagle, weaponLabel: 'SEA EAG',
      shooterPos: { x: 0, y: 0, z: 400 }, shooterVel: { x: 0, y: 270, z: 0 },
      targetPos: { x: 0, y: 45_000, z: 0 },
      locked: true,
    });
    expect(ashm.rMaxM).toBeGreaterThan(65_000);
    expect(ashm.inRange).toBe(true);
    expect(ashm.tofS).toBeGreaterThan(60);
  });

  it('computes LCOS gun lead, package chaff corridor screening, and HSD ECM burn-through rings', () => {
    const lcos = computeLcosAimPoint(
      { x: 0, y: 0, z: 3000 }, { x: 0, y: 260, z: 0 },
      { x: 0, y: 900, z: 3000 }, { x: 220, y: 0, z: 0 },
      1000,
    );
    expect(lcos).not.toBeNull();
    expect(lcos!.pos.x).toBeGreaterThan(100);
    expect(lcos!.pos.z).toBeGreaterThan(3000);
    expect(computeLcosAimPoint({ x: 0, y: 0, z: 3000 }, { x: 0, y: 260, z: 0 }, { x: 0, y: 3500, z: 3000 }, { x: 0, y: 0, z: 0 })).toBeNull();

    const fit = fitFor(spec.countermeasures, 'TSR-2')!;
    const chaffSpec = fit.dispensers.find((d) => d.kind === 'chaff')!;
    const chaff = ejectDecoy('ch:1', 'lead', chaffSpec, { x: 0, y: 6000, z: 500 }, { x: 0, y: 250, z: 0 }, (v) => v);
    chaff.ageS = 1.5;
    const onLos = chaffCorridorAttenuation({ x: 0, y: 0, z: 0 }, { x: 0, y: 12_000, z: 1000 }, [chaff], 0.9);
    const offLos = chaffCorridorAttenuation({ x: 0, y: 0, z: 0 }, { x: 3000, y: 12_000, z: 1000 }, [chaff], 0.9);
    expect(onLos.snrScale).toBeLessThan(0.75);
    expect(onLos.jitterDeg).toBeGreaterThan(0.1);
    expect(offLos.snrScale).toBe(1);

    const gTypes = groundContent().types;
    const sa11 = { uid: 's11', type: gTypes.find((g) => g.id === 'sa-11-telar')!, pos: { x: 0, y: 35_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    const sa13 = { uid: 's13', type: gTypes.find((g) => g.id === 'sa-13-telar')!, pos: { x: 0, y: 36_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    const rings = new ThreatMap().update([sa11, sa13], [], { x: 0, y: 0 }, 3000, undefined, { ecmDb: 9, vel: { x: 0, y: 260, z: 0 } });
    const r11 = rings.find((r) => r.uid === 's11')!;
    const r13 = rings.find((r) => r.uid === 's13')!;
    expect(r11.burnThroughM).toBeLessThan(r11.reachM);
    expect(r13.burnThroughM).toBeUndefined();
  });

  it('enforces AGM-65D lock/LOS, player SARH illumination loss, IR-SAM vs SARH crew CM, and high-altitude LCOS drag', () => {
    const pylonId = spec.stations!.find((s) => s.kind === 'pylon')!.id;
    const tankType = groundContent().types.find((g) => g.id === 't-80bv')!;

    // 1. AGM-65D launch envelope & in-flight terrain masking
    const mavPlayer = stubPlayer({ x: 0, y: 0, z: 1500 }, 0, 250);
    const mavStores = resolveLoadout({ id: 'm', name: 'm', blurb: '', stores: [{ station: pylonId, weapon: 'agm-65d' }] }, spec.stations!, weapons);
    const mavEng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, player: mavPlayer.state, playerSignatures: spec.signatures ?? null,
      playerStoresRcsM2: 0, stores: mavStores, groundAt: () => 0, seed: 5, perfectShots: true,
    });
    const tank = { uid: 'tank-1', type: tankType, pos: { x: 0, y: 22_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    mavEng.strike.addGround([tank]);
    mavEng.strike.designatedUid = tank.uid;
    mavEng.selectedAgMissile = 'agm-65d';
    expect(mavEng.fireAgMissile().ok).toBe(false); // out of 16 km range
    tank.pos.y = -8_000;
    expect(mavEng.fireAgMissile().ok).toBe(false); // 180 deg off-boresight
    tank.pos.y = 8_000;
    expect(mavEng.fireAgMissile().ok).toBe(true);
    const mav = mavEng.missiles[0]!;
    updateAgMissileTarget(mav, mavEng.strike.ground, undefined, () => false);
    expect(mav.seeker.state.mode).toBe('memory');
    expect(mav.seeker.state.reason).toBe('terrain masked');

    // 2. Player SARH missile drops out of tracking and ends when STT illumination is broken
    const sarhPlayer = stubPlayer({ x: 0, y: -25_000, z: 5000 }, 0, 260);
    const sarhStores = resolveLoadout({ id: 's', name: 's', blurb: '', stores: [{ station: pylonId, weapon: 'skyflash' }] }, spec.stations!, weapons);
    const sarhEng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, player: sarhPlayer.state, playerSignatures: spec.signatures ?? null,
      playerStoresRcsM2: 0, stores: sarhStores, groundAt: () => 0, seed: 11, perfectShots: true,
    });
    sarhEng.addTarget(bearData, { px: 0, py: 0, headingRad: Math.PI, legM: 90_000, turnRadiusM: 4000, z: 5000, right: true }, 0);
    sarhEng.radar.setMode('TWS');
    sarhEng.selectNext();
    sarhEng.designateNext(true);
    for (let i = 0; i < 40; i++) { sarhPlayer.step(0.01); sarhEng.syncPlayer(sarhPlayer.state, 0); sarhEng.step(0.01); }
    expect(sarhEng.fire().ok).toBe(true);
    sarhEng.radar.setMode('OFF');
    let sawMemory = false;
    for (let i = 0; i < 320 && sarhEng.missiles.length > 0; i++) {
      sarhPlayer.step(0.01);
      sarhEng.syncPlayer(sarhPlayer.state, 0);
      sarhEng.step(0.01);
      if (sarhEng.missiles[0]?.seeker.state.mode === 'memory') sawMemory = true;
    }
    expect(sawMemory).toBe(true);
    expect(sarhEng.missiles.length).toBe(0);
    expect(sarhEng.events.some((e) => e.kind === 'miss' && e.reason.includes('lost illumination'))).toBe(true);

    // 3. stepAiCrews: no RWR alert for passive IR SAMs (and flares when seen), RWR chaff for BVR SARH AAMs
    const cmEng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, player: stubPlayer({ x: 0, y: -30_000, z: 5000 }, 0, 250).state,
      playerSignatures: spec.signatures ?? null, playerStoresRcsM2: 0, stores: [], groundAt: () => 0, seed: 17,
    });
    const bomber = cmEng.addTarget({ ...bearData, countermeasures: fitFor(bear.countermeasures, 'Tu-95')! }, { px: 0, py: 0, headingRad: 0, legM: 90_000, turnRadiusM: 4000, z: 5000, right: true }, 0);
    const cmState = cmEng.cm.get(bomber.id)!;
    const bPos = bomber.entity.pos;
    // Far passive IR SAM beyond visual range: must NOT trigger RWR alert
    stepAiCrews({
      targets: cmEng.targets, missiles: [],
      samMissiles: [{ id: 'ir-far', team: 'blue', targetId: bomber.id, pos: { x: bPos.x, y: bPos.y - 15_000, z: 2000 }, vel: { x: 0, y: 500, z: 100 }, ageS: 1.0, isIr: true }],
      cm: cmEng.cm, b: cmEng.b, events: cmEng.events, time: 1, enemySkill: 1, isAlive: () => true, dispense: () => true,
    });
    expect(cmState.seen.has('ir-far')).toBe(false);
    // Close passive IR SAM inside visual range: queues flares only (never chaff)
    cmState.nextLookS = 0;
    for (let t = 2; t < 6 && !cmState.seen.has('ir-near'); t += 0.3) {
      stepAiCrews({
        targets: cmEng.targets, missiles: [],
        samMissiles: [{ id: 'ir-near', team: 'blue', targetId: bomber.id, pos: { x: bPos.x, y: bPos.y - 1_500, z: bPos.z }, vel: { x: 0, y: 500, z: 0 }, ageS: 1.0, isIr: true }],
        cm: cmEng.cm, b: cmEng.b, events: cmEng.events, time: t, enemySkill: 1, isAlive: () => true, dispense: () => true,
      });
    }
    expect(cmState.seen.has('ir-near')).toBe(true);
    expect(cmState.queue.length).toBeGreaterThan(0);
    expect(cmState.queue.every((q) => q.kind === 'flare')).toBe(true);
    // BVR SARH AAM at 25 km (beyond visual range): RWR queues chaff only
    cmState.queue.length = 0;
    cmState.nextLookS = 0;
    const fakeSarh = {
      id: 'sarh-bvr', team: 'blue', weapon: weapons.get('skyflash')!, done: false,
      st: { pos: { x: bPos.x, y: bPos.y - 25_000, z: bPos.z }, vel: { x: 0, y: 900, z: 0 }, t: 1.0, motorOn: true },
      seeker: { targetId: bomber.id },
    } as never;
    stepAiCrews({
      targets: cmEng.targets, missiles: [fakeSarh], samMissiles: [],
      cm: cmEng.cm, b: cmEng.b, events: cmEng.events, time: 10, enemySkill: 1, isAlive: () => true, dispense: () => true,
    });
    expect(cmState.seen.has('sarh-bvr')).toBe(true);
    expect(cmState.queue.length).toBeGreaterThan(0);
    expect(cmState.queue.every((q) => q.kind === 'chaff')).toBe(true);

    // 4. High-altitude LCOS has less aerodynamic drag lead than sea level
    const lcosLo = computeLcosAimPoint({ x: 0, y: 0, z: 100 }, { x: 0, y: 250, z: 0 }, { x: 0, y: 1200, z: 100 }, { x: 220, y: 0, z: 0 }, 1000)!;
    const lcosHi = computeLcosAimPoint({ x: 0, y: 0, z: 9000 }, { x: 0, y: 250, z: 0 }, { x: 0, y: 1200, z: 9000 }, { x: 220, y: 0, z: 0 }, 1000)!;
    expect(lcosHi.tofS).toBeLessThan(lcosLo.tofS);
    expect(lcosHi.pos.x).toBeLessThan(lcosLo.pos.x);
  });
});
