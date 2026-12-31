import { registeredAircraftSpec } from '../aircraftRegistry';
import { attitudeFromEuler } from '../attitude';
import { Rng } from '../battle/rng';
import { DEG, clamp, normalize, scale, add, type Quat, type Vec3 } from '../vec';
import type { WeaponSpec } from '../weapons';
import { isTargetObscuredBySmoke, type GroundTarget } from './groundTargets';
import type { Shell } from './gun';
import { avoidSamThreatRings, type SamThreatZone } from './samSite';

// Pure-sim active 3D Close Air Support (CAS) state machine (zero DOM / three.js).
//
// Drives low-level physical ordnance CAS runs for:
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

const S8_ROCKET_WARHEAD: NonNullable<WeaponSpec['warhead']> = {
  type: 'blast-frag',
  totalMassKg: 3.6,
  explosiveKgTnt: 0.9,
  fragments: { count: 420, massG: 4, speedMs: 1700 },
};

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
}

const CAS_PROFILES: Readonly<Record<string, CasProfile>> = {
  'su-25': {
    weaponLabel: 'S-8 Rockets / 30mm GSh-30-2',
    passes: 4,
    attackSpeedMs: 165,
    ingressAltM: 520,
    runInDistM: 5_000,
    releaseMinM: 750,
    releaseMaxM: 1_850,
    maxTurnDegS: 16,
    initialRockets: 28,
    initialCannonRounds: 250,
    cannonRoundsPerPulse: 8,
    burstDurS: 1.4,
    fireIntervalS: 0.10,
    rocketSpeedMs: 620,
    cannonMuzzleMs: 860,
    dispersionMrad: 11,
    cannonDmg: { armour: 0.09, soft: 0.20 },
  },
  'mi-24v': {
    weaponLabel: 'S-8 Rockets / 12.7mm YakB',
    passes: 4,
    attackSpeedMs: 68,
    ingressAltM: 145,
    runInDistM: 2_400,
    releaseMinM: 600,
    releaseMaxM: 1_650,
    maxTurnDegS: 28,
    initialRockets: 32,
    initialCannonRounds: 200,
    cannonRoundsPerPulse: 6,
    burstDurS: 1.6,
    fireIntervalS: 0.11,
    rocketSpeedMs: 580,
    cannonMuzzleMs: 810,
    dispersionMrad: 13,
    cannonDmg: { armour: 0.03, soft: 0.14 },
  },
  tsr2: {
    weaponLabel: 'BL755 Cluster',
    passes: 2,
    attackSpeedMs: 230,
    ingressAltM: 300,
    runInDistM: 6_000,
    releaseMinM: 1_200,
    releaseMaxM: 2_700,
    maxTurnDegS: 14,
    initialBombs: 4,
    bombWeaponId: 'bl755',
    stickCount: 2,
    stickGapS: 0.08,
    bombRunAglM: 240,
  },
};

const CAS_SEARCH_RADIUS_M = 45_000;

const wrapPi = (a: number): number => {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
};

