import type { AxisChoice, AxisRole } from './joystickSettings';
import type { StickDevice } from './gamepad';

/** The lever must travel this far from where it was (full travel is 2) and then rest at least this far from its middle. */
const MIN_TRAVEL = 0.5;
/** ...for this long, seconds. Direction is read from where it comes to rest, because some browsers report 0 until a lever first moves. */
const HOLD_S = 0.35;
const STILL = 0.03;

/** Raw reading that means "right", "nose up" or "full power": sticks read + there, throttles read -. */
const FULL_SIGN: Record<AxisRole, 1 | -1> = { roll: 1, pitch: 1, yaw: 1, throttle: -1 };

/** "Move the lever you want": watches every axis until one is moved to an end and held there. */
export class AxisCapture {
  private start = new Map<string, number>();
  private best: { id: string; raw: number; held: number } | null = null;

  constructor(readonly role: AxisRole) {}

  step(devices: readonly StickDevice[], dt: number): AxisChoice | null {
    let top: { device: string; axis: number; raw: number; travel: number } | null = null;
    for (const d of devices) {
      d.axes.forEach((raw, axis) => {
        if (d.hats.includes(axis)) return;
        const id = `${d.key}|${axis}`;
        if (!this.start.has(id)) this.start.set(id, raw);
        const travel = Math.abs(raw - this.start.get(id)!);
        if (travel >= MIN_TRAVEL && Math.abs(raw) >= MIN_TRAVEL && travel > (top?.travel ?? 0)) top = { device: d.key, axis, raw, travel };
      });
    }
    const found = top as { device: string; axis: number; raw: number } | null;
    if (!found) { this.best = null; return null; }
    const id = `${found.device}|${found.axis}`;
    if (this.best?.id !== id || Math.abs(this.best.raw - found.raw) > STILL) {
      this.best = { id, raw: found.raw, held: 0 };
      return null;
    }
    this.best.held += dt;
    if (this.best.held < HOLD_S) return null;
    return { device: found.device, axis: found.axis, invert: Math.sign(found.raw) !== FULL_SIGN[this.role] };
  }
}
