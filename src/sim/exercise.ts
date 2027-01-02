import type { DamageState } from './combat/damage';
import { length, type Vec3 } from './vec';

// An exercise such as Red Flag (ADR-146). Nobody is hurt by the other side: each hit is counted on paper, and range control says over the radio who
// is dead. The crew then does what real crews did: switches safe, full reheat, nose up and a roll so that everybody can see they are out, and off the
// range at height. Once a flight they may come back alive at the point where the range begins. This file is the crew's and range control's part;
// the engagement (combat/engagement.ts) does the counting. Where the steps come from is in ADR-146.

/** Enough on paper to call it a kill: something shot off or on fire, or an engine stopped. */
export function deadOnPaper(st: DamageState): boolean {
  if (st.destroyed || st.crippled || st.enginesOut.length > 0) return true;
  for (const k in st.parts) if (st.parts[k]!.destroyed || st.parts[k]!.burning) return true;
  return false;
}

export interface ExercisePlace { x: number; y: number; name: string }
export interface KeepOut extends ExercisePlace { radiusM: number }

export interface ExerciseRules {
  /** What the crew is called on the radio: "Limey One". */
  callsign: string;
  /** Who watches the range: "Range Control". */
  control: string;
  /** Where somebody who was shot down comes back alive. */
  backAt: ExercisePlace;
  /** Nobody flies here. */
  keepOut?: readonly KeepOut[];
}

export interface ExerciseView {
  timeS: number;
  pos: Vec3;
  vel: Vec3;
  /** Turning rate in the jet's own axes, rad/s. */
  rollRate: number;
  onGround: boolean;
  /** Terrain following is on, and would keep the jet down. */
  following?: boolean;
  /** Left of a full load, 0 to 1. */
  fuel: number;
  /** Where the attack goes, for the way back. */
  target: { x: number; y: number } | null;
  /** A fighter sits close behind, low down, and there is a retarded bomb to drop in front of him. */
  chased?: boolean;
}

export interface ExerciseLine { from: 'control' | 'crew'; text: string; urgent?: boolean }

export interface ExerciseDeath { atS: number; by: string; backAtS: number | null }

type Phase = 'alive' | 'called' | 'show' | 'leave' | 'home';

/** Range control needs this long to work out whose missile it was. */
const CALL_S = 2.5;
const SAFE_S = 6;
const SHOW_S = 9.5;
/** How long the navigator waits for the roll before he lets it go. */
const SHOW_PATIENCE_S = 30;
const ROLL_DONE_RAD = (330 * Math.PI) / 180;
/** Near enough to the point, m. */
const BACK_WITHIN_M = 9_000;
/** With less fuel than this there is no second go. */
const FUEL_FOR_ANOTHER = 0.42;
const KEEP_OUT_WARN_M = 14_000;
/** The 1977 Buccaneer crews' word for it, said again after this long. */
const KNICKERS_AGAIN_S = 40;
const NM = 1852;

