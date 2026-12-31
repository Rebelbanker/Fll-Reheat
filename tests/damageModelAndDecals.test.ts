import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement,
  Rng,
  applyDirectHit,
  computeAirframeFx,
  createFighterAi,
  fighterAiSpecFor,
  flatWorld,
  needsLimp,
  neutralInput,
  newDamageState,
  noFx,
  startAirborne,
  startLimp,
  stepFighterAi,
  stepLimp,
  targetDataFromAircraft,
  type BattleEnvironment,
} from '../src/sim';

const CLEAR_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.2, y: 0.2, z: 0.95 },
};

describe('Damage Model (Wings/Controls, Engines/Thrust, Weapons Inop, 3D AAA/Explosions)', () => {
  const weapons = weaponLibrary();
  const world = flatWorld();
  const tsr2 = aircraftById('tsr2');
  const f15c = aircraftById('f-15c');
  const mig29Spec = aircraftById('mig-29');

  it('kills reheat below 55% engine capability and zeros thrust when player engine is destroyed', () => {
    const tsrDmg = tsr2.damage!;
    const stHalf = newDamageState(tsrDmg);
    stHalf.parts['engine-l']!.hp = stHalf.parts['engine-l']!.maxHp * 0.35; // capability(0.35) < 0.55
    const fxHalf = computeAirframeFx(tsrDmg, stHalf, 2);
    expect(fxHalf.thrust[0]!).toBeLessThan(0.55);

    const stDead = newDamageState(tsrDmg);
    applyDirectHit(tsrDmg, stDead, 'engine-r', 999, new Rng(3));
    const fxDead = computeAirframeFx(tsrDmg, stDead, 2);
    expect(fxDead.thrust[1]).toBe(0);

    const sim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 3000, headingRad: 0, speedMs: 280, throttle: 1.0 });
    sim.fx = fxHalf;
    for (let i = 0; i < 50; i++) sim.step({ ...neutralInput(), throttle: 1.0, assist: false });
    expect(sim.state.engines[0]!.reheat).toBe(0);
    expect(sim.state.engines[1]!.reheat).toBeGreaterThan(0.5);

    sim.fx = fxDead;
    for (let i = 0; i < 50; i++) sim.step({ ...neutralInput(), throttle: 1.0, assist: false });
    expect(sim.state.engines[1]!.thrustN).toBe(0);
    expect(sim.state.engines[1]!.reheat).toBe(0);
    expect(sim.state.engines[0]!.thrustN).toBeGreaterThan(30_000);
  });

  it('applies wing, control, and engine damage to active AI fighters (zero thrust glide, lost turn authority, no IR hotspot)', () => {
    const fxCtrlLoss = noFx(2);
    fxCtrlLoss.liftLeft = 0.4;
    fxCtrlLoss.roll = 0.25;
    fxCtrlLoss.pitch = 0.35;
    fxCtrlLoss.dragM2 = 1.4;

    const mig29Ai = fighterAiSpecFor('mig-29')!;
    const cleanAi = createFighterAi({ x: 0, y: 0, z: 5000 }, 0, 260, { x: 0, y: 0, z: 5000 }, false, mig29Ai, aircraftById('mig-29'));
    const hurtAi = createFighterAi({ x: 0, y: 0, z: 5000 }, 0, 260, { x: 0, y: 0, z: 5000 }, false, mig29Ai, aircraftById('mig-29'));

    for (let i = 0; i < 80; i++) {
      const targetAtEast = { x: 4000, y: 2000, z: 5000 };
      stepFighterAi(cleanAi, {
        dt: 0.05,
        hostilitiesOpen: true,
        playerPos: targetAtEast,
        playerVel: { x: 0, y: 200, z: 0 },
        playerInReheat: true,
        playerAlive: true,
        carrierPos: null,
        missileThreatClosing: false,
        los: null,
        groundAt: () => 0,
        skill: 1.0,
      });
      stepFighterAi(hurtAi, {
        dt: 0.05,
        hostilitiesOpen: true,
        playerPos: targetAtEast,
        playerVel: { x: 0, y: 200, z: 0 },
        playerInReheat: true,
        playerAlive: true,
        carrierPos: null,
        missileThreatClosing: false,
        airframeFx: fxCtrlLoss,
        los: null,
        groundAt: () => 0,
        skill: 1.0,
      });
    }
    expect(Math.abs(hurtAi.headingRad)).toBeLessThan(Math.abs(cleanAi.headingRad));

    // Engagement integration: destroy both engines on AI MiG-29 -> zero thrust glide, loses reheat & IR hotspots
    const sim = startAirborne(f15c, world, { x: 0, y: -30000, altitudeMslM: 5000, headingRad: 0, speedMs: 260, fuelKg: 4000 });
    const eng = new Engagement({
      env: CLEAR_ENV,
      player: sim.state,
      playerSignatures: f15c.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      playerAircraftId: 'f-15c',
      seed: 19,
    });
    const mig = eng.addTarget(
      targetDataFromAircraft(mig29Spec, 420, 'FULCRUM 1'),
      { px: 0, py: 0, headingRad: Math.PI, legM: 40000, turnRadiusM: 3000, z: 4000, right: true },
      20000,
      'red',
    );
    const startSpeed = mig.fighterAi!.speedMs;
    const startZ = mig.entity.pos.z;
    eng.hitTargetPart(0, 'engine-1', 999, false);
    eng.hitTargetPart(0, 'engine-2', 999, false);

    for (let i = 0; i < 400; i++) eng.step(0.05); // 20s unpowered glide

    expect(mig.damage!.enginesOut).toEqual([0, 1]);
    expect(mig.entity.engine.power).toBe(0);
    expect(mig.entity.engine.reheat).toBe(0);
    expect(mig.entity.hotSpotsBody).toBeUndefined();
    expect(mig.fighterAi!.speedMs).toBeLessThan(startSpeed - 12);
    expect(mig.entity.pos.z).toBeLessThan(startZ - 100);

    // Racetrack bomber total engine loss triggers limp flight & descends
    const fxAllEngOut = noFx(4);
    fxAllEngOut.thrust = [0, 0, 0, 0];
    expect(needsLimp(fxAllEngOut)).toBe(true);
    const limp = startLimp({ x: 0, y: 0, z: 4000 }, { x: 0, y: 190, z: 0 }, { w: 1, x: 0, y: 0, z: 0 });
    for (let i = 0; i < 1000; i++) stepLimp(limp, fxAllEngOut, 0.05);
    expect(limp.pos.z).toBeLessThan(3500);
    expect(limp.v).toBeLessThan(190);
  });
});
