import { describe, expect, it } from 'vitest';
import {
  RIPPLE_COUNTS, Rng, Strike, atmosphere, attitudeFromEuler, bombCd, buildRange, burstOnGround, flatWorld, forecastImpact, parseGroundTypes, parseRange, resolveLoadout, pickLoadout,
  stepBomb, type BombState, type CarriedStore, type GroundTarget, type StrikeEvent, type StrikePlayer, type Vec3,
} from '../src/sim';
import { weaponLibrary } from '../src/data/weapons';
import { buildGroundRange, groundContent } from '../src/data/ground';
import { loadSpec, loadWorld } from './helpers';

// Build W1: bombs fall, fuzes arm, bursts hurt ground targets, and the bomber's switches work.

const spec = loadSpec();
const weapons = weaponLibrary();
const mc = weapons.get('mc-1000')!;
const ret = weapons.get('mc-1000-ret')!;
const KT = 0.514444;
const still = () => ({ x: 0, y: 0, z: 0 });

const fallFrom = (w: typeof mc, heightM: number, speedMs: number, wind: Vec3 = { x: 0, y: 0, z: 0 }) => {
  const st: BombState = { pos: { x: 0, y: 0, z: heightM }, vel: { x: 0, y: speedMs, z: 0 }, age: 0 };
  let t = 0;
  while (st.pos.z > 0 && t < 120) { stepBomb(st, w, 0.01, wind); t += 0.01; }
  return { st, t };
};

describe('bomb flight', () => {
  it('a plain 1000 lb bomb dropped from 150 m at 450 knots falls about 5.5 s and lands about 1.2 km ahead', () => {
    const { st, t } = fallFrom(mc, 150, 450 * KT);
    expect(t).toBeGreaterThan(5.2);
    expect(t).toBeLessThan(6);
    expect(st.pos.y).toBeGreaterThan(1050);
    expect(st.pos.y).toBeLessThan(1300);
  });

  it('the retarded tail opens after its deploy time and the bomb lands far short of a plain one', () => {
    const plain = fallFrom(mc, 100, 450 * KT);
    const braked = fallFrom(ret, 100, 450 * KT);
    expect(braked.st.pos.y).toBeLessThan(plain.st.pos.y * 0.6);
    expect(braked.st.pos.y).toBeGreaterThan(300);
    expect(braked.t).toBeGreaterThan(plain.t);
    // The drag coefficient jumps once the tail is open.
    expect(bombCd(ret, 0.5, 0.1)).toBeLessThan(0.4);
    expect(bombCd(ret, 0.5, 0.5)).toBeGreaterThan(2);
    expect(bombCd(mc, 0.5, 5)).toBeLessThan(0.4);
  });

  it('the wind moves a retarded bomb: a tail wind carries it further, a head wind brings it short, a side wind pushes it sideways', () => {
    const calm = fallFrom(ret, 300, 150).st.pos;
    const tail = fallFrom(ret, 300, 150, { x: 0, y: 20, z: 0 }).st.pos;
    const head = fallFrom(ret, 300, 150, { x: 0, y: -20, z: 0 }).st.pos;
    const side = fallFrom(ret, 300, 150, { x: 15, y: 0, z: 0 }).st.pos;
    expect(tail.y).toBeGreaterThan(calm.y + 20);
    expect(head.y).toBeLessThan(calm.y - 20);
    expect(side.x - calm.x).toBeGreaterThan(20);
  });

  it('the pipper forecast agrees with flying the bomb', () => {
    const ground = (x: number, y: number) => 20 + 0.01 * y;
    const f = forecastImpact(mc, { x: 0, y: 0, z: 400 }, { x: 0, y: 200, z: -10 }, ground, still)!;
    expect(f).not.toBeNull();
    const st: BombState = { pos: { x: 0, y: 0, z: 400 }, vel: { x: 0, y: 200, z: -10 }, age: 0 };
    while (st.pos.z > ground(st.pos.x, st.pos.y)) stepBomb(st, mc, 0.01, still());
    expect(Math.abs(f.pos.y - st.pos.y)).toBeLessThan(6);
    expect(Math.abs(f.pos.z - ground(f.pos.x, f.pos.y))).toBeLessThan(1e-6);
    expect(f.timeS).toBeGreaterThan(6);
    expect(forecastImpact(mc, { x: 0, y: 0, z: 100000 }, { x: 0, y: 0, z: 0 }, () => 0, still, 0, 0.5, 20)).toBeNull();
  });

  it('drag is higher near the ground than aloft, so it falls more slowly there', () => {
    expect(atmosphere(0).density).toBeGreaterThan(atmosphere(9000).density * 2.5);
  });
});

