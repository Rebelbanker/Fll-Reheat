import { DEG, G0, add, clamp, cross, dot, length, normalize, qRotate, qRotateInv, scale, sub, type Quat, type Vec3 } from '../vec';
import type { Vec3Tuple } from '../aircraft';
import type { Rng } from '../battle/rng';
import { angleBetween } from '../sensors/seeker';
import { nearestPart, type DamageSpec, type DamageState } from './damage';
import { pnCommand } from './missileFlight';
import { isCivilShip, isTargetObscuredBySmoke, type GroundTarget } from './groundTargets';
import { isSilentSam } from './samCatalog';
import { weaponCall } from '../weapons';
import { NAVAL_RADAR_SPECS } from './navalRadar';
import { PLAYER, type CombatTarget, type MissileInFlight } from './engagementTypes';

// Pure missile guidance, A/G target homing/re-acquisition, and proximity/contact/delay fuze geometry.

/** Guidance smooths its line-of-sight rate over this long; the seeker's aiming error wanders over this long (estimated). */
const GUIDE_TAU_S = 0.08;
const NOISE_TAU_S = 0.35;
/** No steering for this long after launch, while the missile clears the rail. */
const RAIL_CLEAR_S = 0.15;

/** Keep an in-flight A/G or anti-ship missile tracking its live moving target (plus Sea Eagle re-acquire & ALARM EMCON loiter). */
export function updateAgMissileTarget(
  m: MissileInFlight,
  ground: ReadonlyArray<GroundTarget>,
  isGroundSuppressed?: (uid: string) => boolean,
  /** Is the way from the missile to this target free of high ground? A seeker cannot pick up a new target through a mountain. */
  inView: (g: GroundTarget) => boolean = () => true,
  /** Is infrared/optical air transmission clear enough for imaging IR tracking? */
  irClear: (g: GroundTarget) => boolean = () => true,
): GroundTarget | null {
  const live = m.groundTargetUid ? ground.find((g) => g.uid === m.groundTargetUid && !g.destroyed) ?? null : null;
  if (live) {
    // AGM-65D imaging IR tracking requires gimbal, clear terrain LOS, clear IR weather, and un-smoked sightlines
    if (m.weapon.class === 'agm-tv') {
      const aimPos = { x: live.pos.x, y: live.pos.y, z: live.pos.z + Math.max(1.5, live.type.sizeM[2] * 0.45) };
      const to = sub(aimPos, m.st.pos);
      const R = length(to);
      const offGimbalDeg = R > 1 ? angleBetween(normalize(m.st.vel), scale(to, 1 / R)) / DEG : 0;
      if (offGimbalDeg > (m.weapon.seeker?.gimbalDeg ?? 35)) {
        m.seeker.state.mode = 'memory';
        m.seeker.state.reason = 'gimbal limit';
        return live;
      }
      if (!inView(live)) {
        m.seeker.state.mode = 'memory';
        m.seeker.state.reason = 'terrain masked';
        return live;
      }
      if (!irClear(live)) {
        m.seeker.state.mode = 'memory';
        m.seeker.state.reason = 'cloud obscured';
        return live;
      }
      if (isTargetObscuredBySmoke(live, ground) && R > (m.weapon.employment?.smokeHoldRangeM ?? 1_500)) {
        m.seeker.state.mode = 'memory';
        m.seeker.state.reason = 'smoke obscured';
        return live;
      }
    }
    // BAe ALARM anti-radiation missile: when target radar blinks dark into EMCON, re-acquire an adjacent hot emitter or deploy parachute loiter
    if (m.weapon.class === 'agm-arm' && isGroundSuppressed?.(live.uid)) {
      let alt: GroundTarget | null = null;
      let bestDist = m.weapon.profile?.antiRadiation?.reacquireM ?? 0;
      for (const g of ground) {
        if (g.destroyed || g.burning || g.type.faction === 'nato') continue;
        const isArmEmitter = g.type.kind === 'radar' || g.type.kind === 'sam'
          || (g.type.kind === 'ship' && !isCivilShip(g) && Boolean(NAVAL_RADAR_SPECS[g.type.id]));
        if (!isArmEmitter) continue;
        if (isSilentSam(g.type.id) || g.uid === live.uid || isGroundSuppressed(g.uid)) continue;
        const d = length(sub(g.pos, live.pos));
        if (d <= bestDist && inView(g)) {
          bestDist = d;
          alt = g;
        }
      }
      if (alt) {
        m.groundTargetUid = alt.uid;
        m.groundTargetName = alt.type.name;
        m.groundTargetPos = { x: alt.pos.x, y: alt.pos.y, z: alt.pos.z + Math.max(1.5, alt.type.sizeM[2] * 0.45) };
        m.guide.u = null;
        m.guide.omega = { x: 0, y: 0, z: 0 };
        m.seeker.state.mode = 'tracking';
        m.seeker.state.reason = `${weaponCall(m.weapon)} re-acquired emitter`;
        return alt;
      }
      m.seeker.state.mode = 'memory';
      m.seeker.state.reason = `${weaponCall(m.weapon)} loiter — emitter dark`;
      m.groundTargetPos = { x: live.pos.x, y: live.pos.y, z: live.pos.z + Math.max(150, live.type.sizeM[2]) };
      return live;
    }
    const aimZ = m.weapon.class === 'ashm' ? Math.max(1.5, Math.min(9, live.type.sizeM[2] * 0.25)) : Math.max(1.5, live.type.sizeM[2] * 0.45);
    m.groundTargetPos = { x: live.pos.x, y: live.pos.y, z: live.pos.z + aimZ };
    m.groundTargetName = live.type.name;
    m.seeker.state.mode = 'tracking';
    m.seeker.state.reason = m.weapon.class === 'ashm' ? 'active radar lock' : m.weapon.class === 'agm-arm' ? 'home-on-radar' : 'IR lock';
    return live;
  }
  // Sea Eagle active X-band terminal seeker: if the original ship was already sunk mid-flight, re-acquire the nearest live hostile warship ahead.
  if (m.weapon.class === 'ashm') {
    const vDir = normalize(m.st.vel);
    let best: GroundTarget | null = null;
    let bestR = m.weapon.profile?.seaSkim?.reacquireM ?? 0;
    for (const g of ground) {
      if (g.destroyed || g.type.kind !== 'ship' || g.type.faction === 'nato' || isCivilShip(g)) continue;
      const d = sub(g.pos, m.st.pos);
      const R = length(d);
      if (R > bestR) continue;
      if (dot(vDir, normalize(d)) < 0.34) continue; // within ~70° forward seeker cone
      if (!inView(g)) continue;
      bestR = R;
      best = g;
    }
    if (best) {
      m.groundTargetUid = best.uid;
      m.groundTargetName = best.type.name;
      m.groundTargetPos = { x: best.pos.x, y: best.pos.y, z: best.pos.z + Math.max(1.5, Math.min(9, best.type.sizeM[2] * 0.25)) };
      m.guide.u = null;
      m.guide.omega = { x: 0, y: 0, z: 0 };
      m.ciwsChecked = false;
      m.seeker.state.mode = 'tracking';
      m.seeker.state.reason = 're-acquired ship';
      return best;
    }
  }
  m.seeker.state.mode = 'memory';
  m.seeker.state.reason = 'target lost';
  return null;
}

