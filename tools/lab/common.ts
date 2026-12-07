// Dogfight lab: shared set-up. The lab runs the game's own code without graphics and reports what the AI does.
// Run with `npm run lab`. It measures; it does not change or re-implement any behaviour.
import { aircraftById } from '../../src/data/aircraft';
import { fitFor } from '../../src/data/countermeasures';
import { weaponLibrary } from '../../src/data/weapons';
import { targetDataFromAircraft, type BattleEnvironment, type TargetData } from '../../src/sim';

export const KT = 0.514444;
export const kt = (ms: number) => ms / KT;
export const ft = (m: number) => m / 0.3048;

/** Clear day, flat sea, no terrain: nothing in the lab hides behind anything. */
export const LAB_ENV: BattleEnvironment = { los: null, air: null, sunDir: { x: 0.4, y: 0.5, z: 0.75 } };

export const weapons = weaponLibrary();

export function targetData(typeId: string, callsign: string, cruiseKt: number): TargetData {
  const spec = aircraftById(typeId);
  return targetDataFromAircraft(spec, cruiseKt, callsign, fitFor(spec.countermeasures, spec.id));
}

export function median(v: number[]): number | null {
  if (v.length === 0) return null;
  const s = [...v].sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m]! : (s[m - 1]! + s[m]!) / 2;
}

export const mean = (v: number[]) => (v.length ? v.reduce((a, b) => a + b, 0) / v.length : 0);
