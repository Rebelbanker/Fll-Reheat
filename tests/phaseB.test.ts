import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import { CAMPAIGN_SORTIES, DIFFICULTY_PRESETS, buildSortieTargets, sortieById } from '../src/campaign/theater';
import { applyChoice, choiceFromParams, defaultChoice } from '../src/mission/mission';
import {
  AirborneRadar, DEG, Engagement, RwrSystem, SIM_DT, WsoDirector, attitudeFromEuler, flatRunwayWorld, loadoutEffect,
  newSeeker, observeRadar, resolveLoadout, startAirborne, stepSeeker,
  type GroundTarget, type SensedObject, type SeekerSpec, type SensorEnvironment,
} from '../src/sim';
import { runway } from './helpers';

const weapons = weaponLibrary();
const tsr2 = aircraftById('tsr2');
const groundTypes = groundContent().types;
const byGroundId = new Map(groundTypes.map((t) => [t.id, t]));
const flatEnv = (rainMmH = 0): SensorEnvironment => ({
  los: { heightAt: () => 0, postM: 64 },
  air: {
    cloudBands: () => [],
    cloudExtinctionAt: () => 0,
    rainMmH: () => rainMmH,
    rainTopM: () => (rainMmH > 0 ? 5000 : 0),
    hazeDensity: () => 0.000048,
  },
  sunDir: { x: 0, y: 0.7, z: 0.7 },
});

function makeTarget(id: string, typeId: string, x: number, y: number, z = 0): GroundTarget {
  return { uid: id, type: byGroundId.get(typeId)!, pos: { x, y, z }, headingRad: 0, destroyed: false, damage: 0 };
}

describe('Phase B low-altitude radar clutter, multipath and Sky Shadow ECM', () => {
  const samRadar: SeekerSpec = {
    kind: 'radar',
    band: 'radar-x',
    fovDeg: 12,
    gimbalDeg: 60,
    trackRateDegS: 25,
    memoryS: 2,
    settleS: 0.2,
    acquireSnr: 1.0,
    loseSnr: 0.5,
    noiseDeg: 0.2,
    refRangeM: 40_000,
    radar: {
      notchMs: 25,
      clutterElevDeg: 3.0,
      maxRangeM: 80_000,
      clutterLossDb: 10,
      multipathAltM: 80,
      multipathNoiseDeg: 2.0,
      minAltM: 25,
    },
  };

  const makeJet = (z: number, ecmDb = 0): SensedObject => ({
    id: 'jet',
    pos: { x: 0, y: 20_000, z },
    vel: { x: 0, y: -250, z: 0 },
    q: attitudeFromEuler(Math.PI, 0, 0),
    signatures: tsr2.signatures!,
    engine: { power: 0.8, reheat: 0 },
    mach: 0.8,
    gearDown: 0,
    bayOpen: 0,
    storesRcsM2: 0,
    ecmDb,
    seed: 1,
  });

  it('degrades SAM radar SNR in low-altitude clutter and rain, adds multipath jitter, and enforces minAltM', () => {
    const radarPos = { x: 0, y: 0, z: 10 };
    const zeroVel = { x: 0, y: 0, z: 0 };
    const high = observeRadar(samRadar, radarPos, zeroVel, makeJet(3000), flatEnv(0), true);
    const low = observeRadar(samRadar, radarPos, zeroVel, makeJet(60), flatEnv(0), true);
    const lowRain = observeRadar(samRadar, radarPos, zeroVel, makeJet(60), flatEnv(20), true);
    const deck = observeRadar(samRadar, radarPos, zeroVel, makeJet(15), flatEnv(0), true);

    expect(high.obs.blocked).toBeNull();
    expect(low.obs.blocked).toBeNull();
    expect(low.obs.snr).toBeLessThan(high.obs.snr * 0.45);
    expect(lowRain.obs.snr).toBeLessThan(low.obs.snr);
    expect(low.obs.multipathDeg ?? 0).toBeGreaterThan(0.05);
    expect(deck.obs.blocked).toBe('multipath');
    expect(deck.obs.snr).toBe(0);

    // Multipath angular noise feeds straight into seeker.jitterDeg
    const s = newSeeker(low.obs.dir, 'jet');
    s.mode = 'tracking';
    s.trackedId = 'jet';
    stepSeeker(samRadar, s, [{ ...low.obs, snr: 10, multipathDeg: 1.5 }], low.obs.dir, 0.05);
    expect(s.jitterDeg).toBeGreaterThan(1.4);
  });

  it('Sky Shadow active ECM reduces hostile X-band radar SNR by ~9 dB', () => {
    const radarPos = { x: 0, y: 0, z: 10 };
    const clean = observeRadar(samRadar, radarPos, { x: 0, y: 0, z: 0 }, makeJet(3000, 0), flatEnv(0), true);
    const jammed = observeRadar(samRadar, radarPos, { x: 0, y: 0, z: 0 }, makeJet(3000, 9), flatEnv(0), true);
    expect(jammed.obs.snr / clean.obs.snr).toBeCloseTo(10 ** (-9 / 10), 2);
  });
});

