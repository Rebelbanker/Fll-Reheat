import { registeredAircraftSpec } from '../aircraftRegistry';
import { attitudeFromEuler } from '../attitude';
import { DEG, clamp, type Quat, type Vec3 } from '../vec';
import { bankedTurn } from './bankedTurn';
import { isCivilShip, type GroundTarget } from './groundTargets';
import { isSilentSam } from './samCatalog';
import { NAVAL_RADAR_SPECS } from './navalRadar';
import { avoidSamThreatRings, type SamThreatZone } from './samSite';

// Pure deterministic 3D AI SEAD (BAe ALARM Iron Hand) flight & weapon controller (zero Three.js or DOM imports).

export type AiSeadPhase = 'ingress' | 'engage' | 'egress';

export interface AiSeadThreatContext {
  samZones?: ReadonlyArray<SamThreatZone>;
  samLock?: { uid: string; pos: Vec3 } | null;
  airThreat?: { pos: Vec3; vel: Vec3; rangeM: number } | null;
  aaaThreat?: { pos: Vec3; rangeM: number; underFire: boolean } | null;
}

export interface AiSeadOrder {
  targetPos: { x: number; y: number };
  homePos: { x: number; y: number };
  alarms?: number;
  cruiseMs?: number;
  ingressAglM?: number;
}

export interface AiSeadState {
  targetPos: { x: number; y: number };
  homePos: { x: number; y: number };
  phase: AiSeadPhase;
  alarmsLeft: number;
  launchCooldownS: number;
  launchedCount: number;
  lastTargetName: string | null;
  engagedUids: string[];
  phaseTimeS: number;
  cruiseMs: number;
  ingressAglM: number;
  nextDecoyS?: number;
  breakSign?: 1 | -1;
  rtbHandedOff?: boolean;
  /** Bank now (rad). */
  rollRad?: number;
}

export interface AiSeadStepResult {
  active: boolean;
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  power: number;
  reheat: number;
  launchAlarm?: { targetUid: string; targetName: string };
  dispenseDecoy?: 'chaff' | 'flare' | null;
  ecmActive?: boolean;
  arrivedHome?: boolean;
}

const wrapPi = (a: number): number => {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
};

/** Create an initial physical AI SEAD flight state for an escort/suppression element (e.g. RAF TSR-2 BANSHEE). */
export function createAiSeadState(order: AiSeadOrder): AiSeadState {
  return {
    targetPos: { x: order.targetPos.x, y: order.targetPos.y },
    homePos: { x: order.homePos.x, y: order.homePos.y },
    phase: 'ingress',
    alarmsLeft: order.alarms ?? 2,
    launchCooldownS: 0,
    launchedCount: 0,
    lastTargetName: null,
    engagedUids: [],
    phaseTimeS: 0,
    cruiseMs: order.cruiseMs ?? 235,
    ingressAglM: order.ingressAglM ?? 320,
  };
}

function findEmitter(
  pos: Vec3,
  st: AiSeadState,
  ground: ReadonlyArray<GroundTarget>,
  isSuppressed: (uid: string) => boolean,
  activeArmTargetUids: ReadonlySet<string>,
): GroundTarget | null {
  let best: GroundTarget | null = null;
  let bestScore = Infinity;
  for (const g of ground) {
    if (g.destroyed || g.burning || g.withdrawing || g.type.faction === 'nato') continue;
    if (isSilentSam(g.type.id)) continue;
    const valid = g.type.kind === 'radar'
      || g.type.kind === 'sam'
      || (g.type.kind === 'ship' && !isCivilShip(g) && Boolean(NAVAL_RADAR_SPECS[g.type.id]));
    if (!valid || isSuppressed(g.uid)) continue;
    const distPos = Math.hypot(g.pos.x - pos.x, g.pos.y - pos.y);
    const distCorridor = Math.hypot(g.pos.x - st.targetPos.x, g.pos.y - st.targetPos.y);
    if (distPos > 58_000 || distCorridor > 65_000) continue;
    const tier = g.type.kind === 'radar' ? 0 : g.type.kind === 'sam' ? 10_000 : 20_000;
    const deconflict = (activeArmTargetUids.has(g.uid) || st.engagedUids.includes(g.uid)) ? 40_000 : 0;
    const score = tier + deconflict + distPos;
    if (score < bestScore) {
      bestScore = score;
      best = g;
    }
  }
  return best;
}

