// The parts of AI Stage 3 built second: inverted pulls, hiding behind the ground, the controller's order to fire, the sweeping patrol and
// the F-15C's warning.
import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import {
  createFighterAi, fighterAiSpecFor, fighterStyle, groundBlocks, maskingPoint, stepFighterAi,
  type FighterAiState, type FighterAiStepInput, type NavalGciVector, type Vec3,
} from '../src/sim';

const DT = 0.02;

function fighter(id: string, z = 7000): FighterAiState {
  return createFighterAi({ x: 0, y: 0, z }, 0, 230, { x: 0, y: 0, z }, false, fighterAiSpecFor(id)!, aircraftById(id));
}

function input(o: Partial<FighterAiStepInput> = {}): FighterAiStepInput {
  return {
    dt: DT, hostilitiesOpen: true, playerPos: { x: 0, y: 20_000, z: 5000 }, playerVel: { x: 0, y: 200, z: 0 }, playerInReheat: false,
    playerAlive: true, carrierPos: null, missileThreatClosing: false, los: null, groundAt: () => 0, skill: 1,
    acquired: { visual: false, radar: true, irst: false, memory: false }, ...o,
  };
}

/** Chase something behind and below; report how far over he rolled and how low he got. */
function reversal(startZ: number, groundM: number, skill = 1) {
  const st = fighter('mig-29', startZ);
  const target = { x: 300, y: -2500, z: Math.max(groundM + 300, startZ - 2500) };
  let maxBank = 0;
  let lowestAgl = Infinity;
  let turnedAtS: number | null = null;
  for (let i = 0; i < 40 / DT; i++) {
    stepFighterAi(st, input({
      playerPos: { ...target }, playerVel: { x: 0, y: -150, z: 0 }, groundAt: () => groundM, skill,
      acquired: { visual: true, radar: false, irst: false, memory: false },
    }));
    target.y -= 150 * DT;
    maxBank = Math.max(maxBank, Math.abs(st.airframe.sim.state.data.roll));
    lowestAgl = Math.min(lowestAgl, st.pos.z - groundM);
    if (turnedAtS === null && st.vel.y < -100) turnedAtS = i * DT;
  }
  return { st, maxBankDeg: (maxBank * 180) / Math.PI, lowestAgl, turnedAtS };
}

describe('split-S', () => {
  it('rolls onto his back for a target behind and below, comes round, and does not hit the ground', () => {
    const r = reversal(7000, 0);
    expect(r.maxBankDeg).toBeGreaterThan(130);
    expect(r.turnedAtS).not.toBeNull();
    expect(r.lowestAgl).toBeGreaterThan(150);
    expect(r.st.crashed).toBeFalsy();
  });
  it('stays upright without the height for it', () => {
    const r = reversal(2200, 900);
    expect(r.maxBankDeg).toBeLessThan(115);
    expect(r.st.crashed).toBeFalsy();
  });
  it('is not flown by a weak pilot', () => {
    expect(reversal(7000, 0, 0.7).maxBankDeg).toBeLessThan(115);
  });
});

describe('hiding behind the ground', () => {
  const ridge = (x: number) => (x > 900 && x < 1600 ? 900 : 0);
  const me = { x: 2500, y: 0, z: 600 };
  const radar = { x: -20_000, y: 0, z: 50 };
  it('knows when a ridge is in the way', () => {
    expect(groundBlocks(radar, { x: 2500, y: 0, z: 200 }, (x) => ridge(x))).toBe(true);
    expect(groundBlocks(radar, { x: 2500, y: 0, z: 200 }, () => 0)).toBe(false);
  });
  it('finds a point the radar cannot see, and nothing over flat ground', () => {
    const p = maskingPoint(me, radar, (x) => ridge(x), 1)!;
    expect(p).not.toBeNull();
    expect(groundBlocks(radar, p, (x) => ridge(x))).toBe(true);
    expect(maskingPoint(me, radar, () => 0, 1)).toBeNull();
  });
});

describe('the controller orders the shot', () => {
  const vector = (pos: Vec3): NavalGciVector => ({
    targetId: 'x', targetName: 'x', isPlayer: true, targetPos: pos, targetVel: { x: 0, y: 200, z: 0 }, interceptPos: pos,
    detectedByName: 'controller', radarName: 'radar', fresh: true, intruderDistFromAnchorM: 0,
  });
  const firstShotS = (id: string, controlled: boolean): number | null => {
    const st = fighter(id, 5000);
    // Far out of range for eight seconds (so nothing else is still waiting), then inside it.
    for (let i = 0; i < 30 / DT; i++) {
      const near = i * DT >= 8;
      const target = { x: 0, y: st.pos.y + (near ? 9000 : 34_000), z: 5000 };
      const out = stepFighterAi(st, input({ playerPos: target, gciVector: controlled ? vector(target) : null }));
      if (out.launchMissile) return i * DT - 8;
    }
    return null;
  };
  it('holds a Soviet pilot under control until the order comes; on his own he still shoots', () => {
    const alone = firstShotS('mig-23mld', false)!;
    const told = firstShotS('mig-23mld', true)!;
    expect(alone).not.toBeNull();
    expect(told).toBeGreaterThanOrEqual(2.9);
  });
});

describe('the sweeping patrol', () => {
  const meanX = (id: string, toward: Vec3 | null): number => {
    const st = fighter(id, 6000);
    let sum = 0;
    let n = 0;
    for (let i = 0; i < 400 / 0.1; i++) {
      stepFighterAi(st, input({ dt: 0.1, hostilitiesOpen: false, sweepToward: toward, playerPos: { x: 400_000, y: 0, z: 100 } }));
      if (i * 0.1 > 200) { sum += st.pos.x; n++; }
    }
    return sum / n;
  };
  it('is the Su-27, which moves out toward the last report', () => {
    expect(fighterStyle('su-27s').sweeps).toBe(true);
    expect(fighterStyle('mig-29').sweeps).toBe(false);
    expect(meanX('su-27s', { x: -200_000, y: 0, z: 100 })).toBeLessThan(meanX('su-27s', null) - 20_000);
  });
});