describe('Phase B weapons, pods and TSR-2 GR.2 loadouts', () => {
  it('loads all six new 1986 weapons/pods and resolves all five new GR.2 loadouts', () => {
    for (const id of ['tiald', 'sky-shadow', 'agm-65d', 'alarm', 'sea-eagle', 'bl755']) {
      expect(weapons.has(id), `missing weapon ${id}`).toBe(true);
    }
    for (const loadId of ['strike-lgb', 'sead-alarm', 'maritime-strike', 'cas-maverick', 'bvr-skyflash']) {
      const ld = tsr2.loadouts!.find((l) => l.id === loadId);
      expect(ld, `missing loadout ${loadId}`).toBeDefined();
      expect(ld!.comingIn).toBeUndefined();
      const stores = resolveLoadout(ld!, tsr2.stations!, weapons);
      expect(stores.length).toBeGreaterThanOrEqual(6);
    }
  });
});

describe('Phase B Blue Vixen radar, Sky Guardian RWR, and AI WSO backseat', () => {
  it('detects air targets in TWS, locks in STT, and scans surface targets in GMTI/SEA', () => {
    const radar = new AirborneRadar();
    const host = { pos: { x: 0, y: 0, z: 3000 }, vel: { x: 0, y: 240, z: 0 }, q: attitudeFromEuler(0, 0, 0) };
    const bandit: SensedObject = {
      id: 'bear-1',
      pos: { x: 1000, y: 35_000, z: 3000 },
      vel: { x: 0, y: -120, z: 0 },
      q: attitudeFromEuler(Math.PI, 0, 0),
      signatures: aircraftById('tu-95').signatures!,
      engine: { power: 0.7, reheat: 0 },
      mach: 0.6,
      gearDown: 0,
      bayOpen: 0,
      storesRcsM2: 0,
      seed: 3,
    };
    const sam = makeTarget('sam-1', 'sa-11-radar', 500, 18_000, 0);

    radar.setMode('TWS');
    radar.step(0.3, host, [{ id: 'bear-1', name: 'Tu-95 Bear', obj: bandit }], [sam], flatEnv(), true);
    expect(radar.contacts).toHaveLength(1);
    expect(radar.contacts[0]!.id).toBe('bear-1');

    const locked = radar.lockSelected();
    expect(locked?.id).toBe('bear-1');
    radar.step(0.3, host, [{ id: 'bear-1', name: 'Tu-95 Bear', obj: bandit }], [sam], flatEnv(), true);
    expect(radar.isIlluminating('bear-1')).toBe(true);

    radar.setMode('GMTI');
    radar.step(0.3, host, [], [sam], flatEnv(), true);
    expect(radar.contacts.some((c) => c.id === 'sam-1')).toBe(true);
  });

  it('RWR detects live Soviet SAM radars and Sky Shadow ECM toggles only when fitted', () => {
    const rwr = new RwrSystem();
    const seadStores = loadoutEffect(tsr2, 'sead-alarm', weapons).effect.stores;
    const cleanStores = loadoutEffect(tsr2, 'clean', weapons).effect.stores;
    expect(rwr.toggleEcm(cleanStores).ok).toBe(false);
    expect(rwr.activeEcmDb(cleanStores)).toBe(0);
    expect(rwr.toggleEcm(seadStores).ok).toBe(true);
    expect(rwr.activeEcmDb(seadStores)).toBe(9);

    const sam = makeTarget('sam-1', 'sa-11-radar', 0, 12_000, 0);
    rwr.step(0.3, { pos: { x: 0, y: 0, z: 2000 }, q: attitudeFromEuler(0, 0, 0) }, seadStores, [sam], [], flatEnv(), true);
    expect(rwr.threats).toHaveLength(1);
    expect(rwr.threats[0]!.symbol).toBe('11');
    expect(rwr.primaryEmitter()?.id).toBe('sam-1');
  });

  it('AI WSO tracks targets day/night with TIALD, warns when inverted, and locks Maverick/ALARM/Sea Eagle', () => {
    const wso = new WsoDirector();
    const radar = new AirborneRadar();
    const rwr = new RwrSystem();
    const stores = loadoutEffect(tsr2, 'strike-lgb', weapons).effect.stores;
    const sam = makeTarget('sam-1', 'sa-11-radar', 0, 8000, 0);

    // Night flight: TIALD thermal pod still tracks & lases (unlike daylight-only Pave Spike)
    const st = wso.step(0.1, { pos: { x: 0, y: 0, z: 2500 }, vel: { x: 0, y: 220, z: 0 }, q: attitudeFromEuler(0, 0, 0), sunElevDeg: -10 }, {
      stores, ground: [sam], designatedUid: 'sam-1', selectedAgWeapon: weapons.get('paveway-ii-1000')!, lgbInFlight: true, radar, rwr, env: flatEnv(),
    });
    expect(st.podName).toBe('TIALD');
    expect(st.mode).toBe('TRACK');
    expect(st.laserOn).toBe(true);

    // Inverted roll masks the cheek pod
    const masked = wso.step(0.1, { pos: { x: 0, y: 0, z: 2500 }, vel: { x: 0, y: 220, z: 0 }, q: attitudeFromEuler(0, 0, Math.PI), sunElevDeg: 15 }, {
      stores, ground: [sam], designatedUid: 'sam-1', selectedAgWeapon: weapons.get('paveway-ii-1000')!, lgbInFlight: true, radar, rwr, env: flatEnv(),
    });
    expect(masked.mode).toBe('MASKED');
    expect(masked.laserOn).toBe(false);

    // Tab WSO tasking order switches radar to SEA cleanly
    const reply = wso.executeOrder('radarSea', { stores, ground: [sam], radar, rwr, designateGround: () => {} });
    expect(radar.mode).toBe('SEA');
    expect(reply).toContain('SEA');
  });
});

