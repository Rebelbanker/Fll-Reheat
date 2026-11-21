import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  Rng, applyShell, attitudeFromEuler, firstPartHit, inField, leadAim, newDamageState, newGunState, segmentEntersBox, shellDamage, shellVsJet, slewToward, stepGun, stepShell,
  type GunContext, type JetPose, type Shell,
} from '../src/sim';
import { parseTarget } from '../src/data/targetLoader';
import { loadSpec } from './helpers';

// Build D1: the Bear's tail gun. Shells fly with drag and gravity; the gunner leads, aims badly at first and better after a few seconds;
// a hit hurts the part it bursts in and its neighbours. The hit rates here are what the numbers in target.json were tuned to.
// Build D2: the gunner is radar-aimed and slow. He needs a few seconds to lock a jet, his computer smooths the jet's velocity so a manoeuvre
// fools his lead, and his turret slews at a limited rate; a jet closing fast or jinking is far harder to hit than one sitting steady behind him.

const bear = parseTarget(JSON.parse(readFileSync(new URL('../content/targets/tu-95/target.json', import.meta.url), 'utf8')), 'tu-95');
const spec = loadSpec();
const gun = bear.gun!;
const level = attitudeFromEuler(0, 0, 0);

/** The Bear flies north at 100 m/s; the jet follows `range` metres behind the muzzle, same speed (plus `closing`), and may weave sideways. */
function shoot(o: { range: number; seed: number; burstS?: number; settledS?: number; closing?: number; weaveMs?: number; jetQ?: typeof level; offsetX?: number }) {
  const rng = new Rng(o.seed);
  const gs = newGunState(gun);
  gs.trackS = o.settledS ?? 8;
  const bearPos = { x: 0, y: 0, z: 3000 };
  const bearVel = { x: 0, y: 100, z: 0 };
  let jet: JetPose = { pos: { x: o.offsetX ?? 0, y: -23 - o.range, z: 2999.7 }, vel: { x: 0, y: 100 + (o.closing ?? 0), z: 0 }, q: o.jetQ ?? level };
  const st = newDamageState(spec.damage!);
  const shells: Shell[] = [];
  let hits = 0;
  let fired = 0;
  let bursts = 0;
  const dt = 0.01;
  const burstS = o.burstS ?? 2;
  for (let t = 0; t < burstS + 4; t += dt) {
    const prev = jet;
    const vx = (o.weaveMs ?? 0) * Math.sin(t * 0.8);
    jet = { pos: { x: jet.pos.x + vx * dt, y: jet.pos.y + jet.vel.y * dt, z: jet.pos.z }, vel: { x: vx, y: jet.vel.y, z: 0 }, q: jet.q };
    bearPos.y += bearVel.y * dt;
    if (t < burstS) {
      const r = stepGun(gun, gs, { pos: bearPos, vel: bearVel, q: level, targetPos: jet.pos, targetVel: jet.vel, crewAlive: true, losClear: true }, dt, rng);
      fired += r.shells.length;
      if (r.burstStarted) bursts++;
      shells.push(...r.shells);
    }
    for (let i = shells.length - 1; i >= 0; i--) {
      const s = shells[i]!;
      stepShell(s, dt);
      const h = shellVsJet(s, prev, jet, spec.damage!);
      if (h) {
        hits++;
        applyShell(gun, spec.damage!, st, h.entryBody, h.dirBody, h.relSpeed, s.incendiary, rng);
        shells.splice(i, 1);
      } else if (s.ageS > 5) shells.splice(i, 1);
    }
  }
  return { hits, fired, bursts, st };
}
function average(o: Omit<Parameters<typeof shoot>[0], 'seed'>, n = 16): { hits: number; fired: number; killed: number; damage: number } {
  let hits = 0, fired = 0, killed = 0, damage = 0;
  for (let seed = 1; seed <= n; seed++) {
    const r = shoot({ ...o, seed });
    hits += r.hits;
    fired += r.fired;
    if (r.st.destroyed) killed++;
    damage += Object.values(r.st.parts).reduce((a, p) => a + (p.maxHp - p.hp), 0);
  }
  return { hits: hits / n, fired: fired / n, killed: killed / n, damage: damage / n };
}

describe('the tail gun file', () => {
  it('loads with its numbers: AM-23 rate and muzzle speed, two barrels, a gunner who is a damage part', () => {
    expect(gun.barrels).toBe(2);
    expect(gun.muzzleMs).toBe(710);
    expect(gun.roundsPerMinPerBarrel).toBe(1250);
    expect(bear.damage!.parts.find((p) => p.id === gun.crewPart)!.kind).toBe('crew');
  });

  it('refuses a gun whose gunner is not a crew part', () => {
    const raw = JSON.parse(readFileSync(new URL('../content/targets/tu-95/target.json', import.meta.url), 'utf8'));
    raw.gun.crewPart = 'fin';
    expect(() => parseTarget(raw, 'broken')).toThrow(/crewPart/);
  });
});

