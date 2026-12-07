// AI overhaul, Stage 3: what AI pilots and their controllers decide.
import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import { resolveLoadout } from '../src/sim/weapons';
import {
  Engagement, createFighterAi, evaluateFighterVisual, fighterAiSpecFor, fighterStyle, hopelessChase, interceptFeasible, pursuit,
  reasonToLeave, stepFighterAi, targetWorth, flatWorld, neutralInput, startAirborne,
  type FighterAiState, type FighterAiStepInput, type NavalGciVector, type Vec3,
} from '../src/sim';
import { targetDataFromAircraft } from '../src/sim';
import { loadSpec } from './helpers';

const DT = 0.02;

function fighter(id: string, pos: Vec3 = { x: 0, y: 0, z: 5000 }, headingRad = 0): FighterAiState {
  return createFighterAi(pos, headingRad, 260, { ...pos }, false, fighterAiSpecFor(id)!, aircraftById(id));
}

function input(o: Partial<FighterAiStepInput> = {}): FighterAiStepInput {
  return {
    dt: DT, hostilitiesOpen: true, playerPos: { x: 0, y: 20_000, z: 5000 }, playerVel: { x: 0, y: -200, z: 0 }, playerInReheat: false,
    playerAlive: true, carrierPos: null, missileThreatClosing: false, los: null, groundAt: () => 0, skill: 1,
    acquired: { visual: false, radar: true, irst: false, memory: false }, ...o,
  };
}

const run = (st: FighterAiState, seconds: number, inp: () => FighterAiStepInput) => {
  for (let i = 0; i < seconds / DT; i++) stepFighterAi(st, inp());
};

const ahead = (st: FighterAiState, m: number): Vec3 => ({ x: st.pos.x + Math.sin(st.headingRad) * m, y: st.pos.y + Math.cos(st.headingRad) * m, z: st.pos.z });

const vector = (pos: Vec3): NavalGciVector => ({
  targetId: 'x', targetName: 'x', isPlayer: true, targetPos: pos, targetVel: { x: 0, y: 0, z: 0 }, interceptPos: pos,
  detectedByName: 'controller', radarName: 'radar', fresh: true, intruderDistFromAnchorM: 0,
});

describe('what is worth attacking', () => {
  const base = {
    style: fighterStyle('mig-29'), isFighter: true, isHighValue: false, rangeM: 10_000, threatensMe: false, mateTarget: false,
    pairAttacks: false, hopelessChase: false, underEnemySams: false, leashUse: 0.2,
  };
  it('prefers one that threatens him or his partner is on, and avoids hopeless chases and enemy missile cover', () => {
    const plain = targetWorth(base);
    expect(targetWorth({ ...base, threatensMe: true })).toBeLessThan(plain);
    expect(targetWorth({ ...base, mateTarget: true, pairAttacks: true })).toBeLessThan(plain);
    expect(targetWorth({ ...base, mateTarget: true, pairAttacks: false })).toBe(plain);
    expect(targetWorth({ ...base, hopelessChase: true })).toBeGreaterThan(plain);
    expect(targetWorth({ ...base, underEnemySams: true })).toBeGreaterThan(plain);
    expect(targetWorth({ ...base, leashUse: 1.1 })).toBeGreaterThan(plain);
  });
  it('knows a chase it can never win', () => {
    const me = { x: 0, y: 0, z: 100 };
    const there = { x: 0, y: 10_000, z: 100 };
    expect(hopelessChase(me, there, { x: 0, y: 450, z: 0 }, 400)).toBe(true);
    expect(hopelessChase(me, there, { x: 0, y: 300, z: 0 }, 400)).toBe(false);
    expect(hopelessChase(me, there, { x: 0, y: -450, z: 0 }, 400)).toBe(false);
  });
});

describe('when to leave', () => {
  const base = { style: fighterStyle('mig-23mld'), passesDone: 0, enemies: 1, friends: 1, hasMissiles: true };
  it('a MiG-23 goes after one pass, or when outnumbered; a MiG-29 stays', () => {
    expect(reasonToLeave(base)).toBeNull();
    expect(reasonToLeave({ ...base, passesDone: 1 })).toBe('passes');
    expect(reasonToLeave({ ...base, enemies: 3 })).toBe('outnumbered');
    expect(reasonToLeave({ ...base, style: fighterStyle('mig-29'), passesDone: 5 })).toBeNull();
  });

  const close = (st: FighterAiState, m: number, odds: { enemies: number; friends: number }) =>
    () => input({ playerPos: ahead(st, m), playerVel: { x: st.vel.x, y: st.vel.y, z: 0 }, odds });

  it('breaks off when outnumbered only while there is room to get away', () => {
    const far = fighter('mig-23mld');
    run(far, 6, close(far, 20_000, { enemies: 3, friends: 1 }));
    expect(far.leaving).toBe('outnumbered');
    expect(far.mode).toBe('rtb');
    const near = fighter('mig-23mld');
    run(near, 6, close(near, 4_000, { enemies: 3, friends: 1 }));
    expect(near.leaving).toBeFalsy();
  });

  it('an escort stays with the aircraft it covers whatever the odds', () => {
    const st = fighter('lightning-f6');
    st.escortPlayer = true;
    run(st, 6, () => ({ ...close(st, 20_000, { enemies: 6, friends: 1 })(), escortAnchorPos: { x: 0, y: 0, z: 100 }, escortAnchorVel: { x: 0, y: 250, z: 0 } }));
    expect(st.leaving).toBeFalsy();
  });

  it('makes its one pass, breaks away, then goes home', () => {
    const st = fighter('mig-23mld');
    st.firedSincePass = true;
    stepFighterAi(st, input({ playerPos: ahead(st, 1500) }));
    expect(st.mode).toBe('extend');
    expect(st.passesDone).toBe(1);
    run(st, 20, () => input({ playerPos: ahead(st, 20_000) }));
    expect(st.leaving).toBe('passes');
    expect(st.mode).toBe('rtb');
  });
});

