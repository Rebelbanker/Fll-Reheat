import type { Rng } from '../battle/rng';
import type { Vec3 } from '../vec';
import type { Engagement } from './engagement';

// Pure, deterministic Falcon 4.0–style Coordinated Multi-Flight Strike Package & Time-On-Target (TOT) Director.
// Zero DOM, zero Three.js, zero Math.random or wall-clock calls (100% pure sim!).
//
// Coordinates:
//  - Real-time TOT guidance for the player's Strike flight (countdown, ETA delta, required groundspeed caret).
//  - Synchronized AI SEAD element (e.g. RAF TSR-2 BANSHEE 1-2 with BAe ALARM in Iceland 1986, or any future SF2 pack's SEAD jet):
//      * Pushes ahead of Strike TOT
//      * Fires ALARM volley ("MAGNUM!") forcing Soviet SAM/warship radars in the target zone into 115 s EMCON suppression
//        AND scoring realistic hard-kill damage on an emitting land SAM radar/TEL!
//      * Warns the player 20 s before suppression expires so arriving on-TOT genuinely saves your life.
//  - Synchronized High-Cover Escort element (e.g. RAF BAC Lightning F.6 SWORD 1-2) check-in & bandit sweep callouts.

const KT_MS = 0.514444;
const NM_M = 1852;

export interface ActivePackageConfig {
  packageNumber: number;
  packName: string;
  strikeTotS: number;
  targetName: string;
  targetPos: { x: number; y: number };
  hostilitiesOpen: boolean;
  startAtIp: boolean;
  /** Where a start near the target really is (m from it) and its speed, m/s: the attack is timed from there. */
  runIn?: { distM: number; speedMs: number };
  seadFlight?: {
    callsign: string;
    aircraftId: string;
    aircraftLabel: string;
    totOffsetS: number;
    totS: number;
  } | null;
  escortFlight?: {
    callsign: string;
    aircraftId: string;
    aircraftLabel: string;
    totOffsetS: number;
    totS: number;
  } | null;
}

/** Near the target the SEAD flight fires this soon after the start; after a skip that ends far out it fires this long before the strike's time. */
const MAGNUM_AT_IP_S = 28;
const SEAD_LEAD_S = 100;

export type TotWindowState = 'EARLY' | 'ON TIME' | 'LATE' | 'WINDOW OPEN' | 'TOT PASSED';
export type SeadPhase = 'NONE' | 'EN ROUTE' | 'PUSHING IP' | 'MAGNUM' | 'EGRESSING';

export interface PackageCallout {
  callsign: string;
  text: string;
  spoken: string;
  priority: 'normal' | 'urgent';
}

export interface PackageSeadImpact {
  pos: Vec3;
  targetName: string;
  destroyed: boolean;
  suppressedCount: number;
}

export interface PackageTotSnapshot {
  packageNumber: number;
  totS: number;
  timeToTotS: number;
  etaS: number;
  /** Signed seconds: negative = EARLY, positive = LATE. */
  deltaS: number;
  requiredSpeedKt: number;
  distToTargetNm: number;
  windowState: TotWindowState;
  seadCallsign: string | null;
  seadPhase: SeadPhase;
  seadSuppressLeftS: number;
  escortCallsign: string | null;
}

export interface PackageStepResult {
  snapshot: PackageTotSnapshot;
  callouts: PackageCallout[];
  seadImpacts: PackageSeadImpact[];
}

/** Ground speed that counts as rolling, m/s. */
const ROLLING_MS = 20;
/** Time the plan allows for take-off and climb (see computeStrikeTotSeconds), s. */
const CLIMB_ALLOWANCE_S = 95;
/** A drop in distance to the target in one step that only the skip to the IP can make, m. */
const SKIP_JUMP_M = 15_000;
/** Least speed the skip leaves the player at, m/s. */
const SKIP_ATTACK_MS = 225;