/** Was this missile fired by an AI aircraft (either side), as opposed to the player? */
export function firedByAi(m: MissileInFlight): boolean {
  return m.team === 'red' || Boolean(m.shooterId && m.shooterId !== PLAYER);
}

/** Is an AI aircraft still holding its radar on the target for its semi-active missile? */
export function aiIlluminating(shooter: CombatTarget, targetId: string): boolean {
  if (shooter.externalPilot) return shooter.illuminatingId === targetId;
  const fa = shooter.fighterAi;
  return Boolean(fa?.radarLocked && fa.targetId === targetId && fa.mode !== 'defensive' && fa.mode !== 'extend');
}

/** Compute lateral acceleration command for an in-flight A/A, SARH, ARM, IR-AGM, or sea-skimming anti-ship missile. */
export function computeGuidanceCommand(opts: {
  m: MissileInFlight;
  dt: number;
  groundAt: (x: number, y: number) => number;
  targets: ReadonlyArray<CombatTarget>;
  isAlive: (t: CombatTarget) => boolean;
  isPlayerRadarIlluminating: (targetId: string | null) => boolean;
  targetPos?: Vec3 | null;
  targetVel?: Vec3 | null;
  rng: Rng;
}): Vec3 {
  const { m, dt, groundAt, targets, isAlive, isPlayerRadarIlluminating, targetPos, targetVel, rng } = opts;
  const s = m.seeker.state;
  const g = m.guide;
  const vel = m.st.vel;
  if (m.defect === 'guidance' || m.defect === 'motor' || m.outTurned) return pnCommand(0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, vel);
  if (m.st.t < RAIL_CLEAR_S) return pnCommand(0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, vel);

  // Air-to-surface missile guidance (AGM-65D Maverick, BAe ALARM, BAe Sea Eagle sea-skimmer).
  if (m.groundTargetPos) {
    let aim = m.groundTargetPos;
    if (m.weapon.class === 'agm-arm' && s.mode === 'memory') {
      // BAe ALARM parachute-retarded loiter above the last known emitter position waiting for radar restart
      const loiterPoint: Vec3 = { x: aim.x, y: aim.y, z: Math.max(aim.z + 900, m.st.pos.z - 6) };
      const uLoiter = normalize(sub(loiterPoint, m.st.pos));
      const vDir = normalize(vel);
      const err = sub(uLoiter, scale(vDir, dot(uLoiter, vDir)));
      const maxLat = 2.0 * 9.81;
      const lat = scale(err, 45);
      const latMag = length(lat);
      const capped = latMag > maxLat ? scale(lat, maxLat / latMag) : lat;
      return { x: capped.x, y: capped.y, z: Math.max(capped.z, 9.81 - Math.max(0, -m.st.vel.z) * 0.45) };
    }
    const home = m.weapon.profile?.antiRadiation;
    if (m.weapon.class === 'agm-arm' && home) {
      const horiz = Math.hypot(aim.x - m.st.pos.x, aim.y - m.st.pos.y);
      if (horiz > home.loftBeyondM) {
        const ux = (aim.x - m.st.pos.x) / horiz;
        const uy = (aim.y - m.st.pos.y) / horiz;
        const stepAhead = Math.min(horiz, 12_000);
        const loftZ = Math.min(home.loftMaxAltM, Math.max(aim.z + 1_200, aim.z + (horiz - home.loftBeyondM) * home.loftSlope));
        aim = { x: m.st.pos.x + ux * stepAhead, y: m.st.pos.y + uy * stepAhead, z: loftZ };
      }
    }
    const skim = m.weapon.class === 'ashm' ? m.weapon.profile?.seaSkim : undefined;
    if (skim) {
      const horiz = Math.hypot(aim.x - m.st.pos.x, aim.y - m.st.pos.y);
      if (horiz > skim.terminalRangeM) {
        const ux = (aim.x - m.st.pos.x) / horiz;
        const uy = (aim.y - m.st.pos.y) / horiz;
        const gHere = groundAt(m.st.pos.x, m.st.pos.y);
        const gAhead1 = groundAt(m.st.pos.x + ux * 600, m.st.pos.y + uy * 600);
        const gAhead2 = groundAt(m.st.pos.x + ux * 1200, m.st.pos.y + uy * 1200);
        const skimZ = Math.max(gHere, gAhead1, gAhead2, 0) + skim.cruiseM;
        const stepAhead = Math.min(1100, horiz);
        aim = { x: m.st.pos.x + ux * stepAhead, y: m.st.pos.y + uy * stepAhead, z: skimZ };
      }
    }
    const to = sub(aim, m.st.pos);
    const u = normalize(to);
    if (g.u) {
      const raw = scale(cross(g.u, u), 1 / Math.max(dt, 1e-6));
      const a = Math.min(1, dt / GUIDE_TAU_S);
      g.omega = add(scale(g.omega, 1 - a), scale(raw, a));
    }
    g.u = u;
    const pn = pnCommand(m.fs.navGain, u, g.omega, Math.max(m.st.speedMs, 220), vel);
    const vDir = normalize(vel);
    const err = sub(u, scale(vDir, dot(u, vDir)));
    const cmd = add(pn, scale(err, 110));
    if (skim) {
      const horizToTgt = Math.hypot(m.groundTargetPos.x - m.st.pos.x, m.groundTargetPos.y - m.st.pos.y);
      const groundHere = Math.max(groundAt(m.st.pos.x, m.st.pos.y), 0);
      const floorZ = groundHere + (horizToTgt > skim.terminalRangeM ? skim.floorM : skim.terminalFloorM);
      if (m.st.pos.z < floorZ + 6 || (m.st.pos.z < floorZ + 15 && m.st.vel.z < -2)) {
        const upNeed = Math.max(0, (floorZ - m.st.pos.z) * 4.5 - m.st.vel.z * 3.5) + 9.81;
        const horizMag = Math.hypot(cmd.x, cmd.y);
        const maxHoriz = Math.max(15, m.fs.maxG * 9.81 * 0.72);
        const hScale = horizMag > maxHoriz ? maxHoriz / horizMag : 1;
        return { x: cmd.x * hScale, y: cmd.y * hScale, z: Math.max(cmd.z, upNeed) };
      }
    }
    return cmd;
  }

  // SARH missiles lose guidance if the launching radar breaks STT illumination!
  if (m.weapon.class === 'aam-sarh') {
    if (firedByAi(m)) {
      const shooter = m.shooterId ? targets.find((t) => t.id === m.shooterId) : undefined;
      if (!shooter || !isAlive(shooter) || !aiIlluminating(shooter, m.seeker.targetId)) {
        return pnCommand(0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, vel);
      }
    } else if (!isPlayerRadarIlluminating(m.seeker.targetId)) {
      return pnCommand(0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, vel);
    }
  }

  if (s.mode === 'tracking' || s.mode === 'decoyed') {
    const truth = s.aim;
    g.aimAgeS = (g.aimAgeS ?? 0) + dt;
    if (s.mode === 'tracking' && targetVel) {
      if (g.prevTgtVel && dt > 1e-6) {
        const rawA = scale(sub(targetVel, g.prevTgtVel), 1 / dt);
        const rawMag = length(rawA);
        const maxA = 9 * G0;
        const clampedA = rawMag > maxA && rawMag > 1e-9 ? scale(rawA, maxA / rawMag) : rawA;
        const aK = 1 - Math.exp(-dt / 0.15);
        g.tgtAccel = add(scale(g.tgtAccel ?? { x: 0, y: 0, z: 0 }, 1 - aK), scale(clampedA, aK));
      }
      g.prevTgtVel = { ...targetVel };
    } else {
      g.prevTgtVel = null;
      g.tgtAccel = { x: 0, y: 0, z: 0 };
    }

    const lc = m.seeker.lookCount;
    const lookFresh = lc === undefined || lc !== g.lastLookCount;
    if (lookFresh) {
      const seekerDt = Math.max(g.aimAgeS, dt);
      const sigma = s.jitterDeg * DEG;
      const k = 1 - Math.exp(-seekerDt / NOISE_TAU_S);
      const noiseStd = sigma * Math.sqrt(Math.max(0, 1 - (1 - k) * (1 - k)));
      g.noise = add(scale(g.noise, 1 - k), {
        x: noiseStd * rng.normal(),
        y: noiseStd * rng.normal(),
        z: noiseStd * rng.normal(),
      });
      const nPerp = sub(g.noise, scale(truth, dot(g.noise, truth)));
      const uMeas = normalize(add(truth, nPerp));
      const resetRate = g.lastMode !== s.mode || !g.uMeas;
      if (!resetRate) {
        const raw = scale(cross(g.uMeas!, uMeas), 1 / Math.max(seekerDt, 1e-6));
        const maxRate = Math.min(1.8, Math.max(0.15, (m.seeker.spec.trackRateDegS || 30) * DEG));
        const rawMag = length(raw);
        const clampedRaw = rawMag > maxRate && rawMag > 1e-9 ? scale(raw, maxRate / rawMag) : raw;
        const guideTauS = Math.max(0.08, (m.fs.tauS ?? 0.20) * 0.45);
        const a = 1 - Math.exp(-seekerDt / guideTauS);
        g.omega = add(scale(g.omega, 1 - a), scale(clampedRaw, a));
      } else {
        g.omega = scale(g.omega, 0.5);
      }
      g.uMeas = uMeas;
      g.uTruth = truth;
      g.u = uMeas;
      g.lastMode = s.mode;
      g.lastLookCount = lc;
      g.aimAgeS = 0;
    }

    let closingMs = clamp(m.st.speedMs, 200, 1400);
    let apnGain = 0;
    if (m.weapon.class === 'aam-sarh') {
      closingMs = targetVel && s.mode === 'tracking' ? clamp(dot(sub(vel, targetVel), truth), 180, 1800) : Math.max(m.st.speedMs, 300);
      apnGain = (m.fs.apn && s.mode === 'tracking') ? 0.65 : 0;
    } else if (m.fs.apn && s.mode === 'tracking') {
      apnGain = 0.30;
    }

    let cmd = pnCommand(m.fs.navGain, g.u ?? truth, g.omega, closingMs, vel, { targetAccel: g.tgtAccel, apnGain });
    const loft = m.fs.loft;
    if (loft && s.mode === 'tracking' && targetPos && m.st.t > 0.8 && m.st.pos.z < 18_000) {
      const toTgt = sub(targetPos, m.st.pos);
      const R = length(toTgt);
      const horizR = Math.hypot(toTgt.x, toTgt.y);
      if (R > loft.diveRangeM && horizR > loft.diveRangeM && targetPos.z < m.st.pos.z + 5_000) {
        const loftBlend = clamp((R - loft.diveRangeM) / Math.max(4_000, loft.minRangeM - loft.diveRangeM + 4_000), 0, 1);
        const pitchCur = Math.atan2(vel.z, Math.max(1, Math.hypot(vel.x, vel.y)));
        const targetLoftRad = (loft.apexAngleDeg * DEG) * loftBlend;
        if (pitchCur < targetLoftRad) {
          const liftBias = clamp((targetLoftRad - pitchCur) * 2.5, 0, 1) * 3.5 * G0 * loftBlend;
          cmd = add(cmd, { x: 0, y: 0, z: liftBias });
        }
      }
    }
    return cmd;
  }
  if (s.mode === 'memory' && g.u) {
    g.lastMode = 'memory';
    g.prevTgtVel = null;
    g.tgtAccel = { x: 0, y: 0, z: 0 };
    g.omega = scale(g.omega, Math.exp(-dt / 1.5));
    const baseU = g.uTruth ?? g.u;
    const nextU = normalize(add(baseU, scale(cross(g.omega, baseU), dt)));
    g.uTruth = nextU;
    g.u = nextU;
    return pnCommand(m.fs.navGain, nextU, g.omega, Math.max(m.st.speedMs, 300), vel);
  }
  g.lastMode = s.mode;
  g.prevTgtVel = null;
  g.tgtAccel = { x: 0, y: 0, z: 0 };
  return pnCommand(0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, vel);
}

