import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { fitFor } from '../src/data/countermeasures';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  Engagement, NavalGunSystem, SIM_DT, WINGMAN, flatWorld, startAirborne, targetDataFromAircraft, trimThrottle,
  type BattleEnvironment, type CombatTarget, type GroundTarget, type Vec3,
} from '../src/sim';

// Stage 2 "done when": Soviet fighters, SAMs and guns engage the wingman, each cover type and the transports.
// One friendly at a time, with the player's own jet far out of everyone's reach.

const ENV: BattleEnvironment = { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } };
const FRIENDLIES = ['wingman', 'lightning-f6', 'f-15c', 'c-141b', 'c-130h', 'vc10-c1'] as const;
type Friendly = (typeof FRIENDLIES)[number];

const level = { w: 1, x: 0, y: 0, z: 0 };

function setup(): { eng: Engagement; step: () => void } {
  const tsr2 = aircraftById('tsr2');
  const world = flatWorld();
  const opts = { x: -600_000, y: 0, altitudeMslM: 6_000, headingRad: -Math.PI / 2, speedMs: 240, fuelKg: 7000 };
  const sim = startAirborne(tsr2, world, { ...opts, throttle: trimThrottle(tsr2, world, opts) });
  const eng = new Engagement({
    env: ENV, player: sim.state, playerSignatures: tsr2.signatures ?? null, playerStoresRcsM2: 0, stores: [],
    groundAt: () => 0, playerAircraftId: 'tsr2', hostileWeapons: weaponLibrary(),
  });
  return { eng, step: () => eng.step(SIM_DT) };
}

/**
 * Put one friendly in the air heading east from `from`. The wingman is flown from outside (as the game flies him), the others
 * by the engagement itself. `fly` has to be called before each step.
 */
function addFriendly(eng: Engagement, who: Friendly, from: Vec3, speedMs: number): { t: CombatTarget; fly: () => void } {
  const type = who === 'wingman' ? 'tsr2' : who;
  const spec = aircraftById(type);
  const data = targetDataFromAircraft(spec, speedMs / 0.514444, who.toUpperCase(), spec.countermeasures ? fitFor(spec.countermeasures, spec.name) : undefined);
  if (who !== 'wingman') {
    const t = eng.addTarget(data, { px: from.x + 30_000, py: from.y, headingRad: Math.PI / 2, legM: 60_000, turnRadiusM: 6_000, z: from.z, right: true }, 0, 'blue');
    return { t, fly: () => {} };
  }
  const pos = { ...from };
  const vel = { x: speedMs, y: 0, z: 0 };
  const t = eng.addPiloted(data, { pos, vel, q: level, mach: speedMs / 340 }, { fighterRole: false });
  return {
    t,
    fly: () => {
      pos.x += vel.x * SIM_DT;
      eng.syncPiloted(WINGMAN, { pos, vel, q: level, mach: speedMs / 340, power: 0.8, reheat: 0 });
    },
  };
}

function ground(typeId: string, x: number, y: number): GroundTarget {
  const type = groundContent().types.find((g) => g.id === typeId);
  if (!type) throw new Error(`no ground type ${typeId}`);
  return { uid: `red-${typeId}`, type, pos: { x, y, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
}

describe.each(FRIENDLIES)('Soviet forces against %s', (who) => {
  it('SAMs fire at it', () => {
    const { eng, step } = setup();
    const f = addFriendly(eng, who, { x: -6_000, y: 0, z: 1_500 }, 200);
    eng.strike.addGround([ground('sa-11-telar', 0, 8_000)]); // longer reach than the SA-8: room for the 22 s reaction time
    eng.samDefense.enabled = true;
    eng.samDefense.enableDefects = false;
    const shotAt = new Set<string>();
    for (let i = 0; i < Math.round(100 / SIM_DT); i++) {
      f.fly();
      step();
      for (const e of eng.events) if (e.kind === 'samLaunch') shotAt.add(e.targetId ?? 'me');
      eng.events.length = 0;
    }
    expect([...shotAt]).toEqual([f.t.id]);
  });

  it('anti-aircraft guns fire at it', () => {
    const { eng, step } = setup();
    const f = addFriendly(eng, who, { x: -4_000, y: 300, z: 150 }, 180);
    const shilka = ground('zsu-23-4', 0, 0);
    const guns = new NavalGunSystem();
    let tracked: string | null = null;
    let shots = 0;
    // The director has already been tracking it for longer than its 20 s reaction time before it comes into gun range.
    for (let i = 0; i < 300; i++) {
      guns.step(0.1, [shilka], { id: 'me', pos: eng.strikePlayer().pos, vel: eng.strikePlayer().vel, nz: 1, alive: true, team: 'blue' }, [], true, null, () => 0,
        [{ id: f.t.id, pos: { x: -5_000, y: 300, z: 150 }, vel: { x: 180, y: 0, z: 0 }, nz: 1, alive: true, team: 'blue' }]);
    }
    for (let i = 0; i < Math.round(40 / SIM_DT); i++) {
      f.fly();
      step();
      eng.events.length = 0;
      const e = f.t.entity;
      const out = guns.step(
        SIM_DT, [shilka], { id: 'me', pos: eng.strikePlayer().pos, vel: eng.strikePlayer().vel, nz: 1, alive: true, team: 'blue' }, [], true, null, () => 0,
        f.t.down ? [] : [{ id: f.t.id, pos: e.pos, vel: e.vel, nz: 1, alive: true, q: e.q, team: 'blue', damageSpec: f.t.data.damage }],
      );
      shots += out.newShots;
      tracked = guns.batteryState(shilka.uid)?.targetId ?? tracked;
    }
    expect(tracked).toBe(f.t.id);
    expect(shots).toBeGreaterThan(0);
  });

  it('a MiG-29 goes for it and shoots', () => {
    const { eng, step } = setup();
    const f = addFriendly(eng, who, { x: -10_000, y: 0, z: 5_000 }, 220);
    const mig = aircraftById('mig-29');
    const red = eng.addTarget(
      targetDataFromAircraft(mig, 480, 'FULCRUM 1', mig.countermeasures ? fitFor(mig.countermeasures, mig.name) : undefined),
      { px: -8_000, py: 0, headingRad: -Math.PI / 2, legM: 40_000, turnRadiusM: 6_000, z: 5_500, right: true }, 0, 'red',
    );
    let wentFor = false;
    let shot = false;
    for (let i = 0; i < Math.round(150 / SIM_DT) && !(wentFor && shot); i++) {
      f.fly();
      step();
      eng.events.length = 0;
      const goingForIt = red.fighterAi?.targetId === f.t.id;
      wentFor ||= goingForIt;
      // The friendly is the only blue aircraft within reach, so a missile leaving the MiG while it is after it is at it.
      shot ||= goingForIt && eng.missiles.some((m) => m.shooterId === red.id);
    }
    expect(wentFor).toBe(true);
    expect(shot).toBe(true);
  });
});
