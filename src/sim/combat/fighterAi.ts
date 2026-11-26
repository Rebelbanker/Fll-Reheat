import { atmosphere } from '../atmosphere';
import { attitudeFromEuler } from '../attitude';
import { K_OPTICAL, lineOfSight, type LosTerrain } from '../sensors/lineOfSight';
import { G0, clamp, length, normalize, sub, type Quat, type Vec3 } from '../vec';

// Historically grounded Carrier-Defense Fighter AI for the Yakovlev Yak-38M Forger (279th OKShAP off Kiev):
//  - Uses real high-wing-loading (~540 kg/m2 on 18.5 m2 wing), non-afterburning R-28V-300 thrust (66.7 kN SL),
//    steep induced drag & transonic drag rise (subsonic max ~Mach 0.88-0.90), and 5.8 G operational limit.
//  - No airborne search radar: detects intruders only via Kiev shipboard GCI (< 28 NM of carrier) or visual (< 8 NM).
//  - Short carrier leash: disengages & RTBs to Kiev at 550 kg VTOL bingo fuel or > 37 NM from the carrier.
//  - Armament: 2x R-60M (AA-8 Aphid) IR missiles (0.8-4.2 km, 18 deg cone) + UPK-23-250 23mm GSh-23L gunpod (< 1.1 km).
// Pure simulation module — zero Three.js or DOM imports.

export type FighterAiMode = 'cap' | 'intercept' | 'dogfight' | 'defensive' | 'rtb';

export interface FighterAiSpec {
  /** Empty + stores baseline mass excluding fuel (kg). Yak-38M: ~7,750 kg. */
  dryMassKg: number;
  wingAreaM2: number;
  clMax: number;
  cd0Subsonic: number;
  inducedK: number;
  /** Maximum sea-level static thrust (N). Yak-38M R-28V-300: 66,700 N dry (no afterburner). */
  maxThrustSlN: number;
  /** Specific fuel consumption at combat thrust (kg / N / s). */
  sfc: number;
  /** Hard structural/operational G limit. Yak-38M: 5.8 G. */
  maxG: number;
  /** Maximum Mach number (transonic drag wall). Yak-38M: 0.90. */
  maxMach: number;
  /** Starting airborne fuel (kg) after VTOL/STOL deck launch & climb. */
  startFuelKg: number;
  /** VTOL landing reserve bingo fuel (kg) — forces RTB to Kiev. */
  bingoFuelKg: number;
  /** Max distance from Kiev carrier GCI will vector the Forger to engage (m). */
  carrierDefenseRadiusM: number;
  /** Max chase distance from carrier before breaking off to save fuel for landing (m). */
  maxLeashM: number;
  /** Mark-1 eyeball visual detection range (m) — Yak-38 has no onboard search radar. */
  visualRangeM: number;
  /** Number of R-60M (AA-8 Aphid) IR missiles carried (2). */
  missiles: number;
  /** Weapon ID in weaponLibrary() to fire ('r-60m'). */
  missileWeaponId: string;
  /** Rounds in UPK-23-250 twin 23mm GSh-23L gunpod (250). */
  gunRounds: number;
  /** Muzzle velocity of 23mm GSh-23L (m/s). */
  gunMuzzleMs: number;
}

export const YAK38_FIGHTER_SPEC: FighterAiSpec = {
  dryMassKg: 7750,
  wingAreaM2: 18.5,
  clMax: 0.86,
  cd0Subsonic: 0.029,
  inducedK: 0.35,
  maxThrustSlN: 66_700,
  sfc: 0.0000285,
  maxG: 5.0,
  maxMach: 0.90,
  startFuelKg: 1950,
  bingoFuelKg: 550,
  carrierDefenseRadiusM: 52_000, // 28 NM around Kiev
  maxLeashM: 68_500,             // 37 NM hard tether from Kiev
  visualRangeM: 14_800,          // 8 NM visual pickup (no AI radar!)
  missiles: 2,
  missileWeaponId: 'r-60m',
  gunRounds: 250,
  gunMuzzleMs: 715,
};

