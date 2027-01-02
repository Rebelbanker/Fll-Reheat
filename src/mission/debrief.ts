// Pure sortie telemetry recorder, landing grader, and chronological battle timeline generator.
// Used for both Quick Start and Campaign debrief screens.

/** The most lines the debrief timeline holds. */
const MAX_ENTRIES = 160;

export type TimelineTag =
  | 'LAUNCH'
  | 'NAV'
  | 'WAR'
  | 'WPN'
  | 'HIT'
  | 'KILL'
  | 'WINGMAN'
  | 'THREAT'
  | 'DMG'
  | 'LANDING'
  | 'EJECT';

export interface TimelineEntry {
  timeS: number;
  tag: TimelineTag;
  text: string;
}

export type SortieEndReason = 'landed' | 'ejected' | 'crashed' | 'manual';

export type LandingGrade = 'GREASER' | 'GOOD' | 'FIRM' | 'HARD' | 'EJECTED' | 'CRASHED' | 'IN-FLIGHT RTB';

export interface SortieSummaryStats {
  aircraftName: string;
  loadoutName: string;
  missionTitle: string;
  durationS: number;
  endReason: SortieEndReason;
  landingGrade: LandingGrade;
  touchdownFpm: number | null;
  touchdownKt: number | null;
  landedAirfield: string | null;
  fuelStartKg: number;
  fuelEndKg: number;
  fuelRemainingPct: number;
  maxSpeedKt: number;
  missilesFired: number;
  bombsReleased: number;
  gunRoundsFired: number;
  weaponHits: number;
  accuracyPct: number | null;
  playerAirKills: number;
  playerNavalKills: number;
  playerGroundKills: number;
  wingmanKills: number;
  wingmanGroundKills: number;
  samThreats: number;
  navalHitsTaken: number;
  reconConfirmed: boolean;
  timeline: ReadonlyArray<TimelineEntry>;
  /** What hit the player and from where, one line each (empty if nothing did). */
  hitsTaken: ReadonlyArray<string>;
  /** What the player and the wingman destroyed, by name. */
  playerHits: ReadonlyArray<string>;
  wingmanHits: ReadonlyArray<string>;
  /** The wingman's weapons did damage that destroyed nothing. */
  wingmanDamaged: boolean;
}