function resolveLockTarget(samLock: { uid: string; pos: Vec3 }, ground: ReadonlyArray<GroundTarget>): GroundTarget | null {
  const locked = ground.find((g) => g.uid === samLock.uid && !g.destroyed);
  if (!locked) return null;
  if (locked.type.kind === 'radar') return locked;
  // Prefer dedicated FCR radar guiding the locking battery when within 3.5 km
  const fcr = ground.find(
    (g) => !g.destroyed && g.type.kind === 'radar' && g.type.faction !== 'nato' && Math.hypot(g.pos.x - locked.pos.x, g.pos.y - locked.pos.y) <= 3_500,
  );
  return fcr ?? locked;
}

/** He counts as clear this far outside every known missile site's reach (estimated). */
const SAM_CLEAR_M = 15_000;
/** Cruising height above the ground on the way home, m. */
const HOME_CRUISE_AGL_M = 6_000;

function steerSeadFlight(
  st: AiSeadState,
  pos: Vec3,
  vel: Vec3,
  goalXY: { x: number; y: number },
  targetSpeedMs: number,
  clearanceM: number,
  groundAt: (x: number, y: number) => number,
  dt: number,
  maxTurnDegS = 15,
): { pos: Vec3; vel: Vec3; q: Quat } {
  const dx = goalXY.x - pos.x;
  const dy = goalXY.y - pos.y;
  const wantHdg = Math.hypot(dx, dy) > 1 ? Math.atan2(dx, dy) : Math.atan2(vel.x, Math.max(1e-6, vel.y));
  const curSpd = Math.hypot(vel.x, vel.y);
  const curHdg = curSpd > 1 ? Math.atan2(vel.x, vel.y) : wantHdg;
  const spec = registeredAircraftSpec('tsr2');
  const maxTurn = maxTurnDegS * DEG * dt;
  const newHdg = wrapPi(spec
    ? bankedTurn(st, spec, Math.max(curSpd, 60), pos.z, curHdg, wantHdg, maxTurnDegS, dt)
    : curHdg + clamp(wrapPi(wantHdg - curHdg), -maxTurn, maxTurn));

  const ux = Math.sin(newHdg);
  const uy = Math.cos(newHdg);
  const gNow = Math.max(0, groundAt(pos.x, pos.y));
  const g1 = Math.max(0, groundAt(pos.x + ux * 1_500, pos.y + uy * 1_500));
  const g2 = Math.max(0, groundAt(pos.x + ux * 3_500, pos.y + uy * 3_500));
  const goalZ = Math.max(gNow, g1, g2) + clearanceM;

  const airSpd = Math.hypot(vel.x, vel.y, vel.z);
  const spd = airSpd > 5 ? airSpd + (targetSpeedMs - airSpd) * clamp(dt * 0.9, 0, 1) : targetSpeedMs;
  const dz = clamp(clamp((goalZ - pos.z) * 0.75, -28, 32), vel.z - 12 * dt, vel.z + 32 * dt);
  const hSpd = Math.sqrt(Math.max(225, spd * spd - dz * dz));
  const nextVel = { x: ux * hSpd, y: uy * hSpd, z: dz };
  const rawX = pos.x + nextVel.x * dt;
  const rawY = pos.y + nextVel.y * dt;
  const floorZ = Math.max(0, groundAt(rawX, rawY)) + Math.min(200, clearanceM);
  const nextPos = { x: rawX, y: rawY, z: Math.max(floorZ, pos.z + nextVel.z * dt) };
  const pitchRad = Math.atan2(nextVel.z, hSpd);
  return { pos: nextPos, vel: nextVel, q: attitudeFromEuler(newHdg, pitchRad, st.rollRad ?? 0) };
}

