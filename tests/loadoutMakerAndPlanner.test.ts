import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { weaponLibrary } from '../src/data/weapons';
import { evaluateMissionFuel, evaluateWaypointFuelProfile, missionFuelCapacityKg } from '../src/campaign/fuelPlan';
import { newCampaign } from '../src/campaign/engine';
import {
  compatibleWeaponsForStation,
  depotCountForWeapon,
  evaluateLoadoutPerformance,
  findMirrorStation,
  makeCustomLoadoutSpec,
} from '../src/mission/loadoutBuilder';
import type { PlannedWaypoint } from '../src/mission/routePlan';
import {
  analyzeRouteLegThreats,
  autoFlankRouteAroundThreats,
  sampleRouteElevationProfile,
  segmentCircleIntersection,
  type ThreatRing,
} from '../src/mission/routeThreat';
import {
  DEG,
  MER_BEAM_DRAG_M2,
  MER_BEAM_MASS_KG,
  SIM_DT,
  allowedRackCountsFor,
  flatRunwayWorld,
  makeTakeoffPilot,
  maxRackCountFor,
  neutralInput,
  resolveLoadout,
  run,
  startOnRunway,
  storesEffect,
  storesToDraw,
} from '../src/sim';
import { runway } from './helpers';

describe('Interactive Loadout Maker physics & compatibility (loadoutBuilder)', () => {
  const tsr2 = aircraftById('tsr2');
  const f4j = aircraftById('f-4j');
  const weapons = weaponLibrary();

  it('filters station-compatible NATO weapons and excludes Soviet / test-only missiles', () => {
    const pylon = tsr2.stations!.find((s) => s.id === 'pylon-li')!;
    const compat = compatibleWeaponsForStation(pylon, weapons, 'nato');
    const ids = new Set(compat.map((w) => w.id));
    expect(ids.has('sea-eagle')).toBe(true);
    expect(ids.has('alarm')).toBe(true);
    expect(ids.has('aim-9-rear-test')).toBe(false);
    for (const w of compat) {
      expect(w.id.startsWith('r-')).toBe(false);
      expect(w.carriage.stations).toContain('pylon');
      expect(w.physical.massKg).toBeLessThanOrEqual(pylon.maxKg);
    }
  });

  it('finds exact L/R mirror stations by physical coordinates on TSR-2 and F-4J', () => {
    expect(findMirrorStation(tsr2, 'pylon-li')?.id).toBe('pylon-ri');
    expect(findMirrorStation(tsr2, 'pylon-ro')?.id).toBe('pylon-lo');
    expect(findMirrorStation(tsr2, 'bay-1')?.id).toBe('bay-2');
    expect(findMirrorStation(tsr2, 'cheek-l')?.id).toBe('cheek-r');
    const f4Left = f4j.stations!.find((s) => s.posM[1] < -1);
    if (f4Left) {
      const mirror = findMirrorStation(f4j, f4Left.id);
      expect(mirror).not.toBeNull();
      expect(mirror!.posM[1]).toBeCloseTo(-f4Left.posM[1], 1);
    }
  });

  it('computes 0 drag and dry supercruise for TSR-2 internal-bay ordnance vs. external pylon drag penalty', () => {
    const clean = evaluateLoadoutPerformance(tsr2, [], weapons);
    expect(clean.externalDragM2).toBe(0);
    expect(clean.internalDragM2).toBe(0);
    expect(clean.bayAuxFuelKg).toBe(2200);
    expect(clean.totalFuelKg).toBe(13700);
    expect(clean.drySupercruiseMach).not.toBeNull();
    expect(clean.drySupercruiseMach!).toBeGreaterThanOrEqual(1.0);

    // 6x 1000lb bombs strictly inside the TSR-2 internal bay: 0 drag penalty, aux tank removed
    const bayOnly = evaluateLoadoutPerformance(tsr2, [
      { station: 'bay-1', weapon: 'mc-1000' },
      { station: 'bay-2', weapon: 'mc-1000' },
      { station: 'bay-3', weapon: 'mc-1000' },
      { station: 'bay-4', weapon: 'mc-1000' },
      { station: 'bay-5', weapon: 'mc-1000' },
      { station: 'bay-6', weapon: 'mc-1000' },
    ], weapons);
    expect(bayOnly.internalCount).toBe(6);
    expect(bayOnly.externalCount).toBe(0);
    expect(bayOnly.internalDragM2).toBe(0);
    expect(bayOnly.externalDragM2).toBe(0);
    expect(bayOnly.bayAuxFuelKg).toBe(0);
    expect(bayOnly.totalFuelKg).toBe(11500);
    expect(bayOnly.drySupercruiseMach).not.toBeNull();

    // 4x heavy external wing stores with empty bay: large drag penalty, aux fuel active, slower dash
    const heavyExt = evaluateLoadoutPerformance(tsr2, [
      { station: 'pylon-li', weapon: 'sea-eagle' },
      { station: 'pylon-ri', weapon: 'sea-eagle' },
      { station: 'pylon-lo', weapon: 'alarm' },
      { station: 'pylon-ro', weapon: 'alarm' },
    ], weapons);
    expect(heavyExt.externalCount).toBe(4);
    expect(heavyExt.externalDragM2).toBeGreaterThan(0.5);
    expect(heavyExt.bayAuxFuelKg).toBe(2200);
    expect(heavyExt.maxDashMach).toBeLessThan(clean.maxDashMach);
  });

  it('flags asymmetric wing carriage CG warning and Keflavik Ordnance Depot shortfalls', () => {
    const cmp = newCampaign('normal', 1986);
    cmp.ordnanceDepot!.seaEagle = 1;
    expect(depotCountForWeapon(cmp.ordnanceDepot, 'sea-eagle')).toBe(1);

    const asym = evaluateLoadoutPerformance(tsr2, [
      { station: 'pylon-li', weapon: 'sea-eagle' },
      { station: 'pylon-lo', weapon: 'sea-eagle' },
    ], weapons, cmp.ordnanceDepot);
    expect(asym.asymmetricWarning).toBe(true);
    expect(Math.abs(asym.cgLateralM)).toBeGreaterThan(0.08);
    expect(asym.depotShortfalls).toHaveLength(1);
    expect(asym.depotShortfalls[0]!.weaponId).toBe('sea-eagle');
    expect(asym.depotShortfalls[0]!.needed).toBe(2);
    expect(asym.depotShortfalls[0]!.available).toBe(1);

    // Paired cheek pods (TIALD + Sky Shadow) must NOT false-trigger lateral asymmetry warning
    const cheekPods = evaluateLoadoutPerformance(tsr2, [
      { station: 'cheek-l', weapon: 'tiald' },
      { station: 'cheek-r', weapon: 'sky-shadow' },
    ], weapons, cmp.ordnanceDepot);
    expect(cheekPods.asymmetricWarning).toBe(false);

    const spec = makeCustomLoadoutSpec([{ station: 'pylon-li', weapon: 'sea-eagle' }]);
    expect(spec.id).toBe('custom');
    expect(spec.stores).toHaveLength(1);
  });
});