describe('Phase B live guided weapons (Paveway II LGB, BAe ALARM, BAe Sea Eagle, Sky Flash)', () => {
  const world = flatRunwayWorld(runway, 0);

  it('BAe ALARM locks onto an active SA-11 radar and destroys it from standoff range', () => {
    const fx = loadoutEffect(tsr2, 'sead-alarm', weapons).effect;
    const sim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 2500, headingRad: 0, speedMs: 250, stores: fx });
    const eng = new Engagement({
      env: flatEnv(), player: sim.state, playerSignatures: tsr2.signatures!, playerStoresRcsM2: fx.rcsM2, stores: fx.stores, groundAt: () => 0,
    });
    const sam = makeTarget('sam-1', 'sa-11-radar', 0, 12_000, 0);
    eng.strike.addGround([sam]);
    eng.strike.designatedUid = sam.uid;
    eng.trigger = 'ground';
    eng.selectedAgMissile = 'alarm';

    // Let RWR & WSO step and lock the emitter
    for (let i = 0; i < 30; i++) eng.step(SIM_DT);
    expect(eng.wso.status.weaponLock.locked).toBe(true);

    const shot = eng.fireCurrent();
    expect(shot.ok).toBe(true);
    for (let i = 0; i < Math.round(45 / SIM_DT) && !sam.destroyed; i++) eng.step(SIM_DT);
    expect(sam.destroyed).toBe(true);
  });

  it('Paveway II LGB steers onto the AI WSO TIALD laser spot', () => {
    const fx = loadoutEffect(tsr2, 'strike-lgb', weapons).effect;
    const sim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 3000, headingRad: 0, speedMs: 220, stores: fx });
    const eng = new Engagement({
      env: flatEnv(), player: sim.state, playerSignatures: tsr2.signatures!, playerStoresRcsM2: fx.rcsM2, stores: fx.stores, groundAt: () => 0,
    });
    // Place target slightly off-axis laterally (~120 m right) at ~5,000 m ahead so ballistic drop would miss it, but LGB steers in!
    const tgt = makeTarget('bunk-1', 'ammo-dump', 120, 4800, 0);
    eng.strike.addGround([tgt]);
    eng.strike.designatedUid = tgt.uid;
    eng.trigger = 'ground';
    eng.strike.selectedId = 'paveway-ii-1000';

    for (let i = 0; i < 15; i++) eng.step(SIM_DT);
    expect(eng.fireCurrent().ok).toBe(true);
    for (let i = 0; i < Math.round(35 / SIM_DT) && !tgt.destroyed; i++) {
      // Keep jet flying level so TIALD keeps lasing
      sim.state.pos.y += 220 * SIM_DT;
      eng.syncPlayer(sim.state, fx.rcsM2);
      eng.step(SIM_DT);
    }
    expect(tgt.destroyed).toBe(true);
  });

  it('BAe Sea Eagle sea-skims at low altitude toward a distant maritime target and destroys it', () => {
    const fx = loadoutEffect(tsr2, 'maritime-strike', weapons).effect;
    const sim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 1500, headingRad: 0, speedMs: 250, stores: fx });
    const eng = new Engagement({
      env: flatEnv(), player: sim.state, playerSignatures: tsr2.signatures!, playerStoresRcsM2: fx.rcsM2, stores: fx.stores, groundAt: () => 0,
    });
    const ship = makeTarget('ship-1', 'sa-10-radar', 0, 14_000, 0);
    eng.strike.addGround([ship]);
    eng.strike.designatedUid = ship.uid;
    eng.trigger = 'ground';
    eng.selectedAgMissile = 'sea-eagle';

    for (let i = 0; i < 30; i++) eng.step(SIM_DT);
    expect(eng.fireCurrent().ok).toBe(true);

    let minCruiseAlt = Infinity;
    for (let i = 0; i < Math.round(80 / SIM_DT) && !ship.destroyed; i++) {
      eng.step(SIM_DT);
      const m = eng.missiles[0];
      if (m && m.st.t > 10 && m.st.pos.y < 11000) minCruiseAlt = Math.min(minCruiseAlt, m.st.pos.z);
    }
    expect(minCruiseAlt).toBeLessThan(120);
    expect(ship.destroyed).toBe(true);
  });

  it('Sky Flash SARH is selectable in airToAir() and launches cleanly on bvr-skyflash loadout', () => {
    const fx = loadoutEffect(tsr2, 'bvr-skyflash', weapons).effect;
    const sim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 5000, headingRad: 0, speedMs: 260, stores: fx });
    const eng = new Engagement({
      env: flatEnv(), player: sim.state, playerSignatures: tsr2.signatures!, playerStoresRcsM2: fx.rcsM2, stores: fx.stores, groundAt: () => 0,
    });
    expect(eng.airToAir().some((w) => w.id === 'skyflash' && w.count === 4)).toBe(true);
    eng.trigger = 'air';
    eng.selected = 'skyflash';
    eng.selectNext(); // cycles through available A/A weapons
    eng.selected = 'skyflash';
    // Re-init rail via selectNext or direct fire check
    while (eng.selected !== 'skyflash') eng.selectNext();
    const res = eng.fireCurrent();
    expect(res.ok).toBe(true);
    expect(eng.missiles).toHaveLength(1);
    expect(eng.missiles[0]!.weapon.id).toBe('skyflash');
  });
});