/** Step a physical AI SEAD aircraft launching real BAe ALARM anti-radiation missiles into the target SAM belt. */
export function stepAiSead(
  st: AiSeadState,
  pose: { pos: Vec3; vel: Vec3 },
  ctx: {
    ground: ReadonlyArray<GroundTarget>;
    isGroundSuppressed: (uid: string) => boolean;
    activeArmTargetUids: ReadonlySet<string>;
    dt: number;
    groundAt: (x: number, y: number) => number;
    hostilitiesOpen: boolean;
    threats?: AiSeadThreatContext;
  },
): AiSeadStepResult {
  if (!ctx.hostilitiesOpen) {
    return {
      active: false,
      pos: pose.pos,
      vel: pose.vel,
      q: attitudeFromEuler(Math.hypot(pose.vel.x, pose.vel.y) > 1 ? Math.atan2(pose.vel.x, pose.vel.y) : 0, 0, 0),
      power: 0.8,
      reheat: 0,
    };
  }

  st.phaseTimeS += ctx.dt;
  const threats = ctx.threats;
  const distToTarget = Math.hypot(st.targetPos.x - pose.pos.x, st.targetPos.y - pose.pos.y);
  const curHdg = Math.hypot(pose.vel.x, pose.vel.y) > 1 ? Math.atan2(pose.vel.x, pose.vel.y) : 0;

  // Survival dash when bounced by fighters inside 15 km, taking AAA fire, or painted by a SAM while Winchester ALARM
  const airDanger = Boolean(threats?.airThreat && threats.airThreat.rangeM <= 15_000);
  const aaaDanger = Boolean(threats?.aaaThreat?.underFire);
  const winchesterSamSpike = Boolean(threats?.samLock && st.alarmsLeft <= 0);
  if (airDanger || aaaDanger || winchesterSamSpike) {
    st.breakSign = st.breakSign ?? (Math.abs(Math.round(pose.pos.x)) % 2 === 0 ? 1 : -1);
    const threatPos = winchesterSamSpike ? threats!.samLock!.pos : aaaDanger ? threats!.aaaThreat!.pos : threats!.airThreat!.pos;
    const toThreatHdg = Math.atan2(threatPos.x - pose.pos.x, threatPos.y - pose.pos.y);
    const evadeHdg = wrapPi(toThreatHdg + st.breakSign * (Math.PI * 0.55));
    const goalXY = { x: pose.pos.x + Math.sin(evadeHdg) * 6_000, y: pose.pos.y + Math.cos(evadeHdg) * 6_000 };
    const res = steerSeadFlight(st, pose.pos, pose.vel, goalXY, 320, 155, ctx.groundAt, ctx.dt, 20);
    st.nextDecoyS = Math.max(0, (st.nextDecoyS ?? 0) - ctx.dt);
    let dispenseDecoy: 'chaff' | 'flare' | null = null;
    if (st.nextDecoyS <= 0) {
      dispenseDecoy = winchesterSamSpike ? 'chaff' : 'flare';
      st.nextDecoyS = 1.8;
    }
    return {
      active: true,
      ...res,
      power: 1.0,
      reheat: 0.9,
      dispenseDecoy,
      ecmActive: true,
    };
  }

  // Reactive Wild Weasel spike response: snap into engage if a Soviet SAM locks us inside 40 km
  const spikeTarget = threats?.samLock && st.alarmsLeft > 0 ? resolveLockTarget(threats.samLock, ctx.ground) : null;
  const spikeDist = spikeTarget ? Math.hypot(spikeTarget.pos.x - pose.pos.x, spikeTarget.pos.y - pose.pos.y) : Infinity;
  if (st.phase === 'ingress') {
    const cand = findEmitter(pose.pos, st, ctx.ground, ctx.isGroundSuppressed, ctx.activeArmTargetUids);
    const candDist = cand ? Math.hypot(cand.pos.x - pose.pos.x, cand.pos.y - pose.pos.y) : Infinity;
    if (distToTarget <= 46_000 || candDist <= 42_000 || spikeDist <= 40_000) {
      st.phase = 'engage';
      st.phaseTimeS = 0;
    } else {
      const res = steerSeadFlight(st, pose.pos, pose.vel, st.targetPos, st.cruiseMs, st.ingressAglM, ctx.groundAt, ctx.dt);
      return { active: true, ...res, power: 0.88, reheat: 0 };
    }
  }

  if (st.phase === 'engage') {
    st.launchCooldownS = Math.max(0, st.launchCooldownS - ctx.dt);
    const cand = (spikeTarget && spikeDist <= 40_000)
      ? spikeTarget
      : findEmitter(pose.pos, st, ctx.ground, ctx.isGroundSuppressed, ctx.activeArmTargetUids);
    const goalXY = cand ? { x: cand.pos.x, y: cand.pos.y } : st.targetPos;
    const res = steerSeadFlight(st, pose.pos, pose.vel, goalXY, st.cruiseMs, st.ingressAglM, ctx.groundAt, ctx.dt);

    let launchAlarm: { targetUid: string; targetName: string } | undefined;
    let dispenseDecoy: 'chaff' | 'flare' | null = null;
    const spiking = Boolean(spikeTarget && cand && cand.uid === spikeTarget.uid);
    if (cand && st.alarmsLeft > 0 && st.launchCooldownS <= 0) {
      const r = Math.hypot(cand.pos.x - res.pos.x, cand.pos.y - res.pos.y);
      const resHdg = Math.hypot(res.vel.x, res.vel.y) > 1 ? Math.atan2(res.vel.x, res.vel.y) : curHdg;
      const toTgtHdg = Math.atan2(cand.pos.x - res.pos.x, cand.pos.y - res.pos.y);
      const hdgErr = Math.abs(wrapPi(toTgtHdg - resHdg));
      const maxRange = spiking ? 38_000 : 36_000;
      const maxCone = spiking ? 55 * DEG : 45 * DEG;
      if (r <= maxRange && hdgErr <= maxCone) {
        st.alarmsLeft -= 1;
        st.launchedCount += 1;
        st.launchCooldownS = 3.2;
        st.lastTargetName = cand.type.name;
        st.engagedUids.push(cand.uid);
        launchAlarm = { targetUid: cand.uid, targetName: cand.type.name };
        if (spiking) {
          st.nextDecoyS = Math.max(0, (st.nextDecoyS ?? 0) - ctx.dt);
          if (st.nextDecoyS <= 0) {
            dispenseDecoy = 'chaff';
            st.nextDecoyS = 1.8;
          }
        }
      }
    }

    if (st.alarmsLeft <= 0 || distToTarget <= 24_000 || (st.phaseTimeS >= 45 && !cand)) {
      st.phase = 'egress';
      st.phaseTimeS = 0;
    }

    return {
      active: true,
      ...res,
      power: 0.94,
      reheat: 0,
      ...(launchAlarm ? { launchAlarm } : {}),
      ...(dispenseDecoy ? { dispenseDecoy } : {}),
      ecmActive: spiking,
    };
  }

  // 'egress': dash west toward base around unsuppressed SAM rings
  let homeGoalXY = st.homePos;
  if (threats?.samZones && threats.samZones.length > 0) {
    const routed = avoidSamThreatRings(
      pose.pos,
      { x: st.homePos.x, y: st.homePos.y, z: pose.pos.z },
      threats.samZones,
      ctx.groundAt,
      { bufferM: 3_500, headingRad: curHdg },
    );
    homeGoalXY = { x: routed.x, y: routed.y };
  }
  // Low and fast until he is clear of every missile site, then up to cruising height on dry power: reheat all the way home would empty the tanks.
  const clear = (threats?.samZones ?? []).every((z) => Math.hypot(z.pos.x - pose.pos.x, z.pos.y - pose.pos.y) > z.maxRangeM + SAM_CLEAR_M);
  const toHomeM = Math.hypot(st.homePos.x - pose.pos.x, st.homePos.y - pose.pos.y);
  const res = steerSeadFlight(
    st, pose.pos,
    pose.vel,
    homeGoalXY,
    clear ? st.cruiseMs : Math.max(st.cruiseMs * 1.15, 270),
    clear ? clamp((toHomeM - 20_000) * 0.08, 260, HOME_CRUISE_AGL_M) : 260,
    ctx.groundAt,
    ctx.dt,
  );
  const distHome = Math.hypot(st.homePos.x - res.pos.x, st.homePos.y - res.pos.y);
  return {
    active: true,
    ...res,
    power: clear ? 0.8 : 1.0,
    reheat: clear ? 0 : 0.35,
    ...(distHome <= 18_000 && !st.rtbHandedOff ? { arrivedHome: true } : {}),
  };
}