describe('Custom-store fuel planning & Fuel-Per-Waypoint profile (fuelPlan)', () => {
  const tsr2 = aircraftById('tsr2');
  const weapons = weaponLibrary();

  const route: PlannedWaypoint[] = [
    { id: 'home', code: 'DEP', label: 'Keflavik', kind: 'home', x: 0, y: 0, altitudeFt: 0, movable: false, removable: false },
    { id: 'ing', code: 'WP1', label: 'Ingress', kind: 'steer', x: 180_000, y: 40_000, altitudeFt: 18_000, movable: true, removable: true },
    { id: 'ip', code: 'IP', label: 'Attack IP', kind: 'ip', x: 340_000, y: 40_000, altitudeFt: 5_000, movable: true, removable: false },
    { id: 'tgt', code: 'TGT', label: 'Target', kind: 'target', x: 390_000, y: 40_000, altitudeFt: 2_000, movable: false, removable: false },
    { id: 'rtb', code: 'RTB', label: 'Keflavik', kind: 'rtb', x: 0, y: 0, altitudeFt: 0, movable: false, removable: false },
  ];

  it('honors customStores empty-bay aux tank in missionFuelCapacityKg and evaluateMissionFuel', () => {
    const emptyBayStores = [
      { station: 'pylon-li', weapon: 'sea-eagle' },
      { station: 'pylon-ri', weapon: 'sea-eagle' },
    ];
    const armedBayStores = [
      { station: 'bay-1', weapon: 'mc-1000' },
      { station: 'bay-2', weapon: 'mc-1000' },
    ];
    expect(missionFuelCapacityKg(tsr2, 'custom', emptyBayStores).totalFuelKg).toBe(13_700);
    expect(missionFuelCapacityKg(tsr2, 'custom', armedBayStores).totalFuelKg).toBe(11_500);

    const planEmptyBay = evaluateMissionFuel(tsr2, 'custom', weapons, {
      kind: 'ANTI-SHIP', homeX: 0, homeY: 0, ipX: 340_000, ipY: 40_000, targetX: 390_000, targetY: 40_000,
      transitAltFt: 18_000, routeWaypoints: route,
    }, [{ id: 'BIKF', name: 'Keflavik', x: 0, y: 0 }], emptyBayStores);
    expect(planEmptyBay.availableFuelKg).toBe(13_700);
  });

  it('computes monotonically decreasing fuel remaining at each waypoint with 12% bingo reserve', () => {
    const prof = evaluateWaypointFuelProfile(tsr2, 'anti-ship', weapons, { kind: 'ANTI-SHIP', transitAltFt: 18_000 }, route);
    expect(prof.points).toHaveLength(route.length);
    expect(prof.points[0]!.fuelRemainingKg).toBe(prof.totalFuelKg);
    expect(prof.reserveFuelKg).toBe(Math.round(prof.totalFuelKg * 0.12));
    for (let i = 1; i < prof.points.length; i++) {
      expect(prof.points[i]!.fuelRemainingKg).toBeLessThan(prof.points[i - 1]!.fuelRemainingKg);
      expect(prof.points[i]!.cumDistNm).toBeGreaterThan(prof.points[i - 1]!.cumDistNm);
    }
  });
});