/** Analytical segment-vs-AABB slab intersection in target body frame. Returns entry t in [0, 1] or null. */
export function segmentIntersectsBox(box: [Vec3Tuple, Vec3Tuple], p0: Vec3, p1: Vec3): number | null {
  const minX = Math.min(box[0][0], box[1][0]);
  const maxX = Math.max(box[0][0], box[1][0]);
  const minY = Math.min(box[0][1], box[1][1]);
  const maxY = Math.max(box[0][1], box[1][1]);
  const minZ = Math.min(box[0][2], box[1][2]);
  const maxZ = Math.max(box[0][2], box[1][2]);
  const dx = p1.x - p0.x;
  const dy = p1.y - p0.y;
  const dz = p1.z - p0.z;

  let tMin = 0;
  let tMax = 1;
  const slab = (p: number, d: number, lo: number, hi: number): boolean => {
    if (Math.abs(d) < 1e-9) return p >= lo && p <= hi;
    let t1 = (lo - p) / d;
    let t2 = (hi - p) / d;
    if (t1 > t2) { const tmp = t1; t1 = t2; t2 = tmp; }
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    return tMin <= tMax;
  };
  if (!slab(p0.x, dx, minX, maxX) || !slab(p0.y, dy, minY, maxY) || !slab(p0.z, dz, minZ, maxZ)) return null;
  return tMin;
}

