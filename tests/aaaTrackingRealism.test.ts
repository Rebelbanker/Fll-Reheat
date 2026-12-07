import { describe, expect, it } from 'vitest';
import {
  GROUND_AAA_PROFILES,
  NAVAL_GUN_PROFILES,
  NavalGunSystem,
  acousticWarningRangeM,
  computeCrossingRateDegS,
  type AtmosphereField,
  type GroundTarget,
  type LosTerrain,
  type Vec3,
} from '../src/sim';
import { groundContent } from '../src/data/ground';

function makeGround(id: string, uid: string, x = 0, y = 0, headingRad = 0): GroundTarget {
  const type = groundContent().types.find((t) => t.id === id)!;
  expect(type, `Missing ground target type ${id}`).toBeDefined();
  return {
    uid,
    type,
    pos: { x, y, z: 0 },
    headingRad,
    damage: 0,
    destroyed: false,
  };
}

/**
 * Guns now need their published reaction time of tracking before the first round. Hold an aircraft in view outside gun range for long
 * enough, so the tests below still measure what they are about (lock, slew, jamming, weather), not the reaction time.
 */
function warm(guns: NavalGunSystem, unit: GroundTarget, pos: Vec3, opts?: Parameters<NavalGunSystem['step']>[8], ecmDb = 0) {
  for (let i = 0; i < 350; i++) {
    guns.step(0.1, [unit], { id: 'me', pos: { ...pos }, vel: { x: 0, y: -200, z: 0 }, nz: 1, alive: true, ecmDb }, [], true, null, () => 0, [], opts);
  }
}

