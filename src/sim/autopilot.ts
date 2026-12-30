import { clamp, DEG } from './vec';
import type { ControlInput } from './controls';
import type { SimState } from './sim';

// The autopilot: four separate holds (heading or route, height, speed, wings level), each switched on by itself or together with key A.
// It sits beside the terrain-following radar between the pilot's inputs and the flight control system. Moving the stick lets go of heading and height,
// moving the throttle lets go of the speed, and touching down lets go of everything.

export type AutopilotMode = 'off' | 'wing-level' | 'cruise';
type Lateral = 'off' | 'level' | 'heading' | 'route';

export interface AutopilotTarget {
  /** Heading to the next waypoint, or to steer home, in radians clockwise from north. The route hold follows it. */
  waypointHeadingRad?: number;
  /** Climb angle to fly while following the way home, radians: the route and height holds together follow it down to the runway. */
  approachGammaRad?: number;
  /** That way home is now the runway's own approach: near the ground the autopilot hands the landing to the pilot. */
  landing?: boolean;
  /** True when Terrain Following Radar (TFR) owns the pitch axis; autopilot then holds heading/wings only. */
  tfrActive?: boolean;
}

const STICK_OVERRIDE = 0.22;
const THROTTLE_OVERRIDE = 0.04;
const MAX_BANK_RAD = 26 * DEG;
const MAX_CLIMB_RAD = 12 * DEG;
const KT = 0.514444;
/** On the way down to a runway the autopilot hands back at this height above the ground, metres (200 ft). */
export const APPROACH_HANDOVER_M = 61;

