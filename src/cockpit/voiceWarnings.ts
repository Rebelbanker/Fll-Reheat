import type { AircraftSpec, DamageState, SimState, WsoCallout } from '../sim';
import { FUEL_LOW_KG, gearWarning, pullUp } from './avionics';

// The recorded voice in the pilot's headset: short words for the few things that cannot wait. The most urgent one is said first, and each is repeated
// only after a pause. The navigator talks about everything else.

export interface VoiceInput {
  s: SimState;
  spec: AircraftSpec;
  damage: DamageState | null;
  /** A missile is on its way: a launch on the warning receiver, or one seen. */
  missile: boolean;
  /** The terrain-following autopilot is flying low on purpose. */
  terrainFollowing: boolean;
}

interface Warning { id: string; text: string; every: number }

/** Low and going down without the wheels out, but not yet at the point of PULL UP. */
function lowHeight(s: SimState): boolean {
  const d = s.data;
  return !d.weightOnWheels && !s.crashed && s.gearPos < 0.5 && d.altitudeAgl < 46 && d.verticalSpeed < -1.5;
}

export class VoiceWarnings {
  private readonly saidAt = new Map<string, number>();
  private quietUntil = 0;
  private callouts: WsoCallout[] = [];

  drainCallouts(): WsoCallout[] { return this.callouts.splice(0); }

  private active(c: VoiceInput): Warning[] {
    const { s, spec, damage } = c;
    const out: Warning[] = [];
    if (s.crashed) return out;
    if (pullUp(s)) out.push({ id: 'pull', text: 'Pull up, pull up', every: 4 });
    if (c.missile) out.push({ id: 'missile', text: 'Missile, missile', every: 20 });
    const burning = spec.damage && damage ? spec.damage.parts.filter((p) => damage.parts[p.id]?.burning) : [];
    for (const p of burning) {
      if (p.kind === 'engine') out.push({ id: `fire-${p.id}`, text: p.engine === 0 ? 'Fire, left engine' : 'Fire, right engine', every: 10 });
    }
    if (burning.some((p) => p.kind !== 'engine')) out.push({ id: 'fire', text: 'Fire', every: 10 });
    if (!c.terrainFollowing && !out.some((w) => w.id === 'pull') && lowHeight(s)) out.push({ id: 'low', text: 'Low height', every: 6 });
    if (gearWarning(s)) out.push({ id: 'gear', text: 'Landing gear', every: 8 });
    if (!s.data.weightOnWheels && s.fuelKg < FUEL_LOW_KG) out.push({ id: 'fuel', text: 'Fuel low', every: 90 });
    return out;
  }

  /** Call a few times a second; `now` in seconds. */
  step(now: number, c: VoiceInput): void {
    if (now < this.quietUntil) return;
    for (const w of this.active(c)) {
      if (now - (this.saidAt.get(w.id) ?? -Infinity) < w.every) continue;
      this.saidAt.set(w.id, now);
      this.quietUntil = now + 1.5;
      this.callouts.push({ callsign: 'WARNING', text: w.text, spoken: w.text, priority: 'urgent', category: 'critical' });
      return;
    }
  }
}