describe('Mach 1 low-level AAA / SPAAG / CIWS fire-control & cold-surprise realism', () => {
  it('computes LOS angular crossing rate and Mach-1 acoustic advance warning ranges accurately', () => {
    const origin: Vec3 = { x: 0, y: 0, z: 3 };
    // Head-on at 340 m/s -> 0 deg/s crossing rate
    expect(computeCrossingRateDegS(origin, { x: 0, y: 1500, z: 3 }, { x: 0, y: -340, z: 0 })).toBeCloseTo(0, 3);
    // Mach 1.0 (340 m/s) abeam at 500 m -> ~38.96 deg/s
    expect(computeCrossingRateDegS(origin, { x: 0, y: 500, z: 3 }, { x: 340, y: 0, z: 0 })).toBeCloseTo(38.96, 1);
    // Mach 1.0 (340 m/s) abeam at 250 m -> ~77.92 deg/s
    expect(computeCrossingRateDegS(origin, { x: 0, y: 250, z: 3 }, { x: 340, y: 0, z: 0 })).toBeCloseTo(77.92, 1);

    expect(acousticWarningRangeM(0.55)).toBe(4_000);
    expect(acousticWarningRangeM(0.82)).toBeGreaterThan(1_500);
    expect(acousticWarningRangeM(0.82)).toBeLessThan(2_500);
    expect(acousticWarningRangeM(0.92)).toBe(0);
    expect(acousticWarningRangeM(1.10)).toBe(0);
  });

  it('enforces radar vs optical acquisition times, ridge-masking lock decay, and cloud optical blinding', () => {
    const shilka = makeGround('zsu-23-4', 'shilka-1', 0, 0, 0);
    const dt = 0.02;

    // 1. ZSU-23-4 (1.5 s Gun Dish lock): silent during initial 1.4 s, fires cleanly after lock
    const guns = new NavalGunSystem();
    warm(guns, shilka, { x: 0, y: 5_000, z: 300 });
    let earlyShots = 0;
    for (let i = 0; i < 65; i++) {
      const y = 2100 - i * dt * 200;
      earlyShots += guns.step(dt, [shilka], { pos: { x: 0, y, z: 120 }, vel: { x: 0, y: -200, z: 0 }, nz: 1, alive: true }, [], true).newShots;
    }
    expect(earlyShots).toBe(0);

    let lockedShots = 0;
    for (let i = 65; i < 130; i++) {
      const y = 2100 - i * dt * 200;
      lockedShots += guns.step(dt, [shilka], { pos: { x: 0, y, z: 120 }, vel: { x: 0, y: -200, z: 0 }, nz: 1, alive: true }, [], true).newShots;
    }
    expect(lockedShots).toBeGreaterThan(5);

    // 2. Masking behind a 450 m ridge for 1.6 s decays and drops Shilka lock
    const ridge: LosTerrain = { heightAt: (x) => (x >= 400 && x <= 700 ? 450 : 0), postM: 50 };
    for (let i = 0; i < 80; i++) {
      guns.step(dt, [shilka], { pos: { x: 900, y: 1200, z: 90 }, vel: { x: 0, y: -200, z: 0 }, nz: 1, alive: true }, [], true, ridge, () => 0);
    }
    const diagAfterMask = guns.batteryState('shilka-1', 0);
    expect(diagAfterMask?.acquireS).toBe(0);
    expect(diagAfterMask?.targetId).toBeNull();

    // 3. Optical V-11 (3.0 s) lags behind radar-guided AK-630 (1.1 s), and heavy fog blinds optical V-11 while radar keeps tracking
    const sverdlov = makeGround('ship-sverdlov', 'sverdlov-1', 0, 0, 0);
    const kirov = makeGround('ship-kirov', 'kirov-1', 50_000, 0, 0); // far separate unit for AK-630
    const clearGuns = new NavalGunSystem();
    warm(clearGuns, sverdlov, { x: 0, y: 5_000, z: 300 });
    warm(clearGuns, kirov, { x: 50_000, y: 5_000, z: 300 });
    for (let i = 0; i < 100; i++) { // 2.0 s elapsed
      clearGuns.step(dt, [sverdlov], { pos: { x: 0, y: 2600, z: 150 }, vel: { x: 0, y: -220, z: 0 }, nz: 1, alive: true }, [], true);
      clearGuns.step(dt, [kirov], { pos: { x: 50_000, y: 2600, z: 150 }, vel: { x: 0, y: -220, z: 0 }, nz: 1, alive: true }, [], true);
    }
    const v11ShotsAt2s = clearGuns.projectiles.filter((p) => p.weapon === 'V-11').length;
    const ak630ShotsAt2s = clearGuns.projectiles.filter((p) => p.weapon === 'AK-630').length;
    expect(v11ShotsAt2s).toBe(0);
    expect(ak630ShotsAt2s).toBeGreaterThan(5);

    const thickFog: AtmosphereField = {
      cloudBands: () => [{ baseM: 0, topM: 800 }],
      cloudExtinctionAt: () => 0.02,
      rainMmH: () => 25,
      rainTopM: () => 2000,
      hazeDensity: () => 0.002,
    };
    const fogGuns = new NavalGunSystem();
    warm(fogGuns, sverdlov, { x: 0, y: 11_000, z: 600 }, { air: thickFog });
    for (let i = 0; i < 200; i++) {
      fogGuns.step(dt, [sverdlov], { pos: { x: 0, y: 2000, z: 120 }, vel: { x: 0, y: -150, z: 0 }, nz: 1, alive: true }, [], true, null, () => 0, [], { air: thickFog });
    }
    expect(fogGuns.projectiles.some((p) => p.weapon === 'V-11')).toBe(false);
    expect(fogGuns.projectiles.some((p) => p.weapon === 'SM-5-1')).toBe(true);
  });

  it('saturates turret slew on Mach 1 low-level crossing passes so tracers trail behind compared to slow/head-on passes', () => {
    const dt = 0.02;
    const slava = makeGround('ship-slava', 'slava-1', 0, 0, 0); // AK-130 (25 deg/s) + AK-630 (70 deg/s)

    // Mach 1.0 (340 m/s) dash 300 m abeam across the bow from x = -1800 to +700
    const fastGuns = new NavalGunSystem();
    let maxFastLagAk130 = 0;
    let maxFastLagAk630 = 0;
    for (let i = 0; i < 360; i++) {
      const t = i * dt;
      const x = -1800 + t * 340;
      fastGuns.step(dt, [slava], { pos: { x, y: 300, z: 80 }, vel: { x: 340, y: 0, z: 0 }, nz: 1, alive: true }, [], true);
      const d0 = fastGuns.batteryState('slava-1', 0);
      const d1 = fastGuns.batteryState('slava-1', 1);
      if (d0) maxFastLagAk130 = Math.max(maxFastLagAk130, d0.slewLagDeg);
      if (d1) maxFastLagAk630 = Math.max(maxFastLagAk630, d1.slewLagDeg);
    }

    // Head-on pass at 340 m/s from y = 4000 -> 1000 straight down ship heading
    const headonGuns = new NavalGunSystem();
    let headonLagEnd = 99;
    for (let i = 0; i < 200; i++) {
      const t = i * dt;
      const y = 4000 - t * 340;
      if (y < 900) break;
      headonGuns.step(dt, [slava], { pos: { x: 0, y, z: 80 }, vel: { x: 0, y: -340, z: 0 }, nz: 1, alive: true }, [], true);
      const d0 = headonGuns.batteryState('slava-1', 0);
      if (d0) headonLagEnd = d0.slewLagDeg;
    }

    expect(NAVAL_GUN_PROFILES['ship-slava']!.batteries[0]!.maxSlewDegS).toBe(25);
    expect(GROUND_AAA_PROFILES['zsu-23-4']!.batteries[0]!.maxSlewDegS).toBe(60);
    expect(maxFastLagAk130).toBeGreaterThan(15);
    expect(maxFastLagAk630).toBeGreaterThan(2.5);
    expect(headonLagEnd).toBeLessThan(1.5);
  });

  it('degrades radar-guided AAA acquisition time and dispersion under active Sky Shadow ECM', () => {
    const dt = 0.02;
    const shilka = makeGround('zsu-23-4', 'shilka-1', 0, 0, 0);

    const runWithEcm = (ecmDb: number) => {
      const guns = new NavalGunSystem();
      warm(guns, shilka, { x: 0, y: 5_000, z: 300 }, undefined, ecmDb);
      let firstShotTimeS: number | null = null;
      let reqS = 0;
      for (let i = 0; i < 160; i++) {
        const y = 2200 - i * dt * 220;
        const out = guns.step(dt, [shilka], { pos: { x: 0, y, z: 120 }, vel: { x: 0, y: -220, z: 0 }, nz: 1, alive: true, ecmDb }, [], true);
        const diag = guns.batteryState('shilka-1', 0);
        if (diag) reqS = diag.acquireRequiredS;
        if (out.newShots > 0 && firstShotTimeS === null) firstShotTimeS = (i + 1) * dt;
      }
      return { firstShotTimeS, reqS };
    };

    const clean = runWithEcm(0);
    const jammed = runWithEcm(12);
    expect(clean.firstShotTimeS).not.toBeNull();
    expect(jammed.firstShotTimeS).not.toBeNull();
    expect(jammed.reqS).toBeGreaterThan(clean.reqS * 1.3);
    expect(jammed.firstShotTimeS!).toBeGreaterThan(clean.firstShotTimeS! + 0.45);
  });

  it('keeps unalerted crews cold against undetected Mach 1 passes while subsonic noise, EWR cueing, and prior combat wake them up', () => {
    const dt = 0.02;
    const shilka = makeGround('zsu-23-4', 'shilka-1', 0, 0, 0);

    // A. Undetected Mach 1.0 (340 m/s) pop-up first pass (1.4 km exposure to CPA over 4.1 s): cold ZSU-23-4 gets ZERO shots off
    const coldGuns = new NavalGunSystem();
    let pass1Shots = 0;
    for (let i = 0; i < 205; i++) { // 4.10 s: x goes -1350 -> +44 (overhead flash)
      const x = -1350 + i * dt * 340;
      pass1Shots += coldGuns.step(
        dt,
        [shilka],
        { pos: { x, y: 250, z: 75 }, vel: { x: 340, y: 0, z: 0 }, nz: 1, alive: true },
        [],
        true,
        null,
        () => 0,
        [],
        { cuedTargets: [], alertSources: [] },
      ).newShots;
    }
    expect(pass1Shots).toBe(0);
    // Overhead Mach-1 passage at ~250 m wakes the crew up for any follow-up pass
    expect(coldGuns.isUnitAlerted('shilka-1')).toBe(true);

    // B. Same pass when EWR / fleet search radar ALREADY holds a track (cuedTargets populated): opens fire inside 2 s
    const cuedGuns = new NavalGunSystem();
    warm(cuedGuns, shilka, { x: -5_000, y: 250, z: 300 }, { cuedTargets: [{ targetId: 'me', pos: { x: -5_000, y: 250, z: 300 } }], alertSources: [] });
    let cuedShots = 0;
    for (let i = 0; i < 160; i++) { // 3.2 s
      const x = -1350 + i * dt * 340;
      cuedShots += cuedGuns.step(
        dt,
        [shilka],
        { id: 'me', pos: { x, y: 250, z: 75 }, vel: { x: 340, y: 0, z: 0 }, nz: 1, alive: true },
        [],
        true,
        null,
        () => 0,
        [],
        { cuedTargets: [{ targetId: 'me', pos: { x, y: 250, z: 75 } }], alertSources: [] },
      ).newShots;
    }
    expect(cuedShots).toBeGreaterThan(5);

    // C. Undetected subsonic Mach 0.45 (155 m/s) approach wakes crew acoustically at 3.4 km BEFORE entering 2.6 km gun range
    const slowGuns = new NavalGunSystem();
    slowGuns.step(
      dt,
      [shilka],
      { id: 'me', pos: { x: 0, y: 3400, z: 150 }, vel: { x: 0, y: -155, z: 0 }, nz: 1, alive: true },
      [],
      true,
      null,
      () => 0,
      [],
      { cuedTargets: [], alertSources: [] },
    );
    expect(slowGuns.isUnitAlerted('shilka-1')).toBe(true);

    // D. Unalerted optical V-11 crew vs undetected Mach 1 pass (cuedTargets: []): misses the overhead window completely
    const sverdlov = makeGround('ship-sverdlov', 'sverdlov-1', 0, 0, 0);
    const coldOptGuns = new NavalGunSystem();
    let coldV11Shots = 0;
    for (let i = 0; i < 450; i++) { // 9.0 s: x = -2800 -> +260
      const x = -2800 + i * dt * 340;
      coldV11Shots += coldOptGuns.step(
        dt,
        [sverdlov],
        { id: 'me', pos: { x, y: 250, z: 75 }, vel: { x: 340, y: 0, z: 0 }, nz: 1, alive: true },
        [],
        true,
        null,
        () => 0,
        [],
        { cuedTargets: [], alertSources: [] },
      ).newShots;
    }
    expect(coldV11Shots).toBe(0);
  });
});