describe('shells', () => {
  it('slow down and fall: about two thirds of the speed left after a kilometre, and a drop of some metres', () => {
    const s: Shell = { pos: { x: 0, y: 0, z: 1000 }, prevPos: { x: 0, y: 0, z: 1000 }, vel: { x: 0, y: 710, z: 0 }, ageS: 0, tracer: false, incendiary: false, by: '' };
    while (s.pos.y < 1000) stepShell(s, 0.001);
    const v = Math.hypot(s.vel.y, s.vel.z);
    expect(v / 710).toBeGreaterThan(0.6);
    expect(v / 710).toBeLessThan(0.7);
    expect(s.ageS).toBeGreaterThan(1.4);
    expect(s.ageS).toBeLessThan(1.9);
    expect(1000 - s.pos.z).toBeGreaterThan(8);
    expect(1000 - s.pos.z).toBeLessThan(18);
  });

  it('are found against a box along the whole step, however fast they move', () => {
    const box: [[number, number, number], [number, number, number]] = [[-1, -0.5, -0.5], [1, 0.5, 0.5]];
    expect(segmentEntersBox({ x: -10, y: 0, z: 0 }, { x: 10, y: 0, z: 0 }, box)).toBeCloseTo(0.45, 6);
    expect(segmentEntersBox({ x: -10, y: 2, z: 0 }, { x: 10, y: 2, z: 0 }, box)).toBeNull();
    expect(segmentEntersBox({ x: 0, y: 0, z: 0 }, { x: 5, y: 0, z: 0 }, box)).toBe(0);
    const part = firstPartHit(spec.damage!, { x: -30, y: 0, z: 0.3 }, { x: 30, y: 0, z: 0.3 });
    expect(part).not.toBeNull();
  });

  it('a hit shares its damage among the parts at the burst, counting a system inside the skin double', () => {
    const dmg = spec.damage!;
    // Straight into the rear fuselage at the left engine, from behind.
    const parts = shellDamage(gun, dmg, { x: -13.5, y: -0.7, z: 0.7 }, { x: 1, y: 0, z: 0 }, 650);
    const ids = parts.map((p) => p.partId);
    expect(ids).toContain('engine-l');
    expect(ids).toContain('fuselage-rear');
    const total = parts.reduce((a, p) => a + p.points, 0);
    // Energy 0.5 x 0.2 x 650^2 = 42 kJ, so 0.3 x 42 + 18 = about 31 points.
    expect(total).toBeGreaterThan(28);
    expect(total).toBeLessThan(35);
    expect(parts[0]!.partId).toBe('engine-l');
  });
});

