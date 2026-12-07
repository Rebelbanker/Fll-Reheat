import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  Engagement, Rng, applyBurst, attitudeFromEuler, blankObject, blastKpa, expectedFragments, heatAimPoint, flightSpecOf, fragmentSpeed, maxTurnAccel, newDamageState, newMissileFlight,
  racetrackState, stepMissileFlight, tasFromKias, trackLength, turnRadius, type CombatEvent, type DamageSpec, type LosTerrain, type Racetrack, type SimState, type Vec3,
} from '../src/sim';
import { weaponLibrary } from '../src/data/weapons';
import { parseTarget } from '../src/data/targetLoader';
import { resolveLoadout } from '../src/sim/weapons';
import { loadSpec } from './helpers';

// Build W3: the Sidewinder flies, steers, fuzes and damages; the Bear flies its racetrack and comes apart part by part.

const weapons = weaponLibrary();
const aim9 = weapons.get('aim-9l')!;
const rear = weapons.get('aim-9-rear-test')!;
const bear = parseTarget(JSON.parse(readFileSync(new URL('../content/targets/tu-95/target.json', import.meta.url), 'utf8')), 'tu-95');
const spec = loadSpec();

describe('the Tu-95 target file', () => {
  it('loads, with damage boxes, four engines and its radar cross section from the model', () => {
    expect(bear.kind).toBe('bomber');
    expect(bear.damage!.parts.filter((p) => p.kind === 'engine')).toHaveLength(4);
    expect(bear.enginesM).toHaveLength(4);
    expect(bear.heightsFt).toEqual([1000, 10000, 25000, 35000]);
    const level = bear.signatures.radar.tables[0]!.m2[1]!;
    expect(level[3]!).toBeGreaterThan(level[0]! * 0.9); // side-on is the biggest echo
  });

  it('refuses a damage part with no hit points', () => {
    const raw = JSON.parse(readFileSync(new URL('../content/targets/tu-95/target.json', import.meta.url), 'utf8'));
    delete raw.damage.parts.find((p: { kind: string }) => p.kind === 'engine').hp;
    expect(() => parseTarget(raw, 'broken')).toThrow(/needs its own "hp"/);
  });
});

describe('where a heat-seeker steers', () => {
  const engines = bear.enginesM!.map(([x, y, z]) => ({ x, y, z }));
  const target = { ...blankObject('bear', bear.signatures, { x: 0, y: 0, z: 3000 }), hotSpotsBody: engines };
  // The Bear flies north (identity attitude: body forward = world x here); the seeker is behind it.
  it('far off it sees the middle of the four engines; close in it settles on one engine and stays on it', () => {
    const centre = engines.reduce((a, e) => ({ x: a.x + e.x / 4, y: a.y + e.y / 4, z: a.z + e.z / 4 }), { x: 0, y: 0, z: 0 });
    const far = heatAimPoint(aim9.seeker!, { x: -3000, y: 0, z: 3000 }, target);
    expect(Math.hypot(far.x - centre.x, far.y - centre.y, far.z - 3000 - centre.z)).toBeLessThan(1e-6);
    const from = { x: -300, y: 0.5, z: 3000 };
    const near = heatAimPoint(aim9.seeker!, from, target, { x: 1, y: 0, z: 0 });
    expect(engines.some((e) => Math.abs(near.y - e.y) < 1e-6 && Math.abs(Math.abs(e.y) - 5.55) < 0.01)).toBe(true); // an inner engine
    const again = heatAimPoint(aim9.seeker!, from, target, { x: near.x - from.x, y: near.y - from.y, z: near.z - from.z });
    expect(again).toEqual(near);
  });
  it('an object with no engine positions is steered for at its middle', () => {
    const plain = blankObject('plain', bear.signatures, { x: 5, y: 6, z: 7 });
    expect(heatAimPoint(aim9.seeker!, { x: 0, y: 0, z: 0 }, plain)).toEqual({ x: 5, y: 6, z: 7 });
  });
});

