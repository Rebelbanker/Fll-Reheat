// Which target an AI fighter picks, and whether a missile can reach it.

import { type AiAirframe } from '../ai/airframe';
import { newContact, rememberedPosition, spotTimeS, stepContact, type Contact } from '../ai/senses';
import { type GroundFn } from '../ai/hands';
import { atmosphere } from '../atmosphere';
import { attitudeFromEuler } from '../attitude';
import { type LosTerrain } from '../sensors/lineOfSight';
import { type AtmosphereField } from '../sensors/transmission';
import type { Decoy } from '../countermeasures';
import { DEG, clamp, dot, length, scale, sub, type Quat, type Vec3 } from '../vec';
import type { NavalGciVector } from './navalRadar';
import { type SamThreatZone } from './samSite';
import { fighterStyle } from '../ai/doctrine';
import { hopelessChase, targetWorth, threatens, type Leave } from '../ai/decisions';
import type { WeaponSpec } from '../weapons';
import { registeredWeapon } from '../weaponRegistry';
import { computeAaDlz } from './dlz';
import {
  type FighterAiSpec, type FighterAiMode, fighterUpFromState, evaluateFighterVisual, evaluateFighterIrst, evaluateFighterRadar,
  evaluateFighterRwrWarning,
} from './fighterSensors';

export interface FighterAiState {
  spec: FighterAiSpec;
  /** The aeroplane: the player's flight model reading this type's aircraft.json (src/sim/ai/airframe.ts). */
  airframe: AiAirframe;
  /** Why the aeroplane hit the ground, the sea or broke up; null while it flies. */
  crashed: string | null;
  mode: FighterAiMode;
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  headingRad: number;
  pitchRad: number;
  bankRad: number;
  speedMs: number;
  fuelKg: number;
  /** Close-in IR missiles left (R-60M / R-73 / Red Top / AIM-9L). */
  missilesLeft: number;
  /** Medium/long-range SARH BVR missiles left (R-24R / R-27R / R-33). */
  bvrMissilesLeft: number;
  /** Which missile load the flight model was last given (set by the engagement). */
  storesKey?: number;
  missileCooldownS: number;
  gunRoundsLeft: number;
  gunBurstLeftS: number;
  gunCooldownS: number;
  gunAccS: number;
  /** Anchor point (live Kiev carrier position in campaign, TSR-2 escort position, or airhead/patrol zone). */
  homePos: Vec3;
  /** Permanent base/carrier RTB recovery coordinate (used when an escorting Lightning F.6 hits bingo fuel!). */
  rtbPos?: Vec3;
  /** True when operating off Kiev carrier (strict short range & GCI umbrella). */
  carrierTethered: boolean;
  /** True when this friendly NATO fighter (e.g. RAF Lightning F.6) is escorting the player's TSR-2 package. */
  escortPlayer?: boolean;
  /** Phase of an escort's weave about its station, radians. */
  weaveRad?: number;
  /** The highest ground near a point, as the line-of-sight map has it. */
  highestAt?: GroundFn;
  /** He has turned for home because what is left is what the way home takes. He does not change his mind as he gets nearer. */
  shortOfFuel?: boolean;
  /** He has noticed that fuel is getting low. */
  jokerCalled?: boolean;
  /** How long he has had an opening to leave a fight at bingo fuel, s. */
  openingS?: number;
  /** ID of the currently engaged enemy aircraft ('me' or another CombatTarget.id). */
  targetId?: string | null;
  /** Orbit angle (rad) while flying CAP / barrier patrol / high-cover escort. */
  capAngleRad: number;
  /** Defensive break direction (+1 right / -1 left). */
  breakSign: 1 | -1;
  /** Last computed load factor (G) for telemetry & tests. */
  lastG: number;
  /** True when actively alerted & vectored by Soviet shipborne, land EWR, or MiG-31 airborne GCI. */
  gciAlerted: boolean;
  /** Name of the Soviet ship, EWR, or MiG-31 currently vectoring this fighter. */
  gciDetectedBy: string | null;
  /** Name of the GCI radar providing the track. */
  gciRadarName: string | null;
  /** True when flying toward a coasted GCI memory point after target masked. */
  gciCoasting: boolean;
  /** True while this fighter's onboard radar is actively transmitting (false during Lazur radar-off EMCON!). */
  radarEmitting: boolean;
  /** True when onboard airborne radar currently holds a valid track/lock on the target. */
  radarLocked: boolean;
  /** True when passive IRST (TP-23M / OLS-29 / OEPS-27) holds a silent thermal track (zero RWR warning!). */
  irstLocked: boolean;
  /** True while holding STT illumination for an in-flight SARH missile (R-24R / R-27R / R-33). */
  illuminating: boolean;
  /** Seconds remaining on a hit-and-run supersonic extension after a slash pass. */
  extendTimerS: number;
  /** Countdown (s) until the complementary IR missile of a Soviet mixed-pair SARH+IR salvo fires. */
  salvoFollowupS: number;
  /** Queued weapon ID for the mixed-pair salvo follow-up shot. */
  salvoWeaponId: string | null;
  /** Welded-wing disorientation timer (s) when a Soviet flight lead is splashed! */
  disorientedS: number;
  /** Accumulated reaction time (s) when bounced silently from inside cockpit blind-six. */
  threatReactAccS: number;
  /** Accumulated steady sensor track time (s) on current target before committing a missile shot. */
  shotAcquireS?: number;
  /** Accumulated look-down visual acquisition dwell time (s) against camouflaged low-level targets. */
  visualDwellS?: number;
  /** True while actively searching a coarse AAA/visual spot corridor with onboard radar before own-sensor lock. */
  coarseSearchActive?: boolean;
  /** Seconds remaining of SPO-15 Berioza / RWR alert triggering radar-on investigation. */
  rwrAlertS?: number;
  /** What his last look at the radar screen showed him, and how long ago that was. */
  glance?: { sinceS: number; seen: Set<string> };
  /** Expiry countdown (s) for a queued Soviet mixed-pair IR salvo follow-up shot. */
  salvoExpireS?: number;
  /** Smoothed estimate of target velocity (m/s) for realistic deflection gunnery. */
  estTargetVel?: Vec3 | null;
  /** Why he has decided to go home; once set it stays. */
  leaving?: Leave;
  /** Attack passes made (a break-away after having fired counts one). */
  passesDone?: number;
  firedSincePass?: boolean;
  outnumberedS?: number;
  /** Where the controller last sent him, and how long ago he lost the controller (s). */
  lastOrder?: { pos: Vec3; ageS: number } | null;
  /** How long the controller has had the shot set up, towards his order to fire. */
  fireOrderS?: number;
  /** Turning side-on to a fighter's radar that locked him: which way, and how much longer. */
  beam?: { from: Vec3; side: 1 | -1; leftS: number } | null;
  /** Running from an enemy he will not meet head-on: seconds more to run. */
  dragS?: number;
  /** Where he is hiding from a radar, and how long since he picked it. */
  mask?: { pos: Vec3 | null; ageS: number } | null;
}

