import { describe, expect, it } from 'vitest';
import { aircraftById, aircraftLibrary } from '../src/data/aircraft';
import {
  DEG, SIM_DT, flatRunwayWorld, neutralInput, startAirborne, startOnRunway, trimThrottle,
  type AircraftSpec,
} from '../src/sim';
import { KT, runway } from './helpers';

const ALL_AIRCRAFT_IDS = [
  'tsr2',
  // NATO combat
  'f-4j', 'lightning-f6', 'f-15c', 'sea-harrier',
  // NATO support & transport
  'c-130h', 'c-141b', 'vc10-c1', 'e-3a', 'p-3c', 'hh-3e',
  // Soviet combat
  'su-27s', 'mig-29', 'mig-31', 'mig-25pd', 'mig-23mld', 'mig-21bis', 'yak-38', 'su-24m', 'su-25',
  // Expansion NATO combat
  'f-16a', 'ja-37', 'f-14a',
  // Soviet bombers, transports & helicopters
  'tu-95', 'tu-22m3', 'tu-16k', 'il-76md', 'an-12', 'an-22', 'a-50', 'mi-24v', 'mi-8', 'ka-27',
] as const;

const HELI_IDS = new Set(['hh-3e', 'mi-24v', 'mi-8', 'ka-27']);

const world = flatRunwayWorld(runway, 0);

function cruisePoint(spec: AircraftSpec): { altitudeMslM: number; speedMs: number } {
  if (HELI_IDS.has(spec.id)) return { altitudeMslM: 600, speedMs: 105 * KT };
  const kias = Math.min(340, Math.max(180, spec.limits.vmoKias * 0.65));
  const alt = spec.limits.vmoKias >= 500 ? 3000 : 2000;
  return { altitudeMslM: alt, speedMs: kias * KT * 1.1 };
}

describe('campaign aircraft library and flight models', () => {
  it('has no Tornado: it was never built in this world (ADR-075)', () => {
    expect([...aircraftLibrary().keys()].filter((id) => id.includes('tornado'))).toEqual([]);
  });

  it('settles cleanly on Keflavik runway for every aircraft without crashing', () => {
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

  it('trims and holds stable level airborne flight for 5 seconds in every aircraft', { timeout: 25_000 }, () => {
    for (const id of ALL_AIRCRAFT_IDS) {
      const spec = aircraftById(id);
      const { altitudeMslM, speedMs } = cruisePoint(spec);
      const opts = { x: 0, y: -30000, altitudeMslM, headingRad: 0, speedMs };
      const throttle = trimThrottle(spec, world, opts);
      expect(throttle, `${id} trimThrottle out of range`).toBeGreaterThan(0.05);
      expect(throttle, `${id} trimThrottle clipped above 1`).toBeLessThanOrEqual(1);
      const sim = startAirborne(spec, world, { ...opts, throttle });
      const input = { ...neutralInput(), throttle, gearDown: false, flapSetting: 0, parkingBrake: false, assist: true };
      for (let i = 0; i < Math.round(5 / SIM_DT); i++) sim.step(input);
      const s = sim.state;
      expect(s.crashed, `${id} crashed in cruise: ${s.crashed}`).toBeNull();
      expect(s.data.weightOnWheels, `${id} hit ground in cruise`).toBe(false);
      expect(Math.abs(s.data.roll / DEG), `${id} rolled off in cruise`).toBeLessThan(10);
      expect(Math.abs(s.pos.z - altitudeMslM), `${id} lost/gained too much altitude`).toBeLessThan(200);
    }
  });
});