describe('target flight', () => {
  it('turns 200 knots indicated into the right true speed at each height', () => {
    expect(tasFromKias(200, 0)).toBeCloseTo(102.9, 0);
    expect(tasFromKias(200, 10000 * 0.3048) / 0.514444).toBeGreaterThan(225);
    expect(tasFromKias(200, 35000 * 0.3048) / 0.514444).toBeGreaterThan(330);
    expect(tasFromKias(200, 35000 * 0.3048) / 0.514444).toBeLessThan(365);
  });

  it('flies a racetrack with no jumps, level, turning the way it banks', () => {
    const sp = 150;
    const r: Racetrack = { px: 0, py: 0, headingRad: Math.PI / 2, legM: 20000, turnRadiusM: turnRadius(sp), z: 3000, right: true };
    const L = trackLength(r);
    let prev = racetrackState(r, 0, sp).pos;
    let worst = 0;
    for (let s = 1; s <= L; s += 1) {
      const p = racetrackState(r, s, sp).pos;
      worst = Math.max(worst, Math.hypot(p.x - prev.x, p.y - prev.y));
      expect(p.z).toBe(3000);
      prev = p;
    }
    expect(worst).toBeLessThan(1.001);
    const end = racetrackState(r, L - 0.5, sp).pos;
    const start = racetrackState(r, 0, sp).pos;
    expect(Math.hypot(end.x - start.x, end.y - start.y)).toBeLessThan(1);
    // The first leg crosses the middle point heading east; the right turn takes it south of the first leg.
    expect(racetrackState(r, r.legM / 2, sp).pos.x).toBeCloseTo(0, 6);
    expect(racetrackState(r, r.legM + (Math.PI * r.turnRadiusM) / 2, sp).pos.y).toBeLessThan(-r.turnRadiusM * 0.9);
  });
});

describe('Sidewinder flight model', () => {
  const fs = flightSpecOf(aim9);
  it('reaches about Mach 2.5 low down from a 250 m/s launch and burns out after 5 s', () => {
    const st = newMissileFlight(fs, { x: 0, y: 0, z: 300 }, { x: 0, y: 250, z: 0 });
    let peak = 0;
    for (let i = 0; i < 1000; i++) {
      stepMissileFlight(fs, st, { x: 0, y: 0, z: 9.80665 }, { x: 0, y: 0, z: 0 }, 0.01);
      peak = Math.max(peak, st.mach);
    }
    expect(peak).toBeGreaterThan(2.2);
    expect(peak).toBeLessThan(2.8);
    expect(st.motorOn).toBe(false);
    expect(st.massKg).toBeCloseTo(aim9.physical.massKg - aim9.motor!.propellantKg, 3);
  });

  it('can pull 30 g low and fast but only about 10 g high up, and turning bleeds its speed', () => {
    const low = newMissileFlight(fs, { x: 0, y: 0, z: 300 }, { x: 0, y: 700, z: 0 });
    const high = newMissileFlight(fs, { x: 0, y: 0, z: 11000 }, { x: 0, y: 530, z: 0 });
    expect(maxTurnAccel(fs, low) / 9.80665).toBeCloseTo(30, 0);
    expect(maxTurnAccel(fs, high) / 9.80665).toBeLessThan(13);
    const straight = newMissileFlight(fs, { x: 0, y: 0, z: 3000 }, { x: 0, y: 600, z: 0 });
    const turning = newMissileFlight(fs, { x: 0, y: 0, z: 3000 }, { x: 0, y: 600, z: 0 });
    straight.t = turning.t = 10; // motor out
    straight.massKg = turning.massKg = fs.launchMassKg - fs.propellantKg;
    for (let i = 0; i < 300; i++) {
      stepMissileFlight(fs, straight, { x: 0, y: 0, z: 9.80665 }, { x: 0, y: 0, z: 0 }, 0.01);
      stepMissileFlight(fs, turning, { x: 250, y: 0, z: 9.80665 }, { x: 0, y: 0, z: 0 }, 0.01);
    }
    expect(turning.speedMs).toBeLessThan(straight.speedMs - 40);
  });
});