export interface FighterTargetCandidate {
  /** How clear the air is along the line to it (0..1); cloud blocks eyes and optical sight. */
  visibilityFrac?: number;
  /** How clear the air is in the infrared band along the line to it (0..1); used by passive IRST. */
  irVisibilityFrac?: number;
  id: string;
  name: string;
  pos: Vec3;
  vel: Vec3;
  inReheat: boolean;
  /** Infrared signature scale relative to a MiG-23MLD dry baseline (1.0). */
  targetIrScale?: number;
  rcsM2: number;
  ecmDb: number;
  isFighter: boolean;
  /** A type that carries long-range radar missiles. */
  bvrArmed?: boolean;
  /** False only when an opposing fighter is known/seen to be unarmed; defaults to armed. */
  armed?: boolean;
  isPlayer: boolean;
  isHighValue: boolean;
  /** Presented visual side/silhouette area (m²), scaling visual acquisition range. */
  visualAreaM2?: number;
  /** True when this bandit is actively targeting/chasing an allied fighter ("clear my six" priority). */
  threateningAlly?: boolean;
  /** True when this candidate's airborne radar is actively transmitting (triggers SPO-15 / RWR warning). */
  targetRadarEmitting?: boolean;
  /** True when this candidate's airborne radar is locked in STT on this fighter. */
  targetRadarLockingMe?: boolean;
  /** World-space forward boresight vector of this candidate's radar cone. */
  targetFwd?: Vec3;
  /** How thick a condensation trail it is drawing (0..1). Left out: guessed from its height. */
  contrail?: number;
}