const bearingWords = (a: { x: number; y: number }, b: { x: number; y: number }): string => {
  const deg = Math.round(((Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI + 360) % 360) % 360;
  return String(deg).padStart(3, '0');
};
const nm = (a: { x: number; y: number }, b: { x: number; y: number }): number => Math.max(1, Math.round(Math.hypot(a.x - b.x, a.y - b.y) / NM));

export class ExerciseDirector {
  readonly deaths: ExerciseDeath[] = [];
  /** Names of the forbidden areas that were flown through. */
  readonly trespassed: string[] = [];
  phase: Phase = 'alive';
  private since = 0;
  private said = 0;
  private rolled = 0;
  private knickersAtS = -Infinity;
  private readonly warned = new Set<string>();

  constructor(readonly rules: ExerciseRules) {}

  /** The engagement has counted the player out. */
  hit(by: string, timeS: number): void {
    this.deaths.push({ atS: timeS, by, backAtS: null });
    this.phase = 'called';
    this.since = timeS;
    this.said = 0;
    this.rolled = 0;
  }

  /** Where the crew steers while they are out, instead of their route. */
  steerTo(): ExercisePlace | 'home' | null {
    return this.phase === 'leave' ? this.rules.backAt : this.phase === 'home' ? 'home' : null;
  }

  /** `back`: from now on they are in the fight again. */
  step(dt: number, v: ExerciseView): { lines: ExerciseLine[]; back: boolean } {
    const lines: ExerciseLine[] = [];
    let back = false;
    const say = (from: ExerciseLine['from'], text: string, urgent = false): void => { lines.push({ from, text, ...(urgent ? { urgent } : {}) }); };
    this.watchKeepOut(v, say);
    const t = v.timeS - this.since;
    const { callsign, backAt } = this.rules;

    if (this.phase === 'alive' && v.chased && v.timeS - this.knickersAtS > KNICKERS_AGAIN_S) {
      this.knickersAtS = v.timeS;
      say('crew', 'Fighter close behind! Knickers, knickers! Drop one in his face!', true);
    }
    if (this.phase === 'called') {
      if (this.said === 0 && t >= CALL_S) {
        this.said = 1;
        say('control', `${callsign}, you are dead. ${this.deaths.at(-1)!.by}.`, true);
      } else if (this.said === 1 && t >= SAFE_S) {
        this.said = 2;
        say('crew', "That's us. Switches safe, stop the attack.", true);
      } else if (this.said === 2 && t >= SHOW_S) {
        this.phase = 'show';
        this.since = v.timeS;
        say('crew', v.onGround ? 'We were dead before we flew. Stay where you are.' : `${v.following ? 'Terrain following off. ' : ''}Full reheat, nose up, and roll her. Let them all see we're dead.`, true);
      }
    } else if (this.phase === 'show') {
      // Any roll counts, with the nose anywhere above a shallow dive: this is a signal, not a display.
      if (v.vel.z > -20) this.rolled += v.rollRate * dt;
      const shown = Math.abs(this.rolled) >= ROLL_DONE_RAD;
      if (!shown && t < SHOW_PATIENCE_S) return { lines, back };
      this.since = v.timeS;
      const lead = shown ? "That'll do, they've all seen it." : 'Never mind the roll, they know.';
      const again = this.deaths.length === 1 && v.fuel >= FUEL_FOR_ANOTHER;
      this.phase = again ? 'leave' : 'home';
      say('crew', again
        ? `${lead} Steer ${bearingWords(v.pos, backAt)} for ${backAt.name}, ${nm(v.pos, backAt)} miles, and stay high. We come alive again there. Or take us home, your choice.`
        : `${lead} ${this.deaths.length > 1 ? "That's twice today." : 'No fuel for another go.'} Stay high and take us home.`);
    } else if (this.phase === 'leave') {
      if (Math.hypot(v.pos.x - backAt.x, v.pos.y - backAt.y) <= BACK_WITHIN_M) {
        this.phase = 'alive';
        this.deaths.at(-1)!.backAtS = v.timeS;
        back = true;
        say('control', `${callsign}, you are alive again. Back in the fight.`, true);
        say('crew', v.target ? `Down we go. ${bearingWords(v.pos, v.target)} for the target, ${nm(v.pos, v.target)} miles. Master arm when you're ready.` : "Down we go. Master arm when you're ready.");
      } else if (v.fuel < FUEL_FOR_ANOTHER * 0.8) {
        this.phase = 'home';
        say('crew', "We've burnt too much for another go. Take us home.");
      }
    }
    return { lines, back };
  }

  private watchKeepOut(v: ExerciseView, say: (from: ExerciseLine['from'], text: string, urgent?: boolean) => void): void {
    if (v.onGround) return;
    for (const k of this.rules.keepOut ?? []) {
      const d = { x: k.x - v.pos.x, y: k.y - v.pos.y, z: 0 };
      const edge = length(d) - k.radiusM;
      const closing = d.x * v.vel.x + d.y * v.vel.y > 0;
      if (edge < 0) {
        if (this.trespassed.includes(k.name)) continue;
        this.trespassed.push(k.name);
        say('control', `${this.rules.callsign}, you are inside ${k.name}. Leave now, heading ${bearingWords({ x: k.x, y: k.y }, v.pos)}.`, true);
        say('crew', 'Somebody is going to want a word with us when we land.');
      } else if (edge < KEEP_OUT_WARN_M && closing && !this.warned.has(k.name)) {
        // Only if this course really goes in.
        const sp = Math.hypot(v.vel.x, v.vel.y) || 1;
        if (Math.abs(d.x * v.vel.y - d.y * v.vel.x) / sp > k.radiusM) continue;
        this.warned.add(k.name);
        say('crew', `That's ${k.name} on the nose. Nobody goes in there. Turn away.`, true);
      } else if (edge > KEEP_OUT_WARN_M * 2) this.warned.delete(k.name);
    }
  }
}
