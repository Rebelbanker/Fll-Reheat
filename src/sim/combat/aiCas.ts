import type { AircraftCasSpec } from '../aircraft';
import { registeredAircraftSpec } from '../aircraftRegistry';
import { registeredGunType, registeredWeapon } from '../weaponRegistry';
import { attitudeFromEuler } from '../attitude';
import { Rng } from '../battle/rng';
import { DEG, clamp, normalize, scale, add, type Quat, type Vec3 } from '../vec';
import { weaponShortName, type WeaponSpec } from '../weapons';
import { isTargetObscuredBySmoke, type GroundTarget } from './groundTargets';
import type { Shell } from './gun';
import { bankedTurn } from './bankedTurn';
import { newHeloState, rotorOf, stepHelo, type HeloCommand, type HeloState } from './heloFlight';
import { avoidSamThreatRings, type SamThreatZone } from './samSite';

// Pure-sim active 3D Close Air Support (CAS) state machine (zero DOM / three.js).
//
// Drives low-level physical ordnance CAS runs for:
// What each aircraft carries and how it flies its runs is in its ai.json ("cas"). Runs for:
//  - Soviet Forward Ground Attack (Su-25 Frogfoot) & Assault Gunship (Mi-24V Hind-E) firing real ballistic S-8 rockets & cannon bursts
//  - Post-relief Allied CAS Strikes (RAF TSR-2) dropping real ballistic BL755 cluster sticks
// Transitions gracefully: search -> ingress -> attack-run -> egress -> search (plus threat-reactive evade),
// returning to patrol racetrack once passes are expended, battle damage forces abort, or no opposing targets remain.

export type AiCasRole = 'fixed-wing' | 'gunship';
export type AiCasPhase = 'search' | 'ingress' | 'attack-run' | 'egress' | 'evade';

export interface AiCasThreatContext {
  samZones?: ReadonlyArray<SamThreatZone>;
  samLockPos?: Vec3 | null;
  airThreat?: { pos: Vec3; vel: Vec3; rangeM: number } | null;
  aaaThreat?: { pos: Vec3; rangeM: number; underFire: boolean } | null;
  damageFrac?: number;
  /** 'joker': no fuel for another attack. 'bingo': home now, though a run already begun is finished. */
  fuel?: 'joker' | 'bingo' | null;
}

export interface AiCasState {
  role: AiCasRole;
  aircraftId: string;
  phase: AiCasPhase;
  targetUid: string | null;
  attackHeadingRad: number;
  phaseTimeS: number;
  cooldownS: number;
  passesLeft: number;
  bombsLeft: number;
  rocketsLeft: number;
  cannonRoundsLeft: number;
  rtbHandedOff?: boolean;
  aimOffsetX?: number;
  aimOffsetY?: number;
  firingBurstS?: number;
  fireAccS?: number;
  shotIndex?: number;
  announcedPass?: boolean;
  evadeThreatPos?: Vec3 | null;
  evadeKind?: 'radar' | 'ir' | 'aaa';
  breakSign?: 1 | -1;
  nextDecoyS?: number;
  /** Bank now (rad). */
  rollRad?: number;
  /** Helicopter without a tilt state from outside. */
  helo?: HeloState;
  evadeHdg?: number;
  evadeLookS?: number;
}

export interface AiCasBombDrop {
  weaponId: string;
  pos: Vec3;
  vel: Vec3;
  aimUid: string;
  fuze: 'instant' | 'delay';
}

export interface AiCasAttackReport {
  targetUid: string;
  targetName: string;
  weaponLabel: string;
  originPos: Vec3;
  impactPos: Vec3;
  damageAdded: number;
  destroyedNow: boolean;
  physicalOrdnance?: boolean;
}

export interface AiCasStepResult {
  active: boolean;
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  power: number;
  reheat: number;
  attack?: AiCasAttackReport;
  dropBombs?: AiCasBombDrop[];
  fireShells?: Shell[];
  dispenseDecoy?: 'chaff' | 'flare' | null;
  ecmActive?: boolean;
  rtbReady?: boolean;
}

interface CasProfile {
  weaponLabel: string;
  passes: number;
  attackSpeedMs: number;
  ingressAltM: number;
  runInDistM: number;
  releaseMinM: number;
  releaseMaxM: number;
  maxTurnDegS: number;
  initialBombs?: number;
  initialRockets?: number;
  initialCannonRounds?: number;
  cannonRoundsPerPulse?: number;
  bombWeaponId?: string;
  stickCount?: number;
  stickGapS?: number;
  bombRunAglM?: number;
  burstDurS?: number;
  fireIntervalS?: number;
  rocketSpeedMs?: number;
  cannonMuzzleMs?: number;
  dispersionMrad?: number;
  cannonDmg?: { armour: number; soft: number };
  rocket?: { name: string; warhead: NonNullable<WeaponSpec['warhead']> };
}

const casProfiles = new Map<string, CasProfile>();
const casDefaults = new Map<AiCasRole, CasProfile>();