describe('the gunner', () => {
  const ctx = (over: Partial<GunContext> = {}): GunContext => ({
    pos: { x: 0, y: 0, z: 3000 }, vel: { x: 0, y: 100, z: 0 }, q: level, targetPos: { x: 0, y: -800, z: 3000 }, targetVel: { x: 0, y: 100, z: 0 }, crewAlive: true, losClear: true, ...over,
  });

  it('only sees what is in his cone behind the tail and inside his range', () => {
    expect(inField(gun, ctx())).not.toBeNull();
    expect(inField(gun, ctx({ targetPos: { x: 0, y: 800, z: 3000 } }))).toBeNull(); // ahead of the Bear
    expect(inField(gun, ctx({ targetPos: { x: 900, y: -100, z: 3000 } }))).toBeNull(); // off to the side
    expect(inField(gun, ctx({ targetPos: { x: 0, y: -2500, z: 3000 } }))).toBeNull(); // too far
    expect(inField(gun, ctx({ targetPos: { x: 500, y: -400, z: 3000 } }))).not.toBeNull(); // about 51 degrees off: inside
  });

  it('opens fire in bursts with pauses, using up ammunition, and stops when the crew is dead or the ground is in the way', () => {
    const rng = new Rng(4);
    const gs = newGunState(gun);
    let fired = 0;
    let bursts = 0;
    let firingSteps = 0;
    for (let i = 0; i < 2000; i++) {
      const r = stepGun(gun, gs, ctx(), 0.01, rng);
      fired += r.shells.length;
      if (r.burstStarted) bursts++;
      if (gs.firing) firingSteps++;
    }
    expect(bursts).toBeGreaterThanOrEqual(5);
    expect(firingSteps).toBeGreaterThan(600);
    expect(firingSteps).toBeLessThan(1500); // pauses between bursts
    expect(fired).toBe(gun.ammoRounds - gs.ammo);
    expect(fired / (firingSteps / 100)).toBeGreaterThan(38); // two barrels at 1,250 a minute: 41 a second
    expect(fired / (firingSteps / 100)).toBeLessThan(44);
    const dead = newGunState(gun);
    let n = 0;
    for (let i = 0; i < 500; i++) n += stepGun(gun, dead, ctx({ crewAlive: false }), 0.01, rng).shells.length;
    expect(n).toBe(0);
    const blind = newGunState(gun);
    for (let i = 0; i < 500; i++) n += stepGun(gun, blind, ctx({ losClear: false }), 0.01, rng).shells.length;
    expect(n).toBe(0);
  });

  it('runs out of ammunition', () => {
    const rng = new Rng(2);
    const gs = newGunState(gun);
    for (let i = 0; i < 60000; i++) stepGun(gun, gs, ctx(), 0.01, rng);
    expect(gs.ammo).toBe(0);
    expect(gs.shot).toBe(gun.ammoRounds);
  });

  it('aims ahead of a crossing target and above a distant one (lead and drop)', () => {
    const lead = leadAim(gun, ctx({ targetPos: { x: 0, y: -800, z: 3000 }, targetVel: { x: 80, y: 100, z: 0 } }));
    const none = leadAim(gun, ctx({ targetPos: { x: 0, y: -800, z: 3000 }, targetVel: { x: 0, y: 100, z: 0 } }));
    expect(lead.dir.x).toBeGreaterThan(none.dir.x + 0.01); // leads toward where the jet is going (east)
    expect(none.dir.z).toBeGreaterThan(0); // aims up to cancel the drop
    expect(none.flightS).toBeGreaterThan(1.0);
    expect(none.flightS).toBeLessThan(1.5);
  });
});

describe('what the gun does to a TSR-2 chasing a Bear (hit rates the numbers were tuned to)', { timeout: 40000 }, () => {
  it('a burst at 1 km seldom hits a steady jet: a round or two, some damage, no kill', () => {
    const a = average({ range: 1000 });
    expect(a.hits).toBeGreaterThan(0.3);
    expect(a.hits).toBeLessThan(3);
    expect(a.damage).toBeGreaterThan(8);
    expect(a.killed).toBeLessThan(0.05);
  });

  it('at 300 m a steady jet is hit hard: many rounds in one burst, and twelve seconds of it can destroy the jet', () => {
    const a = average({ range: 300 });
    expect(a.hits).toBeGreaterThan(5);
    expect(a.hits).toBeLessThan(16);
    expect(a.damage).toBeGreaterThan(120);
    expect(a.killed).toBeLessThan(0.15);
    const long = average({ range: 300, burstS: 12 }, 12);
    expect(long.hits).toBeGreaterThan(25);
    expect(long.killed).toBeGreaterThan(0);
  });

  it('hits fall steadily with range', () => {
    const r = [300, 600, 1000, 1500, 1800].map((range) => average({ range }, 10).hits);
    for (let i = 1; i < r.length; i++) expect(r[i]!).toBeLessThan(r[i - 1]!);
    expect(r[4]!).toBeLessThan(1);
  });

  it('a gunner who has only just found the jet hits far less than one who has tracked it', () => {
    const cold = average({ range: 1000, settledS: 0 });
    const warm = average({ range: 1000, settledS: 8 });
    expect(cold.hits).toBeLessThan(warm.hits * 0.5);
  });

  it('a jet that weaves sideways is much harder to hit', () => {
    const steady = average({ range: 1000 });
    const weaving = average({ range: 1000, weaveMs: 25 });
    expect(weaving.hits).toBeLessThan(steady.hits * 0.5);
  });

  it('nothing is hit from outside the field of fire: the gunner cannot see a jet far off to the side', () => {
    const rng = new Rng(1);
    const gs = newGunState(gun);
    let n = 0;
    for (let i = 0; i < 1000; i++) n += stepGun(gun, gs, { pos: { x: 0, y: 0, z: 3000 }, vel: { x: 0, y: 100, z: 0 }, q: level, targetPos: { x: 1000, y: 0, z: 3000 }, targetVel: { x: 0, y: 100, z: 0 }, crewAlive: true, losClear: true }, 0.01, rng).shells.length;
    expect(n).toBe(0);
  });
});

// ---- Build D2: radar lock, lag and a slow turret ----

