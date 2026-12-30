import { capability, partHealth, type DamageSpec, type DamageState } from './damage';

// Build D1: what a damaged airframe does to the flight. Pure: a damage state in, a set of factors out. The flight model
// (sim.ts for the TSR-2, targetFlight.ts for the Bear) reads the factors; with no damage every factor is 1 (or 0 for leaks and
// drag), so an undamaged aircraft flies exactly as it did before this build.

export interface AirframeFx {
  /** Fraction of the left and right wing's lift still carried (1 sound, 0 wing gone). */
  liftLeft: number;
  liftRight: number;
  /** Control authority, 0 to 1: how much of the commanded surface deflection reaches the air. */
  pitch: number;
  roll: number;
  yaw: number;
  /** Fraction of the normal actuator speed (hydraulic pressure). */
  controlRate: number;
  /** Fraction of full thrust for each engine (0 for one that is out). */
  thrust: number[];
  /** Fuel lost to leaks, kilograms per second (total and left/right wing tank split). */
  fuelLeakKgS: number;
  fuelLeakLeftKgS: number;
  fuelLeakRightKgS: number;
  /** Extra drag area from torn-off or ragged panels, square metres (total and left/right wing split). */
  dragM2: number;
  dragLeftM2: number;
  dragRightM2: number;
  /** Fraction of the avionics still working (HUD, displays, sensors). */
  avionics: number;
  /** Which engines have a fire. */
  engineFire: boolean[];
}

export function noFx(engineCount: number): AirframeFx {
  return {
    liftLeft: 1, liftRight: 1, pitch: 1, roll: 1, yaw: 1, controlRate: 1,
    thrust: new Array<number>(engineCount).fill(1), fuelLeakKgS: 0, fuelLeakLeftKgS: 0, fuelLeakRightKgS: 0,
    dragM2: 0, dragLeftM2: 0, dragRightM2: 0, avionics: 1,
    engineFire: new Array<boolean>(engineCount).fill(false),
  };
}

/** The factors for an aircraft with no damage at all. */
export const NO_FX: AirframeFx = noFx(2);

/** A hurt hydraulic system still moves the controls, slowly; with both gone they barely move. */
export const MIN_CONTROL_RATE = 0.05;
/** A tank starts to leak once it is below this fraction of its health; the leak grows to 60 % of its full rate by the time it is nearly gone. Estimated. */
const LEAK_STARTS_BELOW = 0.7;
const LEAK_AT_NEAR_DEAD = 0.6;
/** An engine on fire gives this fraction of its thrust (the fire is burning the engine bay, not the engine). Estimated. */
const BURNING_ENGINE_THRUST = 0.85;

export function computeAirframeFx(spec: DamageSpec, st: DamageState, engineCount: number): AirframeFx {
  const fx = noFx(engineCount);
  // Weighted means of the capability of the parts doing each job. Parts that do not exist leave the factor at 1.
  const sums = new Map<string, { w: number; c: number }>();
  const add = (key: string, share: number, cap: number): void => {
    const s = sums.get(key) ?? { w: 0, c: 0 };
    s.w += share;
    s.c += share * cap;
    sums.set(key, s);
  };
  const mean = (key: string): number => {
    const s = sums.get(key);
    return s && s.w > 0 ? s.c / s.w : 1;
  };

  for (const p of spec.parts) {
    const effects = p.effects ?? [];
    if (effects.length === 0 && p.kind !== 'engine') continue;
    const h = partHealth(st, p.id);
    const cap = capability(h);
    const ps = st.parts[p.id];
    for (const e of effects) {
      const share = e.share ?? 1;
      switch (e.kind) {
        case 'lift': {
          add(e.side === 1 ? 'liftR' : 'liftL', share, cap);
          if (e.dragM2) {
            const d = e.dragM2 * (1 - cap);
            fx.dragM2 += d;
            if (e.side === -1) fx.dragLeftM2 += d;
            else if (e.side === 1) fx.dragRightM2 += d;
          }
          break;
        }
        case 'pitch': add('pitch', share, cap); break;
        case 'roll': add('roll', share, cap); break;
        case 'yaw': add('yaw', share, cap); break;
        case 'hydraulics': add('hyd', share, cap); break;
        case 'avionics': add('avi', share, cap); break;
        case 'leak': {
          const lost = ps?.destroyed ? 1 : h >= LEAK_STARTS_BELOW ? 0 : ((LEAK_STARTS_BELOW - h) / LEAK_STARTS_BELOW) * LEAK_AT_NEAR_DEAD;
          const leakRate = (e.leakKgS ?? 0) * lost;
          fx.fuelLeakKgS += leakRate;
          const cy = 0.5 * (p.box[0][1] + p.box[1][1]);
          if (cy < -0.8) fx.fuelLeakLeftKgS += leakRate;
          else if (cy > 0.8) fx.fuelLeakRightKgS += leakRate;
          break;
        }
        case 'thrust':
          break; // handled below with the engine index
      }
    }
    if (p.kind === 'engine' && p.engine !== undefined && p.engine < engineCount) {
      const out = st.enginesOut.includes(p.engine) || ps?.destroyed;
      fx.thrust[p.engine] = out ? 0 : cap * (ps?.burning ? BURNING_ENGINE_THRUST : 1);
      fx.engineFire[p.engine] = !!ps?.burning;
    }
  }
  for (const e of st.enginesOut) if (e < engineCount) fx.thrust[e] = 0;

  fx.liftLeft = mean('liftL');
  fx.liftRight = mean('liftR');
  fx.pitch = mean('pitch');
  fx.roll = mean('roll');
  fx.yaw = mean('yaw');
  fx.controlRate = Math.max(MIN_CONTROL_RATE, mean('hyd'));
  fx.avionics = mean('avi');
  return fx;
}

/** True if the factors differ from a sound aircraft (so the flight model can skip the work when nothing is damaged). */
export function isDamaged(fx: AirframeFx): boolean {
  return (
    fx.liftLeft < 1 || fx.liftRight < 1 || fx.pitch < 1 || fx.roll < 1 || fx.yaw < 1 || fx.controlRate < 1 ||
    fx.thrust.some((t) => t < 1) || fx.fuelLeakKgS > 0 || fx.dragM2 > 0 || fx.avionics < 1 || fx.engineFire.some(Boolean)
  );
}

/** Total lift left, as a fraction (the mean of the two wings). */
export function liftFraction(fx: AirframeFx): number {
  return (fx.liftLeft + fx.liftRight) / 2;
}

/** The lift imbalance, left minus right, halved: positive means the left wing lifts more, so the right wing drops (a roll to the right); negative rolls to the left. */
export function liftImbalance(fx: AirframeFx): number {
  const total = fx.liftLeft + fx.liftRight;
  return total > 0 ? (fx.liftLeft - fx.liftRight) / 2 : 0;
}