/** From an aircraft's ai.json "cas" block, with its weapons' and gun's own figures filled in. */
function casProfileOf(c: AircraftCasSpec): CasProfile {
  const { bombs, rockets, gun, defaultFor: _, ...run } = c;
  const bomb = registeredWeapon(bombs?.weapon), rocket = registeredWeapon(rockets?.weapon), cannon = registeredGunType(gun?.type);
  return {
    ...run,
    weaponLabel: [bomb && weaponShortName(bomb), rocket && weaponShortName(rocket), cannon?.name].filter(Boolean).join(' / '),
    ...(bombs && bomb ? { initialBombs: bombs.count, bombWeaponId: bomb.id, stickCount: bombs.stick, stickGapS: bombs.gapS, bombRunAglM: bombs.runAglM } : {}),
    ...(rockets && rocket?.warhead ? { initialRockets: rockets.count, rocketSpeedMs: rockets.speedMs, rocket: { name: rocket.name, warhead: rocket.warhead } } : {}),
    ...(gun && cannon?.ground ? { initialCannonRounds: gun.rounds, cannonRoundsPerPulse: gun.roundsPerPulse, cannonMuzzleMs: gun.muzzleMs, cannonDmg: cannon.ground } : {}),
  };
}

export function registerCasProfile(aircraftId: string, c: AircraftCasSpec): void {
  const p = casProfileOf(c);
  casProfiles.set(aircraftId, p);
  // The first one stays: a mod's copy of that aircraft must not change how the others attack.
  if (c.defaultFor && !casDefaults.has(c.defaultFor)) casDefaults.set(c.defaultFor, p);
}

export const unregisterCasProfile = (aircraftId: string): void => void casProfiles.delete(aircraftId);

const CAS_SEARCH_RADIUS_M = 45_000;

const wrapPi = (a: number): number => {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
};

function profileFor(st: AiCasState): CasProfile {
  return casProfiles.get(st.aircraftId) ?? casDefaults.get(st.role)!;
}

function hasOrdnance(st: AiCasState): boolean {
  return st.bombsLeft > 0 || st.rocketsLeft > 0 || st.cannonRoundsLeft > 0;
}

/** Return the physical bomb weapon id for this CAS state if it uses ballistically dropped bombs, else null. */
export function casBombWeaponId(st: AiCasState): string | null {
  return profileFor(st).bombWeaponId ?? null;
}

function enterAttackRun(st: AiCasState, target: GroundTarget, hdgToTgt: number, ground: ReadonlyArray<GroundTarget>, rng: Rng): void {
  st.attackHeadingRad = hdgToTgt;
  st.phase = 'attack-run';
  st.phaseTimeS = 0;
  st.firingBurstS = 0;
  st.fireAccS = 0;
  st.shotIndex = 0;
  st.announcedPass = false;
  if (isTargetObscuredBySmoke(target, ground)) {
    const ang = rng.next() * Math.PI * 2;
    const r = 22 + rng.next() * 14;
    st.aimOffsetX = Math.sin(ang) * r;
    st.aimOffsetY = Math.cos(ang) * r;
  } else {
    st.aimOffsetX = 0;
    st.aimOffsetY = 0;
  }
}

export function createAiCasState(role: AiCasRole, aircraftId: string, initialCooldownS = 4): AiCasState {
  const prof = casProfiles.get(aircraftId) ?? casDefaults.get(role)!;
  return {
    role,
    aircraftId,
    phase: 'search',
    targetUid: null,
    attackHeadingRad: 0,
    phaseTimeS: 0,
    cooldownS: initialCooldownS,
    passesLeft: prof.passes,
    bombsLeft: prof.initialBombs ?? 0,
    rocketsLeft: prof.initialRockets ?? 0,
    cannonRoundsLeft: prof.initialCannonRounds ?? 0,
  };
}

function isValidCasTarget(gt: GroundTarget, opposingFaction: 'nato' | 'soviet'): boolean {
  if (gt.destroyed) return false;
  if (gt.type.faction !== opposingFaction) return false;
  return (
    gt.type.kind === 'armour'
    || gt.type.kind === 'vehicle'
    || gt.type.kind === 'spaag'
    || gt.type.kind === 'sam'
    || gt.type.kind === 'radar'
  );
}

function steerCasFlight(
  st: AiCasState,
  pos: Vec3,
  vel: Vec3,
  goal: Vec3,
  targetSpeedMs: number,
  maxTurnDegS: number,
  maxClimbMs: number,
  maxDiveMs: number,
  floorAglM: number,
  groundAt: (x: number, y: number) => number,
  dt: number,
): { pos: Vec3; vel: Vec3; q: Quat; power?: number } {
  const dx = goal.x - pos.x;
  const dy = goal.y - pos.y;
  const wantHdg = Math.hypot(dx, dy) > 1 ? Math.atan2(dx, dy) : Math.atan2(vel.x, Math.max(1e-6, vel.y));
  const curSpd = Math.hypot(vel.x, vel.y);
  const curHdg = curSpd > 1 ? Math.atan2(vel.x, vel.y) : wantHdg;
  const spec = registeredAircraftSpec(st.aircraftId);
  const maxTurn = maxTurnDegS * DEG * dt;
  const newHdg = wrapPi(spec
    ? bankedTurn(st, spec, Math.max(curSpd, 60), pos.z, curHdg, wantHdg, maxTurnDegS, dt)
    : curHdg + clamp(wrapPi(wantHdg - curHdg), -maxTurn, maxTurn));

  // With the climb in it: judged by the ground speed alone, a jet that climbed over a ridge crept along at 15 m/s for ever.
  const airSpd = Math.hypot(vel.x, vel.y, vel.z);
  const spd = airSpd > 5 ? airSpd + (targetSpeedMs - airSpd) * clamp(dt * 0.9, 0, 1) : targetSpeedMs;
  // He pulls up and pushes over like a jet, not in an instant.
  const dz = clamp(clamp((goal.z - pos.z) * 0.75, -maxDiveMs, maxClimbMs), vel.z - 12 * dt, vel.z + 32 * dt);
  const hSpd = Math.sqrt(Math.max(225, spd * spd - dz * dz));
  const nextVel = { x: Math.sin(newHdg) * hSpd, y: Math.cos(newHdg) * hSpd, z: dz };
  const rawX = pos.x + nextVel.x * dt;
  const rawY = pos.y + nextVel.y * dt;
  const floorZ = Math.max(0, groundAt(rawX, rawY)) + floorAglM;
  const nextPos = { x: rawX, y: rawY, z: Math.max(floorZ, pos.z + nextVel.z * dt) };
  if (floorZ >= nextPos.z) nextVel.z = clamp((floorZ - pos.z) / Math.max(dt, 1e-4), 0, maxClimbMs);
  const pitchRad = Math.atan2(nextVel.z, hSpd);
  return { pos: nextPos, vel: nextVel, q: attitudeFromEuler(newHdg, pitchRad, st.rollRad ?? 0) };
}

