import { clamp, DEG } from './vec';
import type { ControlInput } from './controls';
import type { SimState } from './sim';

// Pure Cruise Autopilot (Heading / Waypoint + Altitude Hold, key A) and Wing Leveler (Shift+A).
// Sits cleanly beside Terrain Following Radar (TFR) between pilot inputs and the flight control system.
// Automatically yields / disengages when the pilot applies manual stick input or touches down.

export type AutopilotMode = 'off' | 'wing-level' | 'cruise';

export interface AutopilotTarget {
  /** Optional target heading in radians (clockwise from North). If omitted, holds heading captured on engage. */
  waypointHeadingRad?: number;
  /** True when Terrain Following Radar (TFR) owns the pitch axis; autopilot then holds heading/wings only. */
  tfrActive?: boolean;
}

const STICK_OVERRIDE = 0.22;
const MAX_BANK_RAD = 26 * DEG;
const MAX_CLIMB_RAD = 12 * DEG;

function wrapRad(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

export class CruiseAutopilot {
  mode: AutopilotMode = 'off';
  holdHeadingRad = 0;
  holdAltitudeM = 1500;
  followingWaypoint = false;

  reset(): void {
    this.mode = 'off';
    this.followingWaypoint = false;
  }

  /** Toggle full Cruise Autopilot (Heading/Waypoint + Altitude Hold). Returns a short HUD notice. */
  toggleCruise(state: SimState, waypointHeadingRad?: number, waypointLabel?: string): string {
    if (this.mode === 'cruise') {
      this.mode = 'off';
      this.followingWaypoint = false;
      return 'Autopilot OFF';
    }
    if (state.data.weightOnWheels || state.data.altitudeAgl < 30) {
      return 'Autopilot requires airborne flight (> 100 ft AGL)';
    }
    this.mode = 'cruise';
    this.holdAltitudeM = Math.max(150, state.data.altitudeMsl);
    if (waypointHeadingRad !== undefined && Number.isFinite(waypointHeadingRad)) {
      this.holdHeadingRad = waypointHeadingRad;
      this.followingWaypoint = true;
      const hdgDeg = String(Math.round(((waypointHeadingRad / DEG) + 360) % 360)).padStart(3, '0');
      const altFt = Math.round(this.holdAltitudeM / 0.3048);
      return `Autopilot ON — NAV ${waypointLabel ?? hdgDeg + '°'} · ALT ${altFt.toLocaleString('en-US')} ft`;
    }
    this.holdHeadingRad = state.data.heading;
    this.followingWaypoint = false;
    const hdgDeg = String(Math.round(((this.holdHeadingRad / DEG) + 360) % 360)).padStart(3, '0');
    const altFt = Math.round(this.holdAltitudeM / 0.3048);
    return `Autopilot ON — HDG ${hdgDeg}° · ALT ${altFt.toLocaleString('en-US')} ft`;
  }

  /** Toggle Wing Leveler (rolls wings gently to 0°, pilot keeps pitch). Returns a short HUD notice. */
  toggleWingLeveler(state: SimState): string {
    if (this.mode === 'wing-level') {
      this.mode = 'off';
      this.followingWaypoint = false;
      return 'Wing Leveler OFF';
    }
    if (state.data.weightOnWheels) return 'Wing Leveler requires airborne flight';
    this.mode = 'wing-level';
    this.followingWaypoint = false;
    return 'Wing Leveler ON (wings level hold)';
  }

  /** HUD badge text, or empty string when disengaged. */
  badge(): string {
    if (this.mode === 'cruise') return this.followingWaypoint ? 'AP NAV/ALT' : 'AP HDG/ALT';
    if (this.mode === 'wing-level') return 'AP LVL';
    return '';
  }

  /** Apply autopilot roll & pitch commands over the pilot's inputs. Disengages cleanly on stick override. */
  step(state: SimState, input: ControlInput, target: AutopilotTarget = {}): ControlInput {
    if (this.mode === 'off') return input;
    if (state.crashed || state.data.weightOnWheels) {
      this.mode = 'off';
      this.followingWaypoint = false;
      return input;
    }
    // Manual stick takeover immediately yields control back to the pilot.
    if (Math.abs(input.roll) > STICK_OVERRIDE || (this.mode === 'cruise' && !target.tfrActive && Math.abs(input.pitch) > STICK_OVERRIDE)) {
      this.mode = 'off';
      this.followingWaypoint = false;
      return input;
    }

    const d = state.data;
    const out: ControlInput = { ...input };

    if (this.mode === 'wing-level') {
      const bankErr = -d.roll;
      out.roll = clamp(bankErr * 0.9 - state.omega.x * 0.35, -0.45, 0.45);
      return out;
    }

    // Cruise mode: Heading / Waypoint Steering + Altitude Hold
    const wantedHdg = (this.followingWaypoint && target.waypointHeadingRad !== undefined)
      ? target.waypointHeadingRad
      : this.holdHeadingRad;
    const hdgErr = wrapRad(wantedHdg - d.heading);
    const wantedBank = clamp(hdgErr * 1.4, -MAX_BANK_RAD, MAX_BANK_RAD);
    const bankErr = wantedBank - d.roll;
    out.roll = clamp(bankErr * 0.95 - state.omega.x * 0.38, -0.55, 0.55);

    if (!target.tfrActive) {
      const altErrM = this.holdAltitudeM - d.altitudeMsl;
      const wantedGamma = clamp(altErrM * 0.0022, -MAX_CLIMB_RAD, MAX_CLIMB_RAD);
      const gammaErr = wantedGamma - d.gamma;
      // Smooth pitch command fed into assist/rate control
      out.pitch = clamp(gammaErr * 2.6 - state.omega.y * 0.45, -0.42, 0.42);
    }
    return out;
  }
}