function wrapRad(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

const deg3 = (rad: number): string => String(Math.round(((rad / DEG) + 360) % 360) % 360).padStart(3, '0');
const feet = (m: number): string => Math.round(m / 0.3048).toLocaleString('en-US');

export class CruiseAutopilot {
  private lateral: Lateral = 'off';
  altitudeHold = false;
  speedHold = false;
  holdHeadingRad = 0;
  holdAltitudeM = 1500;
  /** Held indicated airspeed, m/s. */
  holdCasMs = 200;
  /** The throttle the speed hold is asking for, 0 to 1. */
  throttle = 0;
  /** Where the throttle lever stood when the speed hold was switched on (null: not looked at yet). */
  private leverAtEngage: number | null = null;
  private trimThrottle = 0;
  private notices: string[] = [];

  get mode(): AutopilotMode {
    if (this.lateral === 'level' && !this.altitudeHold && !this.speedHold) return 'wing-level';
    return this.lateral !== 'off' || this.altitudeHold || this.speedHold ? 'cruise' : 'off';
  }

  /** True while the autopilot is flying the bank (heading, route or wings level). */
  get lateralHold(): boolean { return this.lateral !== 'off'; }
  get followingWaypoint(): boolean { return this.lateral === 'route'; }
  get headingHold(): boolean { return this.lateral === 'heading'; }

  /** A message for the pilot when a hold lets go by itself, or null. */
  takeNotice(): string | null { return this.notices.shift() ?? null; }

  reset(): void {
    this.lateral = 'off';
    this.altitudeHold = false;
    this.speedHold = false;
  }

  private refuse(state: SimState): string | null {
    return state.data.weightOnWheels || state.data.altitudeAgl < 30 ? 'Autopilot works in the air, above 100 ft' : null;
  }

  private catchAltitude(state: SimState): void {
    this.altitudeHold = true;
    this.holdAltitudeM = Math.max(150, state.data.altitudeMsl);
  }

  /** Key A: heading (or route) and height together, or everything off. Returns a short HUD notice. */
  toggleCruise(state: SimState, waypointHeadingRad?: number, waypointLabel?: string): string {
    if (this.mode === 'cruise') {
      this.reset();
      return 'Autopilot OFF';
    }
    const no = this.refuse(state);
    if (no) return no;
    this.catchAltitude(state);
    const alt = feet(this.holdAltitudeM);
    if (waypointHeadingRad !== undefined && Number.isFinite(waypointHeadingRad)) {
      this.holdHeadingRad = waypointHeadingRad;
      this.lateral = 'route';
      return `Autopilot ON: route to ${waypointLabel ?? deg3(waypointHeadingRad) + '°'}, height ${alt} ft`;
    }
    this.holdHeadingRad = state.data.heading;
    this.lateral = 'heading';
    return `Autopilot ON: heading ${deg3(this.holdHeadingRad)}°, height ${alt} ft`;
  }

  /** Wings level only; the pilot keeps pitch. Returns a short HUD notice. */
  toggleWingLeveler(state: SimState): string {
    if (this.lateral === 'level') {
      this.lateral = 'off';
      return 'Wing leveller OFF';
    }
    if (state.data.weightOnWheels) return 'The wing leveller works in the air';
    this.reset();
    this.lateral = 'level';
    return 'Wing leveller ON';
  }

  toggleHeading(state: SimState): string {
    if (this.lateral === 'heading') { this.lateral = 'off'; return 'Heading hold OFF'; }
    const no = this.refuse(state);
    if (no) return no;
    this.lateral = 'heading';
    this.holdHeadingRad = state.data.heading;
    return `Heading hold ON: ${deg3(this.holdHeadingRad)}°`;
  }

  /** The heading knob: turn the held heading 10 degrees at a time, switching the hold on if it is off. */
  turnHeading(state: SimState, dir: 1 | -1): string {
    if (this.lateral !== 'heading') {
      const no = this.refuse(state);
      if (no) return no;
      this.lateral = 'heading';
      this.holdHeadingRad = state.data.heading;
    }
    this.holdHeadingRad = (Math.round(this.holdHeadingRad / (10 * DEG)) + dir) * 10 * DEG;
    return `Heading hold: ${deg3(this.holdHeadingRad)}°`;
  }

  toggleRoute(state: SimState, waypointHeadingRad?: number, waypointLabel?: string): string {
    if (this.lateral === 'route') { this.lateral = 'off'; return 'Route hold OFF'; }
    const no = this.refuse(state);
    if (no) return no;
    if (waypointHeadingRad === undefined || !Number.isFinite(waypointHeadingRad)) return 'No waypoint to follow';
    this.lateral = 'route';
    this.holdHeadingRad = waypointHeadingRad;
    return `Route hold ON: ${waypointLabel ?? 'next waypoint'}`;
  }

  toggleAltitude(state: SimState): string {
    if (this.altitudeHold) { this.altitudeHold = false; return 'Height hold OFF'; }
    const no = this.refuse(state);
    if (no) return no;
    this.catchAltitude(state);
    return `Height hold ON: ${feet(this.holdAltitudeM)} ft`;
  }

  toggleSpeed(state: SimState): string {
    if (this.speedHold) { this.speedHold = false; return 'Speed hold OFF'; }
    const no = this.refuse(state);
    if (no) return no;
    this.speedHold = true;
    this.holdCasMs = Math.max(130 * KT, state.data.cas);
    this.leverAtEngage = null;
    return `Speed hold ON: ${Math.round(this.holdCasMs / KT)} kt`;
  }

  /** HUD badge text, or empty string when disengaged. */
  badge(): string {
    const parts: string[] = [];
    if (this.lateral === 'level') parts.push('LVL');
    if (this.lateral === 'heading') parts.push('HDG');
    if (this.lateral === 'route') parts.push('NAV');
    if (this.altitudeHold) parts.push('ALT');
    if (this.speedHold) parts.push('SPD');
    return parts.length > 0 ? `AP ${parts.join('/')}` : '';
  }

  /** Put the autopilot's roll, pitch and throttle in place of the pilot's for whatever is being held. */
  step(state: SimState, input: ControlInput, target: AutopilotTarget = {}, dt = 0.01): ControlInput {
    if (this.mode === 'off') return input;
    if (state.crashed || state.data.weightOnWheels) {
      this.reset();
      return input;
    }
    // The pilot's own hand takes the aircraft back at once: the stick lets go of heading and height, the throttle of the speed.
    const pitchHeld = this.altitudeHold && !target.tfrActive;
    if ((this.lateral !== 'off' && Math.abs(input.roll) > STICK_OVERRIDE) || (pitchHeld && Math.max(Math.abs(input.pitch), Math.abs(input.roll)) > STICK_OVERRIDE)) {
      if (this.lateral !== 'level') this.notices.push(this.speedHold ? 'You have the stick: only the speed is still held' : 'You have the stick: autopilot OFF');
      this.lateral = 'off';
      this.altitudeHold = false;
    }
    if (this.speedHold && this.leverAtEngage === null) {
      this.leverAtEngage = input.throttle;
      this.trimThrottle = input.throttle;
      this.throttle = input.throttle;
    }
    if (this.speedHold && Math.abs(input.throttle - (this.leverAtEngage ?? input.throttle)) > THROTTLE_OVERRIDE) {
      this.speedHold = false;
      this.notices.push('Speed hold OFF: you have the throttle');
    }

    const d = state.data;
    const out: ControlInput = { ...input };
    if (this.lateral !== 'off' || this.altitudeHold) out.autopilotEngaged = true;

    if (this.lateral === 'level') {
      out.roll = clamp(-d.roll * 0.9 - state.omega.x * 0.35, -0.45, 0.45);
    } else if (this.lateral !== 'off') {
      if (this.lateral === 'route' && target.waypointHeadingRad !== undefined) this.holdHeadingRad = target.waypointHeadingRad;
      const wantedBank = clamp(wrapRad(this.holdHeadingRad - d.heading) * 1.4, -MAX_BANK_RAD, MAX_BANK_RAD);
      out.roll = clamp((wantedBank - d.roll) * 0.95 - state.omega.x * 0.38, -0.55, 0.55);
    }

    if (this.altitudeHold && !target.tfrActive) {
      const following = this.lateral === 'route' && target.approachGammaRad !== undefined;
      if (following) {
        this.holdAltitudeM = Math.max(150, d.altitudeMsl); // where it levels off if the steering is switched off
        if (target.landing && d.altitudeAgl < APPROACH_HANDOVER_M) {
          this.reset();
          this.notices.push('Your landing: autopilot OFF');
          return input;
        }
      }
      const wantedGamma = following ? target.approachGammaRad! : clamp((this.holdAltitudeM - d.altitudeMsl) * 0.0022, -MAX_CLIMB_RAD, MAX_CLIMB_RAD);
      out.pitch = clamp((wantedGamma - d.gamma) * 2.6 - state.omega.y * 0.45, -0.42, 0.42);
    }

    if (this.speedHold) {
      const errKt = (this.holdCasMs - d.cas) / KT;
      const rateKt = state.casRate / KT;
      this.trimThrottle = clamp(this.trimThrottle + clamp(errKt * 0.35 - rateKt * 1.2, -6, 6) * 0.012 * dt, 0, 1);
      this.throttle = clamp(this.trimThrottle + errKt * 0.018 - rateKt * 0.05, 0, 1);
      out.throttle = this.throttle;
    }
    return out;
  }
}