export interface FighterTargetSelection {
  candidate: FighterTargetCandidate;
  detectedBy: 'radar' | 'irst' | 'visual' | 'gci' | 'rwr';
  gciMatch: boolean;
  radarDetected: boolean;
  irstDetected: boolean;
  visualDetected: boolean;
  /** Out of every sensor's sight, but remembered: the candidate's position is where it should be by now. */
  remembered: boolean;
  /** Enemy fighters he knows of within 20 km. */
  knownFighters: number;
  /** He senses an armed enemy fighter within 20 km himself: reason for his pair to split its targets. */
  armedFighterNear: boolean;
}

export interface MissileWezResult {
  inEnvelope: boolean;
  rMinM: number;
  rMaxM: number;
  rNezM: number;
  closingMs: number;
  offNoseDeg: number;
  pkScore: number;
}

/** How often a pilot looks down at his radar screen, s: on patrol, and once he goes for a target or is being tracked. A lock is watched all the time. */
export const RADAR_GLANCE_S = { patrol: 5, closing: 1 };

/** Is it time for him to look at the radar screen? What he saw there stands until the next look. Better pilots look more often. */
function glanceDue(st: FighterAiState, dt: number, skill: number): boolean {
  const busy = st.mode === 'intercept' || st.mode === 'dogfight' || st.mode === 'defensive' || (st.rwrAlertS ?? 0) > 0;
  const everyS = (busy ? RADAR_GLANCE_S.closing : RADAR_GLANCE_S.patrol) / clamp(skill, 0.6, 1.6);
  const sinceS = st.glance ? st.glance.sinceS + dt : Infinity;
  const due = sinceS >= everyS - 1e-6;
  st.glance = due ? { sinceS: 0, seen: new Set() } : { sinceS, seen: st.glance!.seen };
  return due;
}

/**
 * Evaluate all live opposite-team aircraft through this fighter's real sensors (onboard radar,
 * passive IRST, cockpit-ergonomic Mark-1 eyeball, and assigned GCI track), then pick the best
 * engaged target with pair deconfliction and commitment hysteresis. Returns null if nothing is seen.
 */
