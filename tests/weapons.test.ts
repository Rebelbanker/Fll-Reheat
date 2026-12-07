// W0: weapon data files, loadouts, and what stores do to the TSR-2's flight (weight, drag, balance, inertia).
import { describe, expect, it } from 'vitest';
import {
  BAY_DOOR_DRAG_M2, NO_STORES, SIM_DT, Simulation, atmosphere, flatRunwayWorld, loadoutEffect, makeTakeoffPilot, neutralInput, pickLoadout, resolveLoadout, run,
  startAirborne, startOnRunway, storesEffect, storesToDraw, trimThrottle, type StoresEffect,
} from '../src/sim';
import { parseWeapon } from '../src/data/weaponLoader';
import { weaponLibrary } from '../src/data/weapons';
import { DataFileError } from '../src/data/dataErrors';
import { loadSpec, loadWorld, runway } from './helpers';

const spec = loadSpec();
const weapons = weaponLibrary();
const world = loadWorld();
const effectOf = (id: string): StoresEffect => loadoutEffect(spec, id, weapons).effect;

describe('weapon data files', () => {
  it('load and check, one folder per weapon, every number labelled cited or estimated', () => {
    expect([...weapons.keys()].sort()).toEqual([
      'agm-65d', 'aim-7m', 'aim-9-rear-test', 'aim-9l', 'alarm', 'bl755', 'mc-1000', 'mc-1000-ret',
      'pave-spike', 'paveway-ii-1000', 'r-24r', 'r-27r', 'r-33', 'r-60m', 'r-73', 'red-top',
      'sea-eagle', 'sky-shadow', 'skyflash', 'tiald',
    ]);
    const aim9 = weapons.get('aim-9l')!;
    expect(aim9.physical.massKg).toBe(85.3);
    expect(aim9.warhead!.totalMassKg).toBe(9.4);
    expect(weapons.get('skyflash')!.physical.massKg).toBe(193);
    expect(weapons.get('pave-spike')!.physical.massKg).toBeCloseTo(190.5, 1); // 420 lb
  });

  it('refuse a bad file in plain English', () => {
    const good = JSON.parse(JSON.stringify(weapons.get('aim-9l')));
    const missing = { ...good, physical: { ...good.physical } };
    delete missing.physical.massKg;
    expect(() => parseWeapon(missing)).toThrow(DataFileError);
    expect(() => parseWeapon(missing)).toThrow(/"massKg" is missing in "physical"/);
    const flicker = { ...good, seeker: { ...good.seeker, loseSnr: 1.2 } };
    expect(() => parseWeapon(flicker)).toThrow(/loseSnr" must be lower than "seeker.acquireSnr"/);
    const unlabelled = { ...good, provenance: good.provenance.slice(1) };
    expect(() => parseWeapon(unlabelled)).toThrow(/no "cited" or "estimated" label/);
  });

  it('the rear-aspect test missile sees almost none of the front of a jet; the AIM-9L sees all of it', () => {
    expect(weapons.get('aim-9-rear-test')!.seeker!.ir!.sees.skin).toBe(0);
    expect(weapons.get('aim-9-rear-test')!.seeker!.ir!.sees.plume).toBeLessThan(0.2);
    expect(weapons.get('aim-9l')!.seeker!.ir!.sees).toEqual({ tailpipe: 1, plume: 1, skin: 1 });
  });
});

describe('loadouts', () => {
  it('default to the wingtip Sidewinders; unknown or not-yet-flyable ones fall back to it', () => {
    expect(pickLoadout(spec, null)!.id).toBe('sidewinders');
    expect(pickLoadout(spec, 'nonsense')!.id).toBe('sidewinders');
    expect(pickLoadout(spec, 'laser')!.id).toBe('sidewinders'); // comes in W5
    expect(pickLoadout(spec, 'strike-bay')!.id).toBe('strike-bay');
    expect(pickLoadout(spec, 'clean')!.id).toBe('clean');
  });

  it('every loadout, flyable or not, fits its stations', () => {
    for (const l of spec.loadouts!) expect(() => resolveLoadout(l, spec.stations!, weapons)).not.toThrow();
  });

  it('refuse a store on the wrong kind of station, too heavy a store, or an unknown weapon', () => {
    const st = spec.stations!;
    expect(() => resolveLoadout({ id: 't', name: 't', blurb: '', stores: [{ station: 'tip-l', weapon: 'skyflash' }] }, st, weapons)).toThrow(/cannot go on a wingtip station/);
    expect(() => resolveLoadout({ id: 't', name: 't', blurb: '', stores: [{ station: 'tip-l', weapon: 'mc-1000' }] }, st, weapons)).toThrow(/cannot go on a wingtip|too heavy/);
    expect(() => resolveLoadout({ id: 't', name: 't', blurb: '', stores: [{ station: 'bay-1', weapon: 'nuke' }] }, st, weapons)).toThrow(/no data file/);
    expect(() => resolveLoadout({ id: 't', name: 't', blurb: '', stores: [{ station: 'bay-1', weapon: 'mc-1000' }, { station: 'bay-1', weapon: 'mc-1000' }] }, st, weapons)).toThrow(/two stores/);
  });

  it('add up weight, drag and radar size: bay bombs add weight but no drag while the doors are shut', () => {
    const tips = effectOf('sidewinders');
    expect(tips.massKg).toBeCloseTo(2 * (85.3 + 10), 6);
    expect(tips.dragAreaM2).toBeCloseTo(2 * (0.035 + 0.008), 6);
    const strike = effectOf('strike-bay');
    expect(strike.massKg).toBeCloseTo(6 * 454 + 2 * 95.3, 6);
    expect(strike.dragAreaM2).toBeCloseTo(tips.dragAreaM2, 9);
    expect(strike.rcsM2).toBeCloseTo(tips.rcsM2, 9);
    expect(effectOf('clean')).toEqual({ ...NO_STORES, stores: [] });
    // Symmetric loadouts do not pull the centre of gravity sideways.
    expect(Math.abs(strike.momentKgM.y)).toBeLessThan(1e-9);
    // Wingtip missiles far from the centre add a lot of roll inertia for their weight.
    expect(tips.inertia.ixx).toBeGreaterThan(2 * 95 * 6 * 6);
  });

  it('draw only the stores that have a 3D model: the bay bombs (seen when the doors are open) and the Sidewinders', () => {
    const drawn = storesToDraw(resolveLoadout(pickLoadout(spec, 'strike-bay')!, spec.stations!, weapons));
    expect(drawn.filter((d) => d.type === 'aim-9l')).toHaveLength(2);
    const bombs = drawn.filter((d) => d.type === 'bomb');
    expect(bombs).toHaveLength(6);
    expect(bombs.every((d) => d.inBay && d.lengthM! > 2)).toBe(true);
    // The pods and Paveways are not drawn yet.
    expect(storesToDraw(resolveLoadout(pickLoadout(spec, 'clean')!, spec.stations!, weapons))).toEqual([]);
  });

  it('adds drag for the open bay doors and for the bombs standing in the airstream, none when they are shut', () => {
    const stores = resolveLoadout(pickLoadout(spec, 'strike-bay')!, spec.stations!, weapons);
    const shut = storesEffect(stores);
    const half = storesEffect(stores, 0.5);
    const open = storesEffect(stores, 1);
    expect(shut.dragAreaM2).toBeLessThan(half.dragAreaM2);
    expect(half.dragAreaM2).toBeLessThan(open.dragAreaM2);
    expect(open.dragAreaM2 - shut.dragAreaM2).toBeCloseTo(BAY_DOOR_DRAG_M2 + 6 * 0.1, 6);
    expect(open.massKg).toBe(shut.massKg);
  });
});

describe('stores in the flight model', () => {
  function takeoffWith(stores: StoresEffect) {
    const sim = startOnRunway(spec, world, runway, { stores });
    const { controller, log } = makeTakeoffPilot(runway);
    for (let i = 0; i < 60 / SIM_DT && !sim.state.crashed && log.liftoffTime === null; i++) sim.step(controller(sim));
    return { sim, log };
  }

  it('a jet carrying six 1000 lb bombs is heavier and needs a longer take-off run', () => {
    const clean = takeoffWith(effectOf('clean'));
    const strike = takeoffWith(effectOf('strike-bay'));
    // (Compared without fuel: the heavier jet burns a little more on its longer run.)
    const dry = (r: typeof clean) => r.sim.massKg - r.sim.state.fuelKg;
    expect(dry(strike) - dry(clean)).toBeCloseTo(effectOf('strike-bay').massKg, 6);
    expect(clean.log.liftoffDistanceM).not.toBeNull();
    expect(strike.log.liftoffDistanceM).not.toBeNull();
    expect(strike.log.liftoffDistanceM!).toBeGreaterThan(clean.log.liftoffDistanceM! * 1.05);
    expect(strike.sim.state.crashed).toBeNull();
  });

  it('wingtip missiles add drag: at the same throttle the jet ends up slower than clean', () => {
    const fly = (stores: StoresEffect) => {
      const a = atmosphere(300);
      const sim = new Simulation(spec, flatRunwayWorld(runway, 0), { pos: { x: 0, y: -60000, z: 300 }, heading: 0, speed: 0.9 * a.soundSpeed, throttle: 0.95, gearDown: false, flapSetting: 0, stores });
      run(sim, 30, () => ({ ...neutralInput(), throttle: 0.95, gearDown: false }));
      return Math.hypot(sim.state.vel.x, sim.state.vel.y);
    };
    expect(fly(effectOf('sidewinders'))).toBeLessThan(fly(effectOf('clean')) - 0.3);
  });

  it('a heavier jet needs more throttle to hold the same speed', () => {
    const opts = { x: 0, y: -60000, altitudeMslM: 1500, headingRad: 0, speedMs: 190, fuelKg: 10150 };
    const clean = trimThrottle(spec, world, { ...opts, stores: effectOf('clean') });
    const strike = trimThrottle(spec, world, { ...opts, stores: effectOf('strike-bay') });
    expect(strike).toBeGreaterThan(clean + 0.005);
  });

  it('an air start with bombs holds its height and speed', () => {
    const stores = effectOf('strike-bay');
    const w = flatRunwayWorld(runway, 0);
    const opts = { x: 0, y: -60000, altitudeMslM: 1500, headingRad: 0, speedMs: 190, fuelKg: 10150, stores };
    const throttle = trimThrottle(spec, w, opts);
    const sim = startAirborne(spec, w, { ...opts, throttle });
    run(sim, 20, () => ({ ...neutralInput(), throttle, gearDown: false, assist: true }));
    expect(Math.abs(sim.state.pos.z - 1500)).toBeLessThan(60);
    expect(Math.abs(Math.hypot(sim.state.vel.x, sim.state.vel.y, sim.state.vel.z) - 190)).toBeLessThan(8);
  });

  it('a single heavy store on the left wing rolls the jet left with the controls left alone', () => {
    const one = storesEffect(resolveLoadout({ id: 't', name: 't', blurb: '', stores: [{ station: 'pylon-lo', weapon: 'mc-1000' }] }, spec.stations!, weapons));
    expect(one.momentKgM.y).toBeLessThan(0);
    const fly = (stores: StoresEffect) => {
      const a = atmosphere(3000);
      const sim = new Simulation(spec, flatRunwayWorld(runway, 0), { pos: { x: 0, y: -60000, z: 3000 }, heading: 0, speed: 0.7 * a.soundSpeed, throttle: 0.9, gearDown: false, flapSetting: 0, stores });
      run(sim, 2, () => ({ ...neutralInput(), throttle: 0.9, gearDown: false, assist: false }));
      return sim.state.data.roll;
    };
    // Roll is positive right-wing-down; a heavy left wing goes down.
    expect(fly(one)).toBeLessThan(fly(NO_STORES) - 0.002);
  });

  it('internal bay weapons add ZERO drag penalty (and zero Cd delta), while external pylon weapons incur realistic drag and supersonic penalties', () => {
    const bayOnly = storesEffect(
      resolveLoadout({
        id: 'bay-only',
        name: 'Bay Only',
        blurb: '',
        stores: [
          { station: 'bay-1', weapon: 'mc-1000' },
          { station: 'bay-2', weapon: 'mc-1000' },
          { station: 'bay-3', weapon: 'mc-1000' },
          { station: 'bay-4', weapon: 'mc-1000' },
          { station: 'bay-5', weapon: 'mc-1000' },
          { station: 'bay-6', weapon: 'mc-1000' },
        ],
      }, spec.stations!, weapons),
    );
    // 2.7 tonnes of internal bombs with doors shut: exact 0.000 m² aerodynamic drag penalty!
    expect(bayOnly.massKg).toBeCloseTo(6 * 454, 6);
    expect(bayOnly.dragAreaM2).toBe(0);
    expect(bayOnly.rcsM2).toBe(0);

    // Heavy external underwing bombs (strike-full = 6 bay + 4 pylon + 2 tip) add substantial wing-pylon-store drag!
    const strikeBay = effectOf('strike-bay');
    const strikeFull = effectOf('strike-full');
    expect(strikeFull.dragAreaM2 - strikeBay.dragAreaM2).toBeGreaterThan(0.65);

    // At high speed (Mach 1.15 dry military power), internal bay bombs hold speed vastly better than external pylon bombs!
    const highSpeedCheck = (stores: StoresEffect) => {
      const a = atmosphere(9000);
      const sim = new Simulation(spec, flatRunwayWorld(runway, 0), {
        pos: { x: 0, y: -60000, z: 9000 },
        heading: 0,
        speed: 1.15 * a.soundSpeed,
        throttle: 0.78, // dry military power (just below reheat)
        gearDown: false,
        flapSetting: 0,
        stores,
      });
      const initialCd = sim.state.data.cd;
      run(sim, 25, () => ({ ...neutralInput(), throttle: 0.78, gearDown: false }));
      return { finalMach: sim.state.data.mach, initialCd };
    };

    const cleanRes = highSpeedCheck(effectOf('clean'));
    const bayRes = highSpeedCheck(bayOnly);
    const extRes = highSpeedCheck(strikeFull);

    // Bay-only internal bombs have identical initial Cd to clean airframe (zero drag penalty)
    expect(bayRes.initialCd).toBeCloseTo(cleanRes.initialCd, 4);
    // External pylon bombs markedly raise supersonic Cd and bleed Mach dramatically!
    expect(extRes.initialCd).toBeGreaterThan(bayRes.initialCd + 0.025);
    // About a tenth of a Mach number lost in 25 s. (Was 0.12 before the 2026-12-04 drag change left the clean jet less to spare.)
    expect(extRes.finalMach).toBeLessThan(bayRes.finalMach - 0.1);
  });

  it('empty fitted external pylons retain residual drag after weapons are expended, whereas empty closed bomb bays return to zero drag', () => {
    const fullStores = resolveLoadout(pickLoadout(spec, 'strike-full')!, spec.stations!, weapons);
    const fittedExternal = fullStores.map((c) => c.station).filter((st) => st.kind !== 'bay' && (st.pylonDragAreaM2 > 0 || st.pylonMassKg > 0));
    // After dropping all bombs (bay + pylons), keeping only wingtips + empty fitted pylons:
    const afterDrop = storesEffect(fullStores.filter((c) => c.station.kind === 'wingtip'), 0, fittedExternal);
    const tipsOnly = effectOf('sidewinders');
    expect(afterDrop.dragAreaM2).toBeGreaterThan(tipsOnly.dragAreaM2 + 0.12);
    expect(afterDrop.massKg).toBeGreaterThan(tipsOnly.massKg + 200);

    // Dropping internal bay bombs and closing doors leaves ZERO residual drag vs wingtips-only:
    const bayStores = resolveLoadout(pickLoadout(spec, 'strike-bay')!, spec.stations!, weapons);
    const bayFitted = bayStores.map((c) => c.station).filter((st) => st.kind !== 'bay' && (st.pylonDragAreaM2 > 0 || st.pylonMassKg > 0));
    const afterBayDrop = storesEffect(bayStores.filter((c) => c.station.kind === 'wingtip'), 0, bayFitted);
    expect(afterBayDrop.dragAreaM2).toBeCloseTo(tipsOnly.dragAreaM2, 9);
  });
});
