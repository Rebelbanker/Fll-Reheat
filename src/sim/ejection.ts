import { Rng } from './battle/rng';
import type { DamageSpec, DamageState } from './combat/damage';
import { crewDeathChance, escapeFit, fireSeat, stepJumper, type Jumper, type WindAt } from './crewEscape';
import type { Quat, Vec3 } from './vec';

// The player's own ejection (no survival minigame): pilot and navigator, each like any other flyer (`crewEscape.ts`).
// Once he has landed, or from high up after 30 s in the air, `missionEnd` opens the debrief.
// Pure simulation module — zero Three.js or DOM imports.

export type EjectionPhase = 'idle' | 'rocket' | 'chute' | 'landed';

export interface EjectionState {
  /** `rocket`: still in the seat (from high up that is a long fall on the small parachute). */
  phase: EjectionPhase;
  /** Pilot position in sim world axes (x east, y north, z up, m). */
  pos: Vec3;
  /** Time since pulling the ejection handle (s). */
  ageS: number;
  /** Altitude AGL (m) at the moment of ejection. */
  ejectAltAglM: number;
  /** True once touchdown beat completes and the mission should end cleanly. */
  missionEnd: boolean;
}

const POST_LAND_HOLD_S = 4;
/** From high up the way down takes many minutes: the flight ends once he has been safely on his way down this long, s. */
const CANOPY_WATCH_S = 30;

const idle = (): EjectionState => ({ phase: 'idle', pos: { x: 0, y: 0, z: 0 }, ageS: 0, ejectAltAglM: 0, missionEnd: false });

export class EjectionSequence {
  state: EjectionState = idle();
  /** Pilot first, then the navigator, if he lives. */
  readonly crew: Jumper[] = [];
  /** The pilot died in the hit: nobody is left to pull the handle. */
  killed = false;
  navigatorLost = false;

  get active(): boolean {
    return this.state.phase !== 'idle';
  }

  reset(): void {
    this.state = idle();
    this.crew.length = 0;
    this.killed = this.navigatorLost = false;
  }

  /**
   * Initiate emergency ejection from the aircraft's current world position, velocity, and attitude. The hits it took (`hurt`) decide who lives:
   * a pilot whose jet still flies is alive, but in one that was blown apart (`brokenUp`) he may not be. False if nobody is left to do it.
   */
  trigger(aircraftPos: Vec3, aircraftVel: Vec3, aircraftQuat: Quat, groundAt: (x: number, y: number) => number, aircraftId = 'tsr2', hurt: { spec?: DamageSpec; state: DamageState | null } | null = null, brokenUp = false): boolean {
    if (this.active || this.killed) return false;
    const fit = escapeFit(aircraftId, 'blue', 'strike')!;
    const gnd = Math.max(0, groundAt(aircraftPos.x, aircraftPos.y));
    const from = { ...aircraftPos, z: Math.max(gnd + 2, aircraftPos.z) };
    const rng = new Rng(Math.round(aircraftPos.x * 7 + aircraftPos.y * 13));
    // Nothing goes wrong by bad luck alone with a jet that was never hit.
    const hit = Object.values(hurt?.state?.parts ?? {}).some((p) => p.hp < p.maxHp);
    const death = hurt && hit ? crewDeathChance(hurt.spec, hurt.state) : 0;
    if (death >= 1 || (brokenUp && rng.chance(death))) { this.killed = true; return false; }
    this.navigatorLost = fit.crew > 1 && rng.chance(death);
    for (let i = 0; i < fit.crew; i++) {
      if (i > 0 && this.navigatorLost) continue;
      const j = fireSeat(`player:${i}`, 'blue', fit, from, aircraftVel, aircraftQuat, i, rng, true);
      // Two seats from one cockpit are canted a little to either side.
      if (fit.crew > 1) { const s = i ? -5 : 5; j.vel.x += Math.cos(j.yawRad) * s; j.vel.y -= Math.sin(j.yawRad) * s; }
      this.crew.push(j);
    }
    this.state = { ...idle(), phase: 'rocket', pos: this.crew[0]!.pos, ejectAltAglM: Math.max(0, aircraftPos.z - gnd) };
    return true;
  }

  /** Step the crew down until touchdown and clean mission end. */
  step(dt: number, groundAt: (x: number, y: number) => number, windAt?: WindAt, timeS = 0): EjectionState {
    const s = this.state;
    if (s.phase === 'idle') return s;
    s.ageS += dt;
    for (const j of this.crew) stepJumper(j, dt, timeS, groundAt, windAt);
    const pilot = this.crew[0]!;
    s.pos = pilot.pos;
    s.phase = pilot.phase === 'seat' ? 'rocket' : pilot.phase === 'chute' ? 'chute' : 'landed';
    if (s.ageS >= CANOPY_WATCH_S || pilot.downS >= POST_LAND_HOLD_S) s.missionEnd = true;
    return s;
  }
}