describe('the gunner is radar-aimed and slow (Build D2)', () => {
  const ctx = (over: Partial<GunContext> = {}): GunContext => ({
    pos: { x: 0, y: 0, z: 3000 }, vel: { x: 0, y: 100, z: 0 }, q: level, targetPos: { x: 0, y: -1500, z: 3000 }, targetVel: { x: 0, y: 100, z: 0 }, crewAlive: true, losClear: true, ...over,
  });
  const g = gun.gunner;

  it('takes between lockMinS and lockMaxS to open fire on a jet he has only just picked up, even a close and steady one', () => {
    for (let seed = 1; seed <= 12; seed++) {
      const rng = new Rng(seed);
      const gs = newGunState(gun);
      let t = 0;
      let first = -1;
      while (t < 12 && first < 0) {
        if (stepGun(gun, gs, ctx(), 0.01, rng).shells.length > 0) first = t;
        t += 0.01;
      }
      expect(first).toBeGreaterThan(g.lockMinS - 0.02);
      expect(first).toBeLessThan(g.lockMaxS + 0.3);
    }
  });

  it('does not follow a jet beyond his radar range, and a jet inside radar range but outside gun range is tracked but not shot at', () => {
    const rng = new Rng(3);
    const far = newGunState(gun);
    for (let i = 0; i < 1500; i++) stepGun(gun, far, ctx({ targetPos: { x: 0, y: -(g.trackRangeM + 200), z: 3000 } }), 0.01, rng);
    expect(far.trackS).toBe(0);
    const mid = newGunState(gun);
    let shells = 0;
    for (let i = 0; i < 1500; i++) shells += stepGun(gun, mid, ctx({ targetPos: { x: 0, y: -(gun.engageRangeM + 200), z: 3000 } }), 0.01, rng).shells.length;
    expect(mid.trackS).toBeGreaterThan(14);
    expect(shells).toBe(0);
  });

  it('smooths the jet\'s velocity: a sudden turn reaches his lead late, about velTauS to get two thirds of the way', () => {
    const rng = new Rng(5);
    const gs = newGunState(gun);
    gs.trackS = 8;
    const steady = ctx();
    for (let i = 0; i < 100; i++) stepGun(gun, gs, steady, 0.01, rng);
    expect(gs.estVel!.x).toBeCloseTo(0, 1);
    const turned = ctx({ targetVel: { x: 60, y: 100, z: 0 } });
    for (let i = 0; i < Math.round(g.velTauS * 100); i++) stepGun(gun, gs, turned, 0.01, rng);
    expect(gs.estVel!.x).toBeGreaterThan(60 * 0.55);
    expect(gs.estVel!.x).toBeLessThan(60 * 0.72);
    for (let i = 0; i < 1000; i++) stepGun(gun, gs, turned, 0.01, rng);
    expect(gs.estVel!.x).toBeGreaterThan(59);
  });

  it('swings the turret no faster than slewDegS, and the barrels settle on the jet after a couple of seconds', () => {
    const from = { x: -1, y: 0, z: 0 };
    const toDeg = 50;
    const to = { x: -Math.cos((toDeg * Math.PI) / 180), y: Math.sin((toDeg * Math.PI) / 180), z: 0 };
    const rate = (g.slewDegS * Math.PI) / 180;
    let p = from;
    for (let i = 0; i < 30; i++) p = slewToward(p, to, 0.01, rate, g.servoTauS);
    const movedDeg = (Math.acos(Math.max(-1, Math.min(1, p.x * from.x + p.y * from.y + p.z * from.z))) * 180) / Math.PI;
    expect(movedDeg).toBeGreaterThan(1);
    expect(movedDeg).toBeLessThan(g.slewDegS * 0.3 + 0.5);
    for (let i = 0; i < 300; i++) p = slewToward(p, to, 0.01, rate, g.servoTauS);
    const leftDeg = (Math.acos(Math.max(-1, Math.min(1, p.x * to.x + p.y * to.y + p.z * to.z))) * 180) / Math.PI;
    expect(leftDeg).toBeLessThan(0.5);
  });

  it('loses the lock when the jet is out of his field for more than a second, and has to start again', () => {
    const rng = new Rng(7);
    const gs = newGunState(gun);
    let shells = 0;
    for (let i = 0; i < 1200; i++) shells += stepGun(gun, gs, ctx(), 0.01, rng).shells.length;
    expect(shells).toBeGreaterThan(0); // locked and firing
    for (let i = 0; i < 150; i++) stepGun(gun, gs, ctx({ targetPos: { x: 2000, y: 0, z: 3000 } }), 0.01, rng); // away for 1.5 s
    expect(gs.trackS).toBe(0);
    let first = -1;
    for (let i = 0; i < 1200 && first < 0; i++) if (stepGun(gun, gs, ctx(), 0.01, rng).shells.length > 0) first = i / 100;
    expect(first).toBeGreaterThan(g.lockMinS - 0.02);
  });
});