export class StrikePackageDirector {
  private escortCheckedIn = false;
  private seadPushed = false;
  private seadMagnumFired = false;
  private seadExpiringWarned = false;
  private onTotConfirmed = false;
  private seadPhase: SeadPhase;
  /** Sim time at which the package clock reads zero. It moves while the player is still parked, and at a skip to the IP. */
  private clockStartS = 0;
  /** True from a start at the IP, or once the player has skipped the transit. */
  private atIp: boolean;
  /** Seconds the escorts' attack waits after a skip that ends far out, so that the radars are down when the player gets there and not before. */
  private skipWaitS = 0;
  private rolling = false;
  private strikeTotS: number;
  /** Speed the plan expects, m/s: used until the player is up to speed. */
  private planSpeedMs: number | null = null;
  private lastDistM: number | null = null;

  constructor(readonly cfg: ActivePackageConfig) {
    this.atIp = cfg.startAtIp;
    this.strikeTotS = cfg.strikeTotS;
    if (cfg.startAtIp && cfg.runIn) this.timeRunIn(cfg.runIn.distM, cfg.runIn.speedMs);
    this.seadPhase = cfg.seadFlight ? 'EN ROUTE' : 'NONE';
  }

  /** The strike's time, and the escorts' wait, for a run in from here. */
  private timeRunIn(distM: number, speedMs: number): void {
    this.strikeTotS = Math.round(Math.max(115, distM / Math.max(SKIP_ATTACK_MS, speedMs) + 25));
    this.skipWaitS = Math.max(0, this.strikeTotS - SEAD_LEAD_S - MAGNUM_AT_IP_S);
  }