export function selectFighterTarget(
  st: FighterAiState,
  candidates: ReadonlyArray<FighterTargetCandidate>,
  opts: {
    hostilitiesOpen: boolean;
    gciVector?: NavalGciVector | null;
    alliedTargetIds?: ReadonlySet<string>;
    jammers?: ReadonlyArray<{ id: string; pos: Vec3; powerDb: number }>;
    visibilityFrac?: number;
    sunDir?: Vec3;
    los: LosTerrain | null;
    groundAt: (x: number, y: number) => number;
    air?: AtmosphereField | null;
    decoys?: ReadonlyArray<Decoy>;
    fighterQ?: Quat;
    /**
     * What the pilot has picked up so far. With it, eyes, radar and infrared search take time, and a contact that slips out of view is
     * remembered and carried on along its course. Without it every sensor answers at once.
     */
    senses?: { contacts: Map<string, Contact>; dt: number; skill: number };
    /** What his element partner is going after, and whether the two attack together (Soviet drill). */
    mateTargetId?: string | null;
    pairAttacks?: boolean;
    /** His partner has an armed enemy fighter close by, so the pair has split its targets. */
    mateSplit?: boolean;
    /** The other side's live surface-to-air missile cover. */
    enemySamZones?: ReadonlyArray<SamThreatZone>;
  },
): FighterTargetSelection | null {
  if (candidates.length === 0) return null;
  const { spec } = st;
  const cosP = Math.cos(st.pitchRad);
  const curFwd: Vec3 = {
    x: Math.sin(st.headingRad) * cosP,
    y: Math.cos(st.headingRad) * cosP,
    z: Math.sin(st.pitchRad),
  };
  const fighterUp = fighterUpFromState(st);
  const visClarity = clamp(opts.visibilityFrac ?? 1.0, 0.02, 1.0);
  const emconSnap = spec.radar?.emconSnapRangeM ?? 0;
  const gciVec = opts.gciVector ?? null;

  let best: FighterTargetSelection | null = null;
  let bestScore = Infinity;
  let knownFighters = 0;
  let knownArmedFighters = 0;
  const style = fighterStyle(spec.aircraftId);
  // What he could make flat out, low down: enough to tell a chase he can never win.
  const topMs = clamp((spec.interceptMach?.[0] ?? 0.92) * 408, 250, 450);

  // Pass 1: evaluate real sensors & contact memory for every candidate so `knownFighters` and `pairAttacks`
  // use this exact tick's sensed air picture (zero ESP, zero 1-tick lag).
  const sensed: Array<{
    c: FighterTargetCandidate;
    dist: number;
    offNoseDeg: number;
    gciMatch: boolean;
    visualDetected: boolean;
    irstDetected: boolean;
    radarDetected: boolean;
    remembered: boolean;
  }> = [];

  const glances = !opts.senses || glanceDue(st, opts.senses.dt, opts.senses.skill);

  for (let c of candidates) {
    let to = sub(c.pos, st.pos);
    let dist = length(to);
    const dir = dist > 1 ? scale(to, 1 / dist) : curFwd;
    const offNoseDeg = Math.acos(clamp(dot(curFwd, dir), -1, 1)) / DEG;

    const gciMatch = Boolean(gciVec && gciVec.targetId === c.id);

    const visualCheck = evaluateFighterVisual(spec, st.pos, curFwd, c.pos, {
      fighterUp,
      targetInReheat: c.inReheat,
      targetVisualAreaM2: c.visualAreaM2,
      sunDir: opts.sunDir,
      visibilityFrac: c.visibilityFrac ?? visClarity,
      contrail: c.contrail,
      los: opts.los,
      groundAt: opts.groundAt,
    });
    let visualDetected = visualCheck.detected;

    let irstDetected = Boolean(
      spec.irst && opts.hostilitiesOpen
      && evaluateFighterIrst(spec.irst, st.pos, curFwd, c.pos, c.vel, {
        fighterUp,
        targetInReheat: c.inReheat,
        targetIrScale: c.targetIrScale,
        visibilityFrac: c.irVisibilityFrac ?? c.visibilityFrac ?? visClarity,
        los: opts.los,
        groundAt: opts.groundAt,
        air: opts.air,
        sunDir: opts.sunDir,
      }).detected,
    );

    const canEmitForCand = Boolean(
      spec.radar && opts.hostilitiesOpen
      && (st.radarEmitting || gciVec?.coarse || !emconSnap || !gciVec || dist <= emconSnap),
    );
    const looksAtRadar = glances || (st.radarLocked && st.targetId === c.id);
    let radarDetected = !looksAtRadar ? st.glance?.seen.has(c.id) ?? false : Boolean(
      spec.radar && canEmitForCand
      && evaluateFighterRadar(spec.radar, st.pos, st.vel, curFwd, c.pos, c.vel, {
        targetRcsM2: c.rcsM2,
        targetEcmDb: c.ecmDb,
        jammers: opts.jammers,
        los: opts.los,
        groundAt: opts.groundAt,
        air: opts.air,
        decoys: opts.decoys,
        fighterQ: opts.fighterQ ?? attitudeFromEuler(st.headingRad, st.pitchRad, st.bankRad),
      }).detected,
    );

    if (glances && radarDetected) st.glance?.seen.add(c.id);

    const rwrWarn = (opts.hostilitiesOpen && c.targetRadarEmitting)
      ? evaluateFighterRwrWarning(
          spec.aircraftId ?? (spec.radar ? 'mig-29' : 'yak-38'),
          st.pos,
          c.pos,
          c.targetFwd,
          true,
          Boolean(c.targetRadarLockingMe),
          opts.los,
        )
      : { detected: false, locking: false };
    const rwrDetected = rwrWarn.locking || (rwrWarn.detected && !gciVec && dist <= 68_000);

    let remembered = false;
    if (opts.senses) {
      let contact = opts.senses.contacts.get(c.id);
      if (!contact) opts.senses.contacts.set(c.id, (contact = newContact(c.pos, c.vel)));
      const cued = gciMatch || rwrDetected;
      const known = stepContact(contact, {
        pos: c.pos,
        vel: c.vel,
        visual: visualCheck.detected,
        visualNeedS: spotTimeS(visualCheck.rangeM, visualCheck.maxRangeM, {
          cued: cued || contact.radar.held || contact.irst.held,
          skill: opts.senses.skill,
          slow: visualCheck.lookDownCamo ? 1.5 * (spec.cockpit?.crewVisualDwellScale ?? 1) : 1,
        }),
        radar: radarDetected,
        irst: irstDetected,
        cued,
        skill: opts.senses.skill,
      }, opts.senses.dt);
      visualDetected = known.visual;
      radarDetected = known.radar;
      irstDetected = known.irst;
      remembered = known.memory;
      if (remembered && !gciMatch && !rwrDetected) {
        // Nothing has it now: he goes on towards where it should be.
        const pos = rememberedPosition(contact);
        c = { ...c, pos, vel: contact.lastVel };
        to = sub(pos, st.pos);
        dist = length(to);
      }
    }

    if (!gciMatch && !visualDetected && !irstDetected && !radarDetected && !rwrDetected && !remembered) continue;
    if (c.isFighter && !c.isHighValue && dist < 20_000) {
      knownFighters++;
      if (c.armed !== false) knownArmedFighters++;
    }
    sensed.push({ c, dist, offNoseDeg, gciMatch, visualDetected, irstDetected, radarDetected, remembered });
  }

  // Pass 2: score only the contacts actually sensed; Soviet pair-attack yields when either pilot senses an armed enemy fighter within
  // 20 km. Both must agree: when one split and the other joined, the second followed the first from target to target at every look.
  const effectivePairAttacks = Boolean(opts.pairAttacks) && knownArmedFighters === 0 && !opts.mateSplit;
  for (const { c, dist, offNoseDeg, gciMatch, visualDetected, irstDetected, radarDetected, remembered } of sensed) {
    const detectedBy: FighterTargetSelection['detectedBy'] = radarDetected
      ? 'radar'
      : irstDetected
        ? 'irst'
        : visualDetected
          ? 'visual'
          : gciMatch
            ? 'gci'
            : 'rwr';

    const sensorScale = (radarDetected || irstDetected || visualDetected)
      ? 0.62
      : remembered && !gciMatch
        ? 1.2
        : gciMatch
        ? (gciVec?.coarse ? 1.40 : (gciVec && !gciVec.fresh ? 1.28 : 0.95))
        : (c.targetRadarLockingMe ? 0.90 : 1.18);
    const geomScale = 1 + (offNoseDeg / 180) * 0.45;
    const roleScale = (c.isFighter && dist < 30_000)
      ? 0.70
      : c.isHighValue
        ? 0.80
        : !c.isFighter
          ? 1.15
          : 0.95;
    const mateTarget = opts.mateTargetId === c.id;
    const deconflictScale = (opts.alliedTargetIds?.has(c.id) && candidates.length > 1 && !(mateTarget && effectivePairAttacks)) ? 1.55 : 1.0;
    const worth = targetWorth({
      style,
      isFighter: c.isFighter,
      isHighValue: c.isHighValue,
      rangeM: dist,
      threatensMe: c.isFighter && threatens(st.pos, c.pos, c.vel),
      mateTarget,
      pairAttacks: effectivePairAttacks,
      hopelessChase: hopelessChase(st.pos, c.pos, c.vel, topMs),
      underEnemySams: Boolean(opts.enemySamZones?.some((z) => Math.hypot(c.pos.x - z.pos.x, c.pos.y - z.pos.y) < z.maxRangeM * 0.8)),
      leashUse: Math.hypot(c.pos.x - st.homePos.x, c.pos.y - st.homePos.y) / Math.max(1, spec.maxLeashM),
    }) * (style.controlled && gciMatch ? 0.8 : 1);
    const allyDefenseScale = c.threateningAlly ? 0.55 : 1.0;
    const stickinessScale = st.targetId === c.id ? 0.78 : 1.0;
    const score = dist * sensorScale * geomScale * roleScale * deconflictScale * allyDefenseScale * stickinessScale * worth;

    if (score < bestScore) {
      bestScore = score;
      best = { candidate: c, detectedBy, gciMatch, radarDetected, irstDetected, visualDetected, remembered, knownFighters: 0, armedFighterNear: false };
    }
  }
  if (best) {
    best.knownFighters = knownFighters;
    best.armedFighterNear = knownArmedFighters > 0;
  }
  return best;
}