/** A whole pass: the jet starts `startM` behind the Bear and closes at `closing` m/s on a straight line, jinking sideways with `latG` g (reversing every 1.5 s). */
function pass(o: { seed: number; closing: number; startM?: number; latG?: number }) {
  const rng = new Rng(o.seed);
  const gs = newGunState(gun);
  const bearVel = { x: 0, y: 200, z: 0 };
  const bearPos = { x: 0, y: 0, z: 3000 };
  let jet: JetPose = { pos: { x: 0, y: -23 - (o.startM ?? 3000), z: 2999.7 }, vel: { x: 0, y: 200 + o.closing, z: 0 }, q: level };
  const st = newDamageState(spec.damage!);
  const shells: Shell[] = [];
  let hits = 0;
  let firstRangeM = -1;
  let vx = 0;
  const dt = 0.01;
  for (let t = 0; t < 14; t += dt) {
    const prev = jet;
    const rangeNow = -(jet.pos.y - bearPos.y) - 23;
    if (rangeNow < 80) break; // the jet has flown past
    if (o.latG) vx += (Math.floor(t / 1.5) % 2 === 0 ? 1 : -1) * o.latG * 9.81 * dt;
    jet = { pos: { x: jet.pos.x + vx * dt, y: jet.pos.y + jet.vel.y * dt, z: jet.pos.z }, vel: { x: vx, y: jet.vel.y, z: 0 }, q: level };
    bearPos.y += bearVel.y * dt;
    const r = stepGun(gun, gs, { pos: bearPos, vel: bearVel, q: level, targetPos: jet.pos, targetVel: jet.vel, crewAlive: true, losClear: true }, dt, rng);
    if (r.shells.length && firstRangeM < 0) firstRangeM = rangeNow;
    shells.push(...r.shells);
    for (let i = shells.length - 1; i >= 0; i--) {
      const s = shells[i]!;
      stepShell(s, dt);
      const h = shellVsJet(s, prev, jet, spec.damage!);
      if (h) {
        hits++;
        applyShell(gun, spec.damage!, st, h.entryBody, h.dirBody, h.relSpeed, s.incendiary, rng);
        shells.splice(i, 1);
      } else if (s.ageS > 5) shells.splice(i, 1);
    }
  }
  return { hits, firstRangeM };
}
function passes(o: Omit<Parameters<typeof pass>[0], 'seed'>, n = 24): { hits: number; anyHit: number; firstRangeM: number } {
  let hits = 0, any = 0, first = 0, nf = 0;
  for (let seed = 1; seed <= n; seed++) {
    const r = pass({ ...o, seed });
    hits += r.hits;
    if (r.hits > 0) any++;
    if (r.firstRangeM >= 0) { first += r.firstRangeM; nf++; }
  }
  return { hits: hits / n, anyHit: any / n, firstRangeM: nf ? first / nf : -1 };
}

describe('a fast pass at the Bear (Build D2: why a jet closing at Mach 1 is not shot to pieces at once)', { timeout: 60000 }, () => {
  it('at Mach 1 closure the gunner lock takes up most of the approach: his first round leaves under a kilometre and a half out, and he gets a few hits at most', () => {
    const a = passes({ closing: 340 });
    expect(a.firstRangeM).toBeGreaterThan(0);
    expect(a.firstRangeM).toBeLessThan(1500);
    expect(a.hits).toBeGreaterThan(0.5);
    expect(a.hits).toBeLessThan(6);
  });

  it('a jet that jinks while closing at Mach 1 is almost never hit: his lead is wrong and his turret behind', () => {
    const steady = passes({ closing: 340 });
    const gentle = passes({ closing: 340, latG: 1 });
    const hard = passes({ closing: 340, latG: 3 });
    expect(gentle.hits).toBeLessThan(steady.hits * 0.3);
    expect(gentle.anyHit).toBeLessThan(0.35);
    expect(hard.hits).toBeLessThan(0.5);
    expect(hard.anyHit).toBeLessThan(0.2);
  });

  it('a slow chase gives him more time and more hits than a fast pass', () => {
    const slow = passes({ closing: 150, startM: 2400 });
    const fast = passes({ closing: 340 });
    expect(slow.hits).toBeGreaterThan(fast.hits);
  });
});
