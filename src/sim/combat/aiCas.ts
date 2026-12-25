import { attitudeFromEuler } from '../attitude';
import { Rng } from '../battle/rng';
import { DEG, clamp, type Quat, type Vec3 } from '../vec';
import { canDeployTuchaSmoke, isTargetObscuredBySmoke, type GroundTarget } from './groundTargets';

// Pure-sim active 3D Close Air Support (CAS) state machine (zero DOM / three.js).
//
// Drives low-level CAS runs for:
//  - Soviet Forward Ground Attack (Su-25 Frogfoot) & Assault Gunship (Mi-24V Hind-E) against NATO blocking/garrison units
//  - Post-relief Allied CAS Strikes (RAF Tornado GR.1) against advancing Soviet Route 1 armour & supply columns
// Transitions gracefully: search -> ingress -> attack-run -> egress -> search, returning to patrol racetrack once
// passes are expended or no opposing combat ground targets remain within the engagement sector.

export type AiCasRole = 'fixed-wing' | 'gunship';
export type AiCasPhase = 'search' | 'ingress' | 'attack-run' | 'egress';

export interface AiCasState {
  role: AiCasRole;
  aircraftId: string;
  phase: AiCasPhase;
  targetUid: string | null;
  attackHeadingRad: number;
  phaseTimeS: number;
  cooldownS: number;
  passesLeft: number;
}

export interface AiCasAttackReport {
  targetUid: string;
  targetName: string;
  weaponLabel: string;
  originPos: Vec3;
  impactPos: Vec3;
  damageAdded: number;
  destroyedNow: boolean;
}

export interface AiCasStepResult {
  active: boolean;
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  power: number;
  reheat: number;
  attack?: AiCasAttackReport;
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
  dmgVsArmour: number;
  dmgVsSoft: number;
}