function profileFor(st: AiCasState): CasProfile {
  return CAS_PROFILES[st.aircraftId] ?? (st.role === 'gunship' ? CAS_PROFILES['mi-24v']! : CAS_PROFILES['su-25']!);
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
  const prof = CAS_PROFILES[aircraftId] ?? (role === 'gunship' ? CAS_PROFILES['mi-24v']! : CAS_PROFILES['su-25']!);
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
): { pos: Vec3; vel: Vec3; q: Quat } {
  const dx = goal.x - pos.x;
  const dy = goal.y - pos.y;
  const wantHdg = Math.hypot(dx, dy) > 1 ? Math.atan2(dx, dy) : Math.atan2(vel.x, Math.max(1e-6, vel.y));
  const curSpd = Math.hypot(vel.x, vel.y);
  const curHdg = curSpd > 1 ? Math.atan2(vel.x, vel.y) : wantHdg;
  const diff = wrapPi(wantHdg - curHdg);
  const maxTurn = maxTurnDegS * DEG * dt;
  const stepTurn = clamp(diff, -maxTurn, maxTurn);
  const newHdg = wrapPi(curHdg + stepTurn);
  const turnRate = dt > 1e-4 ? stepTurn / dt : 0;
  const bankRad = clamp(Math.atan((Math.max(curSpd, targetSpeedMs) * turnRate) / 9.81), -42 * DEG, 42 * DEG);

  // With the climb in it: judged by the ground speed alone, a jet that climbed over a ridge crept along at 15 m/s for ever.
  const airSpd = Math.hypot(vel.x, vel.y, vel.z);
  const spd = airSpd > 5 ? airSpd + (targetSpeedMs - airSpd) * clamp(dt * 0.9, 0, 1) : targetSpeedMs;
  const dz = clamp((goal.z - pos.z) * 0.75, -maxDiveMs, maxClimbMs);
  const hSpd = Math.sqrt(Math.max(225, spd * spd - dz * dz));
  const nextVel = { x: Math.sin(newHdg) * hSpd, y: Math.cos(newHdg) * hSpd, z: dz };
  const rawX = pos.x + nextVel.x * dt;
  const rawY = pos.y + nextVel.y * dt;
  const floorZ = Math.max(0, groundAt(rawX, rawY)) + floorAglM;
  const nextPos = { x: rawX, y: rawY, z: Math.max(floorZ, pos.z + nextVel.z * dt) };
  const pitchRad = Math.atan2(nextVel.z, hSpd);
  return { pos: nextPos, vel: nextVel, q: attitudeFromEuler(newHdg, pitchRad, bankRad) };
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

  const prof = profileFor(st);
  const opposingFaction: 'nato' | 'soviet' = ctx.team === 'red' ? 'nato' : 'soviet';
  st.phaseTimeS += ctx.dt;
  const threats = ctx.threats;
  const curHdg = Math.hypot(pose.vel.x, pose.vel.y) > 1 ? Math.atan2(pose.vel.x, pose.vel.y) : st.attackHeadingRad;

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
    const evadeHdg = st.role === 'gunship'
      ? wrapPi(toThreatHdg + Math.PI + bSign * 0.45)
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
    const res = steerCasFlight(pose.pos, pose.vel, goal, evSpd, evTurn, 30, 36, clearance, ctx.groundAt, ctx.dt);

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
      power: 1.0,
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
    st.phase = 'ingress';
    st.phaseTimeS = 0;
  }

  if (st.phase === 'egress') {
    const egressDur = st.role === 'gunship' ? 9 : 12;
    const breakHdg = wrapPi(st.attackHeadingRad + 0.55);
    const egressDist = 4_500;
    const ex = pose.pos.x + Math.sin(breakHdg) * egressDist;
    const ey = pose.pos.y + Math.cos(breakHdg) * egressDist;
    const ez = Math.max(pose.pos.z + 260, ctx.groundAt(pose.pos.x, pose.pos.y) + prof.ingressAltM + 120);
    let egressGoal: Vec3 = { x: ex, y: ey, z: ez };
    if (threats?.samZones && threats.samZones.length > 0) {
      egressGoal = avoidSamThreatRings(pose.pos, egressGoal, threats.samZones, ctx.groundAt, { bufferM: 2_500, headingRad: curHdg });
    }
    const res = steerCasFlight(
      pose.pos, pose.vel, egressGoal,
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
      power: 1.0,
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
    if (st.phaseTimeS > 95) {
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
    if (altReady && distToTgt >= prof.releaseMaxM + 500 && distToTgt <= prof.runInDistM + 1_500 && hdgErr < 35 * DEG) {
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
        const res = steerCasFlight(
          pose.pos, pose.vel, ipGoal,
          prof.attackSpeedMs * 1.05, prof.maxTurnDegS, 28, 28,
          st.role === 'gunship' ? 65 : 120, ctx.groundAt, ctx.dt,
        );
        return { active: true, ...res, power: 0.88, reheat: 0 };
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
        pose.pos, pose.vel, steerGoal,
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
    const floorAgl = st.role === 'gunship' ? 55 : 95;
    const res = steerCasFlight(
      pose.pos, pose.vel, aimGoal,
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

    if (firing && st.phaseTimeS <= 28 && slantM >= prof.releaseMinM * 0.75) {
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
          ...(isRocket
            ? { rocketWarhead: { name: 'S-8 80mm Rocket', warhead: S8_ROCKET_WARHEAD, team: ctx.team } }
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
    const overshootOrTimeout = slantM < prof.releaseMinM * 0.85 || st.phaseTimeS > 28;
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
    }

    return {
      active: true,
      ...res,
      power: firing ? 0.96 : 0.92,
      reheat: 0,
      ...(fireShells.length > 0 ? { fireShells } : {}),
      ...(attack ? { attack } : {}),
    };
  }

  return noOp(pose.pos, pose.vel);
}