  /** Step coordinated package timeline, execute AI SEAD ALARM suppression, and compute live HUD TOT guidance. */
  step(
    simTimeS: number,
    playerPos: Vec3,
    playerGroundSpeedMs: number,
    eng: Pick<Engagement, 'samDefense' | 'strike'>,
    rng: Rng,
    liveStatus?: { seadAlive?: boolean; escortAlive?: boolean },
  ): PackageStepResult {
    const callouts: PackageCallout[] = [];
    const seadImpacts: PackageSeadImpact[] = [];
    const seadAlive = liveStatus?.seadAlive ?? true;
    const escortAlive = liveStatus?.escortAlive ?? true;

    const distM = Math.hypot(this.cfg.targetPos.x - playerPos.x, this.cfg.targetPos.y - playerPos.y);
    const distNm = distM / NM_M;
    // The skip to the IP puts the player far closer in one step: the others are there too, so run the attack from now.
    if (!this.atIp && !this.seadMagnumFired && this.lastDistM !== null && this.lastDistM - distM > SKIP_JUMP_M) {
      this.atIp = true;
      this.clockStartS = simTimeS;
      this.timeRunIn(distM, playerGroundSpeedMs);
    }
    this.lastDistM = distM;
    // Nobody leaves without the player: the clock starts with the take-off roll.
    if (!this.atIp && !this.rolling) {
      if (playerGroundSpeedMs < ROLLING_MS) this.clockStartS = simTimeS;
      else this.rolling = true;
    }
    const clockS = simTimeS - this.clockStartS;
    this.planSpeedMs ??= Math.max(120, distM / Math.max(60, this.strikeTotS - CLIMB_ALLOWANCE_S));
    const climbing = !this.atIp && clockS < CLIMB_ALLOWANCE_S;
    const gsMs = climbing ? Math.max(this.planSpeedMs, playerGroundSpeedMs) : Math.max(120, playerGroundSpeedMs);
    const timeToTotS = this.strikeTotS - clockS;
    const etaS = distM / gsMs;
    const deltaS = etaS - timeToTotS;
    const requiredSpeedKt = timeToTotS > 5
      ? Math.max(300, Math.min(720, Math.round((distM / timeToTotS) / KT_MS)))
      : Math.round(gsMs / KT_MS);

    // 1. High-Cover Escort Check-In (e.g. RAF Lightning F.6 SWORD 1)
    if (this.cfg.escortFlight && escortAlive && !this.escortCheckedIn) {
      const checkInAt = this.atIp ? 6 : Math.max(20, this.cfg.escortFlight.totS - 95);
      if (clockS >= checkInAt) {
        this.escortCheckedIn = true;
        const cs = this.cfg.escortFlight.callsign.split(' ')[0] + ' 1';
        const ac = this.cfg.escortFlight.aircraftLabel;
        if (this.cfg.hostilitiesOpen) {
          callouts.push({
            callsign: cs,
            text: `${cs} (${ac}) high cover established 22,000 ft — sweeping bandits ahead of Package ${this.cfg.packageNumber}!`,
            spoken: `${cs}, high cover established, sweeping bandits ahead of package.`,
            priority: 'normal',
          });
        } else {
          callouts.push({
            callsign: cs,
            text: `${cs} (${ac}) shadowing high cover — Weapons Hold, monitoring Soviet probes.`,
            spoken: `${cs}, high cover established, weapons hold.`,
            priority: 'normal',
          });
        }
      }
    }

    // 2. Synchronized AI SEAD Element (e.g. RAF TSR-2 BANSHEE 1-2 with BAe ALARM)
    if (this.cfg.seadFlight && seadAlive && this.cfg.hostilitiesOpen) {
      const seadLead = this.cfg.seadFlight.callsign.split(' ')[0] + ' 1';
      const pushAt = this.atIp ? 14 + this.skipWaitS : Math.max(25, this.cfg.seadFlight.totS - 35);
      const magnumAt = this.atIp ? MAGNUM_AT_IP_S + this.skipWaitS : Math.max(40, this.cfg.seadFlight.totS);

      if (!this.seadPushed && clockS >= pushAt) {
        this.seadPushed = true;
        this.seadPhase = 'PUSHING IP';
        const aheadS = Math.abs(this.cfg.seadFlight.totOffsetS);
        callouts.push({
          callsign: seadLead,
          text: `${seadLead} (${this.cfg.seadFlight.aircraftLabel}) pushing IP ${aheadS}s ahead of Strike TOT — acquiring Soviet SAM radars!`,
          spoken: `${seadLead}, pushing I P ahead of strike time on target, acquiring hostile radars.`,
          priority: 'normal',
        });
      }

      if (!this.seadMagnumFired && clockS >= magnumAt) {
        this.seadMagnumFired = true;
        this.seadPhase = 'MAGNUM';

        // Execute real 115-second defensive EMCON radar suppression across the Soviet SAM belt!
        const suppressDurS = 115;
        const sup = eng.samDefense.suppressArea(
          this.cfg.targetPos.x,
          this.cfg.targetPos.y,
          58_000,
          simTimeS,
          suppressDurS,
          eng.strike.ground,
        );

        // Hard-kill or damage 1 emitting land Soviet SAM radar/launcher in the target belt (realistic BAe ALARM loft impact!)
        const landSams = eng.strike.ground.filter(
          (g) => !g.destroyed
            && g.type.faction !== 'nato'
            && (g.type.kind === 'radar' || g.type.kind === 'sam')
            && g.type.id !== 'sa-13-telar'
            && Math.hypot(g.pos.x - this.cfg.targetPos.x, g.pos.y - this.cfg.targetPos.y) <= 58_000,
        );
        if (landSams.length > 0) {
          // Prioritize dedicated fire-control radars first, then TEL/TELAR launchers
          landSams.sort((a, b) => (a.type.kind === 'radar' ? 0 : 1) - (b.type.kind === 'radar' ? 0 : 1));
          const victim = landSams[0]!;
          const killed = rng.chance(0.72);
          if (killed) {
            victim.damage = 1;
            victim.destroyed = true;
            victim.burning = true;
            victim.killedBy = 'allied';
          } else {
            victim.damage = Math.min(0.85, victim.damage + 0.45);
          }
          seadImpacts.push({
            pos: { ...victim.pos },
            targetName: victim.type.name,
            destroyed: killed,
            suppressedCount: sup.suppressedCount,
          });
          callouts.push({
            callsign: seadLead,
            text: killed
              ? `${seadLead}, MAGNUM! BAe ALARM direct hit — ${victim.type.name} DESTROYED, ${sup.suppressedCount} SAM radar${sup.suppressedCount === 1 ? '' : 's'} forced dark for ~2 min! Push on TOT!`
              : `${seadLead}, MAGNUM! BAe ALARM away — ${sup.suppressedCount} Soviet SAM radar${sup.suppressedCount === 1 ? '' : 's'} shut down in EMCON (~2 min slot)! Push on TOT!`,
            spoken: killed
              ? `${seadLead}, Magnum! Alarm direct hit, hostile radar destroyed, SAM belt suppressed, push on time on target!`
              : `${seadLead}, Magnum! Alarm away, hostile SAM radars dark, push on time on target!`,
            priority: 'urgent',
          });
        } else if (sup.suppressedCount > 0) {
          seadImpacts.push({
            pos: { x: this.cfg.targetPos.x, y: this.cfg.targetPos.y, z: 12 },
            targetName: this.cfg.targetName,
            destroyed: false,
            suppressedCount: sup.suppressedCount,
          });
          callouts.push({
            callsign: seadLead,
            text: `${seadLead}, MAGNUM! BAe ALARM volley forcing ${sup.suppressedCount} Soviet naval SAM radar${sup.suppressedCount === 1 ? '' : 's'} off the air (~2 min slot) — push on TOT!`,
            spoken: `${seadLead}, Magnum! Alarm away, hostile ship radars suppressed, push on time on target!`,
            priority: 'urgent',
          });
        } else {
          callouts.push({
            callsign: seadLead,
            text: `${seadLead} over target corridor — no active Soviet SAM emitters detected, maintaining loiter cover.`,
            spoken: `${seadLead}, target corridor clear of SAM emitters, holding cover.`,
            priority: 'normal',
          });
        }
      }
    }

    const suppressLeftS = eng.samDefense.activeSuppressionRemainingS(simTimeS);

    // 3. Warn the player 20 s before SEAD suppression expires (if they are running late!)
    if (this.cfg.seadFlight && seadAlive && this.seadMagnumFired && !this.seadExpiringWarned && suppressLeftS > 0 && suppressLeftS <= 22) {
      this.seadExpiringWarned = true;
      this.seadPhase = 'EGRESSING';
      const seadLead = this.cfg.seadFlight.callsign.split(' ')[0] + ' 1';
      callouts.push({
        callsign: seadLead,
        text: `${seadLead} Winchester ALARM, egressing west at Mach 1.1 — Soviet SAM radars coming back hot in 20 seconds!`,
        spoken: `${seadLead}, Winchester Alarm, egressing west! Hostile radars coming back hot in twenty seconds!`,
        priority: 'urgent',
      });
    } else if (this.seadMagnumFired && suppressLeftS <= 0 && this.seadPhase === 'MAGNUM') {
      this.seadPhase = 'EGRESSING';
    }

    // 4. Positive TOT slot confirmation when player approaches target on schedule during open SEAD suppression
    if (!this.onTotConfirmed && distNm <= 28 && suppressLeftS > 15 && Math.abs(deltaS) <= 40) {
      this.onTotConfirmed = true;
      const totCaller = this.cfg.seadFlight && seadAlive
        ? `${this.cfg.seadFlight.callsign.split(' ')[0]} 1`
        : 'MAGIC 01';
      callouts.push({
        callsign: totCaller,
        text: `Right on TOT (${deltaS >= 0 ? '+' : ''}${Math.round(deltaS)}s) — SEAD corridor OPEN, press the attack!`,
        spoken: `${totCaller}, right on time on target, seed corridor open, press the attack!`,
        priority: 'normal',
      });
    }

    let windowState: TotWindowState;
    if (suppressLeftS > 5 && distNm <= 38) {
      windowState = 'WINDOW OPEN';
    } else if (timeToTotS < -45) {
      windowState = 'TOT PASSED';
    } else if (climbing) {
      windowState = 'ON TIME';
    } else if (deltaS < -22) {
      windowState = 'EARLY';
    } else if (deltaS > 22) {
      windowState = 'LATE';
    } else {
      windowState = 'ON TIME';
    }

    return {
      snapshot: {
        packageNumber: this.cfg.packageNumber,
        totS: this.strikeTotS,
        timeToTotS,
        etaS,
        deltaS,
        requiredSpeedKt,
        distToTargetNm: distNm,
        windowState,
        seadCallsign: this.cfg.seadFlight?.callsign ?? null,
        seadPhase: this.seadPhase,
        seadSuppressLeftS: suppressLeftS,
        escortCallsign: this.cfg.escortFlight?.callsign ?? null,
      },
      callouts,
      seadImpacts,
    };
  }
}