/** Compute true outer bounding sphere radius of an airframe's damage boxes (+4 m margin). */
export function specBoundingRadiusM(spec: DamageSpec | null): number {
  if (!spec || spec.parts.length === 0) return 10;
  let maxR2 = 100;
  for (const q of spec.parts) {
    const ax = Math.max(Math.abs(q.box[0][0]), Math.abs(q.box[1][0]));
    const ay = Math.max(Math.abs(q.box[0][1]), Math.abs(q.box[1][1]));
    const az = Math.max(Math.abs(q.box[0][2]), Math.abs(q.box[1][2]));
    const r2 = ax * ax + ay * ay + az * az;
    if (r2 > maxR2) maxR2 = r2;
  }
  return Math.sqrt(maxR2) + 4;
}

/**
 * Continuous swept direct-contact & forward-canted proximity/delayed fuze geometry against any airframe (AI target or player).
 * When `armed` is false, only exact physical box/fuselage impacts are reported (`direct: true`) so close shots never ghost through.
 */
export function checkMissileFuzeAgainstAirframe(
  m: MissileInFlight,
  targetId: string,
  targetPos: Vec3,
  targetPrevPos: Vec3,
  targetVel: Vec3,
  targetQ: Quat,
  spec: DamageSpec | null,
  damageState: DamageState | null,
  dt: number,
  time: number,
  armed: boolean,
): { pos: Vec3; direct: boolean; partId: string | null; distanceM: number } | null {
  // A dead proximity fuze still goes off on a direct hit.
  const prox = m.defect === 'fuze' ? 0 : m.weapon.fuze?.proximityM ?? 5;
  const span = specBoundingRadiusM(spec);
  if (length(sub(m.st.pos, targetPos)) > span + prox + m.st.speedMs * dt + length(targetVel) * dt) return null;

  const p0 = qRotateInv(targetQ, sub(m.prevPos, targetPrevPos));
  const p1 = qRotateInv(targetQ, sub(m.st.pos, targetPos));
  // Anchor returned burst pos to targetPos so caller's `sub(pos, targetPos)` recovers exact body-frame `localP`.
  const worldAt = (_frac: number, localP: Vec3) => add(targetPos, qRotate(targetQ, localP));

  // 1. Exact analytical swept segment-vs-box direct hit check (zero tunneling even at Mach 4 against 0.4 m thin wings!).
  if (spec) {
    let hitT = 2;
    let hitPartId: string | null = null;
    for (const q of spec.parts) {
      if (damageState && damageState.parts[q.id]?.destroyed && q.kind !== 'structure') continue;
      const tHit = segmentIntersectsBox(q.box, p0, p1);
      if (tHit !== null && tHit < hitT) {
        hitT = tHit;
        hitPartId = q.id;
      }
    }
    if (hitPartId !== null && hitT <= 1) {
      const seg = sub(p1, p0);
      const segL = length(seg);
      const localContact = add(p0, scale(seg, hitT));
      // Armed contact fuzes have ~1-2 ms initiation delay, carrying the warhead ~0.85 m inside the airframe skin (independent of tick phase)
      const localBurst = (armed && segL > 1e-6) ? add(localContact, scale(seg, 0.85 / segL)) : localContact;
      return { pos: worldAt(hitT, localBurst), direct: true, partId: hitPartId, distanceM: 0 };
    }
  } else {
    // Fallback spherical fuselage hit check (3 m radius)
    const seg = sub(p1, p0);
    const vv = dot(seg, seg);
    const tNear = vv > 1e-9 ? clamp(-dot(p0, seg) / vv, 0, 1) : 0;
    const pNear = add(p0, scale(seg, tNear));
    if (length(pNear) <= 3.0) {
      return { pos: worldAt(tNear, pNear), direct: true, partId: null, distanceM: 0 };
    }
  }

  if (!armed) return null;

  // 2. Dense swept proximity & delayed-fuze sampling
  const segVec = sub(p1, p0);
  const segLen = length(segVec);
  const N = Math.max(16, Math.min(64, Math.ceil(segLen / 0.4)));
  const dist = (p: Vec3) => (spec ? nearestPart(spec, damageState, p) : { part: null, distanceM: Math.max(0, length(p) - 3) });
  const at = (k: number) => add(p0, scale(segVec, k / N));
  const delay = m.weapon.fuze?.delayS ?? 0;

  let best = { d: Infinity, k: 0, part: null as string | null, p: p0 };
  let firstInside = -1;
  let forwardCantHit: { pos: Vec3; partId: string | null; distanceM: number } | null = null;
  const relVelLocal = segLen > 1e-6 ? scale(segVec, 1 / segLen) : null;
  const relSpeedMs = length(sub(m.st.vel, targetVel));
  const fragSpeedMs = m.weapon.warhead?.fragments.speedMs ?? 1700;
  const cantRatio = clamp((relSpeedMs / Math.max(fragSpeedMs, 600)) * 0.72, 0.08, 0.55);

  for (let k = 0; k <= N; k++) {
    const frac = k / N;
    if (m.fuzeAtS !== null && time - dt + frac * dt >= m.fuzeAtS) {
      const p = at(k);
      const r = dist(p);
      return { pos: worldAt(frac, p), direct: false, partId: r.part?.id ?? null, distanceM: r.distanceM };
    }
    const p = at(k);
    const r = dist(p);
    if (r.distanceM <= 0) return { pos: worldAt(frac, p), direct: true, partId: r.part?.id ?? null, distanceM: 0 };
    if (firstInside < 0 && r.distanceM <= prox) firstInside = k;
    if (r.distanceM < best.d) best = { d: r.distanceM, k, part: r.part?.id ?? null, p };

    // Forward-canted laser/RF proximity fuze: detonate just ahead of CPA so forward-leaning fragment belt sweeps through the airframe!
    if (delay === 0 && !forwardCantHit && r.distanceM <= prox * 0.90 && relVelLocal && r.part) {
      const pc = {
        x: (r.part.box[0][0] + r.part.box[1][0]) * 0.5,
        y: (r.part.box[0][1] + r.part.box[1][1]) * 0.5,
        z: (r.part.box[0][2] + r.part.box[1][2]) * 0.5,
      };
      const aheadDist = dot(sub(pc, p), relVelLocal);
      const idealLead = Math.max(1.0, r.distanceM * cantRatio);
      if (aheadDist > 0.3 && aheadDist <= idealLead + 0.65) {
        forwardCantHit = { pos: worldAt(frac, p), partId: r.part.id, distanceM: r.distanceM };
      }
    }
  }

  if (delay > 0) {
    if (m.fuzeAtS === null && firstInside >= 0) {
      m.fuzeAtS = time - dt + (firstInside / N) * dt + delay;
      if (m.fuzeAtS <= time) {
        const frac = clamp((m.fuzeAtS - (time - dt)) / dt, 0, 1);
        const localP = add(p0, scale(segVec, frac));
        const r = dist(localP);
        return { pos: worldAt(frac, localP), direct: false, partId: r.part?.id ?? null, distanceM: r.distanceM };
      }
    }
    return null;
  }

  if (best.d <= prox && best.k < N) {
    return { pos: worldAt(best.k / N, best.p), direct: false, partId: best.part, distanceM: best.d };
  }
  // Inter-tick CPA continuity: if missile entered proximity at the end of the previous tick and is now receding, fire immediately!
  if (m.proxTargetId === targetId && best.d <= prox * 1.15 && dist(p1).distanceM >= dist(p0).distanceM) {
    const r0 = dist(p0);
    return { pos: worldAt(0, p0), direct: false, partId: r0.part?.id ?? best.part, distanceM: r0.distanceM };
  }
  if (best.d <= prox && best.k === N) {
    m.proxTargetId = targetId;
    m.proxBestDistM = best.d;
  }
  if (forwardCantHit && best.d <= prox * 0.90 && dist(p1).distanceM >= dist(p0).distanceM) {
    return { pos: forwardCantHit.pos, direct: false, partId: forwardCantHit.partId, distanceM: forwardCantHit.distanceM };
  }
  return null;
}