export interface FighterAiState {
  spec: FighterAiSpec;
  mode: FighterAiMode;
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  headingRad: number;
  pitchRad: number;
  bankRad: number;
  speedMs: number;
  fuelKg: number;
  missilesLeft: number;
  missileCooldownS: number;
  gunRoundsLeft: number;
  gunBurstLeftS: number;
  gunCooldownS: number;
  gunAccS: number;
  /** Anchor point (live Kiev carrier position in campaign, or spawn zone in Free Flight). */
  homePos: Vec3;
  /** True when operating off Kiev carrier (strict short range & GCI umbrella); false in Free Flight 1v1. */
  carrierTethered: boolean;
  /** Orbit angle (rad) while flying tight carrier CAP. */
  capAngleRad: number;
  /** Defensive break direction (+1 right / -1 left). */
  breakSign: 1 | -1;
  /** Last computed load factor (G) for telemetry & tests. */
  lastG: number;
}

export interface FighterAiStepInput {
  dt: number;
  hostilitiesOpen: boolean;
  playerPos: Vec3;
  playerVel: Vec3;
  playerInReheat: boolean;
  playerAlive: boolean;
  /** Live Kiev carrier position (null if Kiev is sunk or in Free Flight). */
  carrierPos: Vec3 | null;
  /** True if a hostile missile is closing on this Yak-38 within 6.5 km. */
  missileThreatClosing: boolean;
  los: LosTerrain | null;
  groundAt: (x: number, y: number) => number;
  /** Skill scale from campaign difficulty (0.65 rookie .. 1.15 ace). */
  skill: number;
}

export interface FighterAiStepOutput {
  launchMissile: boolean;
  fireGunShells: Array<{ pos: Vec3; vel: Vec3 }>;
  gunBurstStarted: boolean;
  modeChanged: FighterAiMode | null;
}

export function createFighterAi(
  pos: Vec3,
  headingRad: number,
  speedMs: number,
  homePos: Vec3,
  carrierTethered: boolean,
  spec: FighterAiSpec = YAK38_FIGHTER_SPEC,
): FighterAiState {
  const sp = clamp(speedMs, 145, 250);
  const vel: Vec3 = { x: Math.sin(headingRad) * sp, y: Math.cos(headingRad) * sp, z: 0 };
  return {
    spec,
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
    missileCooldownS: 3.0,
    gunRoundsLeft: spec.gunRounds,
    gunBurstLeftS: 0,
    gunCooldownS: 0,
    gunAccS: 0,
    homePos: { ...homePos },
    carrierTethered,
    capAngleRad: headingRad,
    breakSign: 1,
    lastG: 1,
  };
}

function wrapPi(a: number): number {
  let r = a;
  while (r > Math.PI) r -= Math.PI * 2;
  while (r < -Math.PI) r += Math.PI * 2;
  return r;
}

