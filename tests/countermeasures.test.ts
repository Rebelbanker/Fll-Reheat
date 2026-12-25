import { describe, expect, it } from 'vitest';
import {
  Battlespace, Engagement, TEST_GROUND_HEAT, TEST_GROUND_RADAR, attitudeFromEuler, blankObject, ejectDecoy, length,
  qRotate, sub, type Decoy,
  type SimState, type Vec3,
} from '../src/sim';
import { fitFor } from '../src/data/countermeasures';
import { weaponLibrary } from '../src/data/weapons';
import { loadSpec } from './helpers';

// Build CM1: flares and chaff on the TSR-2 and the Tu-95, and what they do to heat-seekers and radars.

const weapons = weaponLibrary();
const aim9 = weapons.get('aim-9l')!;
const spec = loadSpec();
const tsrFit = fitFor(spec.countermeasures, 'TSR-2')!;
const north = { x: 0, y: 1, z: 0 };

/** A battlespace with the TSR-2 flying north and a fixed seeker or radar watching it. */
function watchTsr2(o: { kind: 'heat' | 'radar'; seekerAt: Vec3; jetVel: Vec3; power: number; reheat: number; useSpec?: typeof TEST_GROUND_HEAT }) {
  const b = new Battlespace({ los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, 5);
  const jet = b.add({ ...blankObject('me', spec.signatures!, { x: 0, y: 0, z: 3000 }), vel: o.jetVel, q: attitudeFromEuler(Math.atan2(o.jetVel.x, o.jetVel.y), 0, 0), engine: { power: o.power, reheat: o.reheat }, mach: 0.7, name: 'TSR-2', team: 'blue', kind: 'aircraft' });
  const toJet = sub(jet.pos, o.seekerAt);
  const n = length(toJet);
  const u = b.addSensor({
    id: 'eye', kind: o.kind, spec: o.useSpec ?? (o.kind === 'heat' ? aim9.seeker! : TEST_GROUND_RADAR), hostId: null, fixedPos: o.seekerAt,
    fixedBoresight: { x: toJet.x / n, y: toJet.y / n, z: toJet.z / n }, targetId: 'me', everyTicks: 1, caged: o.kind === 'heat', recage: false,
  });
  const step = (dt: number) => {
    jet.pos = { x: jet.pos.x + jet.vel.x * dt, y: jet.pos.y + jet.vel.y * dt, z: jet.pos.z };
    const d = sub(jet.pos, o.seekerAt);
    const m = length(d);
    u.fixedBoresight = { x: d.x / m, y: d.y / m, z: d.z / m };
    b.step(dt);
  };
  const drop = (k: number, i: number) => b.addDecoy(ejectDecoy(`${tsrFit.dispensers[k]!.kind}:${i}`, 'me', tsrFit.dispensers[k]!, jet.pos, jet.vel, (v) => qRotate(jet.q, v)));
  return { b, jet, u, step, drop };
}

describe("the TSR-2's flares against a heat-seeker behind it", () => {
  it('at full dry power one flare pulls an AIM-9L seeker 3 km behind off the jet; in full reheat the engines outshine the flare and the lock holds', () => {
    const result = (power: number, reheat: number) => {
      const w = watchTsr2({ kind: 'heat', seekerAt: { x: 0, y: -3000, z: 3000 }, jetVel: { x: 0, y: 230, z: 0 }, power, reheat });
      for (let i = 0; i < 100; i++) w.step(0.01);
      expect(w.u.state.mode).toBe('tracking');
      w.drop(0, 1);
      let decoyed = false;
      for (let i = 0; i < 300; i++) {
        w.step(0.01);
        if (w.u.state.mode === 'decoyed') decoyed = true;
      }
      return { decoyed, mode: w.u.state.mode };
    };
    expect(result(1, 0).decoyed).toBe(true);
    const hot = result(1, 1);
    expect(hot.decoyed).toBe(false);
    expect(hot.mode).toBe('tracking');
  });
});

// ---- Whole Sidewinder shots at the Bear, with and without its crew's flares ----

interface Stub { state: SimState; step(dt: number): void }
function stubPlayer(pos: Vec3, headingRad: number, speed: number): Stub {
  const vel = { x: Math.sin(headingRad) * speed, y: Math.cos(headingRad) * speed, z: 0 };
  const state = {
    pos: { ...pos }, vel, q: attitudeFromEuler(headingRad, 0, 0), data: { mach: speed / 320, heading: headingRad, weightOnWheels: false },
    engines: [{ n: 0.95, reheat: 0 }, { n: 0.95, reheat: 0 }], gearPos: 0,
  } as unknown as SimState;
  return { state, step: (dt) => { state.pos = { x: state.pos.x + vel.x * dt, y: state.pos.y + vel.y * dt, z: state.pos.z }; } };
}

describe('the player drops flares and chaff', () => {
  it('X and C throw out one cartridge each, taking turns left and right, and count down; out is out', () => {
    const player = stubPlayer({ x: 0, y: 0, z: 3000 }, 0, 230);
    const eng = new Engagement({ env: { los: null, air: null, sunDir: north }, player: player.state, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: 0, stores: [], groundAt: () => 0, playerCountermeasures: tsrFit });
    expect(eng.countermeasuresLeft()).toEqual({ flare: 30, chaff: 60 });
    expect(eng.drop('flare').ok).toBe(true);
    expect(eng.drop('flare').ok).toBe(true);
    const flares = eng.b.decoys.filter((d) => d.kind === 'flare');
    expect(flares.length).toBe(2);
    expect(Math.sign(flares[0]!.pos.x)).toBe(-Math.sign(flares[1]!.pos.x)); // one from each side
    expect(eng.countermeasuresLeft().flare).toBe(28);
    for (let i = 0; i < 28; i++) eng.drop('flare');
    expect(eng.drop('flare')).toEqual({ ok: false, message: 'Out of flares' });
    expect(eng.drop('chaff').ok).toBe(true);
    const none = new Engagement({ env: { los: null, air: null, sunDir: north }, player: player.state, playerSignatures: null, playerStoresRcsM2: 0, stores: [], groundAt: () => 0 });
    expect(none.drop('flare').message).toMatch(/No flare dispensers/);
    // Decoys move on with the engagement and are gone when they burn out.
    for (let i = 0; i < 500; i++) eng.step(0.01);
    expect(eng.b.decoys.filter((d: Decoy) => d.kind === 'flare').length).toBe(0);
    expect(eng.b.decoys.filter((d: Decoy) => d.kind === 'chaff').length).toBe(1);
  });
});