describe('Leg-vs-SAM intersection, Auto-Flank & Vertical Terrain Profile (routeThreat)', () => {
  const samMid: ThreatRing = {
    id: 'sam-mid',
    name: 'SA-10 Coastal Battery',
    kind: 'sam',
    x: 150_000,
    y: 0,
    radiusM: 45_000,
  };
  const samTarget: ThreatRing = {
    id: 'sam-tgt',
    name: 'Target SA-N-6 Cruiser',
    kind: 'naval-sam',
    x: 340_000,
    y: 0,
    radiusM: 35_000,
  };

  it('computes exact segment-circle intersection bounds', () => {
    const hit = segmentCircleIntersection(0, 0, 300_000, 0, 150_000, 0, 45_000);
    expect(hit).not.toBeNull();
    expect(hit!.t0).toBeCloseTo(105_000 / 300_000, 3);
    expect(hit!.t1).toBeCloseTo(195_000 / 300_000, 3);
    expect(segmentCircleIntersection(0, 100_000, 300_000, 100_000, 150_000, 0, 45_000)).toBeNull();
  });

  it('detects SAM-exposed flight legs and auto-flanks cleanly around avoidable rings', () => {
    const straight: PlannedWaypoint[] = [
      { id: 'home', code: 'DEP', label: 'Keflavik', kind: 'home', x: 0, y: 0, altitudeFt: 0, movable: false, removable: false },
      { id: 'ip', code: 'IP', label: 'IP', kind: 'ip', x: 280_000, y: 0, altitudeFt: 12_000, movable: true, removable: false },
      { id: 'tgt', code: 'TGT', label: 'Target', kind: 'target', x: 340_000, y: 0, altitudeFt: 5_000, movable: false, removable: false },
      { id: 'rtb', code: 'RTB', label: 'Keflavik', kind: 'rtb', x: 0, y: 0, altitudeFt: 0, movable: false, removable: false },
    ];
    const before = analyzeRouteLegThreats(straight, [samMid, samTarget]);
    expect(before.totalSamExposedNm).toBeGreaterThan(80);
    expect(before.samRingsCrossed).toContain('SA-10 Coastal Battery');

    const flanked = autoFlankRouteAroundThreats(straight, [samMid, samTarget]);
    expect(flanked.bypassedCount).toBeGreaterThan(0);
    expect(flanked.waypoints.length).toBeGreaterThan(straight.length);

    const after = analyzeRouteLegThreats(flanked.waypoints, [samMid, samTarget]);
    expect(after.totalSamExposedNm).toBeLessThan(before.totalSamExposedNm - 50);
    expect(after.samRingsCrossed).not.toContain('SA-10 Coastal Battery');
  });

  it('samples vertical terrain profile with SAM exposure bands and low-clearance detection', () => {
    const wps: PlannedWaypoint[] = [
      { id: 'home', code: 'DEP', label: 'Keflavik', kind: 'home', x: 0, y: 0, altitudeFt: 0, movable: false, removable: false },
      { id: 'ip', code: 'IP', label: 'Ridge Pass', kind: 'ip', x: 150_000, y: 0, altitudeFt: 1500, movable: true, removable: false },
      { id: 'tgt', code: 'TGT', label: 'Coast', kind: 'target', x: 250_000, y: 0, altitudeFt: 2000, movable: false, removable: false },
    ];
    // Synthetic 600 m (~1,968 ft) ridge right under x = 150 km while flying at 1,500 ft MSL
    const ridgeGround = (x: number) => (Math.abs(x - 150_000) < 25_000 ? 600 : 10);
    const prof = sampleRouteElevationProfile(wps, ridgeGround, [samMid]);
    expect(prof.totalNm).toBeGreaterThan(100);
    expect(prof.samples.some((s) => s.inSamRing)).toBe(true);
    expect(prof.lowClearanceCount).toBeGreaterThan(0);
    expect(prof.minClearanceFt).toBeLessThan(450);
    expect(prof.waypointMarkers).toHaveLength(3);
  });
});

