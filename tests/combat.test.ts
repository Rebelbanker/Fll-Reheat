import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  Engagement, Rng, applyBurst, attitudeFromEuler, blastKpa, newDamageState,
  type CombatEvent, type LosTerrain, type Racetrack, type SimState, type Vec3,
} from '../src/sim';
import { weaponLibrary } from '../src/data/weapons';
import { parseTarget } from '../src/data/targetLoader';
import { resolveLoadout } from '../src/sim/weapons';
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
});
