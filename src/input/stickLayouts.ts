import type { KeyEvent } from './sf2Keymap';
import { AXIS_ROLES, type AxisRole, type ButtonAction } from './joystickSettings';

// Ready-made layouts: which axis and button does what until the player chooses otherwise on the Joystick page.

export interface StickLayout {
  /** Axis number that moves `role` on a device showing `axisCount` axes. */
  axis(role: AxisRole, axisCount: number): number;
  /** Control ("b0" = the button marked 1) to action. Hats always look around. */
  buttons: Record<string, ButtonAction>;
  /** Second set, while the airbrake button is held. */
  shifted: Record<string, KeyEvent>;
}

const STANDARD: StickLayout = {
  axis: (role) => AXIS_ROLES.indexOf(role),
  buttons: {
    b0: 'fireWeapon', b1: 'fireGun', b2: 'targetAirNext', b3: 'targetGroundNext', b4: 'countermeasures', b5: 'speedBrakeShift',
    b8: 'viewCockpit', b9: 'pause', b10: 'gearToggle', b11: 'padlock',
    b12: 'weaponAgNext', b13: 'weaponAaNext', b14: 'flapsRetract', b15: 'flapsExtend',
  },
  shifted: { b0: 'extinguishFire', b1: 'hudFlirToggle', b2: 'masterModeCycle', b3: 'cueWso', b9: 'radioMenu' },
};

/**
 * Thrustmaster T.Flight HOTAS X with its switch on PC. Chrome and Edge number axes by their USB meaning (throttle Z = 2,
 * twist Rz = 5, hat = 9) and leave gaps; browsers that count without gaps put the twist at 3.
 */
const HOTAS_X: StickLayout = {
  axis: (role, axisCount) => ({ roll: 0, pitch: 1, throttle: 2, yaw: axisCount > 7 ? 5 : 3 })[role],
  buttons: {
    b0: 'fireGun', b1: 'fireWeapon', b2: 'targetGroundNext', b3: 'targetAirNext',
    b4: 'weaponAgNext', b5: 'gearToggle', b6: 'flapsRetract', b7: 'flapsExtend',
    b8: 'countermeasures', b9: 'speedBrakeShift', b10: 'viewCockpit', b11: 'pause',
  },
  shifted: { b2: 'masterModeCycle', b3: 'cueWso', b4: 'weaponAaNext', b5: 'parkingBrake', b6: 'hudFlirToggle', b7: 'brakeChute', b8: 'extinguishFire', b10: 'padlock', b11: 'radioMenu' },
};

/** The layout for a device, by the name the browser gives it (Chrome: "... (Vendor: 044f Product: b108)", Firefox and Safari: "44f-b108-..."). */
export const layoutFor = (device: string): StickLayout => (/hotas x\b|0?44f\b.*\bb108\b/i.test(device) ? HOTAS_X : STANDARD);