/**
 * Dynamic kinematic Weapon Engagement Zone (WEZ) & shot probability evaluator.
 * Scales missile reach with altitude air density, closing velocity, off-boresight angle, and shooter G load
 * so AI fighters hold fire on low-Pk tail chases and launch decisively inside high-Pk baskets.
 */
export function evaluateMissileWez(opts: {
  weaponId: string;
  weaponSpec?: WeaponSpec | null;
  isSarh: boolean;
  shooterPos: Vec3;
  shooterVel: Vec3;
  shooterFwd: Vec3;
  shooterG: number;
  targetPos: Vec3;
  targetVel: Vec3;
  targetInReheat: boolean;
  salvoFollowup?: boolean;
}): MissileWezResult {
  const { weaponId, weaponSpec, isSarh, shooterPos, shooterVel, shooterFwd, shooterG, targetPos, targetVel, targetInReheat, salvoFollowup } = opts;
  const shot = (weaponSpec ?? registeredWeapon(weaponId))?.ai?.shot ?? {};
  const to = sub(targetPos, shooterPos);
  const dist = Math.max(1, length(to));
  const u = scale(to, 1 / dist);
  const offNoseDeg = Math.acos(clamp(dot(shooterFwd, u), -1, 1)) / DEG;
  const closingMs = -dot(sub(targetVel, shooterVel), u);
  const midZ = Math.max(0, (shooterPos.z + targetPos.z) * 0.5);
  const sigma = atmosphere(midZ).density / 1.225;
  const altBoost = clamp(Math.pow(1 / Math.max(sigma, 0.22), 0.26), 0.92, 1.42);
  const dlz = weaponSpec
    ? computeAaDlz({
        weapon: weaponSpec,
        weaponLabel: weaponId,
        shooterPos,
        shooterVel,
        targetPos,
        targetVel,
        locked: true,
      })
    : null;

  if (isSarh) {
    const rMinM = dlz ? Math.max(shot.minRangeM ?? 3_200, dlz.rMinM) : (shot.blindMinRangeM ?? 4_500);
    const closureScale = clamp(0.68 + closingMs / 750, 0.32, 1.38);
    const rMaxM = dlz ? dlz.rMaxM : (shot.baseMaxRangeM ?? 24_000) * altBoost * closureScale;
    const rNezM = dlz ? dlz.rNeM : rMaxM * 0.64;
    const rangeScore = dist <= rNezM ? 1.0 : clamp(1 - (dist - rNezM) / Math.max(rMaxM - rNezM, 1), 0, 1);
    const gScore = clamp(1 - Math.max(0, shooterG - 3.5) * 0.22, 0.15, 1);
    const angleScore = clamp(1 - Math.max(0, offNoseDeg - 12) / 18, 0.25, 1);
    const closeScore = closingMs >= 120 ? 1.0 : clamp(0.45 + closingMs / 250, 0.1, 1);
    const pkScore = rangeScore * gScore * angleScore * closeScore;
    const inEnvelope = dist >= rMinM && dist <= rMaxM && offNoseDeg <= 22 && shooterG <= 5.6;
    return { inEnvelope, rMinM, rMaxM, rNezM, closingMs, offNoseDeg, pkScore };
  }

  const tSpd = Math.max(1, length(targetVel));
  const tFwd = scale(targetVel, 1 / tSpd);
  const rearQuarter = dot(u, tFwd) > 0.25;
  const rearBase = shot.rearRangeM ?? 3_800;
  const frontBase = targetInReheat ? shot.frontReheatRangeM ?? 2_800 : shot.frontDryRangeM ?? 1_800;
  const baseRange = rearQuarter ? rearBase : frontBase;
  const chasePenalty = closingMs < -25 ? clamp(1 + (closingMs + 25) / 160, 0.32, 1.0) : 1.0;
  const closureScale = clamp(0.84 + closingMs / 950, 0.55, 1.25) * chasePenalty;
  const rMinM = dlz ? Math.max(550, dlz.rMinM) : 650;
  const aspectScale = rearQuarter ? 1.05 : (targetInReheat ? 0.92 : 0.68);
  const rMaxM = dlz
    ? Math.min(dlz.rMaxM * aspectScale * (salvoFollowup ? 1.15 : 1.0), baseRange * 1.45)
    : baseRange * clamp(altBoost * 0.94, 0.92, 1.22) * closureScale * (salvoFollowup ? 1.2 : 1.0);
  const rNezM = dlz ? Math.min(rMaxM * 0.78, dlz.rNeM * aspectScale) : rMaxM * 0.68;
  const maxOffDeg = shot.maxOffNoseDeg ?? 17;
  const rangeScore = dist <= rNezM ? 1.0 : clamp(1 - (dist - rNezM) / Math.max(rMaxM - rNezM, 1), 0, 1);
  const gScore = clamp(1 - Math.max(0, shooterG - 4.2) * 0.18, 0.2, 1);
  const angleScore = clamp(1 - Math.max(0, offNoseDeg - maxOffDeg * 0.55) / Math.max(maxOffDeg * 0.65, 1), 0.25, 1);
  const pkScore = rangeScore * gScore * angleScore;
  const inEnvelope = dist >= rMinM && dist <= rMaxM && offNoseDeg <= maxOffDeg && shooterG <= 6.8;
  return { inEnvelope, rMinM, rMaxM, rNezM, closingMs, offNoseDeg, pkScore };
}