/**
 * How Soviet Hinds attacked (US Army monograph ADA167200, 1986): low along the ground, a sharp climb to 20 to 100 m at 3 to 5 km, firing in a
 * shallow descent, rockets from about 1,500 m and the gun from 1 km, then a sharp break down to the ground. Firing from the hover was not usual.
 */
const HELO_LOW_M = 22;
const POP_UP_M = 80;
const POP_UP_FROM_M = 2_700;
const NOSE_OVER_M = 1_700;

function popUp(pos: Vec3, aim: Vec3, prof: CasProfile): HeloCommand {
  const d = Math.hypot(aim.x - pos.x, aim.y - pos.y);
  if (d > POP_UP_FROM_M) return { goal: aim, speedMs: prof.attackSpeedMs, clearM: HELO_LOW_M, hug: true };
  const z = aim.z + (d > NOSE_OVER_M ? POP_UP_M : POP_UP_M * Math.max(0.35, d / NOSE_OVER_M));
  return { goal: { ...aim, z }, speedMs: prof.attackSpeedMs, clearM: HELO_LOW_M, hard: true };
}

/** The attack heading, within 80 degrees of the direct one, whose start the ground hides from the target while he can still see it once he has popped up. */
function hiddenRunIn(target: Vec3, directRad: number, runInM: number, groundAt: (x: number, y: number) => number): number {
  let best = directRad;
  let bestCost = Infinity;
  for (const off of [0, 20, -20, 40, -40, 60, -60, 80, -80]) {
    const h = directRad + off * DEG;
    const at = (d: number) => Math.max(0, groundAt(target.x - Math.sin(h) * d, target.y - Math.cos(h) * d));
    const slope = (z: number, d: number) => (z - target.z - 3) / d;
    let hill = -Infinity;
    let near = -Infinity;
    for (let d = 300; d < runInM; d += 300) {
      const s = slope(at(d), d);
      hill = Math.max(hill, s);
      if (d < NOSE_OVER_M) near = Math.max(near, s);
    }
    const hidden = hill > slope(at(runInM) + HELO_LOW_M, runInM);
    const blocked = near > slope(target.z + POP_UP_M, NOSE_OVER_M);
    const cost = Math.abs(off) / 160 + (hidden ? 0 : 1) + (blocked ? 3 : 0);
    if (cost < bestCost) {
      bestCost = cost;
      best = h;
    }
  }
  return wrapPi(best);
}

/** Away from the threat, down into the lowest ground. */
function lowestWayOut(pos: Vec3, awayRad: number, groundAt: (x: number, y: number) => number): number {
  let best = awayRad;
  let bestCost = Infinity;
  for (const off of [0, 25, -25, 50, -50]) {
    const h = awayRad + off * DEG;
    const g = (d: number) => Math.max(0, groundAt(pos.x + Math.sin(h) * d, pos.y + Math.cos(h) * d));
    const cost = g(700) + g(1_600) + Math.abs(off) * 0.4;
    if (cost < bestCost) {
      bestCost = cost;
      best = h;
    }
  }
  return wrapPi(best);
}

/**
 * Step an active 3D Close Air Support aircraft (`Su-25`, `Mi-24V`, or `TSR-2`).
 * Returns `active: false` while waiting between passes or when no opposing ground targets remain in sector.
 */
