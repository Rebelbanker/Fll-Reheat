import type { WsoCallout } from './wso';

// Radio silence on a wartime strike, as RAF crews flew it: nobody transmits on the way to the target, the crew talks on the intercom, the wingman
// checks in once when the attack is over, and the radio comes back when the enemy is behind. Pure: no sound, no screen.

/** Clear of the enemy: this far from the target, and nobody after us for this long. */
const CLEAR_M = 40_000;
const CLEAR_S = 30;
/** The check-in waits until nothing has been after us for this long. */
const CALM_S = 8;
/** Coming home without having attacked: near the field the radio is needed to land. */
const HOME_M = 40_000;
const AWAY_M = 60_000;
/** Hit or miss, the attack is over when the target was this near and is now this much farther away. */
const PASSED_M = 15_000;

export interface SilenceView {
  timeS: number;
  /** Rolling for take-off, or in the air. */
  underWay: boolean;
  /** The objective is met, or the way home is set. */
  done: boolean;
  /** Bombs and missiles for targets on the ground still on board. */
  weaponsLeft: number;
  /** A radar lock or a missile is on us, or we are inside the reach of a missile site. */
  threat: boolean;
  targetM: number;
  homeM: number;
}

/** What to say at this moment: silence begins, the wingman checks in, or the radio is back. */
export type SilenceEvent = 'begin' | 'check-in' | 'open';

/** Our own crew, answers, and calls about danger to us or an aircraft lost are heard; nobody else transmits. */
export function heardInSilence(c: WsoCallout): boolean {
  return Boolean(c.asked || c.breaksSilence) || /^(WARNING|WSO|RIO|GCI)$/i.test(c.callsign.trim());
}

export class RadioSilence {
  private phase: 'waiting' | 'silent' | 'checked-in' | 'open' = 'open';
  /** The pilot switched it on himself: it stays until he switches it off. */
  private byHand = false;
  private away = false;
  private calmSinceS: number | null = null;
  private armed = false;
  private nearestM = Infinity;

  get on(): boolean { return this.phase !== 'open'; }

  /** A new flight. `strike`: into enemy country, in wartime. */
  start(strike: boolean): void {
    this.phase = strike ? 'waiting' : 'open';
    this.byHand = this.away = this.armed = false;
    this.nearestM = Infinity;
    this.calmSinceS = null;
  }

  toggle(): boolean {
    this.byHand = !this.on;
    this.phase = this.byHand ? 'silent' : 'open';
    return this.on;
  }

  step(v: SilenceView): SilenceEvent | null {
    if (!this.on || this.byHand) return null;
    if (this.phase === 'waiting') {
      if (!v.underWay) return null;
      this.phase = 'silent';
      return 'begin';
    }
    if (v.homeM > AWAY_M) this.away = true;
    if (v.weaponsLeft > 0) this.armed = true;
    this.nearestM = Math.min(this.nearestM, v.targetM);
    const offTarget = v.done || (this.armed && v.weaponsLeft === 0) || (this.nearestM < PASSED_M && v.targetM > this.nearestM + PASSED_M);
    if (v.threat) this.calmSinceS = null;
    else this.calmSinceS ??= v.timeS;
    const calmS = this.calmSinceS === null ? 0 : v.timeS - this.calmSinceS;
    if (this.phase === 'silent' && offTarget && calmS >= CALM_S) {
      this.phase = 'checked-in';
      return 'check-in';
    }
    if ((this.phase === 'checked-in' && v.targetM > CLEAR_M && calmS >= CLEAR_S) || (this.away && v.homeM < HOME_M && calmS >= CALM_S)) {
      this.phase = 'open';
      return 'open';
    }
    return null;
  }
}