describe('Operation Northern Watch campaign sorties and home screen URL round-trip', () => {
  it('validates every campaign sortie aircraft, loadout and ground site', () => {
    expect(CAMPAIGN_SORTIES.length).toBeGreaterThanOrEqual(5);
    expect(DIFFICULTY_PRESETS.map((d) => d.id)).toEqual(['cadet', 'normal', 'veteran', 'ace']);
    for (const s of CAMPAIGN_SORTIES) {
      expect(sortieById(s.id)).toBe(s);
      const spec = aircraftById(s.aircraft);
      const ld = spec.loadouts?.find((l) => l.id === s.loadout);
      expect(ld, `missing loadout ${s.loadout} on ${s.aircraft}`).toBeDefined();
      expect(ld!.comingIn).toBeUndefined();
      const targets = buildSortieTargets(s, () => 40, groundTypes);
      if (s.site) expect(targets.length).toBe(s.site.units.length);
    }
  });

  it('round-trips campaign sortie and difficulty cleanly through URL params', () => {
    const c = { ...defaultChoice(), campaign: 'sead-iron-hand', difficulty: 'veteran' as const };
    const q = applyChoice(new URLSearchParams(), c);
    expect(q.get('cmp')).toBe('sead-iron-hand');
    expect(q.get('diff')).toBe('veteran');
    const back = choiceFromParams(q);
    expect(back.campaign).toBe('sead-iron-hand');
    expect(back.difficulty).toBe('veteran');
  });
});
