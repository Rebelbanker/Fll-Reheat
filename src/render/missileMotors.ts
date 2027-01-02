import raw from '../../content/fx/missile-motors.json';
import type { WeaponSpec } from '../sim';

// How each kind of rocket motor looks, from content/fx/missile-motors.json. A weapon file names one under "looks.motor".

interface MotorLook {
  flame: { radiusM: number; lengthM: number };
  coreM: number;
  glow: { lifeS: number; sizeM: number };
  trail: { lifeS: number; widthM: number; growRate: number; sampleStepM: number; coastS: number };
  /** The plain shape when a missile has no model. Left out: drawn as a Sidewinder. */
  body?: { diameterM: number; lengthM: number };
}

const motors = raw.motors as Record<string, MotorLook>;
const samLook = motors[raw.surfaceToAir.motor]!;
export const SAM_BODY = raw.surfaceToAir.body;

/** For a surface-to-air missile, leave the weapon out. */
export const motorLook = (w?: WeaponSpec): MotorLook => (w ? motors[w.looks?.motor ?? 'light'] ?? motors.light! : samLook);
