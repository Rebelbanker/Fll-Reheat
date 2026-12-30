// Pure post-mission landing detector for Campaign sorties.
// Automatically completes the sortie and opens the Debrief once the player has flown the mission,
// touched down safely at a friendly NATO airfield, and rolled out to taxi speed (preventing false
// triggers during takeoff, bounces, or touch-and-go circuits).

export interface FriendlyAirfieldRef {
  id: string;
  name: string;
  x: number;
  y: number;
}

export interface LandingCheckInput {
  dtS: number;
  simTimeS: number;
  posX: number;
  posY: number;
  altitudeAglM: number;
  groundSpeedMs: number;
  weightOnWheels: boolean;
  crashed: boolean;
  /** True once the sortie objective was completed or combat occurred (recon confirmed, enemy killed, or RTB called). */
  missionProgressed: boolean;
  /** True when aircraft is battle-damaged or low on fuel — allows immediate safe diversion recovery at any NATO airfield. */
  diversionEmergency?: boolean;
  friendlyAirfields: readonly FriendlyAirfieldRef[];
  /** Soviet-captured airfields: touching down & stopping here results in aircraft capture! */
  hostileAirfields?: readonly FriendlyAirfieldRef[];
}

export interface LandingTrackerState {
  hasBeenAirborne: boolean;
  touchdownAnnounced: boolean;
  rolloutHoldS: number;
}

export interface LandingCheckResult {
  state: LandingTrackerState;
  /** Non-null on the exact frame the aircraft first touches down at a friendly airfield after being airborne. */
  touchdownAirfield: FriendlyAirfieldRef | null;
  /** Non-null once the rollout is complete at a NATO-held airfield and the sortie should end safely. */
  completedAirfield: FriendlyAirfieldRef | null;
  /** Non-null if the aircraft rolled to a stop at a Soviet-captured airfield (airframe captured!). */
  capturedAirfield: FriendlyAirfieldRef | null;
}

export const FRIENDLY_LANDING_RADIUS_M = 5500;
const MIN_AIRBORNE_AGL_M = 15;
const MISSION_COMPLETE_SPEED_MS = 18; // ~35 kt rollout speed after mission progress
const MISSION_COMPLETE_HOLD_S = 1.5;
const FULL_STOP_SPEED_MS = 2.5;       // ~5 kt full stop
const FULL_STOP_HOLD_S = 0.6;
const ABORT_RTB_MIN_FLIGHT_S = 45;
const ABORT_RTB_SPEED_MS = 4;         // ~8 kt near-full stop for early RTB/abort
const ABORT_RTB_HOLD_S = 2.5;

export function createLandingTracker(startedAirborne = false): LandingTrackerState {
  return {
    hasBeenAirborne: startedAirborne,
    touchdownAnnounced: false,
    rolloutHoldS: 0,
  };
}

/** Find the closest friendly airfield within `FRIENDLY_LANDING_RADIUS_M`, or null if off-field. */
export function findNearestFriendlyAirfield(
  x: number,
  y: number,
  airfields: readonly FriendlyAirfieldRef[],
): FriendlyAirfieldRef | null {
  let best: FriendlyAirfieldRef | null = null;
  let bestDist = FRIENDLY_LANDING_RADIUS_M;
  for (const af of airfields) {
    const d = Math.hypot(x - af.x, y - af.y);
    if (d < bestDist) {
      bestDist = d;
      best = af;
    }
  }
  return best;
}

/** Advance landing-completion tracking by one frame. Pure and deterministic for unit tests. */
export function stepLandingCompletion(prev: LandingTrackerState, input: LandingCheckInput): LandingCheckResult {
  const next: LandingTrackerState = { ...prev };
  if (input.crashed) {
    next.rolloutHoldS = 0;
    return { state: next, touchdownAirfield: null, completedAirfield: null, capturedAirfield: null };
  }

  // Must climb cleanly off the runway before a landing can ever be registered.
  if (!input.weightOnWheels && input.altitudeAglM >= MIN_AIRBORNE_AGL_M) {
    next.hasBeenAirborne = true;
    next.touchdownAnnounced = false;
    next.rolloutHoldS = 0;
    return { state: next, touchdownAirfield: null, completedAirfield: null, capturedAirfield: null };
  }

  if (!next.hasBeenAirborne || !input.weightOnWheels) {
    next.rolloutHoldS = 0;
    return { state: next, touchdownAirfield: null, completedAirfield: null, capturedAirfield: null };
  }

  const dt = Math.max(0, Math.min(input.dtS, 0.25));
  const af = findNearestFriendlyAirfield(input.posX, input.posY, input.friendlyAirfields);
  if (!af) {
    const hostile = input.hostileAirfields
      ? findNearestFriendlyAirfield(input.posX, input.posY, input.hostileAirfields)
      : null;
    if (hostile && input.groundSpeedMs <= MISSION_COMPLETE_SPEED_MS) {
      next.rolloutHoldS += dt;
      if (next.rolloutHoldS >= 2.0) {
        return { state: next, touchdownAirfield: null, completedAirfield: null, capturedAirfield: hostile };
      }
      return { state: next, touchdownAirfield: null, completedAirfield: null, capturedAirfield: null };
    }
    next.rolloutHoldS = 0;
    return { state: next, touchdownAirfield: null, completedAirfield: null, capturedAirfield: null };
  }

  let touchdownAirfield: FriendlyAirfieldRef | null = null;
  if (!next.touchdownAnnounced) {
    next.touchdownAnnounced = true;
    touchdownAirfield = af;
  }

  if (input.missionProgressed || input.diversionEmergency) {
    if (input.groundSpeedMs <= MISSION_COMPLETE_SPEED_MS) {
      next.rolloutHoldS += dt;
      const reqHold = input.groundSpeedMs <= FULL_STOP_SPEED_MS ? FULL_STOP_HOLD_S : MISSION_COMPLETE_HOLD_S;
      if (next.rolloutHoldS >= reqHold) {
        return { state: next, touchdownAirfield, completedAirfield: af, capturedAirfield: null };
      }
    } else {
      next.rolloutHoldS = 0;
    }
  } else if (input.simTimeS >= ABORT_RTB_MIN_FLIGHT_S && input.groundSpeedMs <= ABORT_RTB_SPEED_MS) {
    next.rolloutHoldS += dt;
    if (next.rolloutHoldS >= ABORT_RTB_HOLD_S) {
      return { state: next, touchdownAirfield, completedAirfield: af, capturedAirfield: null };
    }
  } else {
    next.rolloutHoldS = 0;
  }

  return { state: next, touchdownAirfield, completedAirfield: null, capturedAirfield: null };
}