describe('Soviet ground control', () => {
  it('a pilot who loses his controller flies the last order, searches, then goes back to his patrol', () => {
    const st = fighter('mig-29');
    const order = { x: 40_000, y: 0, z: 5000 };
    const blind = { hasHostileTarget: false, acquired: { visual: false, radar: false, irst: false, memory: false } };
    run(st, 1, () => input({ ...blind, gciVector: vector(order) }));
    expect(st.lastOrder).not.toBeNull();
    run(st, 40, () => input({ ...blind, gciVector: null }));
    expect(Math.abs(Math.atan2(st.vel.x, st.vel.y) - Math.PI / 2)).toBeLessThan(0.5);
    run(st, 130, () => input({ ...blind, gciVector: null }));
    expect(st.lastOrder).toBeNull();
    expect(st.mode).toBe('cap');
  });

  it('does not send a fighter after what it can never catch, or without the fuel to get home', () => {
    const base = {
      pos: { x: 0, y: 0, z: 5000 }, homePos: { x: 0, y: 0, z: 0 }, targetPos: { x: 0, y: 60_000, z: 100 }, targetVel: { x: 0, y: -200, z: 0 },
      dashMs: 300, fuelKg: 3000, bingoKg: 850, dashBurnKgS: 5,
    };
    expect(interceptFeasible(base)).toBe(true);
    expect(interceptFeasible({ ...base, targetVel: { x: 0, y: 450, z: 0 } })).toBe(false);
    expect(interceptFeasible({ ...base, fuelKg: 900 })).toBe(false);
    expect(interceptFeasible({ ...base, targetPos: { x: 0, y: 8000, z: 100 }, targetVel: { x: 0, y: 450, z: 0 } })).toBe(true);
  });
});

describe('manoeuvres', () => {
  const me = { x: 0, y: 0, z: 3000 };
  const p = (targetY: number, mine: number, theirs: Vec3) =>
    pursuit({ pos: me, vel: { x: 0, y: mine, z: 0 }, targetPos: { x: 0, y: targetY, z: 3000 }, targetVel: theirs, gunMuzzleMs: 900, cornerMs: 200 });
  it('goes high or lags rather than overshoot, and leads for the gun', () => {
    expect(p(1000, 350, { x: 180, y: 0, z: 0 }).kind).toBe('high yo-yo');
    expect(p(700, 300, { x: 0, y: 200, z: 0 }).kind).toBe('lag');
    expect(p(700, 220, { x: 0, y: 200, z: 0 }).kind).toBe('lead');
    expect(p(3000, 220, { x: 200, y: 220, z: 0 }).kind).toBe('low yo-yo');
    expect(p(700, 150, { x: 0, y: 150, z: 0 }).easeG).toBe(true);
  });
});

describe('contrails', () => {
  it('are seen when the picture would draw one, not merely because the aircraft is high', () => {
    const spec = fighterAiSpecFor('mig-29')!;
    const look = (contrail: number) => evaluateFighterVisual(spec, { x: 0, y: 0, z: 9000 }, { x: 0, y: 1, z: 0 }, { x: 0, y: 12_000, z: 9000 }, {
      contrail, los: null, groundAt: () => 0, sunDir: { x: 0.4, y: 0.5, z: 0.75 },
    }).maxRangeM;
    expect(look(1)).toBeGreaterThan(look(0) * 1.2);
  });
});

describe('choosing a missile with nothing targeted', () => {
  const weapons = weaponLibrary();
  const tsr2 = loadSpec();
  const stores = resolveLoadout({ id: 't', name: 't', blurb: '', stores: [{ station: 'tip-l', weapon: 'aim-9l' }] }, tsr2.stations!, weapons);

  const pickedAt = (x: number, y: number) => {
    const world = flatWorld();
    const sim = startAirborne(tsr2, world, { x: 0, y: 0, altitudeMslM: 3000, headingRad: 0, speedMs: 250, fuelKg: 8000, throttle: 0.7 });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, player: sim.state, playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0, stores, groundAt: () => 0, seed: 3, hostileWeapons: weapons,
    });
    eng.radar.setMode('OFF');
    const t = eng.addTarget(targetDataFromAircraft(aircraftById('mig-29'), 400, 'BANDIT'),
      { px: x, py: y, headingRad: 0, legM: 40_000, turnRadiusM: 4000, z: 3000, right: true }, 20_000, 'red');
    sim.step(neutralInput());
    eng.syncPlayer(sim.state, 0.7);
    expect(eng.selectNext()).toBe('aim-9l');
    for (let i = 0; i < 20; i++) eng.step(0.01);
    const at = eng.target(t.id)!.entity.pos;
    expect(Math.hypot(at.x - sim.state.pos.x - x, at.y - sim.state.pos.y - y)).toBeLessThan(3_000);
    return { picked: eng.designatedId, id: t.id };
  };

  it('does not hand the crew an enemy they could not know of', () => {
    expect(pickedAt(40_000, 0).picked).toBeNull();
  });
  it('picks up one in plain sight, or one on the nose that the seeker itself would find', () => {
    const near = pickedAt(5_000, 0);
    expect(near.picked).toBe(near.id);
    const nose = pickedAt(0, 12_000);
    expect(nose.picked).toBe(nose.id);
  });
});