const CAS_PROFILES: Readonly<Record<string, CasProfile>> = {
  'su-25': {
    weaponLabel: 'S-8 Rockets / 30mm GSh-30-2',
    passes: 4,
    attackSpeedMs: 165,
    ingressAltM: 520,
    runInDistM: 5_000,
    releaseMinM: 1_100,
    releaseMaxM: 2_500,
    maxTurnDegS: 16,
    dmgVsArmour: 0.42,
    dmgVsSoft: 0.78,
  },
  'mi-24v': {
    weaponLabel: 'AT-6 Spiral / S-8 Rockets',
    passes: 4,
    attackSpeedMs: 68,
    ingressAltM: 115,
    runInDistM: 2_400,
    releaseMinM: 800,
    releaseMaxM: 2_000,
    maxTurnDegS: 28,
    dmgVsArmour: 0.48,
    dmgVsSoft: 0.72,
  },
  'tornado-gr1': {
    weaponLabel: 'BL755 Cluster / 27mm Mauser',
    passes: 4,
    attackSpeedMs: 195,
    ingressAltM: 420,
    runInDistM: 5_200,
    releaseMinM: 1_200,
    releaseMaxM: 2_700,
    maxTurnDegS: 18,
    dmgVsArmour: 0.55,
    dmgVsSoft: 0.88,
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
    dmgVsArmour: 0.85,
    dmgVsSoft: 1.2,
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

export function createAiCasState(role: AiCasRole, aircraftId: string, initialCooldownS = 4): AiCasState {
  const prof = CAS_PROFILES[aircraftId];
  return {
    role,
    aircraftId,
    phase: 'search',
    targetUid: null,
    attackHeadingRad: 0,
    phaseTimeS: 0,
    cooldownS: initialCooldownS,
    passesLeft: prof?.passes ?? 4,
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
 * Step an active 3D Close Air Support aircraft (`Su-25`, `Mi-24V`, or post-relief `Tornado GR.1`).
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

  if (!ctx.hostilitiesOpen || st.passesLeft <= 0) {
    return noOp(pose.pos, pose.vel);
  }

  const prof = profileFor(st);
  const opposingFaction: 'nato' | 'soviet' = ctx.team === 'red' ? 'nato' : 'soviet';
  st.phaseTimeS += ctx.dt;

  if (st.phase === 'search') {
    st.cooldownS = Math.max(0, st.cooldownS - ctx.dt);
    if (st.cooldownS > 0) return noOp(pose.pos, pose.vel);

    let best: GroundTarget | null = null;
    let bestD = Infinity;
    for (const g of ctx.ground) {
      if (!isValidCasTarget(g, opposingFaction)) continue;
      if (Math.hypot(g.pos.x - ctx.anchorPos.x, g.pos.y - ctx.anchorPos.y) > CAS_SEARCH_RADIUS_M) continue;
      const d = Math.hypot(g.pos.x - pose.pos.x, g.pos.y - pose.pos.y);
      if (d < bestD) {
        bestD = d;
        best = g;
      }
    }
    if (!best) return noOp(pose.pos, pose.vel);

    st.targetUid = best.uid;
    st.attackHeadingRad = Math.atan2(best.pos.x - pose.pos.x, best.pos.y - pose.pos.y);
    st.phase = 'ingress';
    st.phaseTimeS = 0;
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
    const curHdg = Math.hypot(pose.vel.x, pose.vel.y) > 1 ? Math.atan2(pose.vel.x, pose.vel.y) : st.attackHeadingRad;
    const hdgToTgt = Math.atan2(target.pos.x - pose.pos.x, target.pos.y - pose.pos.y);
    const hdgErr = Math.abs(wrapPi(hdgToTgt - curHdg));

    if (distToTgt >= prof.releaseMaxM + 500 && distToTgt <= prof.runInDistM + 1_500 && hdgErr < 35 * DEG) {
      st.attackHeadingRad = hdgToTgt;
      st.phase = 'attack-run';
      st.phaseTimeS = 0;
    } else {
      const ipX = target.pos.x - ux * prof.runInDistM;
      const ipY = target.pos.y - uy * prof.runInDistM;
      const ipZ = Math.max(0, ctx.groundAt(ipX, ipY), target.pos.z) + prof.ingressAltM;
      const distIp = Math.hypot(ipX - pose.pos.x, ipY - pose.pos.y);
      if (distIp < 1_100) {
        st.attackHeadingRad = hdgToTgt;
        st.phase = 'attack-run';
        st.phaseTimeS = 0;
      } else {
        const res = steerCasFlight(
          pose.pos, pose.vel, { x: ipX, y: ipY, z: ipZ },
          prof.attackSpeedMs * 1.05, prof.maxTurnDegS, 28, 28,
          st.role === 'gunship' ? 65 : 120, ctx.groundAt, ctx.dt,
        );
        return { active: true, ...res, power: 0.88, reheat: 0 };
      }
    }
  }

  if (st.phase === 'attack-run') {
    const aimGoal = { x: target.pos.x, y: target.pos.y, z: target.pos.z + 2 };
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
    const speed = Math.max(1, Math.hypot(res.vel.x, res.vel.y, res.vel.z));
    const closingMs = (dx * res.vel.x + dy * res.vel.y + dz * res.vel.z) / (Math.max(1, slantM) * speed) * speed;

    const inReleaseBox = slantM <= prof.releaseMaxM && (slantM >= prof.releaseMinM || closingMs < 15);
    const overshootOrTimeout = slantM < prof.releaseMinM || st.phaseTimeS > 28;
    if (inReleaseBox || overshootOrTimeout) {
      const smokeMult = isTargetObscuredBySmoke(target, ctx.ground) ? 0.60 : 1.0;
      const baseDmg = target.type.kind === 'armour' ? prof.dmgVsArmour : prof.dmgVsSoft;
      const dmg = baseDmg * smokeMult * (0.85 + 0.30 * ctx.rng.next());
      target.damage = Math.min(1, target.damage + dmg);
      const destroyedNow = target.damage >= 1;
      if (destroyedNow) {
        target.destroyed = true;
        target.burning = target.type.burns;
        target.killedBy = ctx.team === 'blue' ? 'allied' : 'soviet';
      } else if (canDeployTuchaSmoke(target) && (target.smokeCharges ?? 1) > 0 && (target.smokeRemainingS ?? 0) <= 0) {
        target.smokeRemainingS = 14;
        target.smokeCharges = Math.max(0, (target.smokeCharges ?? 1) - 1);
      }

      st.passesLeft = Math.max(0, st.passesLeft - 1);
      st.cooldownS = 22 + ctx.rng.next() * 14;
      st.phase = 'egress';
      st.phaseTimeS = 0;

      return {
        active: true,
        ...res,
        power: 0.96,
        reheat: st.aircraftId === 'tornado-gr1' ? 0.5 : 0,
        attack: {
          targetUid: target.uid,
          targetName: target.type.name,
          weaponLabel: prof.weaponLabel,
          originPos: { ...res.pos },
          impactPos: { ...target.pos },
          damageAdded: dmg,
          destroyedNow,
        },
      };
    }

    return { active: true, ...res, power: 0.92, reheat: 0 };
  }

  // 'egress': pull up and break off before next search
  const egressDur = st.role === 'gunship' ? 9 : 12;
  const breakHdg = wrapPi(st.attackHeadingRad + 0.55);
  const egressDist = 4_500;
  const ex = pose.pos.x + Math.sin(breakHdg) * egressDist;
  const ey = pose.pos.y + Math.cos(breakHdg) * egressDist;
  const ez = Math.max(pose.pos.z + 260, ctx.groundAt(pose.pos.x, pose.pos.y) + prof.ingressAltM + 120);
  const res = steerCasFlight(
    pose.pos, pose.vel, { x: ex, y: ey, z: ez },
    prof.attackSpeedMs * 1.1, prof.maxTurnDegS * 1.25, 42, 10,
    st.role === 'gunship' ? 75 : 140, ctx.groundAt, ctx.dt,
  );
  if (st.phaseTimeS >= egressDur) {
    st.targetUid = null;
    st.phase = 'search';
    st.phaseTimeS = 0;
  }
  return {
    active: true,
    ...res,
    power: 1.0,
    reheat: st.aircraftId === 'tornado-gr1' ? 0.65 : 0,
  };
}
