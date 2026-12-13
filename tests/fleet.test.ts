import { Box3, Mesh, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { aircraftById, aircraftLibrary } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import { AIRCRAFT_CHOICES } from '../src/mission/mission';
import { buildAircraftModel } from '../src/render/aircraftModel';
import { buildSimpleAircraftMesh } from '../src/render/models/aircraftMeshes';
import { makeDetailedGroundMesh } from '../src/render/models/groundMeshes';
import { makeGroundTarget } from '../src/render/strikeView';
import {
  DEG, Rng, SIM_DT, burstOnGround, flatRunwayWorld, neutralInput, resolveLoadout, startAirborne, startOnRunway, trimThrottle,
  type AircraftSpec, type GroundTarget,
} from '../src/sim';
import { KT, runway } from './helpers';

const ALL_AIRCRAFT_IDS = [
  'tsr2',
  // NATO combat
  'f-4j', 'lightning-f6', 'f-15c', 'tornado-gr1', 'tornado-f3', 'sea-harrier',
  // NATO support & transport
  'c-130h', 'c-141b', 'vc10-c1', 'e-3a', 'p-3c', 'hh-3e',
  // Soviet combat
  'su-27s', 'mig-29', 'mig-31', 'mig-23mld', 'yak-38', 'su-24m', 'su-25',
  // Soviet bombers, transports & helicopters
  'tu-95', 'tu-22m3', 'tu-16k', 'il-76md', 'an-12', 'an-22', 'a-50', 'mi-24v', 'mi-8', 'ka-27',
] as const;

const CAMPAIGN_GROUND_IDS = [
  'sa-10-tel', 'sa-10-radar', 'sa-11-telar', 'sa-11-radar', 'sa-6-tel', 'sa-6-radar',
  'sa-8-telar', 'sa-13-telar', 'zsu-23-4', 'ewr-bar-lock', 'ewr-spoon-rest',
  'ihawk-launcher', 'ihawk-radar', 'rapier-launcher', 'm163-vads', 'nato-radome',
  't-80bv', 't-72b', 'pt-76', 'bmd-2', 'bmp-2', 'btr-80', 'mt-lb', 'spg-2s3', 'bm-21', 'naval-infantry', 'ural-4320', 'kamaz-fuel',
  'lav-25', 'm113', 'scorpion', 'm109', 'm35-truck',
  'fuel-tank', 'ammo-dump', 'has-shelter', 'farp-pad', 'pontoon-bridge',
] as const;

const QRA_GROUND_IDS = [
  'qra-lightning', 'qra-f15c', 'qra-mig23', 'qra-mig29', 'qra-su27', 'qra-mig31',
  'parked-su25', 'parked-mi24v', 'parked-il76md', 'parked-an22', 'parked-an12', 'parked-mi8',
] as const;

const HELI_IDS = new Set(['hh-3e', 'mi-24v', 'mi-8', 'ka-27']);
const FOUR_ENGINE_IDS = new Set(['c-130h', 'c-141b', 'vc10-c1', 'e-3a', 'p-3c', 'tu-95', 'il-76md', 'an-12', 'an-22', 'a-50']);

const world = flatRunwayWorld(runway, 0);

function cruisePoint(spec: AircraftSpec): { altitudeMslM: number; speedMs: number } {
  if (HELI_IDS.has(spec.id)) return { altitudeMslM: 600, speedMs: 105 * KT };
  const kias = Math.min(340, Math.max(180, spec.limits.vmoKias * 0.65));
  const alt = spec.limits.vmoKias >= 500 ? 3000 : 2000;
  return { altitudeMslM: alt, speedMs: kias * KT * 1.1 };
}

function countMeshes(root: { traverse: (cb: (o: unknown) => void) => void }): number {
  let n = 0;
  root.traverse((o) => { if ((o as Mesh).isMesh) n++; });
  return n;
}

describe('campaign aircraft library and flight models', () => {
  const lib = aircraftLibrary();

  it('loads all 30 NATO and Soviet aircraft specs with TSR-2 GR.2 and F-4J Phantom II flyable in Free Flight', () => {
    expect(lib.size).toBe(ALL_AIRCRAFT_IDS.length);
    for (const id of ALL_AIRCRAFT_IDS) {
      expect(lib.has(id), `missing aircraft spec ${id}`).toBe(true);
      expect(aircraftById(id).id).toBe(id);
    }
    expect(AIRCRAFT_CHOICES.map((c) => c.id)).toEqual(['tsr2', 'f-4j']);
    const weapons = weaponLibrary();
    for (const c of AIRCRAFT_CHOICES) {
      const spec = aircraftById(c.id);
      expect((spec.loadouts ?? []).length, `${c.id} has no loadouts`).toBeGreaterThan(0);
      for (const l of spec.loadouts ?? []) {
        expect(() => resolveLoadout(l, spec.stations ?? [], weapons), `${c.id} loadout ${l.id}`).not.toThrow();
      }
    }
  });

  it('gives TSR-2 GR.2 two cheek pod stations, four wing pylons, six bay stations and no gun', () => {
    const tsr2 = aircraftById('tsr2');
    const stations = tsr2.stations ?? [];
    expect(stations.filter((s) => s.kind === 'cheek').map((s) => s.id)).toEqual(['cheek-l', 'cheek-r']);
    expect(stations.filter((s) => s.kind === 'pylon')).toHaveLength(4);
    expect(stations.filter((s) => s.kind === 'bay')).toHaveLength(6);
    expect(stations.filter((s) => s.kind === 'wingtip')).toHaveLength(2);
    expect('gun' in tsr2).toBe(false);
  });

  it('settles cleanly on Keflavik runway for all 29 aircraft without crashing', () => {
    for (const id of ALL_AIRCRAFT_IDS) {
      const spec = aircraftById(id);
      const sim = startOnRunway(spec, world, runway);
      const parked = { ...neutralInput(), throttle: 0, gearDown: true, flapSetting: 0, parkingBrake: true, assist: true };
      for (let i = 0; i < Math.round(2 / SIM_DT); i++) sim.step(parked);
      expect(sim.state.crashed, `${id} crashed on runway: ${sim.state.crashed}`).toBeNull();
      expect(sim.state.data.weightOnWheels, `${id} not on wheels`).toBe(true);
      expect(Math.abs(sim.state.data.roll / DEG), `${id} excessive ground roll`).toBeLessThan(8);
    }
  });

  it('trims and holds stable level airborne flight for 10 seconds across all 29 aircraft', { timeout: 25_000 }, () => {
    for (const id of ALL_AIRCRAFT_IDS) {
      const spec = aircraftById(id);
      const { altitudeMslM, speedMs } = cruisePoint(spec);
      const opts = { x: 0, y: -30000, altitudeMslM, headingRad: 0, speedMs };
      const throttle = trimThrottle(spec, world, opts);
      expect(throttle, `${id} trimThrottle out of range`).toBeGreaterThan(0.05);
      expect(throttle, `${id} trimThrottle clipped above 1`).toBeLessThanOrEqual(1);
      const sim = startAirborne(spec, world, { ...opts, throttle });
      const input = { ...neutralInput(), throttle, gearDown: false, flapSetting: 0, parkingBrake: false, assist: true };
      for (let i = 0; i < Math.round(10 / SIM_DT); i++) sim.step(input);
      const s = sim.state;
      expect(s.crashed, `${id} crashed in cruise: ${s.crashed}`).toBeNull();
      expect(s.data.weightOnWheels, `${id} hit ground in cruise`).toBe(false);
      expect(Math.abs(s.data.roll / DEG), `${id} rolled off in cruise`).toBeLessThan(10);
      expect(Math.abs(s.pos.z - altitudeMslM), `${id} lost/gained too much altitude`).toBeLessThan(350);
    }
  });

  it('BAC Lightning F.6 accelerates well past Mach 1.3 in full reheat at altitude', () => {
    const lightning = aircraftById('lightning-f6');
    expect(lightning.propulsion.engineCount).toBe(2);
    expect(lightning.propulsion.reheatThrustSeaLevelN).toBeGreaterThan(lightning.propulsion.dryThrustSeaLevelN);
    const sim = startAirborne(lightning, world, { x: 0, y: -30000, altitudeMslM: 10000, headingRad: 0, speedMs: 280, throttle: 1 });
    const fullAb = { ...neutralInput(), throttle: 1, gearDown: false, assist: true };
    for (let i = 0; i < Math.round(45 / SIM_DT); i++) sim.step(fullAb);
    expect(sim.state.crashed).toBeNull();
    expect(sim.state.data.mach).toBeGreaterThan(1.3);
  });

  it('supersonic interceptors, fighters and Backfire break Mach 1.2 at 10,000 m in full reheat', () => {
    for (const id of ['tsr2', 'f-4j', 'f-15c', 'su-27s', 'mig-29', 'mig-31', 'tornado-f3', 'tu-22m3']) {
      const spec = aircraftById(id);
      const sim = startAirborne(spec, world, { x: 0, y: -30000, altitudeMslM: 10000, headingRad: 0, speedMs: 270, throttle: 1 });
      const fullAb = { ...neutralInput(), throttle: 1, gearDown: false, assist: true };
      const dashS = id === 'tu-22m3' ? 110 : 55;
      for (let i = 0; i < Math.round(dashS / SIM_DT); i++) sim.step(fullAb);
      expect(sim.state.crashed, `${id} crashed during supersonic dash`).toBeNull();
      expect(sim.state.data.mach, `${id} failed to exceed Mach 1.2`).toBeGreaterThan(1.2);
    }
  });

  it('four-engine NATO and Soviet transports/AWACS/patrol aircraft run 4 non-reheat engines cleanly', () => {
    for (const id of FOUR_ENGINE_IDS) {
      const spec = aircraftById(id);
      expect(spec.propulsion.engineCount, `${id} engineCount`).toBe(4);
      expect(spec.propulsion.reheatThrustSeaLevelN, `${id} should not have reheat`).toBe(spec.propulsion.dryThrustSeaLevelN);
      const sim = startAirborne(spec, world, { x: 0, y: 0, altitudeMslM: 4000, headingRad: 0, speedMs: 145, throttle: 0.7 });
      sim.step({ ...neutralInput(), throttle: 0.7, gearDown: false, assist: true });
      expect(sim.state.engines).toHaveLength(4);
      expect(sim.state.engines.every((e) => e.reheat === 0)).toBe(true);
    }
  });
});

describe('procedural 3D aircraft models', () => {
  it('builds a distinct, correctly proportioned procedural mesh for every non-TSR-2 aircraft', () => {
    const size = new Vector3();
    for (const id of ALL_AIRCRAFT_IDS) {
      if (id === 'tsr2') continue;
      const spec = aircraftById(id);
      const built = buildSimpleAircraftMesh(id, spec);
      expect(built, `missing procedural mesh for ${id}`).not.toBeNull();
      expect(countMeshes(built!.group), `empty mesh group for ${id}`).toBeGreaterThanOrEqual(4);
      const box = new Box3().setFromObject(built!.group);
      box.getSize(size);
      // Width (x) should be close to wing/rotor span; length (z) close to aircraft length (plus rotor overhang on helicopters).
      const maxLen = HELI_IDS.has(id) ? Math.max(spec.geometry.lengthM, spec.geometry.spanM) * 1.35 : spec.geometry.lengthM * 1.35;
      expect(size.x, `${id} mesh span too small`).toBeGreaterThan(spec.geometry.spanM * 0.7);
      expect(size.x, `${id} mesh span too large`).toBeLessThan(spec.geometry.spanM * 1.4);
      expect(size.z, `${id} mesh length too small`).toBeGreaterThan(spec.geometry.lengthM * 0.65);
      expect(size.z, `${id} mesh length too large`).toBeLessThan(maxLen);
    }
  });

  it('builds and updates AircraftModel for all 29 aircraft without throwing', () => {
    for (const id of ALL_AIRCRAFT_IDS) {
      const spec = aircraftById(id);
      const sim = startOnRunway(spec, world, runway);
      const model = buildAircraftModel(spec);
      expect(countMeshes(model.root), `${id} AircraftModel has no meshes`).toBeGreaterThan(4);
      expect(() => model.update(sim.state)).not.toThrow();
    }
  });
});

describe('campaign ground vehicles, SAMs, radars and structures', () => {
  const types = new Map(groundContent().types.map((t) => [t.id, t]));

  it('parses all 8 original range types, 38 campaign ground types, 16 Northern Fleet warships, and 12 parked QRA/ramp aircraft (74 total)', () => {
    expect(types.size).toBe(8 + CAMPAIGN_GROUND_IDS.length + 16 + QRA_GROUND_IDS.length);
    for (const id of ['circle', 'truck', 'tank', 'radar-van', 'sam-launcher', 'bunker', 'hangar', 'runway']) {
      expect(types.has(id), `missing original range target ${id}`).toBe(true);
    }
    for (const id of [...CAMPAIGN_GROUND_IDS, ...QRA_GROUND_IDS]) {
      const t = types.get(id);
      expect(t, `missing campaign ground type ${id}`).toBeDefined();
      expect(t!.sizeM[0]).toBeGreaterThan(0);
      expect(t!.sizeM[1]).toBeGreaterThan(0);
    }
  });

  it('builds detailed 3D meshes for all campaign ground targets & parked QRA/ramp aircraft and generic meshes for all 74', () => {
    for (const id of [...CAMPAIGN_GROUND_IDS, ...QRA_GROUND_IDS]) {
      const t = types.get(id)!;
      const detailed = makeDetailedGroundMesh(t);
      expect(detailed, `no detailed mesh for ${id}`).not.toBeNull();
      expect(countMeshes(detailed!), `empty detailed mesh for ${id}`).toBeGreaterThanOrEqual(1);
    }
    for (const t of types.values()) {
      const g = makeGroundTarget(t);
      expect(countMeshes(g), `empty makeGroundTarget for ${t.id}`).toBeGreaterThanOrEqual(1);
    }
  });

  it('models blast damage properly across soft SAMs and hardened shelters', () => {
    const mc1000 = weaponLibrary().get('mc-1000')!;
    const samType = types.get('sa-11-telar')!;
    const hasType = types.get('has-shelter')!;
    const sam: GroundTarget = { uid: 't1', type: samType, pos: { x: 15, y: 0, z: 0 }, headingRad: 0, destroyed: false, damage: 0 };
    const has: GroundTarget = { uid: 't2', type: hasType, pos: { x: 25, y: 0, z: 0 }, headingRad: 0, destroyed: false, damage: 0 };
    const rng = new Rng(1);
    burstOnGround(sam, { x: 0, y: 0, z: 0 }, mc1000.warhead!, 1.225, rng, false);
    burstOnGround(has, { x: 0, y: 0, z: 0 }, mc1000.warhead!, 1.225, rng, false);
    expect(sam.destroyed).toBe(true);
    expect(has.destroyed).toBe(false);
  });
});