describe('ground targets and bursts', () => {
  const { types } = groundContent();
  const kind = (id: string) => types.find((t) => t.id === id)!;
  const place = (id: string, x = 0, y = 0, heading = 0): GroundTarget => ({ uid: `${id}-1`, type: kind(id), pos: { x, y, z: 0 }, headingRad: heading, damage: 0, destroyed: false });
  const warhead = mc.warhead!;

  const lethalRadius = (id: string, buried = false): number => {
    // Furthest distance (m) at which most of a hundred tries on fresh targets destroy it.
    let far = 0;
    for (let r = 2; r <= 120; r += 2) {
      let kills = 0;
      for (let i = 0; i < 40; i++) {
        const t = place(id);
        const res = burstOnGround(t, { x: 4 + r, y: 0, z: 0.3 }, warhead, 1.2, new Rng(100 + i), buried);
        if (res?.destroyedNow) kills++;
      }
      if (kills >= 20) far = r;
    }
    return far;
  };

  it('a 1000 lb bomb destroys a truck out to a few tens of metres, a tank only close, and a bunker only on top of it', () => {
    const truck = lethalRadius('truck');
    const tank = lethalRadius('tank');
    const bunker = lethalRadius('bunker');
    expect(truck).toBeGreaterThan(25);
    expect(truck).toBeLessThan(70);
    expect(tank).toBeGreaterThan(5);
    expect(tank).toBeLessThan(25);
    expect(bunker).toBeLessThan(15);
    expect(truck).toBeGreaterThan(tank);
    expect(tank).toBeGreaterThan(bunker - 1);
  });

  it('a delay fuze reaches further against a hard target and a plain one against a soft one', () => {
    expect(lethalRadius('bunker', true)).toBeGreaterThan(lethalRadius('bunker', false));
    expect(lethalRadius('truck', true)).toBeLessThan(lethalRadius('truck', false));
  });

  it('a bombing circle is never hurt, and a destroyed target is not hit again', () => {
    expect(burstOnGround(place('circle'), { x: 1, y: 0, z: 0 }, warhead, 1.2, new Rng(1), false)).toBeNull();
    const t = place('truck');
    expect(burstOnGround(t, { x: 3, y: 0, z: 0.3 }, warhead, 1.2, new Rng(1), false)!.destroyedNow).toBe(true);
    expect(burstOnGround(t, { x: 3, y: 0, z: 0.3 }, warhead, 1.2, new Rng(1), false)).toBeNull();
  });

  it('the range file puts every target on the ground, and the lava field there is land', () => {
    const world = loadWorld();
    const range = buildGroundRange(world.groundHeight);
    expect(range.length).toBe(groundContent().layout.entries.length);
    for (const t of range) expect(t.pos.z).toBeGreaterThan(5);
    expect(range.some((t) => t.type.scoring)).toBe(true);
  });

  it('refuses a broken ground target file with a plain message', () => {
    expect(() => parseGroundTypes({ types: [{ id: 'x', kind: 'wizard', sizeM: [1, 1, 1], killKpa: 1, presentedM2: 1 }] }, 'the file')).toThrow(/kind/);
    expect(() => parseRange({ id: 'r', centre: { x: 0, y: 0 }, entries: [{ type: 'ghost', dx: 0, dy: 0 }] }, types, 'the range')).toThrow(/ghost/);
  });
});