/** Format mission elapsed seconds as `T+MM:SS`. */
export function formatMissionTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `T+${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
}

export function gradeLanding(sinkFpm: number): LandingGrade {
  const fpm = Math.abs(sinkFpm);
  if (fpm < 180) return 'GREASER';
  if (fpm < 360) return 'GOOD';
  if (fpm < 600) return 'FIRM';
  return 'HARD';
}

export class SortieLog {
  private readonly entries: TimelineEntry[] = [];
  private missilesFired = 0;
  private bombsReleased = 0;
  private gunRoundsFired = 0;
  private weaponHits = 0;
  private playerAirKills = 0;
  private playerNavalKills = 0;
  private playerGroundKills = 0;
  private wingmanKills = 0;
  private wingmanDamaged = false;
  private wingmanGroundKills = 0;
  private samThreats = 0;
  private navalHitsTaken = 0;
  private maxSpeedKt = 0;
  private touchdownFpm: number | null = null;
  private touchdownKt: number | null = null;
  private landedAirfield: string | null = null;
  private lastThreatAt = -1e9;
  private lastAaaHitAt = -1e9;

  constructor(
    readonly aircraftName: string,
    readonly loadoutName: string,
    readonly missionTitle: string,
    readonly fuelStartKg: number,
  ) {
    this.add(0, 'LAUNCH', `${aircraftName} airborne — ${missionTitle} (${loadoutName})`);
  }

  add(timeS: number, tag: TimelineTag, text: string): void {
    // A long flight keeps its last entries too: an old radio call or warning makes room, never a shot, a kill or the landing.
    if (this.entries.length >= MAX_ENTRIES) {
      const i = this.entries.findIndex((e) => e.tag === 'NAV' || e.tag === 'THREAT' || e.tag === 'WAR');
      if (i < 0 && tag !== 'LANDING' && tag !== 'EJECT' && tag !== 'DMG') return;
      this.entries.splice(i < 0 ? 1 : i, 1);
    }
    this.entries.push({ timeS: Math.max(0, timeS), tag, text });
  }

  private hitsTaken: string[] = [];
  private readonly playerHits: string[] = [];
  private readonly wingmanHits: string[] = [];

  recordHitsTaken(lines: ReadonlyArray<string>): void {
    this.hitsTaken = [...lines];
  }

  sampleFlight(speedKt: number): void {
    if (speedKt > this.maxSpeedKt) this.maxSpeedKt = speedKt;
  }

  recordMissileFired(timeS: number, weaponName: string, targetName?: string): void {
    this.missilesFired++;
    this.add(timeS, 'WPN', `Launched ${weaponName}${targetName ? ` at ${targetName}` : ''}`);
  }

  recordBombReleased(timeS: number, bombName: string, count = 1): void {
    this.bombsReleased += count;
    this.add(timeS, 'WPN', count > 1 ? `Released ${count}x ${bombName}` : `Released ${bombName}`);
  }

  recordGunRounds(rounds: number): void {
    this.gunRoundsFired += Math.max(0, rounds);
  }

  recordWeaponHit(timeS: number, summary: string): void {
    this.weaponHits++;
    this.add(timeS, 'HIT', summary);
  }

  recordPlayerKill(timeS: number, domain: 'air' | 'naval' | 'ground', targetName: string, cause: string): void {
    this.weaponHits++;
    if (domain === 'air') this.playerAirKills++;
    else if (domain === 'naval') this.playerNavalKills++;
    else this.playerGroundKills++;
    this.playerHits.push(targetName);
    this.add(timeS, 'KILL', `Destroyed ${targetName} (${cause})`);
  }

  recordWingmanDamage(timeS: number, callsign: string, targetName: string): void {
    this.wingmanDamaged = true;
    this.add(timeS, 'WINGMAN', `${callsign} damaged ${targetName}`);
  }

  recordWingmanKill(timeS: number, callsign: string, targetName: string, isAir = false): void {
    this.wingmanKills++;
    this.wingmanHits.push(targetName);
    if (!isAir) this.wingmanGroundKills++;
    this.add(timeS, 'WINGMAN', `${callsign} destroyed ${targetName}`);
  }

  recordSamThreat(timeS: number, text: string): void {
    if (timeS - this.lastThreatAt < 4) return;
    this.lastThreatAt = timeS;
    this.samThreats++;
    this.add(timeS, 'THREAT', text);
  }

  recordDamage(timeS: number, text: string, fromNavalGun = false): void {
    if (fromNavalGun) {
      this.navalHitsTaken++;
      if (timeS - this.lastAaaHitAt < 2.5) return;
      this.lastAaaHitAt = timeS;
    }
    this.add(timeS, 'DMG', text);
  }

  recordTouchdown(timeS: number, sinkFpm: number, speedKt: number, airfieldName: string): void {
    this.touchdownFpm = Math.round(Math.abs(sinkFpm));
    this.touchdownKt = Math.round(speedKt);
    this.landedAirfield = airfieldName;
    const grade = gradeLanding(sinkFpm);
    this.add(timeS, 'LANDING', `Recovered at ${airfieldName} — ${grade} (${this.touchdownFpm} fpm @ ${this.touchdownKt} kt)`);
  }

  recordEjection(timeS: number, altAglFt: number, navigatorLost = false): void {
    this.add(timeS, 'EJECT', `Pilot ejected safely at ${Math.round(altAglFt)} ft AGL — canopy deployed${navigatorLost ? '. The navigator was killed by the hit' : ''}`);
  }

  recordCrash(timeS: number, cause = 'Aircraft destroyed on impact'): void {
    this.add(timeS, 'DMG', cause);
  }

  finalize(
    durationS: number,
    fuelEndKg: number,
    endReason: SortieEndReason,
    reconConfirmed: boolean,
  ): SortieSummaryStats {
    const totalOrdnance = this.missilesFired + this.bombsReleased;
    const accuracyPct = totalOrdnance > 0
      ? Math.min(100, Math.round((this.weaponHits / totalOrdnance) * 100))
      : null;
    const landingGrade: LandingGrade = endReason === 'ejected'
      ? 'EJECTED'
      : endReason === 'crashed'
        ? 'CRASHED'
        : endReason === 'landed' && this.touchdownFpm !== null
          ? gradeLanding(this.touchdownFpm)
          : 'IN-FLIGHT RTB';
    return {
      aircraftName: this.aircraftName,
      loadoutName: this.loadoutName,
      missionTitle: this.missionTitle,
      durationS,
      endReason,
      landingGrade,
      touchdownFpm: this.touchdownFpm,
      touchdownKt: this.touchdownKt,
      landedAirfield: this.landedAirfield,
      fuelStartKg: this.fuelStartKg,
      fuelEndKg: Math.max(0, fuelEndKg),
      fuelRemainingPct: this.fuelStartKg > 0 ? Math.round((Math.max(0, fuelEndKg) / this.fuelStartKg) * 100) : 0,
      maxSpeedKt: Math.round(this.maxSpeedKt),
      missilesFired: this.missilesFired,
      bombsReleased: this.bombsReleased,
      gunRoundsFired: this.gunRoundsFired,
      weaponHits: this.weaponHits,
      accuracyPct,
      playerAirKills: this.playerAirKills,
      playerNavalKills: this.playerNavalKills,
      playerGroundKills: this.playerGroundKills,
      wingmanKills: this.wingmanKills,
      wingmanGroundKills: this.wingmanGroundKills,
      samThreats: this.samThreats,
      navalHitsTaken: this.navalHitsTaken,
      reconConfirmed,
      timeline: [...this.entries],
      hitsTaken: [...this.hitsTaken],
      playerHits: [...this.playerHits],
      wingmanHits: [...this.wingmanHits],
      wingmanDamaged: this.wingmanDamaged,
    };
  }
}
