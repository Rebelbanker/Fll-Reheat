import { qRotate, type Quat, type Vec3 } from './vec';

// Emergency Martin-Baker ejection sequence (NO pilot survival minigame):
//  1. Rocket punch-out (0..1.35 s): seat clears the cockpit up + aft with rocket boost.
//  2. Parachute deployment (1.35 s -> touchdown): canopy blooms, decelerates smoothly to ~5.6 m/s sink rate with gentle swing.
//  3. Touchdown on land or sea: chute collapses, holds 1.5 s, and signals missionEnd = true so the Sortie Debrief opens.
// Pure simulation module — zero Three.js or DOM imports.

export type EjectionPhase = 'idle' | 'rocket' | 'chute' | 'landed';

export interface EjectionState {
  phase: EjectionPhase;
  /** Pilot position in sim world axes (x east, y north, z up, m). */
  pos: Vec3;
  /** Pilot velocity (m/s). */
  vel: Vec3;
  /** Time since pulling the ejection handle (s). */
  ageS: number;
  /** Time spent on the ground/water after touching down (s). */
  landedAgeS: number;
  /** Canopy deployment fraction (0..1). */
  chuteOpen: number;
  /** Gentle pendulum sway angle (radians) under canopy. */
  swayRad: number;
  /** Altitude AGL (m) at the moment of ejection. */
  ejectAltAglM: number;
  /** True once touchdown beat completes and the mission should end cleanly. */
  missionEnd: boolean;
}

const ROCKET_DURATION_S = 1.35;
const CHUTE_OPEN_TIME_S = 1.1;
const CHUTE_SINK_MS = 5.6;
const POST_LAND_HOLD_S = 1.5;

export class EjectionSequence {
  state: EjectionState = {
    phase: 'idle',
    pos: { x: 0, y: 0, z: 0 },
    vel: { x: 0, y: 0, z: 0 },
    ageS: 0,
    landedAgeS: 0,
    chuteOpen: 0,
    swayRad: 0,
    ejectAltAglM: 0,
    missionEnd: false,
  };

  get active(): boolean {
    return this.state.phase !== 'idle';
  }

  reset(): void {
    this.state = {
      phase: 'idle',
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      ageS: 0,
      landedAgeS: 0,
      chuteOpen: 0,
      swayRad: 0,
      ejectAltAglM: 0,
      missionEnd: false,
    };
  }

  /** Initiate emergency ejection from the aircraft's current world position, velocity, and attitude. */
  trigger(aircraftPos: Vec3, aircraftVel: Vec3, aircraftQuat: Quat, groundAt: (x: number, y: number) => number): boolean {
    if (this.active) return false;
    // Aircraft body up in NED body axes is (0, 0, -1), slightly aft (-0.25, 0, -0.97)
    const upDir = qRotate(aircraftQuat, { x: -0.22, y: 0, z: -0.975 });
    // Ensure upward bias even if jet is inverted near the deck (Martin-Baker Mk 8/H7 zero-zero seat)
    const vzBoost = Math.max(24, upDir.z * 38);
    const vxBoost = upDir.x * 26;
    const vyBoost = upDir.y * 26;
    const gnd = Math.max(0, groundAt(aircraftPos.x, aircraftPos.y));
    this.state = {
      phase: 'rocket',
      pos: { x: aircraftPos.x, y: aircraftPos.y, z: Math.max(gnd + 2, aircraftPos.z + 2.2) },
      vel: {
        x: aircraftVel.x * 0.65 + vxBoost,
        y: aircraftVel.y * 0.65 + vyBoost,
        z: Math.max(18, aircraftVel.z * 0.45 + vzBoost),
      },
      ageS: 0,
      landedAgeS: 0,
      chuteOpen: 0,
      swayRad: 0,
      ejectAltAglM: Math.max(0, aircraftPos.z - gnd),
      missionEnd: false,
    };
    return true;
  }

  /** Step the ejection seat and parachute descent until touchdown and clean mission end. */
  step(dt: number, groundAt: (x: number, y: number) => number): EjectionState {
    const s = this.state;
    if (s.phase === 'idle') return s;

    s.ageS += dt;
    const groundZ = Math.max(0, groundAt(s.pos.x, s.pos.y));

    if (s.phase === 'rocket') {
      // Short 0.45 s rocket motor burn followed by aerodynamic deceleration until drogue/main chute deployment
      if (s.ageS < 0.45) {
        s.vel.z += 38 * dt;
      } else {
        s.vel.z -= 9.81 * dt;
      }
      const drag = Math.exp(-dt * 1.15);
      s.vel.x *= drag;
      s.vel.y *= drag;
      s.pos.x += s.vel.x * dt;
      s.pos.y += s.vel.y * dt;
      s.pos.z += s.vel.z * dt;
      if (s.ageS >= ROCKET_DURATION_S) {
        s.phase = 'chute';
      }
    } else if (s.phase === 'chute') {
      s.chuteOpen = Math.min(1, s.chuteOpen + dt / CHUTE_OPEN_TIME_S);
      // Canopy kills horizontal airspeed quickly and settles smoothly to gentle wind drift + 5.6 m/s descent
      const horizDamp = Math.exp(-dt * (1.8 + 2.5 * s.chuteOpen));
      s.vel.x = s.vel.x * horizDamp + 2.4 * (1 - horizDamp); // gentle North Atlantic breeze drift
      s.vel.y = s.vel.y * horizDamp + 1.1 * (1 - horizDamp);
      const targetVz = -CHUTE_SINK_MS;
      const vertRate = 1 - Math.exp(-dt * (0.9 + 3.8 * s.chuteOpen));
      s.vel.z += (targetVz - s.vel.z) * vertRate;
      s.pos.x += s.vel.x * dt;
      s.pos.y += s.vel.y * dt;
      s.pos.z += s.vel.z * dt;
      s.swayRad = Math.sin(s.ageS * 1.65) * 0.14 * s.chuteOpen;
    } else if (s.phase === 'landed') {
      s.chuteOpen = Math.max(0, s.chuteOpen - dt * 1.4);
      s.swayRad *= Math.exp(-dt * 4);
      s.landedAgeS += dt;
      if (s.landedAgeS >= POST_LAND_HOLD_S) {
        s.missionEnd = true;
      }
      return s;
    }

    // Touchdown check (ground or open sea)
    if (s.pos.z <= groundZ + 1.4 && (s.phase === 'chute' || s.ageS > 0.6)) {
      s.pos.z = groundZ + 1.2;
      s.vel.x = 0;
      s.vel.y = 0;
      s.vel.z = 0;
      s.phase = 'landed';
      s.landedAgeS = 0;
    }
    return s;
  }
}