describe('F-111 BRU-3/A Multiple Ejection Racks (MER / TER) on TSR-2', () => {
  const tsr2 = aircraftById('tsr2');
  const weapons = weaponLibrary();
  const pylonLi = tsr2.stations!.find((s) => s.id === 'pylon-li')!;
  const pylonLo = tsr2.stations!.find((s) => s.id === 'pylon-lo')!;
  const bay1 = tsr2.stations!.find((s) => s.id === 'bay-1')!;

  it('computes legal MER/TER rack capacities per weapon class on TSR-2 wing pylons', () => {
    const mav = weapons.get('agm-65d')!;
    const bl755 = weapons.get('bl755')!;
    const alarm = weapons.get('alarm')!;
    const mc1000 = weapons.get('mc-1000')!;
    const seaEagle = weapons.get('sea-eagle')!;
    const tiald = weapons.get('tiald')!;

    expect(maxRackCountFor(pylonLi, mav)).toBe(6);
    expect(maxRackCountFor(pylonLo, mav)).toBe(6);
    expect(allowedRackCountsFor(pylonLi, mav)).toEqual([1, 2, 3, 4, 6]);
    expect(maxRackCountFor(pylonLi, bl755)).toBe(6);
    // BAe ALARM is 4.24 m long — too long to stack fore/aft in tandem on a MER, so it fits up to a 3× TER
    expect(maxRackCountFor(pylonLi, alarm)).toBe(3);
    expect(maxRackCountFor(pylonLi, mc1000)).toBe(3);
    expect(allowedRackCountsFor(pylonLi, mc1000)).toEqual([1, 2, 3]);
    expect(maxRackCountFor(pylonLi, seaEagle)).toBe(1);
    expect(maxRackCountFor(pylonLi, tiald)).toBe(1);
    expect(maxRackCountFor(bay1, mc1000)).toBe(1);
  });

  it('resolves the mer-tankbuster preset to 24× AGM-65D Mavericks with single MER beam ownership per pylon', () => {
    const preset = tsr2.loadouts!.find((l) => l.id === 'mer-tankbuster')!;
    expect(preset).toBeDefined();

    const carried = resolveLoadout(preset, tsr2.stations!, weapons);
    const mavs = carried.filter((c) => c.weapon.id === 'agm-65d');
    expect(mavs).toHaveLength(24);

    // Every Maverick slot has a unique station id and distinct 3D body position
    expect(new Set(mavs.map((c) => c.station.id)).size).toBe(24);
    expect(new Set(mavs.map((c) => c.station.posM.join(','))).size).toBe(24);

    // Exactly 4 primary slots (slot 0 on each wing pylon) own the pylon + MER beam mass/drag
    const primarySlots = mavs.filter((c) => c.rackIndex === 0);
    const secondarySlots = mavs.filter((c) => (c.rackIndex ?? 0) > 0);
    expect(primarySlots).toHaveLength(4);
    expect(secondarySlots).toHaveLength(20);
    for (const p of primarySlots) {
      expect(p.station.pylonMassKg).toBeGreaterThanOrEqual(MER_BEAM_MASS_KG);
      expect(p.station.pylonDragAreaM2).toBeGreaterThanOrEqual(MER_BEAM_DRAG_M2);
    }
    for (const s of secondarySlots) {
      expect(s.station.pylonMassKg).toBe(0);
      expect(s.station.pylonDragAreaM2).toBe(0);
    }

    // 3D draw specs emit 4 MER spine beams and suppress duplicate pylons on the other 20 Mavericks
    const drawSpecs = storesToDraw(carried);
    expect(drawSpecs.filter((d) => d.merBeam)).toHaveLength(4);
    expect(drawSpecs.filter((d) => d.merBeam && d.merRackSize === 6)).toHaveLength(4);
    expect(drawSpecs.filter((d) => d.suppressPylon)).toHaveLength(20);
  });

  it('models heavy 24× Maverick drag, symmetric CG, bay aux fuel, firing mass/drag drop & empty MER residual drag', () => {
    const cmp = newCampaign('normal', 1986);
    const preset = tsr2.loadouts!.find((l) => l.id === 'mer-tankbuster')!;
    const perf = evaluateLoadoutPerformance(tsr2, preset.stores, weapons, cmp.ordnanceDepot);

    expect(perf.externalCount).toBe(28); // 24× Maverick + TIALD + Sky Shadow + 2× AIM-9L
    expect(perf.internalCount).toBe(0);
    expect(perf.bayAuxFuelKg).toBe(2200);
    expect(perf.totalFuelKg).toBe(13700);
    expect(perf.asymmetricWarning).toBe(false);
    expect(perf.depotShortfalls).toHaveLength(0);
    expect(perf.externalDragM2).toBeCloseTo(perf.effect.dragAreaM2, 6);
    expect(perf.externalDragM2).toBeGreaterThan(2.5);
    expect(perf.drySupercruiseMach).toBeNull(); // 24 external Mavericks + 4 MER beams block dry supercruise

    // Firing 1 Maverick lowers mass & drag cleanly, and expending all 24 retains empty pylon + MER beam drag
    const carried = resolveLoadout(preset, tsr2.stations!, weapons);
    const fittedExternal = carried
      .map((c) => c.station)
      .filter((st) => st.kind !== 'bay' && (st.pylonDragAreaM2 > 0 || st.pylonMassKg > 0));
    const fxFull = storesEffect(carried, 0, fittedExternal);
    const afterOne = carried.filter((c) => c.station.id !== 'pylon-li#1');
    const fxAfterOne = storesEffect(afterOne, 0, fittedExternal);
    expect(fxAfterOne.massKg).toBeLessThan(fxFull.massKg);
    expect(fxAfterOne.dragAreaM2).toBeLessThan(fxFull.dragAreaM2);

    const noMavs = carried.filter((c) => c.weapon.id !== 'agm-65d');
    const fxEmptyMers = storesEffect(noMavs, 0, fittedExternal);
    const fxNoFitted = storesEffect(noMavs, 0);
    // All 4 empty MER beams + pylons still produce real residual drag & mass
    expect(fxEmptyMers.massKg).toBeGreaterThan(fxNoFitted.massKg + 4 * MER_BEAM_MASS_KG);
    expect(fxEmptyMers.dragAreaM2).toBeGreaterThan(fxNoFitted.dragAreaM2 + 4 * MER_BEAM_DRAG_M2);
  });

  it('keeps the TSR-2 nosewheel firmly planted on the runway with 24× Mavericks across light, standard, and full+aux fuel and takes off cleanly', () => {
    const preset = tsr2.loadouts!.find((l) => l.id === 'mer-tankbuster')!;
    const fx = storesEffect(resolveLoadout(preset, tsr2.stations!, weapons), 0);
    const rwWorld = flatRunwayWorld(runway, 0);

    for (const fuelKg of [5200, 10150, 13700]) {
      const sim = startOnRunway(tsr2, rwWorld, runway, { fuelKg, stores: fx });
      run(sim, 12, () => ({ ...neutralInput(), parkingBrake: true, gearDown: true, flapSetting: 1 }));
      const s = sim.state;
      const totalLoad = s.gear.reduce((a, g) => a + g.load, 0);
      const noseLoad = s.gear[0]!.load;
      const tailSkid = s.gear[3]!;
      expect(s.crashed).toBeNull();
      expect(s.data.weightOnWheels).toBe(true);
      expect(tailSkid.contact).toBe(false);
      expect(noseLoad / totalLoad).toBeGreaterThan(0.08);
      expect(s.data.pitch / DEG).toBeGreaterThan(0.5);
      expect(s.data.pitch / DEG).toBeLessThan(4.5);
    }

    // Even a full 24× BL755 MER rack (~7.6 tonnes of external cluster bombs) stays nose-down on the ramp
    const maxBl755 = storesEffect(
      resolveLoadout(
        makeCustomLoadoutSpec([
          { station: 'pylon-lo', weapon: 'bl755', count: 6 },
          { station: 'pylon-li', weapon: 'bl755', count: 6 },
          { station: 'pylon-ri', weapon: 'bl755', count: 6 },
          { station: 'pylon-ro', weapon: 'bl755', count: 6 },
        ]),
        tsr2.stations!,
        weapons,
      ),
      0,
    );
    const blSim = startOnRunway(tsr2, rwWorld, runway, { fuelKg: 5200, stores: maxBl755 });
    run(blSim, 10, () => ({ ...neutralInput(), parkingBrake: true, gearDown: true, flapSetting: 1 }));
    const blTotal = blSim.state.gear.reduce((a, g) => a + g.load, 0);
    expect(blSim.state.gear[0]!.load / blTotal).toBeGreaterThan(0.06);
    expect(blSim.state.gear[3]!.contact).toBe(false);

    // Full 24× Maverick TSR-2 accelerates and rotates off Keflavík runway cleanly without crashing
    const takeoffSim = startOnRunway(tsr2, rwWorld, runway, { fuelKg: 10150, stores: fx });
    const { controller, log } = makeTakeoffPilot(runway);
    for (let i = 0; i < 65 / SIM_DT && !takeoffSim.state.crashed && log.liftoffTime === null; i++) {
      takeoffSim.step(controller(takeoffSim));
    }
    expect(takeoffSim.state.crashed).toBeNull();
    expect(log.liftoffDistanceM).not.toBeNull();
    expect(log.liftoffDistanceM!).toBeLessThan(2200);
  });
});
