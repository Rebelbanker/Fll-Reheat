import type { Rng } from '../battle/rng';
import type { Vec3 } from '../vec';
import { registeredWeapon, standardLoads } from '../weaponRegistry';
import { weaponCall } from '../weapons';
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
  private seadEgressingCalled = false;
  private seadExpiringWarned = false;
  private onTotConfirmed = false;
  private seadPhase: SeadPhase;
  /** Sim time at which the package clock reads zero. It moves while the player is still parked, and at a skip to the IP. */
  private clockStartS = 0;
  /** True from a start at the IP, or once the player has skipped the transit. */
  private atIp: boolean;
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

  /** The strike's time for a run in from here. */
  private timeRunIn(distM: number, speedMs: number): void {
    this.strikeTotS = Math.round(Math.max(115, distM / Math.max(SKIP_ATTACK_MS, speedMs) + 25));
  }

  /** Step coordinated package timeline, observe live AI SEAD ALARM launches, and compute live HUD TOT guidance. */
  step(
    simTimeS: number,
    playerPos: Vec3,
    playerGroundSpeedMs: number,
    eng: Pick<Engagement, 'samDefense' | 'strike' | 'targets' | 'missiles'>,
    _rng: Rng,
    liveStatus?: { seadAlive?: boolean; escortAlive?: boolean },
  ): PackageStepResult {
    const callouts: PackageCallout[] = [];
    const seadImpacts: PackageSeadImpact[] = [];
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

    // 2. Physical AI SEAD Element Observation (e.g. RAF TSR-2 BANSHEE 1-2 firing real BAe ALARMs)
    const seadPrefix = this.cfg.seadFlight?.callsign.split(' ')[0]?.toUpperCase() ?? null;
    const liveSeadJets = this.cfg.seadFlight && this.cfg.hostilitiesOpen
      ? eng.targets.filter((t) =>
          t.team === 'blue'
          && !t.down
          && !t.fall
          && !t.calledDead
          && !(t.damage?.destroyed ?? false)
          && Boolean(t.sead)
          && (!seadPrefix || t.data.name.toUpperCase().startsWith(seadPrefix)),
        )
      : [];
    const seadAlive = Boolean(this.cfg.seadFlight) && (liveStatus?.seadAlive ?? (liveSeadJets.length > 0));
    const seadIds = new Set(liveSeadJets.map((t) => t.id));
    const hasActiveSeadAlarm = seadIds.size > 0
      && eng.missiles.some((m) => !m.done && m.weapon.class === 'agm-arm' && seadIds.has(m.shooterId ?? ''));

    if (this.cfg.seadFlight && liveSeadJets.length > 0 && this.cfg.hostilitiesOpen) {
      const seadLead = this.cfg.seadFlight.callsign.split(' ')[0] + ' 1';
      const anyEngaging = liveSeadJets.some((t) => t.sead?.phase === 'engage');
      const totalLaunched = liveSeadJets.reduce((sum, t) => sum + (t.sead?.launchedCount ?? 0), 0);
      const lastTargetName = liveSeadJets.find((t) => t.sead?.lastTargetName)?.sead?.lastTargetName ?? null;
      const allEgressing = liveSeadJets.every((t) => t.sead?.phase === 'egress');

      if (!this.seadPushed && (anyEngaging || totalLaunched > 0)) {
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

      const radarHunter = registeredWeapon(standardLoads().antiRadiation);
      const missile = radarHunter ? weaponCall(radarHunter) : 'missile';
      if (!this.seadMagnumFired && totalLaunched > 0) {
        this.seadMagnumFired = true;
        this.seadPhase = 'MAGNUM';
        const tgtPhrase = lastTargetName ?? 'hostile SAM emitters';
        callouts.push({
          callsign: seadLead,
          text: `${seadLead}, MAGNUM! ${missile} away on ${tgtPhrase}!`,
          spoken: `${seadLead}, Magnum! ${missile} away on ${tgtPhrase}!`,
          priority: 'urgent',
        });
      }

      if (!this.seadEgressingCalled && allEgressing) {
        this.seadEgressingCalled = true;
        this.seadPhase = 'EGRESSING';
        if (totalLaunched > 0) {
          callouts.push({
            callsign: seadLead,
            text: `${seadLead} Winchester ${missile}, egressing west!`,
            spoken: `${seadLead}, Winchester ${missile}, egressing west!`,
            priority: 'normal',
          });
        } else {
          callouts.push({
            callsign: seadLead,
            text: `${seadLead} over target corridor — no active Soviet SAM emitters detected, egressing west.`,
            spoken: `${seadLead}, target corridor clear of SAM emitters, egressing west.`,
            priority: 'normal',
          });
        }
      }
    }

    const suppressLeftS = Math.max(eng.samDefense.activeSuppressionRemainingS(simTimeS), hasActiveSeadAlarm ? 30 : 0);

    // 3. Warn the player 20 s before SEAD suppression expires (if they are running late!)
    if (this.cfg.seadFlight && seadAlive && this.seadMagnumFired && !this.seadExpiringWarned && suppressLeftS > 0 && suppressLeftS <= 22 && !hasActiveSeadAlarm) {
      this.seadExpiringWarned = true;
      this.seadPhase = 'EGRESSING';
      const seadLead = this.cfg.seadFlight.callsign.split(' ')[0] + ' 1';
      callouts.push({
        callsign: seadLead,
        text: `${seadLead} — Soviet SAM radars coming back hot in 20 seconds!`,
        spoken: `${seadLead}, hostile radars coming back hot in twenty seconds!`,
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