/** Step one physics + tactical AI tick for a Yak-38M Forger. */
export function stepFighterAi(st: FighterAiState, inp: FighterAiStepInput): FighterAiStepOutput {
  const { spec } = st;
  const { dt } = inp;
  const prevMode = st.mode;
  const out: FighterAiStepOutput = { launchMissile: false, fireGunShells: [], gunBurstStarted: false, modeChanged: null };

  if (inp.carrierPos) {
    st.homePos.x = inp.carrierPos.x;
    st.homePos.y = inp.carrierPos.y;
    st.homePos.z = inp.carrierPos.z;
  }

  st.missileCooldownS = Math.max(0, st.missileCooldownS - dt);
  st.gunCooldownS = Math.max(0, st.gunCooldownS - dt);

  const toPlayer = sub(inp.playerPos, st.pos);
  const distToPlayer = length(toPlayer);
  const distFromHome = Math.hypot(st.pos.x - st.homePos.x, st.pos.y - st.homePos.y);
  const playerDistFromHome = Math.hypot(inp.playerPos.x - st.homePos.x, inp.playerPos.y - st.homePos.y);

  // ---- 1. Sensor & Tactical Mode Selection (Authentic Yak-38: NO onboard AI radar!) ----
  const bingo = st.fuelKg <= spec.bingoFuelKg;
  const outOfWeapons = st.missilesLeft === 0 && st.gunRoundsLeft <= 10;
  const pastLeash = st.carrierTethered ? distFromHome > spec.maxLeashM : distFromHome > 110_000;

  // Detection: either carrier shipboard GCI (< 28 NM from Kiev) OR Mark-1 eyeball visual (< 8 NM with LOS)
  const gciDetected = st.carrierTethered
    ? (inp.carrierPos !== null && playerDistFromHome <= spec.carrierDefenseRadiusM)
    : distToPlayer <= 55_000;
  const visualDetected = distToPlayer <= spec.visualRangeM
    && (!inp.los || lineOfSight(inp.los, st.pos, inp.playerPos, { k: K_OPTICAL, stepM: 400 }).clear);
  const canEngage = inp.hostilitiesOpen && inp.playerAlive && !bingo && !outOfWeapons && !pastLeash && (gciDetected || visualDetected);

  if (inp.missileThreatClosing && inp.hostilitiesOpen) {
    st.mode = 'defensive';
  } else if (bingo || pastLeash || (outOfWeapons && st.carrierTethered)) {
    st.mode = 'rtb';
  } else if (canEngage) {
    st.mode = distToPlayer <= 16_000 ? 'dogfight' : 'intercept';
  } else {
    st.mode = 'cap';
  }
  if (st.mode !== prevMode) out.modeChanged = st.mode;

  // ---- 2. Desired Steering Target & Throttle ----
  let targetPos: Vec3;
  let throttle = 0.78;
  let desiredMaxG = 3.5;

  if (st.mode === 'defensive') {
    // Hard defensive break 90 deg off the threat line + slight dive to hold energy
    const threatHdg = Math.atan2(toPlayer.x, toPlayer.y);
    const breakHdg = threatHdg + st.breakSign * (Math.PI * 0.55);
    targetPos = {
      x: st.pos.x + Math.sin(breakHdg) * 4000,
      y: st.pos.y + Math.cos(breakHdg) * 4000,
      z: Math.max(400, st.pos.z - 500),
    };
    throttle = 1.0;
    desiredMaxG = spec.maxG;
  } else if (st.mode === 'rtb') {
    targetPos = { x: st.homePos.x, y: st.homePos.y, z: 1800 };
    throttle = 0.74;
    desiredMaxG = 2.4;
  } else if (st.mode === 'cap') {
    // Tight 12 km orbit near Kiev carrier conserving short VTOL fuel
    st.capAngleRad += (st.speedMs / 12_000) * dt;
    const capR = st.carrierTethered ? 12_000 : 14_000;
    targetPos = {
      x: st.homePos.x + Math.cos(st.capAngleRad) * capR,
      y: st.homePos.y + Math.sin(st.capAngleRad) * capR,
      z: st.carrierTethered ? 3500 : 4200,
    };
    throttle = 0.72;
    desiredMaxG = 2.2;
  } else if (st.mode === 'intercept') {
    // Lead-pursuit intercept vector capped at Yak-38's modest subsonic dash
    const leadT = clamp(distToPlayer / Math.max(st.speedMs * 1.4, 220), 0.5, 18);
    targetPos = {
      x: inp.playerPos.x + inp.playerVel.x * leadT * 0.65,
      y: inp.playerPos.y + inp.playerVel.y * leadT * 0.65,
      z: clamp(inp.playerPos.z + 300, 400, 10_500), // Yak-38 ceiling ~11,000 m
    };
    throttle = 1.0;
    desiredMaxG = 4.2;
  } else {
    // Dogfight: try to pull nose onto rear-quarter / gun lead (high wing loading caps sustained turn!)
    const leadT = clamp(distToPlayer / spec.gunMuzzleMs, 0.15, 2.5);
    targetPos = {
      x: inp.playerPos.x + inp.playerVel.x * leadT,
      y: inp.playerPos.y + inp.playerVel.y * leadT,
      z: clamp(inp.playerPos.z + inp.playerVel.z * leadT, 250, 10_500),
    };
    throttle = 1.0;
    desiredMaxG = spec.maxG * clamp(inp.skill, 0.75, 1.05);
  }

  // ---- 3. Real High-Wing-Loading Energy-Maneuverability Flight Physics ----
  const atm = atmosphere(Math.max(0, st.pos.z));
  const massKg = spec.dryMassKg + Math.max(0, st.fuelKg);
  const weightN = massKg * G0;
  const q = 0.5 * atm.density * st.speedMs * st.speedMs;
  const mach = st.speedMs / Math.max(atm.soundSpeed, 250);

  // Aerodynamic lift limit on the tiny 18.5 m2 clipped wing (high ~540 kg/m2 wing loading!)
  const gAeroMax = (q * spec.wingAreaM2 * spec.clMax) / weightN;
  const gAvail = clamp(Math.min(desiredMaxG, spec.maxG, gAeroMax), 1.25, spec.maxG);

  // Compute desired heading & pitch toward targetPos
  const dx = targetPos.x - st.pos.x;
  const dy = targetPos.y - st.pos.y;
  const horiz = Math.max(1, Math.hypot(dx, dy));
  const wantHdg = Math.atan2(dx, dy);
  let wantPitch = clamp(Math.atan2(targetPos.z - st.pos.z, horiz), -0.45, 0.42);
  // Terrain avoidance floor
  const floorZ = Math.max(0, inp.groundAt(st.pos.x + st.vel.x * 2, st.pos.y + st.vel.y * 2)) + 220;
  if (st.pos.z < floorZ + 180) wantPitch = Math.max(wantPitch, 0.25);

  // Turn rate bounded strictly by real lift-limited G (a_lat = G0 * sqrt(G^2 - 1))
  const hdgErr = wrapPi(wantHdg - st.headingRad);
  const maxLatG = Math.sqrt(Math.max(0.2, gAvail * gAvail - 1));
  const maxTurnRateRadS = (G0 * maxLatG) / Math.max(st.speedMs, 110);
  const cmdTurnRate = clamp(hdgErr * 1.45, -maxTurnRateRadS, maxTurnRateRadS);
  st.headingRad = wrapPi(st.headingRad + cmdTurnRate * dt);

  const pitchErr = wantPitch - st.pitchRad;
  const maxPitchRate = clamp(0.45 * (gAvail / 4), 0.15, 0.55);
  st.pitchRad = clamp(st.pitchRad + clamp(pitchErr * 1.8, -maxPitchRate, maxPitchRate) * dt, -0.55, 0.48);

  // Bank angle matches coordinated turn
  const latAccel = cmdTurnRate * st.speedMs;
  const targetBank = clamp(Math.atan2(latAccel, G0), -1.36, 1.36);
  st.bankRad += (targetBank - st.bankRad) * Math.min(1, dt * 4.5);

  // Actual G load being pulled -> real induced drag & energy bleed!
  const gPulled = Math.min(gAvail, Math.hypot(1, latAccel / G0) + Math.abs(pitchErr) * 0.8);
  st.lastG = gPulled;

  // Non-afterburning R-28V-300 thrust (falls with altitude & high subsonic Mach!)
  const sigma = atm.density / 1.225;
  const machThrustLapse = mach > 0.75 ? Math.max(0.55, 1 - (mach - 0.75) * 1.1) : 1 - mach * 0.22;
  const thrustN = st.fuelKg > 0 ? throttle * spec.maxThrustSlN * Math.pow(sigma, 0.82) * machThrustLapse : 0;

  // Transonic drag rise wall past Mach 0.80 (strictly subsonic Forger!) + steep clipped-wing induced drag
  const transonicCd = mach > 0.78 ? Math.pow((mach - 0.78) / 0.14, 2) * 0.055 : 0;
  const cl = clamp((weightN * gPulled) / Math.max(q * spec.wingAreaM2, 1), 0, spec.clMax * 1.05);
  const cd = spec.cd0Subsonic + transonicCd + spec.inducedK * cl * cl;
  const dragN = q * spec.wingAreaM2 * cd;

  const accelMs2 = (thrustN - dragN) / massKg - G0 * Math.sin(st.pitchRad);
  const maxSpeedAtAlt = spec.maxMach * atm.soundSpeed;
  st.speedMs = clamp(st.speedMs + accelMs2 * dt, 118, maxSpeedAtAlt);

  // Burn fuel accurately
  st.fuelKg = Math.max(0, st.fuelKg - thrustN * spec.sfc * dt);

  // Integrate velocity & position
  const cosP = Math.cos(st.pitchRad);
  const fwd: Vec3 = {
    x: Math.sin(st.headingRad) * cosP,
    y: Math.cos(st.headingRad) * cosP,
    z: Math.sin(st.pitchRad),
  };
  st.vel = { x: fwd.x * st.speedMs, y: fwd.y * st.speedMs, z: fwd.z * st.speedMs };
  st.pos.x += st.vel.x * dt;
  st.pos.y += st.vel.y * dt;
  st.pos.z = Math.max(floorZ * 0.5, st.pos.z + st.vel.z * dt);
  st.q = attitudeFromEuler(st.headingRad, st.pitchRad, st.bankRad);

  // ---- 4. Weapons Employment (2x R-60M AA-8 Aphid IR + UPK-23-250 23mm GSh-23L Gunpod) ----
  if (st.mode === 'dogfight' && inp.hostilitiesOpen && inp.playerAlive) {
    const dirToPlayer = normalize(toPlayer);
    const cosOffNose = fwd.x * dirToPlayer.x + fwd.y * dirToPlayer.y + fwd.z * dirToPlayer.z;
    const offNoseDeg = (Math.acos(clamp(cosOffNose, -1, 1)) * 180) / Math.PI;

    // Aspect check: how much of player's hot tailpipe is visible to Komar-M IR seeker
    const pSpd = Math.max(1, length(inp.playerVel));
    const pFwd = { x: inp.playerVel.x / pSpd, y: inp.playerVel.y / pSpd, z: inp.playerVel.z / pSpd };
    // tailDot = +1 when Yak-38 is dead astern looking up player's tailpipe; -1 when head-on
    const tailDot = dirToPlayer.x * pFwd.x + dirToPlayer.y * pFwd.y + dirToPlayer.z * pFwd.z;
    const rearQuarter = tailDot > 0.25;
    // R-60M limited all-aspect Komar-M seeker: ~4.2 km rear quarter, ~2.4 km head-on (or 3.2 km if player in reheat!)
    const maxR60Range = rearQuarter ? 4200 : inp.playerInReheat ? 3200 : 2100;

    if (
      st.missilesLeft > 0
      && st.missileCooldownS <= 0
      && distToPlayer >= 750
      && distToPlayer <= maxR60Range
      && offNoseDeg <= 17
    ) {
      st.missilesLeft--;
      st.missileCooldownS = 9.0 / clamp(inp.skill, 0.75, 1.2);
      out.launchMissile = true;
    }

    // UPK-23-250 23mm GSh-23L twin gunpod (< 1,100 m, tight boresight lead cone)
    if (st.gunRoundsLeft > 0 && distToPlayer <= 1150 && distToPlayer >= 180) {
      const tof = distToPlayer / spec.gunMuzzleMs;
      const aimPt: Vec3 = {
        x: inp.playerPos.x + inp.playerVel.x * tof,
        y: inp.playerPos.y + inp.playerVel.y * tof,
        z: inp.playerPos.z + inp.playerVel.z * tof + 0.5 * G0 * tof * tof,
      };
      const aimDir = normalize(sub(aimPt, st.pos));
      const aimOffDeg = (Math.acos(clamp(fwd.x * aimDir.x + fwd.y * aimDir.y + fwd.z * aimDir.z, -1, 1)) * 180) / Math.PI;
      if (aimOffDeg <= 6.5 && st.gunBurstLeftS <= 0 && st.gunCooldownS <= 0) {
        st.gunBurstLeftS = 0.55;
        st.gunCooldownS = 1.6;
        out.gunBurstStarted = true;
      }
      if (st.gunBurstLeftS > 0 && aimOffDeg <= 9) {
        st.gunBurstLeftS -= dt;
        st.gunAccS += dt;
        const stepS = 0.065; // ~15 visible twin-barrel bursts/s
        while (st.gunAccS >= stepS && st.gunRoundsLeft > 0) {
          st.gunAccS -= stepS;
          st.gunRoundsLeft = Math.max(0, st.gunRoundsLeft - 2);
          const jitter = 0.012 / clamp(inp.skill, 0.75, 1.2);
          // Deterministic slight spread using position hash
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
    }
  }

  return out;
}
