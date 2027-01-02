import { createAiAirframe, flyAiAirframe } from '../ai/airframe';
import { fullPowerFuelKg, homeAim, homeTrip, type HomeTrip } from '../ai/fuelPlan';
import { stallSpeedMs } from '../ai/hands';
import type { AircraftSpec } from '../aircraft';
import type { RunwaySpec } from '../world';
import { atmosphere } from '../atmosphere';
import { attitudeFromEuler } from '../attitude';
import { K_OPTICAL, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import { type AtmosphereField } from '../sensors/transmission';
import type { Decoy } from '../countermeasures';
import { DEG, G0, clamp, dot, length, normalize, qRotate, sub, type Quat, type Vec3 } from '../vec';
import type { AirframeFx } from './airframeFx';
import type { NavalGciVector } from './navalRadar';
import { avoidSamThreatRings, type SamThreatZone } from './samSite';
import type { AiWeaponAvailability } from './weaponDamage';
import { fighterStyle } from '../ai/doctrine';
import { awayFrom, dragNotBreak, pursuit, reasonToLeave, threatens, maskingPoint } from '../ai/decisions';
import type { WeaponSpec } from '../weapons';
import { missileTtgS } from './dlz';
import {
  type FighterAiMode, type FighterAiSpec, fighterUpFromState, evaluateFighterVisual, evaluateFighterIrst, evaluateFighterRwrWarning,
  evaluateFighterRadar, isInCockpitBlindSix,
} from './fighterSensors';
import { type FighterAiState, evaluateMissileWez } from './fighterTargets';

// Moved to their own files; still offered here for the code that asks this file for them.
export {
  type FighterAiMode, type FighterDoctrine, type FighterRadarSpec, type FighterIrstSpec, type FighterCockpitViewSpec, type FighterAiSpec,
  fighterAiSpecFromAircraft, registerFighterAiSpec, unregisterFighterAiSpec, fighterAiSpecFor, fighterUpFromState, type FighterRadarCheck,
  evaluateFighterRadar, type FighterIrstCheck, evaluateFighterIrst, type FighterVisualCheck, evaluateFighterVisual, evaluateFighterRwrWarning,
  isInCockpitBlindSix,
} from './fighterSensors';
export {
  type FighterAiState, type FighterTargetCandidate, type FighterTargetSelection, type MissileWezResult, RADAR_GLANCE_S, selectFighterTarget,
  evaluateMissileWez,
} from './fighterTargets';

export interface FighterAiStepInput {
  /** What his senses have actually picked up of the target (see `senses` in selectFighterTarget). Left out: every sensor answers at once. */
  acquired?: { visual: boolean; radar: boolean; irst: boolean; memory: boolean };
  dt: number;
  hostilitiesOpen: boolean;
  /** Engaged target position (player aircraft, or opponent AI aircraft in team-vs-team combat). */
  playerPos: Vec3;
  playerVel: Vec3;
  playerInReheat: boolean;
  playerIrScale?: number;
  playerAlive: boolean;
  /** When false (e.g. Lightning F.6 escort with no red bandits in range), fighter stays on high-cover escort / CAP. */
  hasHostileTarget?: boolean;
  /** Live target RCS (m²) and active X-band ECM jamming (dB) for onboard airborne radar physics. */
  playerRcsM2?: number;
  playerEcmDb?: number;
  /** Live Kiev carrier position (null if Kiev is sunk/burning or in Free Flight). */
  carrierPos: Vec3 | null;
  /** Live escorted friendly position (e.g. player's TSR-2) for RAF Lightning F.6 escort flights. */
  escortAnchorPos?: Vec3 | null;
  /** That aircraft's velocity, so the escort can hold station on it. */
  escortAnchorVel?: Vec3 | null;
  /** His place in the formation (0, 1, 2): each has its own side and height, so that two aircraft never steer for the same point. */
  slot?: number;
  /** The cheapest way home from here and the fuel for it; null with nowhere to land. */
  homeTrip?: HomeTrip | null;
  /**
   * Live Soviet shipborne / land EWR / MiG-31 airborne GCI vector (from NavalRadarNetwork).
   * - `NavalGciVector`: Soviet GCI has a confirmed (or coasting) track and is vectoring this fighter.
   * - `null` or omitted: no controller is directing this fighter (no network, or no track in range).
   *   It then knows only what its own eyes, radar, infrared search and warning receiver find.
   */
  gciVector?: NavalGciVector | null;
  /** True if this fighter currently has a live SARH missile in flight requiring STT illumination. */
  sarhMissileInFlight?: boolean;
  /** True if a hostile missile is closing on this fighter within 6.5 km. */
  missileThreatClosing: boolean;
  /** Optional world position of the closing missile (checks cockpit blind-six reaction lag!). */
  missileThreatPos?: Vec3 | null;
  /** Optional velocity of the closing missile for ttgS-phased defensive maneuvering. */
  missileThreatVel?: Vec3 | null;
  /** True if the closing missile is passive IR (Red Top / AIM-9L / R-60M / R-73) with no RWR launch warning. */
  missileThreatIsIr?: boolean;
  /** True when caller (`Engagement.pilotKnowsOfMissile`) has already applied cockpit reaction delay. */
  missileAlreadyReacted?: boolean;
  /** True if the closing missile is a radar-guided SAM — beams emitter & dives under radar floor. */
  missileThreatIsSam?: boolean;
  /** Optional SAM fire-control radar origin so fighter beams 90 deg to the emitter radar. */
  samEmitterPos?: Vec3 | null;
  /** Active unsuppressed hostile SAM threat rings to avoid when not in active defensive evasion. */
  samThreatZones?: ReadonlyArray<SamThreatZone>;
  /** Active hostile AAA/SPAAG gun site firing at this fighter (breaks/climbs clear when not defensive). */
  aaaThreatPos?: Vec3 | null;
  /** Optical atmospheric clarity (0..1) for visual pickup degradation in Icelandic cloud/rain. */
  visibilityFrac?: number;
  /** Infrared atmospheric clarity (0..1) for IRST pickup degradation in cloud/rain. */
  irVisibilityFrac?: number;
  /** Target presented visual cross-section (m²) & world sun direction for night/glare/contrail checks. */
  playerVisualAreaM2?: number;
  sunDir?: Vec3;
  /** SPO-15 Berioza / RWR emitter awareness from engaged target's radar. */
  playerRadarEmitting?: boolean;
  playerRadarLockingMe?: boolean;
  playerFwd?: Vec3;
  /** Optional real seeker LOS/weather/sun check pre-computed by Engagement via observeHeat. */
  irSeekerReady?: boolean;
  /** True if a friendly aircraft sits inside this fighter's forward firing cone closer than the target. */
  friendlyInFireCone?: boolean;
  /** True if an allied missile from another shooter is already inbound on this target. */
  alliedMissileClosing?: boolean;
  /** Optional airframe damage effects (reduced lift, control authority, thrust, engine fire, extra drag, fuel leak). */
  airframeFx?: AirframeFx | null;
  /** Mortally damaged: break off and head home. */
  crippled?: boolean;
  /** Optional damaged weapon/radar availability flags. */
  weaponAvail?: AiWeaponAvailability;
  /** True if this fighter currently carries live IR flares (enables throttle-chop IR defense). */
  hasFlares?: boolean;
  /** Hostile standoff barrage jammers (e.g. Tu-16K Badger-H) attenuating onboard fighter radar within ±18°. */
  jammers?: ReadonlyArray<{ id: string; pos: Vec3; powerDb: number }>;
  los: LosTerrain | null;
  groundAt: (x: number, y: number) => number;
  air?: AtmosphereField | null;
  decoys?: ReadonlyArray<Decoy>;
  fighterQ?: Quat;
  /** Skill scale from campaign difficulty (0.65 rookie .. 1.15 ace). */
  skill: number;
  /** Enemy and friendly fighters (himself included) he knows of close by. Left out: he does not weigh the odds. */
  odds?: { enemies: number; friends: number } | null;
  /** In a pair attacking one target: the one further off swings wide while the nearer goes in. */
  pairSupport?: boolean;
  /** Coordinated 2-ship element role and partner telemetry for BVR bracket, drag-and-bag, and Grinder tactics. */
  pairRole?: 'lead' | 'wing' | null;
  matePos?: Vec3 | null;
  mateMode?: FighterAiMode | null;
  mateDefensive?: boolean;
  mateSpiked?: boolean;
  mateDragging?: boolean;
  /** WeaponSpecs wired from Engagement for real kinematic DLZ shot discipline. */
  bvrWeaponSpec?: WeaponSpec | null;
  irWeaponSpec?: WeaponSpec | null;
  /** Thickness of the target's condensation trail (0..1). */
  playerContrail?: number;
  /** Where a sweeping fighter's controller last reported the enemy, when there is nothing to intercept yet. */
  sweepToward?: Vec3 | null;
  /** The target is a type that carries long-range radar missiles. */
  playerBvrArmed?: boolean;
  /** ... and that stays to turn in a close fight. */
  playerDogfighter?: boolean;
  /** An enemy fighter whose radar his own warning receiver hears locked on him: where it is. */
  spikeFrom?: Vec3 | null;
}

export interface FighterAiStepOutput {
  /** True on a tick when any missile (BVR SARH or close-in IR) is launched. */
  launchMissile: boolean;
  /** Exact weapon ID launched this tick ('r-24r', 'r-27r', 'r-33', 'r-60m', 'r-73', 'red-top', 'aim-9l'), or null. */
  launchWeaponId: string | null;
  fireGunShells: Array<{ pos: Vec3; vel: Vec3 }>;
  gunBurstStarted: boolean;
  modeChanged: FighterAiMode | null;
  /** True on the one tick when he first notices that fuel is getting low. */
  jokerCalled?: boolean;
}

/**
 * Fuel (ADR-123). Bingo is the fuel to get home and land, plus this many seconds of full power to get away when enemy fighters are
 * near. Joker comes this much earlier: he finishes the fight he is in but starts no distant one (estimated).
 */
const ESCAPE_POWER_S = 40;
const JOKER_POWER_S = 60;
/** With joker fuel he only takes on what is already this close (estimated). */
const JOKER_FIGHT_M = 20_000;
/** An enemy this close with his nose on him keeps him in the fight: turning away would only give the shot (estimated). */
const PINNED_M = 5_000;
/** He goes once he has had an opening for this long, s. */
const OPENING_S = 1;

/** An escort's station: this far behind the aircraft it covers, weaving this far either side, once in this many seconds. */
const ESCORT_TRAIL_M = 1_500;
const ESCORT_WEAVE_M = 2_500;
/** Sideways and upward distance between two aircraft of a formation. */
const SLOT_SIDE_M = 1_500;
const SLOT_UP_M = 300;
const ESCORT_WEAVE_PERIOD_S = 70;
/** Throttle while breaking against a heat-seeking missile with flares to drop (0 idle, 1 military). */
const FLARE_DEFENCE_POWER = 0.3;
/** Inside this distance of its target an intercepting aircraft goes to full power. */
const FULL_POWER_RANGE_M = 25_000;
/** A controlled pilot who loses his controller flies the last order this long, then searches round it this long (s). Estimated. */
const LAST_ORDER_S = 75;
const SEARCH_S = 75;
/** Inside this distance he does not break off for being outnumbered (estimated). */
const ROOM_TO_LEAVE_M = 8_000;

export function createFighterAi(
  pos: Vec3,
  headingRad: number,
  speedMs: number,
  homePos: Vec3,
  carrierTethered: boolean,
  spec: FighterAiSpec,
  aircraft: AircraftSpec,
  runways?: ReadonlyArray<RunwaySpec>,
): FighterAiState {
  const sp = clamp(speedMs, 145, Math.max(320, spec.maxMach * 300));
  const vel: Vec3 = { x: Math.sin(headingRad) * sp, y: Math.cos(headingRad) * sp, z: 0 };
  const pilot: Omit<FighterAiState, 'airframe'> = {
    spec,
    crashed: null,
    mode: 'cap',
    pos: { ...pos },
    vel,
    q: attitudeFromEuler(headingRad, 0, 0),
    headingRad,
    pitchRad: 0,
    bankRad: 0,
    speedMs: sp,
    fuelKg: spec.startFuelKg,
    missilesLeft: spec.missiles,
    bvrMissilesLeft: spec.bvrMissiles ?? 0,
    missileCooldownS: 3.0,
    gunRoundsLeft: spec.gunRounds,
    gunBurstLeftS: 0,
    gunCooldownS: 0,
    gunAccS: 0,
    homePos: { ...homePos },
    rtbPos: { ...homePos },
    carrierTethered,
    capAngleRad: headingRad,
    breakSign: 1,
    lastG: 1,
    gciAlerted: false,
    gciDetectedBy: null,
    gciRadarName: null,
    gciCoasting: false,
    radarEmitting: Boolean(spec.radar && !(spec.radar.emconSnapRangeM && spec.radar.emconSnapRangeM > 0)),
    radarLocked: false,
    irstLocked: false,
    illuminating: false,
    extendTimerS: 0,
    salvoFollowupS: 0,
    salvoWeaponId: null,
    disorientedS: 0,
    threatReactAccS: 0,
    shotAcquireS: 0,
    visualDwellS: 0,
    coarseSearchActive: false,
    salvoExpireS: 0,
    estTargetVel: null,
  };
  const state = pilot as FighterAiState;
  state.airframe = createAiAirframe(aircraft, state, undefined, undefined, runways);
  return state;
}

/** The best pilots follow down to about 200 ft, average ones to about 500 ft, weak ones to about 1,000 ft (skill as the difficulty sets it). */
export function lowFlyingFloorM(skill: number): number {
  return skill >= 1.2 ? 61 : skill >= 0.9 ? 152 : 305;
}

/** Seconds the controller takes, with the shot set up, to pass the order to fire (estimated). */
export const FIRE_ORDER_S = 3;
/** Range inside which he orders a heat missile shot on an intercept (estimated). */
const IR_ORDER_RANGE_M = 8_000;
/** How far a sweeping fighter moves his patrol forward (estimated). */
export const SWEEP_AHEAD_M = 40_000;
/** A Lightning stays low until this close, over the ground, to a fighter with long-range missiles, then pulls up at it (estimated). */
const SNAP_UP_M = 7_500;
/** How far under his height he aims, 5 km ahead, on the way down: about 25 degrees. */
const DIVE_M = 2_300;
/**
 * Against a better dogfighter with long-range missiles a Lightning does not fight at all: he shows himself, turns away low and flat out,
 * and draws the enemy after him. He turns when an enemy that is pointing at him has his radar locked on him inside the first range, and
 * inside the second whichever way the enemy is going (estimated).
 */
const DRAG_LOCKED_M = 50_000;
const DRAG_M = 36_000;
/** He keeps running this long after the reason has gone, s (estimated). */
const DRAG_HOLD_S = 10;
/** An enemy this close behind is chasing him (estimated). */
const CHASED_M = 12_000;
/** Closer than this he presses on instead of turning side-on to a lock (estimated). */
const BEAM_MIN_M = 8_000;
/** He stays side-on this long after the lock breaks (estimated). */
const BEAM_HOLD_S = 5;
/** Above this height there is no ground to hide behind (estimated). */
const MASK_BELOW_AGL_M = 2_500;

/** Step one physics + tactical AI tick for a carrier-defense or Soviet/NATO interceptor. */
export function stepFighterAi(st: FighterAiState, inp: FighterAiStepInput): FighterAiStepOutput {
  const { spec } = st;
  const { dt } = inp;
  const prevMode = st.mode;
  const out: FighterAiStepOutput = { launchMissile: false, launchWeaponId: null, fireGunShells: [], gunBurstStarted: false, modeChanged: null };

  if (st.carrierTethered && inp.carrierPos) {
    st.homePos.x = inp.carrierPos.x;
    st.homePos.y = inp.carrierPos.y;
    st.homePos.z = inp.carrierPos.z;
    st.rtbPos = { ...inp.carrierPos };
  } else if (st.escortPlayer && inp.escortAnchorPos) {
    st.homePos.x = inp.escortAnchorPos.x;
    st.homePos.y = inp.escortAnchorPos.y;
    st.homePos.z = inp.escortAnchorPos.z;
  }

  st.missileCooldownS = Math.max(0, st.missileCooldownS - dt);
  st.gunCooldownS = Math.max(0, st.gunCooldownS - dt);
  st.extendTimerS = Math.max(0, st.extendTimerS - dt);
  st.disorientedS = Math.max(0, st.disorientedS - dt);
  if (st.salvoFollowupS > 0) st.salvoFollowupS = Math.max(0, st.salvoFollowupS - dt);
  if (st.salvoExpireS !== undefined && st.salvoExpireS > 0) {
    st.salvoExpireS = Math.max(0, st.salvoExpireS - dt);
    if (st.salvoExpireS <= 0 && st.salvoWeaponId) {
      st.salvoWeaponId = null;
      st.salvoFollowupS = 0;
    }
  }

  const hasTarget = (inp.hasHostileTarget ?? true) && inp.playerAlive;
  const toPlayer = sub(inp.playerPos, st.pos);
  const distToPlayer = length(toPlayer);
  const distFromHome = Math.hypot(st.pos.x - st.homePos.x, st.pos.y - st.homePos.y);

  const cosP0 = Math.cos(st.pitchRad);
  const curFwd: Vec3 = {
    x: Math.sin(st.headingRad) * cosP0,
    y: Math.cos(st.headingRad) * cosP0,
    z: Math.sin(st.pitchRad),
  };

  // ---- 1. Sensor & Tactical Mode Selection (Lazur GCI + EMCON Radar + Passive IRST + Cockpit Blind-Six) ----
  const fx = inp.airframeFx ?? null;
  const thrustFrac = fx && fx.thrust.length > 0 ? clamp(fx.thrust.reduce((a, b) => a + b, 0) / fx.thrust.length, 0, 1) : 1;
  const engineBurning = Boolean(fx?.engineFire.some(Boolean));
  const liftFrac = fx ? clamp((fx.liftLeft + fx.liftRight) * 0.5, 0, 1) : 1;
  const pitchAuth = fx ? clamp(fx.pitch * Math.max(0.25, fx.controlRate), 0.05, 1) : 1;
  const severelyHurt = thrustFrac <= 0.1 || liftFrac < 0.55 || pitchAuth < 0.35;

  const irOp = inp.weaponAvail?.irOperable ?? true;
  const bvrOp = inp.weaponAvail?.bvrOperable ?? true;
  const gunOp = inp.weaponAvail?.gunOperable ?? true;
  const radarOp = inp.weaponAvail?.radarOperable ?? true;

  const style = fighterStyle(spec.aircraftId);
  // An escort stays with its charge to the ordinary reserve; others of a cautious type leave sooner.
  const caution = st.escortPlayer ? 1 : style.fuelMargin;
  const enemyFighterNear = hasTarget && distToPlayer < FULL_POWER_RANGE_M
    && (Boolean(inp.playerDogfighter || inp.playerBvrArmed) || threatens(st.pos, inp.playerPos, inp.playerVel, 12_000));
  // Least fuel he can go home on. A jump-jet's deck landing and a fighter with no field to go to keep the type's fixed reserve.
  const homeFuelKg = Math.max(inp.homeTrip?.fuelKg ?? 0, inp.homeTrip && !st.carrierTethered ? 0 : spec.bingoFuelKg * caution);
  const powerKg = (s: number): number => fullPowerFuelKg(st.airframe.spec, s) * caution;
  const bingoKg = homeFuelKg + (enemyFighterNear ? powerKg(ESCAPE_POWER_S) : 0);
  const joker = st.fuelKg <= homeFuelKg + powerKg(ESCAPE_POWER_S + JOKER_POWER_S);
  if (joker && !st.jokerCalled && inp.hostilitiesOpen) {
    st.jokerCalled = true;
    out.jokerCalled = true;
  }
  if (!st.shortOfFuel && st.fuelKg <= bingoKg) {
    // In a close fight he waits for an opening before he turns for home, as long as he can still get there.
    const pinned = enemyFighterNear && inp.hostilitiesOpen && distToPlayer < PINNED_M && st.fuelKg > homeFuelKg && threatens(st.pos, inp.playerPos, inp.playerVel);
    st.openingS = pinned ? 0 : (st.openingS ?? OPENING_S) + dt;
    if (st.openingS >= OPENING_S) st.shortOfFuel = true;
  }
  const bingo = Boolean(st.shortOfFuel) || severelyHurt;
  const slot = inp.slot ?? 0;
  const abortDamaged = (!radarOp && st.bvrMissilesLeft > 0 && st.missilesLeft === 0)
    || engineBurning
    || ((fx?.fuelLeakKgS ?? 0) > 1.5);
  const outOfWeapons = (!irOp || st.missilesLeft <= 0) && (!bvrOp || st.bvrMissilesLeft <= 0) && (!gunOp || st.gunRoundsLeft <= 10);
  const doctrine = spec.doctrine ?? 'carrier-cap';
  const pastLeash = st.carrierTethered
    ? distFromHome > spec.maxLeashM
    : st.escortPlayer
      ? distFromHome > Math.min(spec.maxLeashM, 75_000)
      : distFromHome > Math.max(spec.maxLeashM, 110_000);

  const gciVec = inp.gciVector ?? null;
  const gciDetected = hasTarget && gciVec !== null;

  // Constant Peg cockpit visibility, fuselage belly blind zone & look-down ground camouflage
  const cockpit = spec.cockpit;
  const fighterUp = fighterUpFromState(st);
  const visClarity = clamp(inp.visibilityFrac ?? 1.0, 0.02, 1.0);
  const visCheck = hasTarget
    ? evaluateFighterVisual(spec, st.pos, curFwd, inp.playerPos, {
        fighterUp,
        targetInReheat: inp.playerInReheat,
        targetVisualAreaM2: inp.playerVisualAreaM2,
        sunDir: inp.sunDir,
        visibilityFrac: visClarity,
        contrail: inp.playerContrail,
        los: inp.los,
        groundAt: inp.groundAt,
      })
    : null;
  let visualDetected = false;
  if (inp.acquired) {
    visualDetected = Boolean(visCheck?.detected) && inp.acquired.visual;
  } else if (visCheck?.detected) {
    if (!visCheck.lookDownCamo) {
      visualDetected = true;
      st.visualDwellS = Math.min(3, (st.visualDwellS ?? 0) + dt);
    } else {
      const dwellNeed = 0.9 * (cockpit?.crewVisualDwellScale ?? 1.0);
      st.visualDwellS = Math.min(3, (st.visualDwellS ?? 0) + dt);
      visualDetected = st.visualDwellS >= dwellNeed;
    }
  } else {
    st.visualDwellS = Math.max(0, (st.visualDwellS ?? 0) - dt * 1.5);
  }

  // Passive IRST check (TP-23M / OLS-29 / OEPS-27) — ZERO RWR signature, nose-radome mask & look-down thermal clutter
  const irClarity = clamp(inp.irVisibilityFrac ?? inp.visibilityFrac ?? 1.0, 0.02, 1.0);
  const irstCheck = (spec.irst && hasTarget && inp.hostilitiesOpen && !bingo && !pastLeash)
    ? evaluateFighterIrst(spec.irst, st.pos, curFwd, inp.playerPos, inp.playerVel, {
        fighterUp,
        targetInReheat: inp.playerInReheat,
        targetIrScale: inp.playerIrScale,
        visibilityFrac: irClarity,
        los: inp.los,
        groundAt: inp.groundAt,
        air: inp.air,
        sunDir: inp.sunDir,
      })
    : null;
  const irstDetected = Boolean(irstCheck?.detected) && (inp.acquired?.irst ?? true);

  // SPO-15 Berioza / RWR counter-detection when the target is actively radiating toward this fighter
  const rwrWarn = (hasTarget && inp.hostilitiesOpen && inp.playerRadarEmitting)
    ? evaluateFighterRwrWarning(
        spec.aircraftId ?? (spec.radar ? 'mig-29' : 'yak-38'),
        st.pos,
        inp.playerPos,
        inp.playerFwd,
        true,
        Boolean(inp.playerRadarLockingMe),
        inp.los,
      )
    : { detected: false, locking: false };
  if (rwrWarn.locking) {
    st.rwrAlertS = 10.0;
  } else {
    st.rwrAlertS = Math.max(0, (st.rwrAlertS ?? 0) - dt);
  }
  const rwrAlertActive = (st.rwrAlertS ?? 0) > 0 || (rwrWarn.detected && !gciDetected && distToPlayer <= 68_000);

  // Soviet Lazur GCI / 2-ship Grinder EMCON: keep onboard radar OFF when wing stealthily flanks behind a spiked/dragging lead
  const coarseGci = Boolean(gciDetected && gciVec?.coarse);
  const emconSnap = spec.radar?.emconSnapRangeM ?? 0;
  const grinderStealthEmcon = Boolean(
    style.snapUp && inp.pairRole === 'wing' && (inp.mateDragging || inp.mateSpiked || inp.mateDefensive)
    && !rwrAlertActive && !inp.sarhMissileInFlight && distToPlayer > 14_000,
  );
  const bracketWingEmcon = Boolean(
    !style.snapUp && inp.pairRole === 'wing' && inp.matePos && gciDetected
    && !rwrAlertActive && !inp.sarhMissileInFlight && distToPlayer > 24_000,
  );
  if (!spec.radar || !radarOp || !inp.hostilitiesOpen || bingo || pastLeash || !hasTarget || grinderStealthEmcon || bracketWingEmcon) {
    st.radarEmitting = false;
  } else if (emconSnap > 0 && gciDetected && !coarseGci && !rwrAlertActive && !inp.sarhMissileInFlight && distToPlayer > emconSnap) {
    st.radarEmitting = false;
  } else {
    st.radarEmitting = true;
  }

  // Onboard airborne intercept radar check (only when radarEmitting is true!)
  const radarCheck = (spec.radar && st.radarEmitting && hasTarget)
    ? evaluateFighterRadar(spec.radar, st.pos, st.vel, curFwd, inp.playerPos, inp.playerVel, {
        targetRcsM2: inp.playerRcsM2,
        targetEcmDb: inp.playerEcmDb,
        jammers: inp.jammers,
        los: inp.los,
        groundAt: inp.groundAt,
        air: inp.air,
        decoys: inp.decoys,
        fighterQ: inp.fighterQ ?? attitudeFromEuler(st.headingRad, st.pitchRad, st.bankRad),
      })
    : null;
  const radarDetected = Boolean(radarCheck?.detected) && (inp.acquired?.radar ?? true);
  // Seen in search is not yet a lock: a radar missile needs the radar to TRACK, which happens closer in (trackSnrDb).
  const radarTracked = radarDetected && Boolean(radarCheck?.tracked);
  st.coarseSearchActive = coarseGci && !radarDetected && !irstDetected && !visualDetected;

  st.gciAlerted = inp.hostilitiesOpen && gciDetected && !bingo && !outOfWeapons && !pastLeash;
  st.gciDetectedBy = st.gciAlerted ? (gciVec?.detectedByName ?? 'Soviet GCI') : null;
  st.gciRadarName = st.gciAlerted ? (gciVec?.radarName ?? 'Air-Search Radar') : null;
  st.gciCoasting = st.gciAlerted && Boolean(gciVec && !gciVec.fresh);

  if (style.controlled) {
    if (gciVec && inp.hostilitiesOpen) st.lastOrder = { pos: { ...gciVec.interceptPos }, ageS: 0 };
    else if (st.lastOrder) st.lastOrder.ageS += dt;
    if (st.lastOrder && (st.lastOrder.ageS > LAST_ORDER_S + SEARCH_S || st.leaving || bingo)) st.lastOrder = null;
  }

  const targetAlive = gciVec ? (gciVec.isPlayer ? inp.playerAlive : true) : hasTarget;
  const tooFarForFuel = joker && st.mode === 'cap' && distToPlayer > JOKER_FIGHT_M;
  const canEngage = inp.hostilitiesOpen && targetAlive && !bingo && !outOfWeapons && !pastLeash && !tooFarForFuel
    && (gciDetected || radarDetected || irstDetected || visualDetected || rwrAlertActive || Boolean(inp.acquired?.memory && hasTarget));

  // BVR-barrier (MiG-31), slash-intercept (MiG-23MLD), and escort-bnz (Lightning F.6) extend supersonically instead of turning slow!
  const avoidsTurnfight = style.closeFight !== 'turn';
  if (avoidsTurnfight && canEngage && !inp.sarhMissileInFlight) {
    const tooClose = distToPlayer < style.breakAwayM;
    // An enemy coming at him from the side gets a missile in the face, not a tail to chase.
    const turnIn = style.snapUp && irOp && st.missilesLeft > 0 && distToPlayer > 2_500 && threatens(st.pos, inp.playerPos, inp.playerVel);
    const passingAbeam = !turnIn && distToPlayer < Math.max(5_000, style.breakAwayM) && dot(curFwd, normalize(toPlayer)) < 0.05;
    if (tooClose || passingAbeam) {
      if (st.extendTimerS <= 0 && st.firedSincePass) {
        st.passesDone = (st.passesDone ?? 0) + 1;
        st.firedSincePass = false;
      }
      st.extendTimerS = style.breakAwayS;
    }
  }

  // Whether to stay. An escort does not leave the aircraft it covers for any of these.
  if (!st.leaving && !st.escortPlayer && inp.hostilitiesOpen && hasTarget && st.extendTimerS <= 0 && !inp.sarhMissileInFlight) {
    const why = reasonToLeave({
      style,
      passesDone: st.passesDone ?? 0,
      enemies: inp.odds?.enemies ?? 0,
      friends: inp.odds?.friends ?? 1,
      hasMissiles: (irOp && st.missilesLeft > 0) || (bvrOp && st.bvrMissilesLeft > 0) || (spec.missiles + (spec.bvrMissiles ?? 0)) === 0,
    });
    // Turning his back on an enemy already close would only give him the shot: odds count while there is room to get away.
    if (why === 'outnumbered' && distToPlayer > ROOM_TO_LEAVE_M) {
      st.outnumberedS = (st.outnumberedS ?? 0) + dt;
      if (st.outnumberedS >= 4) st.leaving = why;
    } else {
      st.outnumberedS = 0;
      if (why !== 'outnumbered') st.leaving = why;
    }
  }

  const closeMerge = !avoidsTurnfight && (
    visualDetected
    || (irstDetected && distToPlayer <= 10_000)
    || (radarDetected && distToPlayer <= 8_000)
  );

  // Cockpit blind-six reaction lag against silent IR bounces (only when caller hasn't already applied reaction latency)
  let defensiveBreak = false;
  if (inp.missileThreatClosing && inp.hostilitiesOpen) {
    const mInBlindSix = !inp.missileAlreadyReacted && Boolean(
      inp.missileThreatIsIr && inp.missileThreatPos && cockpit
      && isInCockpitBlindSix(st.pos, curFwd, inp.missileThreatPos, cockpit.rearBlindHalfAngleDeg),
    );
    if (mInBlindSix && !gciDetected) {
      st.threatReactAccS += dt;
      const delayNeed = (cockpit?.visualReactionDelayS ?? 1.5) / clamp(inp.skill, 0.75, 1.2);
      defensiveBreak = st.threatReactAccS >= delayNeed;
    } else {
      st.threatReactAccS = 0;
      defensiveBreak = true;
    }
  } else {
    st.threatReactAccS = 0;
  }

  if (defensiveBreak) {
    st.mode = 'defensive';
  } else if (inp.crippled || bingo || abortDamaged || pastLeash || (st.leaving && st.extendTimerS <= 0) || (outOfWeapons && (st.carrierTethered || doctrine === 'bvr-barrier' || doctrine === 'escort-bnz'))) {
    st.mode = 'rtb';
  } else if (st.extendTimerS > 0 && canEngage && !inp.sarhMissileInFlight) {
    st.mode = 'extend';
  } else if (canEngage) {
    st.mode = closeMerge ? 'dogfight' : 'intercept';
  } else {
    st.mode = 'cap';
  }
  if (st.mode !== prevMode) out.modeChanged = st.mode;
  if (st.mode !== 'defensive') st.mask = null;

  st.radarLocked = radarTracked && (st.mode === 'intercept' || st.mode === 'dogfight');
  st.irstLocked = irstDetected && (st.mode === 'intercept' || st.mode === 'dogfight');
  st.illuminating = st.radarLocked && Boolean(inp.sarhMissileInFlight);

  const liveSensorTrack = hasTarget && (radarDetected || irstDetected || visualDetected);
  if (liveSensorTrack) {
    st.shotAcquireS = Math.min(10, (st.shotAcquireS ?? 0) + dt);
  } else {
    st.shotAcquireS = Math.max(0, (st.shotAcquireS ?? 0) - dt * 1.5);
  }

  // How low he is prepared to follow, above the ground under him: it is the pilot's nerve, not a limit of the aeroplane.
  const floorAgl = lowFlyingFloorM(inp.skill);
  const floorZ = Math.max(0, inp.groundAt(st.pos.x, st.pos.y)) + floorAgl;

  // ---- 2. Desired Steering Target & Throttle ----
  let targetPos: Vec3;
  let throttle = 0.78;
  let desiredMaxG = 3.5;
  // The true airspeed to hold (null: use full or flare-defence power).
  let holdSpeedMs: number | null = null;
  let goHome: HomeTrip | null = null;

  if (st.disorientedS > 0 && st.mode !== 'defensive') {
    // Welded-wing disorientation right after flight lead is shot down: brief hesitation before regaining SA
    const holdHdg = st.headingRad + st.breakSign * 0.25;
    targetPos = {
      x: st.pos.x + Math.sin(holdHdg) * 6000,
      y: st.pos.y + Math.cos(holdHdg) * 6000,
      z: st.pos.z,
    };
    throttle = 0.85;
    desiredMaxG = 2.2;
  } else if (st.mode === 'defensive') {
    const cosP = Math.cos(st.pitchRad);
    const myVel: Vec3 = {
      x: Math.sin(st.headingRad) * cosP * st.speedMs,
      y: Math.cos(st.headingRad) * cosP * st.speedMs,
      z: Math.sin(st.pitchRad) * st.speedMs,
    };
    const ttgS = inp.missileThreatPos
      ? missileTtgS(inp.missileThreatPos, inp.missileThreatVel, st.pos, myVel)
      : 5.0;
    const isIr = Boolean(inp.missileThreatIsIr && !inp.missileThreatIsSam);

    if (ttgS > 9.0) {
      // Phase 1 (Long-range BVR / outer IR): crank or drag cold without burning energy in a premature max-G break
      if (isIr && inp.missileThreatPos) {
        targetPos = { ...awayFrom(st.pos, inp.missileThreatPos, 6000), z: Math.max(400, st.pos.z - 400) };
        throttle = 0.85;
      } else {
        const refVec = (inp.missileThreatIsSam && inp.samEmitterPos)
          ? sub(inp.samEmitterPos, st.pos)
          : inp.missileThreatPos ? sub(inp.missileThreatPos, st.pos) : toPlayer;
        const crankHdg = Math.atan2(refVec.x, refVec.y) + st.breakSign * (Math.PI * 0.45);
        targetPos = {
          x: st.pos.x + Math.sin(crankHdg) * 5_500,
          y: st.pos.y + Math.cos(crankHdg) * 5_500,
          z: Math.max(450, st.pos.z - 450),
        };
        throttle = 1.0;
      }
      desiredMaxG = Math.min(spec.maxG, 4.5);
    } else if (ttgS > 4.0) {
      // Phase 2 (Midgame): 90 deg Doppler notch + altitude drop vs radar/SAM; orthogonal dry break vs IR
      if (inp.missileThreatIsSam || !isIr) {
        const emitterVec = (inp.missileThreatIsSam && inp.samEmitterPos)
          ? sub(inp.samEmitterPos, st.pos)
          : inp.missileThreatPos ? sub(inp.missileThreatPos, st.pos) : toPlayer;
        const notchHdg = Math.atan2(emitterVec.x, emitterVec.y) + st.breakSign * (Math.PI * 0.5);
        const localGnd = Math.max(inp.groundAt(st.pos.x, st.pos.y), 0);
        targetPos = {
          x: st.pos.x + Math.sin(notchHdg) * 5_500,
          y: st.pos.y + Math.cos(notchHdg) * 5_500,
          z: inp.missileThreatIsSam
            ? Math.max(localGnd + 95, Math.min(st.pos.z - 650, localGnd + 240))
            : Math.max(400, st.pos.z - 550),
        };
        desiredMaxG = Math.min(spec.maxG, 6.5);
        throttle = 1.0;
      } else {
        const threatVec = inp.missileThreatPos ? sub(inp.missileThreatPos, st.pos) : toPlayer;
        const breakHdg = Math.atan2(threatVec.x, threatVec.y) + st.breakSign * (Math.PI * 0.55);
        targetPos = {
          x: st.pos.x + Math.sin(breakHdg) * 4000,
          y: st.pos.y + Math.cos(breakHdg) * 4000,
          z: Math.max(400, st.pos.z - 500),
        };
        if (dragNotBreak(st.pos, inp.missileThreatPos, true)) {
          targetPos = { ...awayFrom(st.pos, inp.missileThreatPos!, 6000), z: Math.max(400, st.pos.z - 500) };
        }
        desiredMaxG = Math.min(spec.maxG, 6.0);
        throttle = inp.hasFlares ? 0.35 : 0.9;
      }
    } else {
      // Phase 3 (Terminal <= 4 s): maximum-G slice orthogonal to missile velocity/LOS + dry chop if popping flares
      const sliceRef = (inp.missileThreatVel && length(inp.missileThreatVel) > 50)
        ? { x: -inp.missileThreatVel.x, y: -inp.missileThreatVel.y, z: 0 }
        : inp.missileThreatPos ? sub(inp.missileThreatPos, st.pos) : toPlayer;
      const sliceHdg = Math.atan2(sliceRef.x, sliceRef.y) + st.breakSign * (Math.PI * 0.5);
      const localGnd = Math.max(inp.groundAt(st.pos.x, st.pos.y), 0);
      targetPos = {
        x: st.pos.x + Math.sin(sliceHdg) * 3_500,
        y: st.pos.y + Math.cos(sliceHdg) * 3_500,
        z: Math.max(localGnd + 120, st.pos.z - 700),
      };
      // Chop out of reheat during terminal IR flare break so flares aren't overpowered by glowing afterburners
      throttle = (isIr && inp.hasFlares) ? 0.35 : 1.0;
      desiredMaxG = spec.maxG;
    }
    // Against a radar, put a hill in the way if there is one close by (looked for once a second).
    const radarThreat = inp.missileThreatIsSam || !isIr;
    const emitter = (inp.missileThreatIsSam ? inp.samEmitterPos : null) ?? inp.missileThreatPos ?? null;
    if (radarThreat && emitter && st.pos.z - Math.max(0, inp.groundAt(st.pos.x, st.pos.y)) < MASK_BELOW_AGL_M) {
      if (!st.mask || st.mask.ageS > 1) st.mask = { pos: maskingPoint(st.pos, emitter, inp.groundAt, st.breakSign), ageS: 0 };
      st.mask.ageS += dt;
      if (st.mask.pos) targetPos = st.mask.pos;
    }
  } else if (st.mode === 'extend') {
    // Hit-and-run supersonic extension away from target to reset BVR/slash geometry (never slow down into a turnfight!)
    const awayHdg = Math.atan2(-toPlayer.x, -toPlayer.y);
    targetPos = {
      x: st.pos.x + Math.sin(awayHdg) * 18_000,
      y: st.pos.y + Math.cos(awayHdg) * 18_000,
      z: Math.max(spec.patrolAltM ?? 5500, st.pos.z + (doctrine === 'escort-bnz' ? 1200 : 600)),
    };
    // With an enemy close behind, climbing only lets him catch up: down and flat out instead.
    if (style.snapUp && hasTarget && distToPlayer < CHASED_M) {
      targetPos.x = st.pos.x + Math.sin(awayHdg) * 5_000;
      targetPos.y = st.pos.y + Math.cos(awayHdg) * 5_000;
      targetPos.z = Math.max(Math.max(0, inp.groundAt(targetPos.x, targetPos.y)) + floorAgl, st.pos.z - 1_200);
    }
    throttle = 1.0;
    desiredMaxG = 3.2;
  } else if (st.mode === 'rtb') {
    const rtb = st.rtbPos ?? st.homePos;
    const homeM = Math.hypot(rtb.x - st.pos.x, rtb.y - st.pos.y);
    goHome = inp.homeTrip ?? homeTrip(st.airframe.spec, homeM, st.pos.z);
    targetPos = homeAim(st.pos, rtb, goHome.altM + slot * SLOT_UP_M);
    // Chased, he does not climb: that only lets the enemy catch up.
    if (enemyFighterNear && !style.snapUp) targetPos.z = Math.min(targetPos.z, Math.max(floorZ + 300, st.pos.z - 500));
    throttle = 0.74;
    desiredMaxG = 2.4;
    // Going home with an enemy fighter still near: low as well as fast.
    if (style.snapUp && hasTarget && distToPlayer < FULL_POWER_RANGE_M && Math.hypot(rtb.x - st.pos.x, rtb.y - st.pos.y) > 5_000) {
      const h = Math.atan2(rtb.x - st.pos.x, rtb.y - st.pos.y);
      const x = st.pos.x + Math.sin(h) * 5_000;
      const y = st.pos.y + Math.cos(h) * 5_000;
      targetPos = { x, y, z: Math.max(Math.max(0, inp.groundAt(x, y)) + floorAgl, st.pos.z - 1_200) };
    }
  } else if (st.mode === 'cap' && st.escortPlayer && inp.escortAnchorPos && inp.escortAnchorVel
    && Math.hypot(inp.escortAnchorVel.x, inp.escortAnchorVel.y) > 110) {
    // Escort station on a moving aircraft: just behind and well above it, weaving from side to side to stay near its speed.
    const av = inp.escortAnchorVel;
    const aSpd = Math.hypot(av.x, av.y);
    const ux = av.x / aSpd;
    const uy = av.y / aSpd;
    st.weaveRad = (st.weaveRad ?? 0) + dt * ((2 * Math.PI) / ESCORT_WEAVE_PERIOD_S);
    // The first weaves to the left of the line, the second to the right, a third further left.
    const side = Math.sin(st.weaveRad) * ESCORT_WEAVE_M + SLOT_SIDE_M * (slot % 2 === 0 ? -1 - slot / 2 : (slot + 1) / 2);
    const stationX = inp.escortAnchorPos.x - ux * ESCORT_TRAIL_M;
    const stationY = inp.escortAnchorPos.y - uy * ESCORT_TRAIL_M;
    const alongM = (stationX - st.pos.x) * ux + (stationY - st.pos.y) * uy;
    const offM = Math.hypot(stationX - st.pos.x, stationY - st.pos.y);
    // Far off station: head for where it is going to be. Near it: fly its heading, easing onto the weave line.
    const leadM = offM > 8_000 ? clamp(offM * 0.5, 2_000, 20_000) : 5_000;
    targetPos = {
      x: stationX + ux * leadM + uy * side,
      y: stationY + uy * leadM - ux * side,
      z: clamp(inp.escortAnchorPos.z + 2200, 3000, 9500) + slot * SLOT_UP_M,
    };
    holdSpeedMs = clamp(aSpd + alongM * 0.02, 0.6 * atmosphere(Math.max(0, st.pos.z)).soundSpeed, aSpd + 90);
    throttle = 0.9;
    desiredMaxG = 3.0;
  } else if (st.mode === 'cap' && style.controlled && !gciVec && st.lastOrder && st.lastOrder.ageS > 0) {
    // The controller has gone quiet: fly his last order, then search round it, then go back to the patrol.
    const o = st.lastOrder;
    if (o.ageS < LAST_ORDER_S) {
      targetPos = { ...o.pos, z: Math.max(o.pos.z, floorZ) };
    } else {
      st.capAngleRad += (st.speedMs / 6000) * dt;
      targetPos = { x: o.pos.x + Math.cos(st.capAngleRad) * 6000, y: o.pos.y + Math.sin(st.capAngleRad) * 6000, z: Math.max(o.pos.z, floorZ) };
    }
    holdSpeedMs = 0.85 * atmosphere(Math.max(0, st.pos.z)).soundSpeed;
    throttle = 0.9;
    desiredMaxG = 3.0;
  } else if (st.mode === 'cap') {
    // A sweeping fighter moves his patrol out toward the last report, ahead of the rest.
    let cx = st.homePos.x;
    let cy = st.homePos.y;
    if (style.sweeps && inp.sweepToward) {
      const ex = inp.sweepToward.x - cx;
      const ey = inp.sweepToward.y - cy;
      const e = Math.hypot(ex, ey);
      if (e > 1) {
        const fwdM = Math.min(SWEEP_AHEAD_M, e * 0.5);
        cx += (ex / e) * fwdM;
        cy += (ey / e) * fwdM;
      }
    }
    const capR = (st.escortPlayer ? 11_000 : st.carrierTethered ? 12_000 : (doctrine === 'bvr-barrier' ? 35_000 : 20_000)) + slot * SLOT_SIDE_M;
    st.capAngleRad += (st.speedMs / capR) * dt;
    const capZ = slot * SLOT_UP_M + (st.escortPlayer
      ? clamp(st.homePos.z + 2200, 4500, 9500)
      : (spec.patrolAltM ?? (st.carrierTethered ? 3500 : 5000)));
    targetPos = {
      x: cx + Math.cos(st.capAngleRad) * capR,
      y: cy + Math.sin(st.capAngleRad) * capR,
      z: capZ,
    };
    throttle = 0.72;
    desiredMaxG = 2.2;
  } else if (st.mode === 'intercept') {
    // Holding STT illumination for an in-flight SARH missile: fly an F-pole crank (~26 deg offset within radar gimbal) to slow closure!
    if (st.illuminating) {
      const targetBrg = Math.atan2(toPlayer.x, toPlayer.y);
      const crankOffset = distToPlayer > 8_000 ? st.breakSign * (26 * DEG) : 0;
      const crankHdg = targetBrg + crankOffset;
      const aimDist = Math.max(6_000, distToPlayer * 0.65);
      targetPos = {
        x: st.pos.x + Math.sin(crankHdg) * aimDist,
        y: st.pos.y + Math.cos(crankHdg) * aimDist,
        z: clamp(doctrine === 'bvr-barrier' ? Math.max(7500, inp.playerPos.z + 1500) : inp.playerPos.z + 600, Math.max(500, floorZ), 12_000),
      };
      throttle = 0.92;
      desiredMaxG = 3.0;
    } else if (gciVec && !visualDetected && !radarDetected && !irstDetected) {
      targetPos = {
        x: gciVec.interceptPos.x,
        y: gciVec.interceptPos.y,
        z: gciVec.coarse ? (gciVec.searchAltM ?? gciVec.interceptPos.z) : gciVec.interceptPos.z,
      };
      throttle = 1.0;
      desiredMaxG = 4.2;
    } else if (doctrine === 'escort-bnz' && distToPlayer > 4_000) {
      // RAF Lightning F.6 2-ship distraction & Grinder: lead baits high outside 36 km to draw Soviet locks; wing splits to opposite low flank
      const tSpd = length(inp.playerVel);
      const tvx = tSpd > 10 ? inp.playerVel.x / tSpd : 0;
      const tvy = tSpd > 10 ? inp.playerVel.y / tSpd : 1;
      const leadT = clamp(distToPlayer / Math.max(st.speedMs * 1.35, 320), 0.8, 12);
      const behind = clamp(distToPlayer * 0.12, 900, 2_200);
      const isBaitLead = inp.pairRole === 'lead' && inp.playerBvrArmed && !inp.spikeFrom && distToPlayer > DRAG_M && distToPlayer <= 58_000;
      const isGrinderWing = inp.pairRole === 'wing' && (inp.mateDragging || inp.mateSpiked || inp.mateDefensive) && distToPlayer > SNAP_UP_M;
      if (isGrinderWing) {
        const toB = normalize(toPlayer);
        const sideSign = -st.breakSign;
        const flankX = inp.playerPos.x + (-toB.y * sideSign) * clamp(distToPlayer * 0.30, 3_000, 9_500);
        const flankY = inp.playerPos.y + (toB.x * sideSign) * clamp(distToPlayer * 0.30, 3_000, 9_500);
        targetPos = { x: flankX, y: flankY, z: Math.max(floorZ + 90, inp.groundAt(flankX, flankY) + 160) };
      } else {
        targetPos = {
          x: inp.playerPos.x + inp.playerVel.x * leadT * 0.55 - tvx * behind,
          y: inp.playerPos.y + inp.playerVel.y * leadT * 0.55 - tvy * behind,
          z: isBaitLead
            ? clamp(Math.max(4_600, st.homePos.z + 1800), floorZ, 6_200)
            : clamp(inp.playerPos.z + (distToPlayer > 10_000 ? 1200 : 350), floorZ, 12_500),
        };
      }
      throttle = 1.0;
      desiredMaxG = 4.6;
    } else if (!style.snapUp && inp.mateDefensive && !st.illuminating && !inp.sarhMissileInFlight && distToPlayer > 5_000) {
      // 2-ship Drag-and-Bag: partner presses aggressively while defensive mate draws the target's nose & fire
      const leadT = clamp(distToPlayer / Math.max(st.speedMs * 1.45, 250), 0.5, 14);
      targetPos = {
        x: inp.playerPos.x + inp.playerVel.x * leadT * 0.72,
        y: inp.playerPos.y + inp.playerVel.y * leadT * 0.72,
        z: clamp(inp.playerPos.z + 400, floorZ, 12_500),
      };
      throttle = 1.0;
      desiredMaxG = 5.2;
    } else {
      const leadT = clamp(distToPlayer / Math.max(st.speedMs * 1.4, 240), 0.5, 18);
      targetPos = {
        x: inp.playerPos.x + inp.playerVel.x * leadT * 0.65,
        y: inp.playerPos.y + inp.playerVel.y * leadT * 0.65,
        z: clamp(doctrine === 'bvr-barrier' ? Math.max(8000, inp.playerPos.z + 1800) : inp.playerPos.z + (distToPlayer > 3_000 ? 350 : 60), floorZ, 12_500),
      };
      throttle = 1.0;
      desiredMaxG = doctrine === 'bvr-barrier' ? 3.2 : 4.5;
    }
  } else {
    const cornerMs = stallSpeedMs(st.airframe.spec, st.airframe.sim.state.data.massKg, st.pos.z) * Math.sqrt(spec.maxG);
    const chase = pursuit({ pos: st.pos, vel: st.vel, targetPos: inp.playerPos, targetVel: inp.playerVel, gunMuzzleMs: spec.gunMuzzleMs, cornerMs });
    targetPos = { x: chase.aim.x, y: chase.aim.y, z: clamp(chase.aim.z, floorZ, 10_500) };
    throttle = 1.0;
    // Below corner speed a hard pull only bleeds more of it away.
    desiredMaxG = spec.maxG * clamp(inp.skill, 0.75, 1.05) * (chase.easeG ? 0.75 : 1);
  }

  // Against radar missiles that outrange his own: side-on and low to break a lock, low all the way in, then up from underneath.
  let dragging = false;
  if (style.snapUp && st.mode === 'intercept') {
    if (inp.spikeFrom && length(sub(inp.spikeFrom, st.pos)) > BEAM_MIN_M) {
      const brg = Math.atan2(inp.spikeFrom.x - st.pos.x, inp.spikeFrom.y - st.pos.y);
      const side = st.beam?.side ?? (Math.abs(Math.sin(st.headingRad - brg)) < 0.5 ? st.breakSign : Math.sin(st.headingRad - brg) >= 0 ? 1 : -1);
      st.beam = { from: { ...inp.spikeFrom }, side, leftS: BEAM_HOLD_S };
    } else if (st.beam) {
      st.beam.leftS -= dt;
      if (st.beam.leftS <= 0) st.beam = null;
    }
    const over = (x: number, y: number) => Math.max(0, inp.groundAt(x, y)) + floorAgl;
    const headOnBvr = distToPlayer < 26_000 && threatens(st.pos, inp.playerPos, inp.playerVel, 26_000, 38);
    if (inp.playerBvrArmed && (inp.playerDogfighter || headOnBvr)
      && (distToPlayer < DRAG_M || (inp.spikeFrom && threatens(st.pos, inp.playerPos, inp.playerVel, DRAG_LOCKED_M, 30)))) st.dragS = DRAG_HOLD_S;
    else st.dragS = Math.max(0, (st.dragS ?? 0) - dt);
    if (st.dragS > 0) {
      // Drag bandits AWAY from the TSR-2's flight corridor so escorts never lead interceptors back onto their charge
      let dragHdg = Math.atan2(st.pos.x - inp.playerPos.x, st.pos.y - inp.playerPos.y);
      if (inp.escortAnchorPos) {
        const fromChargeHdg = Math.atan2(st.pos.x - inp.escortAnchorPos.x, st.pos.y - inp.escortAnchorPos.y);
        const turnAway = Math.atan2(Math.sin(fromChargeHdg - dragHdg), Math.cos(fromChargeHdg - dragHdg));
        dragHdg += clamp(turnAway * 0.45, -28 * DEG, 28 * DEG);
      }
      const x = st.pos.x + Math.sin(dragHdg) * 5_500;
      const y = st.pos.y + Math.cos(dragHdg) * 5_500;
      targetPos = { x, y, z: Math.max(over(x, y), st.pos.z - DIVE_M) };
      desiredMaxG = 5.2;
      dragging = true;
    } else if (st.beam) {
      const h = Math.atan2(st.beam.from.x - st.pos.x, st.beam.from.y - st.pos.y) + st.beam.side * (Math.PI / 2);
      const x = st.pos.x + Math.sin(h) * 5_000;
      const y = st.pos.y + Math.cos(h) * 5_000;
      targetPos = { x, y, z: Math.max(over(x, y), st.pos.z - DIVE_M) };
      desiredMaxG = 5;
    } else if (inp.playerBvrArmed && Math.hypot(toPlayer.x, toPlayer.y) > SNAP_UP_M) {
      // The near end of the line to him, so that he gets down quickly instead of drifting down all the way there.
      const h = Math.atan2(targetPos.x - st.pos.x, targetPos.y - st.pos.y);
      const x = st.pos.x + Math.sin(h) * 5_000;
      const y = st.pos.y + Math.cos(h) * 5_000;
      targetPos = { x, y, z: Math.max(over(x, y), st.pos.z - DIVE_M) };
    }
  } else {
    st.beam = null;
    st.dragS = 0;
  }

  // Two-ship BVR bracket / pincer: wingman swings to opposite flank in BVR so the target cannot notch both shooters at once.
  if (!style.snapUp && !dragging && st.mode === 'intercept' && !st.illuminating && distToPlayer > 14_000 && distToPlayer < 55_000
    && (inp.pairSupport || inp.pairRole === 'wing') && distToPlayer > 0) {
    const ux = toPlayer.x / distToPlayer;
    const uy = toPlayer.y / distToPlayer;
    const sideSign = inp.pairRole === 'wing' ? -st.breakSign : st.breakSign;
    const off = clamp(distToPlayer * 0.34, 3_500, 11_000) * sideSign;
    targetPos = {
      x: targetPos.x + uy * off,
      y: targetPos.y - ux * off,
      z: clamp(targetPos.z + (inp.pairRole === 'wing' ? -900 : 400), floorZ, 12_500),
    };
  } else if (inp.pairSupport && !dragging && st.mode === 'intercept' && !st.illuminating && distToPlayer > 4_000 && distToPlayer < 30_000) {
    const ux = toPlayer.x / distToPlayer;
    const uy = toPlayer.y / distToPlayer;
    const off = Math.min(3_000, distToPlayer * 0.3) * st.breakSign;
    targetPos = { x: targetPos.x + uy * off, y: targetPos.y - ux * off, z: targetPos.z };
  }

  if (st.mode !== 'defensive' && inp.aaaThreatPos) {
    const ax = st.pos.x - inp.aaaThreatPos.x;
    const ay = st.pos.y - inp.aaaThreatPos.y;
    const dAaa = Math.hypot(ax, ay);
    if (dAaa <= 3_800 && st.pos.z - inp.aaaThreatPos.z < 2_400) {
      const ux = dAaa > 1 ? ax / dAaa : Math.cos(st.headingRad) * st.breakSign;
      const uy = dAaa > 1 ? ay / dAaa : -Math.sin(st.headingRad) * st.breakSign;
      targetPos = {
        x: targetPos.x + ux * 1_800,
        y: targetPos.y + uy * 1_800,
        z: Math.max(targetPos.z, inp.aaaThreatPos.z + 1_800),
      };
    }
  }

  if (st.mode !== 'defensive' && inp.samThreatZones && inp.samThreatZones.length > 0) {
    targetPos = avoidSamThreatRings(st.pos, targetPos, inp.samThreatZones, inp.groundAt, { bufferM: 3_500, headingRad: st.headingRad });
  }

  // ---- 3. Flight: the aeroplane's own flight model, with the pilot's hands on it ----
  const soundMs = atmosphere(Math.max(0, st.pos.z)).soundSpeed;
  const patrolMs = (spec.patrolMach ?? 0.72) * soundMs;
  const [mLow, mHigh] = spec.interceptMach ?? [0.92, 1.3];
  const closingMs = (mLow + (mHigh - mLow) * clamp((st.pos.z - 2000) / 7000, 0, 1)) * soundMs;
  if (holdSpeedMs === null) {
    if (st.disorientedS > 0 || st.mode === 'cap' || st.mode === 'rtb') {
      // Going home he flies the speed that burns least for the distance, but never near the stall.
      holdSpeedMs = goHome ? Math.max(goHome.mach * soundMs, 1.5 * stallSpeedMs(st.airframe.spec, st.airframe.sim.state.data.massKg, st.pos.z)) : patrolMs;
    } else if (st.mode === 'intercept') {
      // Far from what it is going to, it cruises fast; the throttles go fully forward only when close.
      const goal = gciVec && !visualDetected && !radarDetected && !irstDetected ? gciVec.interceptPos : inp.playerPos;
      const goalM = Math.hypot(goal.x - st.pos.x, goal.y - st.pos.y);
      if (st.illuminating || goalM > FULL_POWER_RANGE_M) holdSpeedMs = closingMs;
    }
  }
  const los = inp.los;
  if (los && !st.highestAt) st.highestAt = (x, y) => los.heightAt(x, y);
  // Leaving with an enemy still close: flat out, not at cruise.
  // Only with the fuel for it: reheat empties the tanks long before the field.
  const fleeing = st.mode === 'rtb' && (enemyFighterNear || ((Boolean(st.leaving) || style.snapUp) && hasTarget && distToPlayer < FULL_POWER_RANGE_M))
    && st.fuelKg > homeFuelKg;
  if (st.mode === 'defensive' || fleeing || dragging) holdSpeedMs = null;
  const hard = st.mode === 'intercept' || st.mode === 'dogfight' || st.mode === 'extend' || st.mode === 'defensive';
  let aim = targetPos;
  if (thrustFrac <= 0) {
    // No engines: glide on the present heading. Fast, it holds its height and lets the speed bleed off; slow, it puts the nose down.
    const glideMs = 1.6 * stallSpeedMs(st.airframe.spec, st.airframe.sim.state.data.massKg, st.pos.z);
    const dropM = st.speedMs > glideMs ? 0 : 600;
    aim = { x: st.pos.x + Math.sin(st.headingRad) * 5_000, y: st.pos.y + Math.cos(st.headingRad) * 5_000, z: st.pos.z - dropM };
  }
  flyAiAirframe(
    st.airframe,
    st,
    {
      aim,
      maxG: Math.min(desiredMaxG, spec.maxG),
      speedMs: thrustFrac <= 0 ? null : holdSpeedMs,
      // Throttled back to hide from a heat seeker: well out of reheat. Anything else asked for flat out means full reheat.
      power: throttle < 0.5 ? FLARE_DEFENCE_POWER : 2,
      hard,
      floorM: st.mode === 'defensive' ? 60 : Math.max(60, floorAgl - 15),
      highestAt: st.highestAt,
      mayInvert: (st.mode === 'intercept' || st.mode === 'dogfight') && !st.illuminating && inp.skill >= 0.9,
    },
    fx,
    inp.groundAt,
    dt,
  );
  st.crashed = st.airframe.crashed;
  // Where the nose points: what the missiles, the gun and the radar look along.
  const fwd = qRotate(st.q, { x: 1, y: 0, z: 0 });

  // ---- 4. Weapons Employment (High-Pk Dynamic WEZ + Seeker/LOS Gating + Mixed-Pair Salvo + Relative-Vel Cannon) ----
  if ((st.mode === 'intercept' || st.mode === 'dogfight') && inp.hostilitiesOpen && hasTarget && st.disorientedS <= 0 && !severelyHurt) {
    const skillScale = clamp(inp.skill, 0.75, 1.2);
    const losClear = !inp.los || lineOfSight(inp.los, st.pos, inp.playerPos, { k: K_OPTICAL }).clear;

    // A controlled pilot under a working controller waits to be told to fire. Without one, or close in a turning fight, he decides.
    const underControl = style.controlled && gciVec !== null && !coarseGci && st.mode === 'intercept';
    const shotRangeM = Math.max((spec.bvrMaxRangeM ?? 0) * style.bvrRangeFrac, IR_ORDER_RANGE_M);
    if (underControl && liveSensorTrack && distToPlayer <= shotRangeM) st.fireOrderS = Math.min(30, (st.fireOrderS ?? 0) + dt);
    else st.fireOrderS = 0;
    const clearedToFire = !underControl || (st.fireOrderS ?? 0) >= FIRE_ORDER_S / skillScale;

    // 4a. Medium/Long-Range SARH BVR Shot (R-24R / R-27R / R-33): requires steady radar lock, high-Pk WEZ, low G, and clear lane!
    if (
      bvrOp
      && clearedToFire
      && st.bvrMissilesLeft > 0
      && spec.bvrWeaponId
      && st.radarLocked
      && !inp.sarhMissileInFlight
      && st.missileCooldownS <= 0
      && st.extendTimerS <= 0
      && !inp.friendlyInFireCone
      && !inp.alliedMissileClosing
      && (st.shotAcquireS ?? 0) >= 1.1 / skillScale
    ) {
      const sarhWez = evaluateMissileWez({
        weaponId: spec.bvrWeaponId,
        weaponSpec: inp.bvrWeaponSpec,
        isSarh: true,
        shooterPos: st.pos,
        shooterVel: st.vel,
        shooterFwd: fwd,
        shooterG: st.lastG,
        targetPos: inp.playerPos,
        targetVel: inp.playerVel,
        targetInReheat: inp.playerInReheat,
      });
      if (
        sarhWez.inEnvelope
        && sarhWez.pkScore >= 0.45
        && distToPlayer >= (spec.bvrMinRangeM ?? sarhWez.rMinM)
        && distToPlayer <= Math.min(spec.bvrMaxRangeM ?? sarhWez.rMaxM, sarhWez.rMaxM) * style.bvrRangeFrac
      ) {
        st.bvrMissilesLeft--;
        st.firedSincePass = true;
        st.missileCooldownS = 12.0 / skillScale;
        st.illuminating = true;
        out.launchMissile = true;
        out.launchWeaponId = spec.bvrWeaponId;
        // Soviet 1980s Mixed-Pair Salvo Doctrine: queue complementary IR missile ~2.4 s behind the SARH shot (expires in 6.5 s).
        if (spec.mixedSalvoDoctrine && irOp && st.missilesLeft > 0) {
          st.salvoFollowupS = 2.4;
          st.salvoExpireS = 6.5;
          st.salvoWeaponId = spec.missileWeaponId;
        }
      }
    }

    // 4b. Close-In IR Shot (R-60M / R-73 / Red Top / AIM-9L) — requires real LOS/seeker track and high-Pk dynamic IR WEZ!
    const salvoReady = Boolean(irOp && st.salvoWeaponId && st.salvoFollowupS <= 0 && st.missilesLeft > 0);
    if (
      !out.launchMissile
      && (clearedToFire || salvoReady)
      && irOp
      && st.missilesLeft > 0
      && (st.missileCooldownS <= 0 || salvoReady)
      && losClear
      && inp.irSeekerReady !== false
      && !inp.friendlyInFireCone
      && (salvoReady || !inp.alliedMissileClosing)
      && (salvoReady || (st.shotAcquireS ?? 0) >= 0.35 / skillScale)
    ) {
      const wid = salvoReady ? st.salvoWeaponId! : spec.missileWeaponId;
      const irWez = evaluateMissileWez({
        weaponId: wid,
        weaponSpec: inp.irWeaponSpec,
        isSarh: false,
        shooterPos: st.pos,
        shooterVel: st.vel,
        shooterFwd: fwd,
        shooterG: st.lastG,
        targetPos: inp.playerPos,
        targetVel: inp.playerVel,
        targetInReheat: inp.playerInReheat,
        salvoFollowup: salvoReady,
      });
      if (
        (visualDetected || st.irstLocked || st.radarLocked || st.mode === 'dogfight')
        && irWez.inEnvelope
        && (salvoReady || irWez.pkScore >= 0.38)
      ) {
        st.missilesLeft--;
        st.firedSincePass = true;
        st.salvoWeaponId = null;
        st.salvoFollowupS = 0;
        st.salvoExpireS = 0;
        st.missileCooldownS = 9.0 / skillScale;
        out.launchMissile = true;
        out.launchWeaponId = wid;
      }
    }

    // 4c. Internal / Pod Cannon (180..720 m, clear LOS & friendly lane, proper relative-velocity lead with smoothed target velocity!)
    const canGun = gunOp && liveSensorTrack && (st.mode === 'dogfight' || doctrine === 'escort-bnz' || doctrine === 'slash-intercept');
    if (canGun && st.gunRoundsLeft > 0 && distToPlayer <= 720 && distToPlayer >= 180 && losClear && !inp.friendlyInFireCone && st.lastG <= 6.2) {
      if (!st.estTargetVel) {
        st.estTargetVel = { ...inp.playerVel };
      } else {
        const tau = 0.25 / skillScale;
        const alpha = Math.min(1, dt / tau);
        st.estTargetVel = {
          x: st.estTargetVel.x + (inp.playerVel.x - st.estTargetVel.x) * alpha,
          y: st.estTargetVel.y + (inp.playerVel.y - st.estTargetVel.y) * alpha,
          z: st.estTargetVel.z + (inp.playerVel.z - st.estTargetVel.z) * alpha,
        };
      }
      const relVel = sub(st.estTargetVel, st.vel);
      let tof = distToPlayer / spec.gunMuzzleMs;
      let aimPt: Vec3 = inp.playerPos;
      for (let k = 0; k < 3; k++) {
        aimPt = {
          x: inp.playerPos.x + relVel.x * tof,
          y: inp.playerPos.y + relVel.y * tof,
          z: inp.playerPos.z + relVel.z * tof + 0.5 * G0 * tof * tof,
        };
        tof = length(sub(aimPt, st.pos)) / spec.gunMuzzleMs;
      }
      const aimDir = normalize(sub(aimPt, st.pos));
      const aimOffDeg = (Math.acos(clamp(fwd.x * aimDir.x + fwd.y * aimDir.y + fwd.z * aimDir.z, -1, 1)) * 180) / Math.PI;
      if (aimOffDeg <= 5.5 && st.gunBurstLeftS <= 0 && st.gunCooldownS <= 0) {
        st.gunBurstLeftS = 0.55;
        st.gunCooldownS = 1.6;
        out.gunBurstStarted = true;
        st.firedSincePass = true;
      }
      if (st.gunBurstLeftS > 0 && aimOffDeg <= 8.0) {
        st.gunBurstLeftS -= dt;
        st.gunAccS += dt;
        const stepS = 0.065;
        while (st.gunAccS >= stepS && st.gunRoundsLeft > 0) {
          st.gunAccS -= stepS;
          st.gunRoundsLeft = Math.max(0, st.gunRoundsLeft - 2);
          const jitter = 0.010 / skillScale;
          const s1 = Math.sin(st.pos.x * 13.7 + st.gunRoundsLeft * 3.1) * jitter;
          const s2 = Math.cos(st.pos.y * 17.3 + st.gunRoundsLeft * 5.7) * jitter;
          const shotDir = normalize({ x: aimDir.x + s1, y: aimDir.y + s2, z: aimDir.z + s1 * 0.5 });
          out.fireGunShells.push({
            pos: { x: st.pos.x + fwd.x * 3, y: st.pos.y + fwd.y * 3, z: st.pos.z + fwd.z * 3 - 0.6 },
            vel: {
              x: st.vel.x + shotDir.x * spec.gunMuzzleMs,
              y: st.vel.y + shotDir.y * spec.gunMuzzleMs,
              z: st.vel.z + shotDir.z * spec.gunMuzzleMs,
            },
          });
        }
      } else if (st.gunBurstLeftS > 0) {
        st.gunBurstLeftS = Math.max(0, st.gunBurstLeftS - dt);
      }
    } else if (st.gunBurstLeftS > 0) {
      st.gunBurstLeftS = Math.max(0, st.gunBurstLeftS - dt);
    }
  }

  return out;
}