export function stepAiCas(
  st: AiCasState,
  pose: { pos: Vec3; vel: Vec3 },
  ctx: {
    team: 'blue' | 'red';
    anchorPos: { x: number; y: number };
    ground: ReadonlyArray<GroundTarget>;
    dt: number;
    groundAt: (x: number, y: number) => number;
    rng: Rng;
    hostilitiesOpen: boolean;
    bombForecast?: (pos: Vec3, vel: Vec3) => { pos: Vec3; timeS: number } | null;
    threats?: AiCasThreatContext;
    /** A helicopter's rotor, weight and share of engine power. */
    helo?: { state: HeloState; massKg: number; engines: number };
  },
): AiCasStepResult {
  const noOp = (pos: Vec3, vel: Vec3): AiCasStepResult => ({
    active: false,
    pos,
    vel,
    q: attitudeFromEuler(Math.hypot(vel.x, vel.y) > 1 ? Math.atan2(vel.x, vel.y) : st.attackHeadingRad, 0, 0),
    power: 0.78,
    reheat: 0,
  });

  if (!ctx.hostilitiesOpen || (st.passesLeft <= 0 && st.phase !== 'egress' && st.phase !== 'evade')) {
    const rtbReady = ctx.hostilitiesOpen && st.passesLeft <= 0 && !st.rtbHandedOff;
    return { ...noOp(pose.pos, pose.vel), ...(rtbReady ? { rtbReady: true } : {}) };
  }

  // Short of fuel: home, unless he is in the middle of a run or of getting away.
  if (ctx.threats?.fuel && (st.phase === 'search' || (st.phase === 'ingress' && ctx.threats.fuel === 'bingo'))) {
    st.passesLeft = 0;
    st.phase = 'search';
    st.targetUid = null;
    return { ...noOp(pose.pos, pose.vel), ...(st.rtbHandedOff ? {} : { rtbReady: true }) };
  }

  const prof = profileFor(st);
  const opposingFaction: 'nato' | 'soviet' = ctx.team === 'red' ? 'nato' : 'soviet';
  st.phaseTimeS += ctx.dt;
  const threats = ctx.threats;
  const curHdg = Math.hypot(pose.vel.x, pose.vel.y) > 1 ? Math.atan2(pose.vel.x, pose.vel.y) : st.attackHeadingRad;

  const spec = registeredAircraftSpec(st.aircraftId);
  const flyHelo = st.role === 'gunship' && spec
    ? (cmd: HeloCommand) => {
      const h = ctx.helo ?? { state: (st.helo ??= newHeloState(pose.vel)), massKg: spec.mass.referenceMassKg, engines: 1 };
      return stepHelo(h.state, rotorOf(spec), h.massKg, pose, cmd, ctx.groundAt, ctx.dt, h.engines);
    }
    : null;

  // 1. Battle-damage RTB abort: stop throwing a damaged airframe back into the teeth of SHORAD/SAMs
  if ((threats?.damageFrac ?? 0) >= 0.35 && st.passesLeft > 0) {
    st.passesLeft = 0;
    if (st.phase === 'search' || st.phase === 'ingress' || st.phase === 'attack-run') {
      st.phase = 'egress';
      st.phaseTimeS = 0;
    }
  }

  // 2. Reactive evade entry against closing fighter bounces, SAM hard-locks, or active AAA fire
  const airTrig = Boolean(threats?.airThreat && threats.airThreat.rangeM <= (st.role === 'gunship' ? 7_500 : 11_000));
  const samLockTrig = Boolean(threats?.samLockPos);
  const aaaTrig = Boolean(threats?.aaaThreat?.underFire);
  if ((airTrig || samLockTrig || aaaTrig) && st.phase !== 'evade') {
    st.phase = 'evade';
    st.phaseTimeS = 0;
    st.firingBurstS = 0;
    st.fireAccS = 0;
    st.shotIndex = 0;
    st.announcedPass = false;
    st.breakSign = st.breakSign ?? (ctx.rng.chance(0.5) ? 1 : -1);
    st.evadeKind = samLockTrig ? 'radar' : aaaTrig ? 'aaa' : 'ir';
    st.evadeThreatPos = samLockTrig
      ? { ...threats!.samLockPos! }
      : aaaTrig
        ? { ...threats!.aaaThreat!.pos }
        : { ...threats!.airThreat!.pos };
  }

  if (st.phase === 'evade') {
    if (samLockTrig && threats?.samLockPos) {
      st.evadeKind = 'radar';
      st.evadeThreatPos = { ...threats.samLockPos };
    } else if (aaaTrig && threats?.aaaThreat) {
      st.evadeThreatPos = { ...threats.aaaThreat.pos };
    } else if (airTrig && threats?.airThreat) {
      st.evadeThreatPos = { ...threats.airThreat.pos };
    }
    const threatPos = st.evadeThreatPos ?? pose.pos;
    const toThreatHdg = Math.atan2(threatPos.x - pose.pos.x, threatPos.y - pose.pos.y);
    const bSign = st.breakSign ?? 1;
    if (flyHelo && (st.evadeHdg === undefined || st.phaseTimeS >= (st.evadeLookS ?? 0) || st.phaseTimeS <= ctx.dt)) {
      st.evadeHdg = lowestWayOut(pose.pos, wrapPi(toThreatHdg + Math.PI + bSign * 0.45), ctx.groundAt);
      st.evadeLookS = st.phaseTimeS + 3;
    }
    const evadeHdg = flyHelo
      ? st.evadeHdg!
      : wrapPi(toThreatHdg + bSign * (Math.PI * 0.55));
    const ux = Math.sin(evadeHdg);
    const uy = Math.cos(evadeHdg);
    const gNow = Math.max(0, ctx.groundAt(pose.pos.x, pose.pos.y));
    const g1 = Math.max(0, ctx.groundAt(pose.pos.x + ux * 1_200, pose.pos.y + uy * 1_200));
    const g2 = Math.max(0, ctx.groundAt(pose.pos.x + ux * 2_800, pose.pos.y + uy * 2_800));
    const isLowStrike = Boolean(registeredAircraftSpec(st.aircraftId)?.role?.lowLevelStrike);
    const clearance = st.role === 'gunship' ? 45 : isLowStrike ? 150 : 105;
    const evSpd = st.role === 'gunship' ? 78 : isLowStrike ? 315 : 205;
    const evTurn = st.role === 'gunship' ? 36 : isLowStrike ? 20 : 26;
    const evZ = Math.max(gNow, g1, g2) + clearance;
    const goal: Vec3 = { x: pose.pos.x + ux * 5_000, y: pose.pos.y + uy * 5_000, z: evZ };
    const res = flyHelo ? flyHelo({ goal, speedMs: 90, clearM: HELO_LOW_M, hug: true, hard: true }) : steerCasFlight(st, pose.pos, pose.vel, goal, evSpd, evTurn, 30, 36, clearance, ctx.groundAt, ctx.dt);

    st.nextDecoyS = Math.max(0, (st.nextDecoyS ?? 0) - ctx.dt);
    let dispenseDecoy: 'chaff' | 'flare' | null = null;
    if (st.nextDecoyS <= 0) {
      dispenseDecoy = st.evadeKind === 'radar' ? 'chaff' : 'flare';
      st.nextDecoyS = 1.6;
    }

    const threatClear = (!threats?.airThreat || threats.airThreat.rangeM > 14_000)
      && !threats?.samLockPos
      && !threats?.aaaThreat?.underFire;
    if ((st.phaseTimeS >= 6.0 && threatClear) || st.phaseTimeS >= 14.0) {
      st.phase = st.passesLeft > 0 ? 'search' : 'egress';
      st.phaseTimeS = 0;
      st.cooldownS = 6;
      st.targetUid = null;
    }
    return {
      active: true,
      ...res,
      power: flyHelo ? res.power! : 1.0,
      reheat: isLowStrike ? 0.95 : 0,
      dispenseDecoy,
      ecmActive: isLowStrike || st.evadeKind === 'radar',
    };
  }

  if (st.phase === 'search') {
    st.cooldownS = Math.max(0, st.cooldownS - ctx.dt);
    if (st.cooldownS > 0) return noOp(pose.pos, pose.vel);

    let best: GroundTarget | null = null;
    let bestScore = Infinity;
    for (const g of ctx.ground) {
      if (!isValidCasTarget(g, opposingFaction)) continue;
      if (Math.hypot(g.pos.x - ctx.anchorPos.x, g.pos.y - ctx.anchorPos.y) > CAS_SEARCH_RADIUS_M) continue;
      const d = Math.hypot(g.pos.x - pose.pos.x, g.pos.y - pose.pos.y);
      const priorityBias = g.type.kind === 'spaag' ? 6_000 : (g.type.kind === 'sam' || g.type.kind === 'radar') ? 4_500 : 0;
      const score = d - priorityBias;
      if (score < bestScore) {
        bestScore = score;
        best = g;
      }
    }
    if (!best) return noOp(pose.pos, pose.vel);

    st.targetUid = best.uid;
    st.attackHeadingRad = Math.atan2(best.pos.x - pose.pos.x, best.pos.y - pose.pos.y);
    if (st.role === 'gunship') st.attackHeadingRad = hiddenRunIn(best.pos, st.attackHeadingRad, prof.runInDistM, ctx.groundAt);
    st.phase = 'ingress';
    st.phaseTimeS = 0;
  }

  if (st.phase === 'egress') {
    const egressDur = st.role === 'gunship' ? 22 : 12;
    // A jet goes on over the target; a helicopter swings round sharply before it and is gone behind the next hill.
    st.breakSign = st.breakSign ?? (ctx.rng.chance(0.5) ? 1 : -1);
    const breakHdg = wrapPi(st.attackHeadingRad + (flyHelo ? st.breakSign * 2.2 : 0.55));
    const egressDist = 4_500;
    const ex = pose.pos.x + Math.sin(breakHdg) * egressDist;
    const ey = pose.pos.y + Math.cos(breakHdg) * egressDist;
    const ez = Math.max(pose.pos.z + 260, ctx.groundAt(pose.pos.x, pose.pos.y) + prof.ingressAltM + 120);
    let egressGoal: Vec3 = { x: ex, y: ey, z: ez };
    if (threats?.samZones && threats.samZones.length > 0) {
      egressGoal = avoidSamThreatRings(pose.pos, egressGoal, threats.samZones, ctx.groundAt, { bufferM: 2_500, headingRad: curHdg });
    }
    const res = flyHelo ? flyHelo({ goal: egressGoal, speedMs: 88, clearM: HELO_LOW_M, hug: true, hard: true }) : steerCasFlight(
      st, pose.pos, pose.vel, egressGoal,
      prof.attackSpeedMs * 1.1, prof.maxTurnDegS * 1.25, 42, 10,
      st.role === 'gunship' ? 75 : 140, ctx.groundAt, ctx.dt,
    );
    let rtbReady = false;
    if (st.phaseTimeS >= egressDur) {
      st.targetUid = null;
      st.phase = 'search';
      st.phaseTimeS = 0;
      rtbReady = st.passesLeft <= 0 && !st.rtbHandedOff;
    }
    return {
      active: true,
      ...res,
      power: flyHelo ? res.power! : 1.0,
      reheat: 0,
      ...(rtbReady ? { rtbReady: true } : {}),
    };
  }

  const target = st.targetUid ? ctx.ground.find((g) => g.uid === st.targetUid && !g.destroyed) : undefined;
  if (!target) {
    st.targetUid = null;
    st.phase = 'search';
    st.phaseTimeS = 0;
    st.cooldownS = 4;
    return noOp(pose.pos, pose.vel);
  }

  if (st.phase === 'ingress') {
    if (st.phaseTimeS > (flyHelo ? 420 : 95)) {
      st.phase = 'search';
      st.phaseTimeS = 0;
      st.targetUid = null;
      st.cooldownS = 8;
      return noOp(pose.pos, pose.vel);
    }

    const ux = Math.sin(st.attackHeadingRad);
    const uy = Math.cos(st.attackHeadingRad);
    const distToTgt = Math.hypot(target.pos.x - pose.pos.x, target.pos.y - pose.pos.y);
    const hdgToTgt = Math.atan2(target.pos.x - pose.pos.x, target.pos.y - pose.pos.y);
    const hdgErr = Math.abs(wrapPi(hdgToTgt - curHdg));

    const altReady = !(prof.bombWeaponId && ctx.bombForecast) || (pose.pos.z - Math.max(0, target.pos.z) <= prof.ingressAltM + 450);
    const inLine = !flyHelo || Math.abs(wrapPi(hdgToTgt - st.attackHeadingRad)) < 25 * DEG;
    if (altReady && inLine && distToTgt >= prof.releaseMaxM + 500 && distToTgt <= prof.runInDistM + 1_500 && hdgErr < 35 * DEG) {
      enterAttackRun(st, target, hdgToTgt, ctx.ground, ctx.rng);
    } else {
      const ipX = target.pos.x - ux * prof.runInDistM;
      const ipY = target.pos.y - uy * prof.runInDistM;
      const ipZ = Math.max(0, ctx.groundAt(ipX, ipY), target.pos.z) + prof.ingressAltM;
      const distIp = Math.hypot(ipX - pose.pos.x, ipY - pose.pos.y);
      if (distIp < 1_100) {
        enterAttackRun(st, target, hdgToTgt, ctx.ground, ctx.rng);
      } else {
        let ipGoal: Vec3 = { x: ipX, y: ipY, z: ipZ };
        if (threats?.samZones && threats.samZones.length > 0) {
          ipGoal = avoidSamThreatRings(pose.pos, ipGoal, threats.samZones, ctx.groundAt, { bufferM: 2_500, headingRad: curHdg });
        }
        const res = flyHelo ? flyHelo({ goal: ipGoal, speedMs: prof.attackSpeedMs, clearM: HELO_LOW_M, hug: true, hard: Math.abs(wrapPi(Math.atan2(ipGoal.x - pose.pos.x, ipGoal.y - pose.pos.y) - curHdg)) > 0.5 }) : steerCasFlight(
          st, pose.pos, pose.vel, ipGoal,
          prof.attackSpeedMs * 1.05, prof.maxTurnDegS, 28, 28,
          st.role === 'gunship' ? 65 : 120, ctx.groundAt, ctx.dt,
        );
        return { active: true, ...res, power: flyHelo ? res.power! : 0.88, reheat: 0 };
      }
    }
  }

  if (st.phase === 'attack-run') {
    if (prof.bombWeaponId && ctx.bombForecast) {
      const runAgl = prof.bombRunAglM ?? 240;
      const runZ = Math.max(0, target.pos.z, ctx.groundAt(pose.pos.x, pose.pos.y)) + runAgl;
      const floorAgl = Math.max(150, runAgl - 40);
      const aimFor = (timeS: number): { x: number; y: number } => {
        const leadM = target.moving && !target.brokenDown && (target.haltedRemainingS ?? 0) <= 0
          ? clamp(timeS, 0, 10) * 9.0
          : 0;
        return {
          x: target.pos.x + Math.sin(target.headingRad) * leadM + (st.aimOffsetX ?? 0),
          y: target.pos.y + Math.cos(target.headingRad) * leadM + (st.aimOffsetY ?? 0),
        };
      };
      const preHit = ctx.bombForecast(pose.pos, pose.vel);
      const preAim = aimFor(preHit?.timeS ?? 6.5);
      let steerGoal: Vec3 = { x: preAim.x, y: preAim.y, z: runZ };
      const preHs = Math.hypot(pose.vel.x, pose.vel.y);
      if (preHit && preHs >= 80) {
        const ux = pose.vel.x / preHs;
        const uy = pose.vel.y / preHs;
        const ex = preHit.pos.x - preAim.x;
        const ey = preHit.pos.y - preAim.y;
        const cross = clamp(ex * uy - ey * ux, -350, 350);
        steerGoal = { x: preAim.x - uy * cross, y: preAim.y + ux * cross, z: runZ };
      }
      const res = steerCasFlight(
        st, pose.pos, pose.vel, steerGoal,
        prof.attackSpeedMs, prof.maxTurnDegS * 1.25, 24, 24,
        floorAgl, ctx.groundAt, ctx.dt,
      );
      const hit = ctx.bombForecast(res.pos, res.vel);
      const aim = aimFor(hit?.timeS ?? 6.5);
      const hs = Math.hypot(res.vel.x, res.vel.y);
      let along = -Infinity;
      if (hit && hs >= 80) {
        const ux = res.vel.x / hs;
        const uy = res.vel.y / hs;
        const ex = hit.pos.x - aim.x;
        const ey = hit.pos.y - aim.y;
        along = ex * ux + ey * uy;
        const cross = ex * uy - ey * ux;
        if (Math.abs(cross) <= 65 && along >= -(hs * ctx.dt) && along <= 120) {
          const n = Math.min(prof.stickCount ?? 2, st.bombsLeft);
          if (n <= 0) {
            st.passesLeft = 0;
            st.phase = 'egress';
            st.phaseTimeS = 0;
            return { active: true, ...res, power: 0.92, reheat: 0 };
          }
          const inS = clamp(-along / hs, 0, ctx.dt);
          const gap = prof.stickGapS ?? 0.08;
          const dropBombs: AiCasBombDrop[] = [];
          for (let i = 0; i < n; i++) {
            const tOff = inS + (i - (n - 1) / 2) * gap;
            dropBombs.push({
              weaponId: prof.bombWeaponId,
              pos: { x: res.pos.x + res.vel.x * tOff, y: res.pos.y + res.vel.y * tOff, z: res.pos.z + res.vel.z * tOff - 1.5 },
              vel: { ...res.vel },
              aimUid: target.uid,
              fuze: 'instant',
            });
          }
          st.bombsLeft = Math.max(0, st.bombsLeft - n);
          st.passesLeft = st.bombsLeft <= 0 ? 0 : Math.max(0, st.passesLeft - 1);
          st.cooldownS = 22 + ctx.rng.next() * 14;
          st.phase = 'egress';
          st.phaseTimeS = 0;
          return {
            active: true,
            ...res,
            power: 0.96,
            reheat: 0,
            dropBombs,
            attack: {
              targetUid: target.uid,
              targetName: target.type.name,
              weaponLabel: prof.weaponLabel,
              originPos: { ...res.pos },
              impactPos: { ...hit.pos },
              damageAdded: 0,
              destroyedNow: false,
              physicalOrdnance: true,
            },
          };
        }
      }
      if ((hit && along > 250) || st.phaseTimeS > 32) {
        if (st.phaseTimeS > 32) st.passesLeft = Math.max(0, st.passesLeft - 1);
        st.phase = 'egress';
        st.phaseTimeS = 0;
        st.cooldownS = 10;
      }
      return { active: true, ...res, power: 0.92, reheat: 0 };
    }

    const aimGoal = {
      x: target.pos.x + (st.aimOffsetX ?? 0),
      y: target.pos.y + (st.aimOffsetY ?? 0),
      z: target.pos.z + 2,
    };
    const floorAgl = 95;
    const runLimitS = flyHelo ? 80 : 45;
    // A jet holds its height until the target is near, then dives at it.
    const farM = Math.hypot(aimGoal.x - pose.pos.x, aimGoal.y - pose.pos.y) - prof.releaseMaxM;
    const diveGoal = farM > 0 ? { ...aimGoal, z: aimGoal.z + Math.min(prof.ingressAltM, prof.releaseMaxM * 0.2 + farM * 0.25) } : aimGoal;
    const hdgToTgtNow = Math.atan2(target.pos.x - pose.pos.x, target.pos.y - pose.pos.y);
    const res = flyHelo ? flyHelo(popUp(pose.pos, aimGoal, prof)) : steerCasFlight(
      st, pose.pos, pose.vel, diveGoal,
      prof.attackSpeedMs, prof.maxTurnDegS * 1.2, 24, 38,
      floorAgl, ctx.groundAt, ctx.dt,
    );
    const dx = target.pos.x - res.pos.x;
    const dy = target.pos.y - res.pos.y;
    const dz = (target.pos.z + 2) - res.pos.z;
    const slantM = Math.hypot(dx, dy, dz);
    const curHdg = Math.hypot(res.vel.x, res.vel.y) > 1 ? Math.atan2(res.vel.x, res.vel.y) : st.attackHeadingRad;
    const toTgtHdg = Math.atan2(dx, dy);
    const hdgErr = Math.abs(wrapPi(toTgtHdg - curHdg));
    const closingMs = (dx * res.vel.x + dy * res.vel.y + dz * res.vel.z) / Math.max(1, slantM);

    const burstDurS = prof.burstDurS ?? 1.4;
    const intervalS = prof.fireIntervalS ?? 0.10;
    const inFireCone = slantM <= prof.releaseMaxM && slantM >= prof.releaseMinM && hdgErr <= 16 * DEG;
    const firing = (st.firingBurstS ?? 0) > 0 || (inFireCone && closingMs > 20);
    const fireShells: Shell[] = [];
    let attack: AiCasAttackReport | undefined;

    if (firing && st.phaseTimeS <= runLimitS && slantM >= prof.releaseMinM * 0.75) {
      st.firingBurstS = (st.firingBurstS ?? 0) + ctx.dt;
      st.fireAccS = (st.fireAccS ?? 0) + ctx.dt;
      const hs = Math.max(1, Math.hypot(res.vel.x, res.vel.y));
      const rightX = res.vel.y / hs;
      const rightY = -res.vel.x / hs;
      const dispRad = (prof.dispersionMrad ?? 12) * 1e-3;
      const moveTarget = target.moving && !target.brokenDown && (target.haltedRemainingS ?? 0) <= 0;

      while ((st.fireAccS ?? 0) >= intervalS && (st.firingBurstS ?? 0) <= burstDurS) {
        if (st.rocketsLeft <= 0 && st.cannonRoundsLeft <= 0) break;
        st.fireAccS = (st.fireAccS ?? 0) - intervalS;
        st.shotIndex = (st.shotIndex ?? 0) + 1;
        const preferRocket = st.shotIndex % 2 === 1;
        const isRocket = (preferRocket && st.rocketsLeft > 0) || st.cannonRoundsLeft <= 0;
        if (isRocket) st.rocketsLeft = Math.max(0, st.rocketsLeft - 1);
        else st.cannonRoundsLeft = Math.max(0, st.cannonRoundsLeft - (prof.cannonRoundsPerPulse ?? 6));
        const muzzleMs = isRocket ? (prof.rocketSpeedMs ?? 600) : (prof.cannonMuzzleMs ?? 840);
        const sideSign = st.shotIndex % 2 === 1 ? -1 : 1;
        const origin: Vec3 = {
          x: res.pos.x + rightX * sideSign * (isRocket ? 2.2 : 0.4),
          y: res.pos.y + rightY * sideSign * (isRocket ? 2.2 : 0.4),
          z: res.pos.z - (isRocket ? 1.1 : 0.8),
        };
        const losDir = normalize({ x: aimGoal.x - origin.x, y: aimGoal.y - origin.y, z: aimGoal.z - origin.z });
        const fwdSpeed = muzzleMs + Math.max(0, res.vel.x * losDir.x + res.vel.y * losDir.y + res.vel.z * losDir.z);
        const kDrag = 0.00043 * Math.exp(-Math.max(0, origin.z) / 8500);
        const tof = kDrag > 1e-6 ? (Math.exp(kDrag * slantM) - 1) / (kDrag * fwdSpeed) : slantM / Math.max(100, fwdSpeed);
        const leadM = moveTarget ? 9.5 * tof : 0;
        const aimPt: Vec3 = {
          x: target.pos.x + Math.sin(target.headingRad) * leadM + (st.aimOffsetX ?? 0),
          y: target.pos.y + Math.cos(target.headingRad) * leadM + (st.aimOffsetY ?? 0),
          z: target.pos.z + Math.max(1.2, target.type.sizeM[2] * 0.4) + 0.5 * 9.81 * tof * tof,
        };
        const baseDir = normalize({ x: aimPt.x - origin.x, y: aimPt.y - origin.y, z: aimPt.z - origin.z });
        const sideAx = normalize({ x: baseDir.y, y: -baseDir.x, z: 0 });
        const upAx = {
          x: sideAx.y * baseDir.z - sideAx.z * baseDir.y,
          y: sideAx.z * baseDir.x - sideAx.x * baseDir.z,
          z: sideAx.x * baseDir.y - sideAx.y * baseDir.x,
        };
        const jitterS = ctx.rng.normal() * dispRad;
        const jitterU = ctx.rng.normal() * dispRad;
        const shotDir = normalize(add(baseDir, add(scale(sideAx, jitterS), scale(upAx, jitterU))));
        fireShells.push({
          pos: origin,
          prevPos: { ...origin },
          vel: scale(shotDir, fwdSpeed),
          ageS: 0,
          tracer: true,
          incendiary: true,
          by: '',
          ...(isRocket && prof.rocket
            ? { rocketWarhead: { ...prof.rocket, team: ctx.team } }
            : { groundDmg: { ...(prof.cannonDmg ?? { armour: 0.08, soft: 0.18 }), team: ctx.team } }),
        });
      }

      if (!st.announcedPass && fireShells.length > 0) {
        st.announcedPass = true;
        attack = {
          targetUid: target.uid,
          targetName: target.type.name,
          weaponLabel: prof.weaponLabel,
          originPos: { ...res.pos },
          impactPos: { ...target.pos },
          damageAdded: 0,
          destroyedNow: false,
          physicalOrdnance: true,
        };
      }
    }

    const doneBurst = (st.firingBurstS ?? 0) >= burstDurS;
    const overshootOrTimeout = slantM < prof.releaseMinM * 0.85 || st.phaseTimeS > runLimitS;
    const winchesterNow = !hasOrdnance(st);
    if (doneBurst || overshootOrTimeout || winchesterNow) {
      st.passesLeft = winchesterNow ? 0 : Math.max(0, st.passesLeft - 1);
      st.firingBurstS = 0;
      st.fireAccS = 0;
      st.shotIndex = 0;
      st.announcedPass = false;
      st.cooldownS = 22 + ctx.rng.next() * 14;
      st.phase = 'egress';
      st.phaseTimeS = 0;
      if (flyHelo) st.attackHeadingRad = hdgToTgtNow;
    }

    return {
      active: true,
      ...res,
      power: flyHelo ? res.power! : firing ? 0.96 : 0.92,
      reheat: 0,
      ...(fireShells.length > 0 ? { fireShells } : {}),
      ...(attack ? { attack } : {}),
    };
  }

  return noOp(pose.pos, pose.vel);
}
