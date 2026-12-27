import { describe, expect, it } from 'vitest';
import {
  Engagement, Rng, SIM_DT, Strike, attitudeFromEuler, flatWorld, forecastImpact, resolveLoadout, pickLoadout,
  startAirborne, stepBomb, targetDataFromAircraft, type BombState, type CarriedStore, type CombatEvent, type GroundTarget, type StrikeEvent, type StrikePlayer,
} from '../src/sim';
import { routeCombatEvent, type CombatEventRouterContext } from '../src/app/combatEventRouter';
import { SortieLog } from '../src/mission/debrief';
import { weaponLibrary } from '../src/data/weapons';
import { groundContent } from '../src/data/ground';
import { loadSpec } from './helpers';

// Build W1: bombs fall, fuzes arm, bursts hurt ground targets, and the bomber's switches work.

const spec = loadSpec();
const weapons = weaponLibrary();
const mc = weapons.get('mc-1000')!;
const still = () => ({ x: 0, y: 0, z: 0 });

describe('bomb flight', () => {
  it('the pipper forecast agrees with flying the bomb', () => {
    const ground = (x: number, y: number) => 20 + 0.01 * y;
    const f = forecastImpact(mc, { x: 0, y: 0, z: 400 }, { x: 0, y: 200, z: -10 }, ground, still)!;
    expect(f).not.toBeNull();
    const st: BombState = { pos: { x: 0, y: 0, z: 400 }, vel: { x: 0, y: 200, z: -10 }, age: 0 };
    while (st.pos.z > ground(st.pos.x, st.pos.y)) stepBomb(st, mc, 0.01, still());
    expect(Math.abs(f.pos.y - st.pos.y)).toBeLessThan(6);
    expect(Math.abs(f.pos.z - ground(f.pos.x, f.pos.y))).toBeLessThan(1e-6);
    expect(f.timeS).toBeGreaterThan(6);
    // Air drag holds it back a little; the retarded bomb much more.
    expect(f.pos.y).toBeLessThan(200 * f.timeS - 20);
    const retarded = forecastImpact(weapons.get('mc-1000-ret')!, { x: 0, y: 0, z: 400 }, { x: 0, y: 200, z: -10 }, ground, still)!;
    expect(retarded.pos.y).toBeLessThan(0.75 * f.pos.y);
    expect(forecastImpact(mc, { x: 0, y: 0, z: 100000 }, { x: 0, y: 0, z: 0 }, () => 0, still, 0, 0.5, 20)).toBeNull();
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

  it('a Sea Eagle that sinks a ship is reported as a kill and one hit, and the next one as a hit on the wreck', () => {
    const { strike, events, player } = setup('strike-full');
    const eagle = weapons.get('sea-eagle')!;
    strike.addGround([{ uid: 'krivak', type: groundContent().types.find((t) => t.id === 'ship-krivak')!, pos: { x: 0, y: 9000, z: 0 }, headingRad: 0, damage: 0, destroyed: false }]);
    const log = new SortieLog('TSR-2', 'x', 'y', 1000);
    let shown = '';
    const quiet = new Proxy({}, { get: () => () => undefined });
    const strikeOnce = (): string => {
      strike.burstWarhead({ x: 0, y: 9000, z: 5 }, eagle.name, eagle.warhead!, true, player);
      for (const e of events.splice(0)) routeCombatEvent(e, { nowMs: 0, simState: { time: 1, pos: player.pos }, eng: { strike }, sound: quiet, hud: { flash: (t: string) => { shown = t; } }, sortieLog: log } as unknown as CombatEventRouterContext);
      return shown;
    };
    expect(strikeOnce()).toMatch(/Krivak.* destroyed/);
    expect(strikeOnce()).toMatch(/already sunk/);
    const done = log.finalize(1, 1000, 'manual', false);
    expect([done.playerNavalKills, done.weaponHits]).toEqual([1, 1]);
  });

  it('allied TSR-2 CAS drops physical BL755 bombs that fall ballistically and destroy a Soviet ground target', () => {
    const world = flatWorld(0);
    const sim = startAirborne(spec, world, { x: 0, y: -40_000, altitudeMslM: 1_500, headingRad: 0, speedMs: 240, fuelKg: 8_000 });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } },
      player: sim.state,
      playerSignatures: spec.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: spec.id,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 11,
    });
    const bmp = groundContent().types.find((t) => t.id === 'bmp-2')!;
    const target: GroundTarget = { uid: 'cas-tgt-1', type: bmp, pos: { x: 0, y: 8_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    eng.strike.addGround([target]);
    const casJet = eng.addTarget(
      targetDataFromAircraft(spec, 447, 'DAGGER 1'),
      { px: 0, py: 8_000, headingRad: 0, legM: 12_000, turnRadiusM: 4_000, z: 300, right: true },
      0,
      'blue',
      { casRole: 'fixed-wing' },
    );

    let casRelease: Extract<CombatEvent, { kind: 'aiCasAttack' }> | undefined;
    let bombsAtRelease = 0;
    let damageAtRelease = -1;
    const bursts: Array<Extract<CombatEvent, { kind: 'bombBurst' }>> = [];
    const duds: Array<Extract<CombatEvent, { kind: 'bombDud' }>> = [];
    const kills: Array<Extract<CombatEvent, { kind: 'groundKill' }>> = [];

    for (let i = 0; i < Math.round(45 / SIM_DT); i++) {
      eng.step(SIM_DT);
      for (const e of eng.events.splice(0)) {
        if (e.kind === 'aiCasAttack' && !casRelease) {
          casRelease = e;
          bombsAtRelease = eng.strike.bombs.length;
          damageAtRelease = target.damage;
        } else if (e.kind === 'bombBurst') bursts.push(e);
        else if (e.kind === 'bombDud') duds.push(e);
        else if (e.kind === 'groundKill') kills.push(e);
      }
      if (target.destroyed && eng.strike.bombs.length === 0) break;
    }

    expect(casRelease).toBeDefined();
    expect(casRelease!.physicalOrdnance).toBe(true);
    expect(casRelease!.damageAdded).toBe(0);
    expect(casRelease!.destroyedNow).toBe(false);
    expect(bombsAtRelease).toBeGreaterThanOrEqual(2);
    expect(damageAtRelease).toBe(0);
    expect(duds.length).toBe(0);
    expect(bursts.some((b) => b.byId === casJet.id)).toBe(true);
    expect(target.destroyed).toBe(true);
    expect(target.killedBy).toBe('allied');
    expect(kills.some((k) => k.uid === target.uid && k.byId === casJet.id)).toBe(true);
  });
});