describe('damage by part', () => {
  const w = aim9.warhead!;
  const fighter: DamageSpec = {
    pointsPerM3: 4,
    parts: [
      { id: 'fuselage', name: 'fuselage', kind: 'structure', box: [[-4, -1, -1], [4, 1, 1]], structuralFactor: 1, onDestroyed: 'kill' },
      { id: 'wing-l', name: 'left wing', kind: 'structure', box: [[-2, -5, -0.2], [1, -1, 0.2]], structuralFactor: 1, onDestroyed: 'kill' },
      { id: 'wing-r', name: 'right wing', kind: 'structure', box: [[-2, 1, -0.2], [1, 5, 0.2]], structuralFactor: 1, onDestroyed: 'kill' },
      { id: 'engine', name: 'engine', kind: 'engine', box: [[-4, -0.6, -0.6], [-1, 0.6, 0.6]], hp: 40, onDestroyed: 'engine-out', engine: 0 },
    ],
    minEnginesRunning: 1,
  };

  it('blast falls off fast with distance; fragments slow down in the air', () => {
    expect(blastKpa(2, 4)).toBeGreaterThan(500);
    expect(blastKpa(8, 4)).toBeLessThan(40);
    expect(fragmentSpeed(w, 10, 1.225)).toBeLessThan(w.fragments.speedMs);
    expect(fragmentSpeed(w, 10, 0.4)).toBeGreaterThan(fragmentSpeed(w, 10, 1.225));
  });

  it('fragments fly in a belt: a part square to the warhead takes many, one straight ahead takes none', () => {
    const side = expectedFragments(w, fighter.parts[0]!, { x: 0, y: 5, z: 0 }, { x: 1, y: 0, z: 0 });
    const ahead = expectedFragments(w, fighter.parts[0]!, { x: -12, y: 0, z: 0 }, { x: 1, y: 0, z: 0 });
    expect(side).toBeGreaterThan(50);
    expect(ahead).toBe(0);
  });

  it('a Sidewinder going off 5 m from a fighter-sized aircraft almost always destroys it; 25 m away it only scratches it', () => {
    let kills = 0;
    let farKills = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const st = newDamageState(fighter);
      if (applyBurst(fighter, st, w, { x: 0, y: 0, z: 5 }, { x: 1, y: 0, z: 0 }, 1.0, new Rng(seed)).killedNow) kills++;
      const far = newDamageState(fighter);
      if (applyBurst(fighter, far, w, { x: 0, y: 0, z: 25 }, { x: 1, y: 0, z: 0 }, 1.0, new Rng(seed)).killedNow) farKills++;
    }
    expect(kills).toBeGreaterThanOrEqual(36);
    expect(farKills).toBeLessThanOrEqual(10);
  });

  it('a fast-moving warhead throws its fragment belt forwards: a part just ahead takes more, one square to it takes fewer', () => {
    const part = (x: number) => ({ id: 'p', name: 'p', kind: 'structure' as const, box: [[x - 0.5, 2.5, -0.5], [x + 0.5, 3.5, 0.5]] as [[number, number, number], [number, number, number]], onDestroyed: 'none' as const });
    const axis = { x: 1, y: 0, z: 0 };
    const square = part(0);
    const ahead = part(3 * Math.tan((25 * Math.PI) / 180));
    expect(expectedFragments(w, square, { x: 0, y: 0, z: 0 }, axis, 900)).toBeLessThan(expectedFragments(w, square, { x: 0, y: 0, z: 0 }, axis, 0));
    expect(expectedFragments(w, ahead, { x: 0, y: 0, z: 0 }, axis, 900)).toBeGreaterThan(expectedFragments(w, ahead, { x: 0, y: 0, z: 0 }, axis, 0));
  });

  it('losing the tail cone and gunner or half the tailplane does not bring a Bear down by itself', () => {
    const d = bear.damage!;
    for (const id of ['tail-cone', 'crew-tail', 'tailplane-l', 'tailplane-r']) expect(d.parts.find((p) => p.id === id)!.onDestroyed, id).toBe('none');
    // A typical shot from dead astern: the fuze fires 1.7 m below the trailing edge of a tailplane, closing at 450 m/s.
    let tailHurt = 0;
    let downed = 0;
    for (let seed = 1; seed <= 20; seed++) {
      const st = newDamageState(d);
      const r = applyBurst(d, st, w, { x: -23.1, y: -3.7, z: 0.4 }, { x: 1, y: 0, z: 0 }, 0.9, new Rng(seed), null, 450);
      if (r.hits.some((h) => /tail/.test(h.partId))) tailHurt++;
      if (st.destroyed) downed++;
    }
    expect(tailHurt).toBe(20);
    expect(downed).toBeLessThanOrEqual(2);
  });

  it('a Sidewinder bursting beside a Bear engine wrecks that engine but rarely brings the Bear down by itself', () => {
    const d = bear.damage!;
    let engineGone = 0;
    let downed = 0;
    for (let seed = 1; seed <= 40; seed++) {
      const st = newDamageState(d);
      // 5 m below the left outer engine, passing from behind.
      applyBurst(d, st, w, { x: 4, y: -10.6, z: 5 }, { x: 1, y: 0, z: 0 }, 0.6, new Rng(seed));
      if (st.parts['engine-lo']!.destroyed) engineGone++;
      if (st.destroyed) downed++;
    }
    expect(engineGone).toBeGreaterThanOrEqual(25);
    expect(downed).toBeLessThanOrEqual(20);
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

  it('locks a Bear head-on at a shorter range (only its plume and skin show) and still hits', () => {
    const z = 6000;
    const player = stubPlayer({ x: 0, y: -16000, z }, 0, 250);
    const track: Racetrack = { px: 0, py: 0, headingRad: Math.PI, legM: 200000, turnRadiusM: 8000, z, right: true };
    const r = run({ player, track, maxS: 60 });
    expect(r.lockedAtM).toBeLessThan(9000);
    expect(r.lockedAtM).toBeGreaterThan(3000);
    expect(r.events.some((e) => e.kind === 'burst')).toBe(true);
  });

  it('the rear-aspect test missile cannot lock a Bear head-on, even at 3 km', () => {
    const z = 6000;
    const player = stubPlayer({ x: 0, y: -12000, z }, 0, 250);
    const track: Racetrack = { px: 0, py: 0, headingRad: Math.PI, legM: 200000, turnRadiusM: 8000, z, right: true };
    const r = run({ player, track, weapon: 'aim-9-rear-test', maxS: 26, fireWhen: () => false });
    expect(r.lockedAtM).toBe(Infinity);
    expect(r.eng.b.range('me', r.t.id)).toBeLessThan(3000);
  });

  it('a shot towards the sun is pulled onto the sun and misses', () => {
    const z = 6000;
    const player = stubPlayer({ x: 0, y: -9000, z }, 0, 250);
    // The Bear angles away to the north-east, so a missile that stops steering at it flies past.
    const track: Racetrack = { px: 0, py: 0, headingRad: 0.6, legM: 200000, turnRadiusM: 8000, z, right: true };
    const sunDir = { x: 0, y: Math.cos(0.017), z: Math.sin(0.017) }; // low sun dead ahead, 1 degree above the Bear (inside the seeker's view)
    const r = run({ player, track, sunDir, fireWhen: (e) => e.rail?.state.mode === 'decoyed' || e.rail?.state.mode === 'tracking' });
    expect(r.fired).toBe(true);
    expect(r.modes[0]).toBe('decoyed');
    expect(r.events.some((e) => e.kind === 'miss')).toBe(true);
  });

  // A tall, thin hill beside the line of flight: the line of sight from the missile to a crossing Bear sweeps across it.
  const pillar = (cx: number, cy: number, radius: number): LosTerrain => ({ heightAt: (x, y) => (Math.hypot(x - cx, y - cy) < radius ? 9000 : 0), postM: 4 });

  it('a Bear hidden behind a hill for less than the seeker memory is found again and hit; hidden early in the flight for longer, it is lost and the missile misses', () => {
    const z = 3000;
    const make = () => stubPlayer({ x: 0, y: -6000, z }, 0, 250);
    const track: Racetrack = { px: 0, py: 0, headingRad: Math.PI / 2, legM: 200000, turnRadiusM: 8000, z, right: true };
    // First a clear shot to see where the line of sight goes, then hills placed on it.
    const clear = run({ player: make(), track, fireWhen: (e) => e.rail?.state.mode === 'tracking' && e.b.range('me', e.targets[0]!.id) < 6200 });
    expect(clear.events.some((e) => e.kind === 'burst')).toBe(true);
    // The line of sight sweeps east across the point (354, -1121) at about 110 m/s, half a kilometre clear of the missile's own path.
    // A narrow hill there (40 m across) hides the Bear for about 0.4 s: a short blink.
    const small = run({ player: make(), track, los: pillar(354, -1121, 20), fireWhen: (e) => e.rail?.state.mode === 'tracking' && e.b.range('me', e.targets[0]!.id) < 6200 });
    // A wide hill (400 m across) near the Bear's side hides it from about 0.4 s after launch until about 4 s: the missile loses it before it has
    // turned to lead the Bear, flies on straight, and the Bear never comes back into the seeker's held view. (A missile already on a collision
    // course would see the target reappear where it left and could lock it again by chance; that is allowed.)
    const big = run({ player: make(), track, los: pillar(250, -400, 200), fireWhen: (e) => e.rail?.state.mode === 'tracking' });
    expect(small.fired && big.fired).toBe(true);
    expect(big.modes).toContain('memory');
    expect(big.modes[big.modes.length - 1]).toBe('lost');
    expect(big.events.some((e) => e.kind === 'burst')).toBe(false);
    expect(small.modes).toContain('memory');
    expect(small.modes.slice(small.modes.indexOf('memory'))).toContain('tracking');
    expect(small.events.some((e) => e.kind === 'burst')).toBe(true);
  });
});