/** A strike system with a loadout on a flat world, and the events it raises. */
function setup(loadoutId: string, groundHeightM = 0) {
  const stores: CarriedStore[] = [...resolveLoadout(pickLoadout(spec, loadoutId)!, spec.stations!, weapons)];
  const events: StrikeEvent[] = [];
  const world = flatWorld(groundHeightM);
  const strike = new Strike({
    stores: () => stores,
    removeStore: (c) => { stores.splice(stores.indexOf(c), 1); },
    emit: (e) => events.push(e),
    groundAt: world.groundHeight,
    windAt: still,
    rng: new Rng(5),
  });
  strike.autoSelect();
  const player: StrikePlayer = { pos: { x: 0, y: 0, z: groundHeightM + 200 }, vel: { x: 0, y: 230, z: 0 }, q: attitudeFromEuler(0, 0, 0), omega: { x: 0, y: 0, z: 0 }, weightOnWheels: false };
  const run = (seconds: number, onStep?: (t: number) => void) => {
    for (let t = 0; t < seconds; t += 0.01) {
      player.pos.y += player.vel.y * 0.01;
      strike.step(0.01, player);
      onStep?.(t);
    }
  };
  return { strike, stores, events, player, run };
}

describe('the bomber switchboard', () => {
  it('starts with the first bomb type picked and says which are on board', () => {
    const { strike } = setup('strike-full');
    expect(strike.selectedId).toBe('mc-1000');
    expect(strike.bombsOnBoard()).toEqual([{ id: 'mc-1000', name: mc.name, count: 10, inBay: 6 }]);
    expect(setup('sidewinders').strike.selectedId).toBeNull();
  });

  it('refuses to release with the master arm safe, on the ground, or with nothing picked', () => {
    const a = setup('strike-full');
    a.strike.toggleMaster();
    expect(a.strike.pickle(a.player).message).toMatch(/SAFE/);
    const b = setup('strike-full');
    b.player.weightOnWheels = true;
    expect(b.strike.pickle(b.player).message).toMatch(/Weight on wheels/);
    const c = setup('sidewinders');
    expect(c.strike.pickle(c.player).message).toMatch(/No bomb selected/);
  });

  it('wing bombs go at once with the doors shut; a pylon bomb leaves outboard first and removes its weight from the jet', () => {
    const { strike, stores, events, run, player } = setup('strike-full');
    const r = strike.pickle(player);
    expect(r.ok).toBe(true);
    run(0.05);
    expect(strike.bayDoor).toBeLessThan(1); // the doors are opening for the bay bombs, but the first leaves from a wing now
    expect(stores.length).toBe(11);
    expect(events.find((e) => e.kind === 'bombRelease')).toMatchObject({ stationId: expect.stringMatching(/^pylon-/) });
    expect(strike.bombs[0]!.stationId).toMatch(/^pylon-[lr]o$/);
  });

  it('a ripple of four goes at the set interval, alternating sides', () => {
    const { strike, events, run, player } = setup('strike-full');
    strike.rippleIdx = RIPPLE_COUNTS.indexOf(4);
    strike.intervalIdx = 1; // 0.2 s
    strike.pickle(player);
    const times: number[] = [];
    run(1.2, () => { for (const e of events.splice(0)) if (e.kind === 'bombRelease') times.push(Number(e.time.toFixed(2))); });
    expect(times).toHaveLength(4);
    expect(times[1]! - times[0]!).toBeCloseTo(0.2, 1);
    expect(times[3]! - times[2]!).toBeCloseTo(0.2, 1);
    const sides = strike.bombs.map((b) => Math.sign(b.st.pos.x - player.pos.x));
    expect(new Set(sides).size).toBeGreaterThan(1);
  });

  it('bay bombs wait for the doors, which open on their own, drop, and close again afterwards', () => {
    const { strike, stores, events, run, player } = setup('low-level');
    expect(strike.bayDoor).toBe(0);
    strike.pickle(player);
    run(1.0);
    expect(stores.filter((c) => c.weapon.id === 'mc-1000-ret').length).toBe(6); // none yet: the doors are still moving
    expect(strike.bayDoor).toBeGreaterThan(0.4);
    run(0.9);
    expect(stores.filter((c) => c.weapon.id === 'mc-1000-ret').length).toBe(5);
    expect(strike.bayDoor).toBeGreaterThanOrEqual(0.95);
    run(3.5);
    expect(strike.bayCommand).toBe('closed');
    expect(strike.bayDoor).toBe(0);
    expect(events.filter((e) => e.kind === 'bay').map((e) => (e as { state: string }).state)).toEqual(['opening', 'open', 'closing', 'closed']);
  });

  it('manual doors stay open until closed, and cannot be closed during a run', () => {
    const { strike, run, player } = setup('low-level');
    expect(strike.toggleBay().message).toMatch(/opening/);
    run(2);
    expect(strike.bayDoor).toBe(1);
    strike.rippleIdx = RIPPLE_COUNTS.indexOf(4);
    strike.pickle(player);
    expect(strike.toggleBay().ok).toBe(false);
    run(4);
    expect(strike.bayDoor).toBe(1);
    expect(strike.toggleBay().message).toMatch(/closing/);
  });

  it('a plain bomb dropped too low is a dud; a retarded one, which arms sooner and falls slower, is not', () => {
    const plain = setup('strike-full', 0);
    plain.player.pos.z = 25;
    plain.strike.pickle(plain.player);
    plain.run(5);
    expect(plain.events.some((e) => e.kind === 'bombDud')).toBe(true);
    expect(plain.events.some((e) => e.kind === 'bombBurst')).toBe(false);
    const low = setup('low-level', 0);
    low.player.pos.z = 40;
    low.strike.toggleBay();
    low.run(2);
    low.strike.pickle(low.player);
    low.run(8);
    expect(low.events.some((e) => e.kind === 'bombBurst')).toBe(true);
  });

  it('a bomb from a safe height bursts on the ground where the pipper said, and the burst is reported with its score', () => {
    const { strike, events, player, run } = setup('strike-full', 0);
    const world = flatWorld(0);
    // A bombing circle exactly where the pipper falls.
    player.pos.z = 600;
    const f = strike.ccip(player)!;
    const types = groundContent().types;
    strike.addGround([{ uid: 'circle-1', type: types.find((t) => t.id === 'circle')!, pos: { x: f.pos.x, y: f.pos.y + 30, z: 0 }, headingRad: 0, damage: 0, destroyed: false }]);
    strike.pickle(player);
    run(14);
    const burst = events.find((e) => e.kind === 'bombBurst') as Extract<StrikeEvent, { kind: 'bombBurst' }>;
    expect(burst).toBeTruthy();
    expect(burst.score).not.toBeNull();
    // The jet flew on while the bomb fell, so the bomb lands where the pipper said it would (it was computed at release).
    expect(Math.abs(burst.pos.y - f.pos.y - 0)).toBeLessThan(60);
    expect(burst.score!.distM).toBeLessThan(90);
    expect(world.groundHeight(0, 0)).toBe(0);
  });

  it('destroys a truck it falls on, and reports it', () => {
    const { strike, events, player, run } = setup('strike-full', 0);
    player.pos.z = 600;
    const f = strike.ccip(player)!;
    const types = groundContent().types;
    strike.addGround([{ uid: 'truck-1', type: types.find((t) => t.id === 'truck')!, pos: { x: f.pos.x, y: f.pos.y, z: 0 }, headingRad: 0, damage: 0, destroyed: false }]);
    strike.pickle(player);
    run(14);
    expect(events.some((e) => e.kind === 'groundKill' && e.uid === 'truck-1')).toBe(true);
    expect(strike.ground[0]!.destroyed).toBe(true);
  });

  it('a delay fuze buries the bomb first, so the burst comes a moment after the impact', () => {
    const { strike, events, player, run } = setup('strike-full', 0);
    player.pos.z = 600;
    strike.toggleFuze();
    strike.pickle(player);
    let impactAt = -1;
    let burstAt = -1;
    run(14, (t) => {
      if (impactAt < 0 && strike.bombs.some((b) => b.buriedLeftS !== null)) impactAt = t;
      if (burstAt < 0 && events.some((e) => e.kind === 'bombBurst')) burstAt = t;
    });
    expect(impactAt).toBeGreaterThan(0);
    expect(burstAt - impactAt).toBeGreaterThan(0.1);
    expect((events.find((e) => e.kind === 'bombBurst') as { buried: boolean }).buried).toBe(true);
  });

  it('jettison drops everything safe: the bombs land as duds, none explodes', () => {
    const { strike, stores, events, player, run } = setup('strike-full', 0);
    player.pos.z = 800;
    expect(strike.jettison(player).ok).toBe(true);
    run(16);
    expect(stores.filter((c) => c.weapon.class === 'bomb')).toHaveLength(0);
    expect(events.filter((e) => e.kind === 'bombDud')).toHaveLength(10);
    expect(events.some((e) => e.kind === 'bombBurst')).toBe(false);
  });

  it('a bomb that goes off under the jet breaks it up; one that goes off far behind does not', () => {
    const near = setup('strike-full', 0);
    near.player.pos = { x: 0, y: 0, z: 60 };
    near.player.vel = { x: 0, y: 0, z: 0 };
    near.strike.pickle(near.player);
    near.run(8, () => { near.player.pos.y = 0; });
    const hit = near.events.find((e) => e.kind === 'selfHit') as Extract<StrikeEvent, { kind: 'selfHit' }> | undefined;
    expect(hit?.destroyed).toBe(true);
    const far = setup('strike-full', 0);
    far.player.pos.z = 400;
    far.strike.pickle(far.player);
    far.run(10);
    expect(far.events.some((e) => e.kind === 'selfHit' && e.destroyed)).toBe(false);
  });

  it('picks the nearest, next and previous ground target, and skips the destroyed and the circle', () => {
    const { strike } = setup('strike-full');
    const types = groundContent().types;
    const mk = (id: string, x: number, y: number): GroundTarget => ({ uid: `${id}-${x}`, type: types.find((t) => t.id === id)!, pos: { x, y, z: 0 }, headingRad: 0, damage: 0, destroyed: false });
    strike.addGround([mk('circle', 0, 0), mk('truck', 500, 0), mk('tank', 100, 0), mk('truck', 900, 0)]);
    expect(strike.designate('closest', { x: 0, y: 0, z: 0 })!.type.id).toBe('tank');
    expect(strike.designate('next', { x: 0, y: 0, z: 0 })!.pos.x).toBe(500);
    expect(strike.designate('next', { x: 0, y: 0, z: 0 })!.pos.x).toBe(900);
    expect(strike.designate('next', { x: 0, y: 0, z: 0 })!.type.id).toBe('tank');
    expect(strike.designate('prev', { x: 0, y: 0, z: 0 })!.pos.x).toBe(900);
    strike.ground[2]!.destroyed = true;
    expect(strike.designate('closest', { x: 0, y: 0, z: 0 })!.pos.x).toBe(500);
  });

  it('cycles the ripple quantity, the interval and the bomb type', () => {
    const { strike } = setup('strike-full');
    expect(strike.rippleCount).toBe(1);
    expect(strike.cycleRipple()).toBe(2);
    expect(strike.cycleRipple(-1)).toBe(1);
    expect(strike.cycleRipple(-1)).toBe(99);
    const iv = strike.rippleIntervalS;
    expect(strike.cycleInterval()).toBeGreaterThan(iv);
    expect(strike.selectNext()).toBeNull(); // mc-1000 -> none
    expect(strike.selectNext()).toBe('mc-1000');
    expect(strike.toggleFuze()).toBe('delay');
    expect(strike.toggleFuze()).toBe('instant');
  });
});
