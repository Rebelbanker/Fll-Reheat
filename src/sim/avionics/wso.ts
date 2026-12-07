import { DEG, clamp, dot, length, normalize, qRotateInv, sub, type Quat, type Vec3 } from '../vec';
import { K_OPTICAL, lineOfSight } from '../sensors/lineOfSight';
import { spotTimeS } from '../ai/senses';
import { daylightVisualFactor, visualSizeFactor, type SensorEnvironment } from '../sensors/observe';
import { transmission } from '../sensors/transmission';
import type { DecoyKind } from '../countermeasures';
import type { CarriedStore, WeaponClass, WeaponSpec } from '../weapons';
import { isTargetObscuredBySmoke, type GroundTarget } from '../combat/groundTargets';
import type { PlayerNavalRadarStatus } from '../combat/navalRadar';
import type { AirborneRadar, RadarContact } from './radar';
import type { RwrSystem } from './rwr';

// Fully automatic AI Backseat WSO (TSR-2 GR.2 / GR.3A) & RIO (F-4J Phantom II) director (pure sim, deterministic).
// Performs backseat duties automatically without requiring the pilot to toggle tasks on/off, communicating via
// concise Cold War cockpit brevity callouts (both visual popup & intercom speech):
//  - TSR-2 GR.2  (RAF WSO): Blue Vixen radar, TIALD pod, Sky Shadow ECM, auto-lase, auto bomb-bay doors, target handoff.
//  - TSR-2 GR.3A (RAF WSO): Ferranti Nav-Attack radar, Recon/TIALD pod, ALQ-101 ECM, internal bay & maritime strike.
//  - F-4J Phantom (USN/USMC RIO): AN/AWG-10 radar, BVR Sparrow/Sky Flash STT lock & gimbal guard, bandit BRA & check-six.

export type PodMode = 'NONE' | 'STBY' | 'TRACK' | 'MASKED' | 'CLOUD' | 'NIGHT';

export type WsoCalloutPriority = 'normal' | 'urgent';

/** Radio traffic category used by the "Voice Traffic" filter so pilots can mute unnecessary ambient chatter/ATC while keeping combat warnings. */
export type WsoCalloutCategory = 'critical' | 'tactical' | 'chatter' | 'atc';

export interface WsoCallout {
  callsign: string;
  /** Concise text shown in the cockpit crew comms popup (without callsign prefix). */
  text: string;
  /** Natural spoken phrasing for Web Speech cockpit intercom synthesis. */
  spoken: string;
  priority: WsoCalloutPriority;
  /** Optional traffic class: 'chatter' & 'atc' are muted when "Essential Voice Only" is enabled. */
  category?: WsoCalloutCategory;
}

export type WsoOrder =
  | 'acquireThreat'
  | 'lockBandit'
  | 'cycleBandit'
  | 'nextGroundTarget'
  | 'slewDesignated'
  | 'toggleAutoDefend'
  | 'toggleAutoLase'
  | 'toggleAutoBay'
  | 'cycleRadarMode'
  | 'radarAir'
  | 'radarSea'
  | 'radarGround'
  | 'toggleEcm'
  | 'status';

export interface WsoProfile {
  aircraftId: string;
  callsign: 'WSO' | 'RIO' | 'GCI';
  accent: 'en-GB' | 'en-US';
  menuTitle: string;
  radarName: string;
  ecmName: string;
  tialdLabel: string;
  hasBombBay: boolean;
  primaryRole: 'strike' | 'intercept';
}

export function wsoProfileFor(aircraftId?: string | null): WsoProfile {
  if (aircraftId === 'f-4j') {
    return {
      aircraftId: 'f-4j',
      callsign: 'RIO',
      accent: 'en-US',
      menuTitle: 'RIO · F-4J PHANTOM II (AN/AWG-10)',
      radarName: 'AN/AWG-10',
      ecmName: 'ALQ-101',
      tialdLabel: 'PAVE SPIKE',
      hasBombBay: false,
      primaryRole: 'intercept',
    };
  }
  if (aircraftId === 'lightning-f6') {
    return {
      aircraftId: 'lightning-f6',
      callsign: 'GCI',
      accent: 'en-GB',
      menuTitle: 'RAF GCI · LIGHTNING F.6 (AI.23B AIRPASS)',
      radarName: 'AI.23B Airpass',
      ecmName: 'ECM',
      tialdLabel: 'NONE',
      hasBombBay: false,
      primaryRole: 'intercept',
    };
  }
  return {
    aircraftId: aircraftId ?? 'tsr2',
    callsign: 'WSO',
    accent: 'en-GB',
    menuTitle: 'WSO · TSR-2 GR.2 NAV-ATTACK',
    radarName: 'Blue Vixen',
    ecmName: 'Sky Shadow',
    tialdLabel: 'TIALD',
    hasBombBay: true,
    primaryRole: 'strike',
  };
}

export interface WsoPodStatus {
  callsign: 'WSO' | 'RIO' | 'GCI';
  podName: string;
  hasPod: boolean;
  mode: PodMode;
  targetUid: string | null;
  targetName: string | null;
  targetPos: Vec3 | null;
  slantRangeM: number;
  azDeg: number;
  elDeg: number;
  autoLase: boolean;
  autoDefend: boolean;
  autoBay: boolean;
  laserOn: boolean;
  laserReason: string;
  /** Ready-to-shoot lock state for the current standoff A/G weapon (AGM-65D / ALARM / Sea Eagle / Paveway). */
  weaponLock: {
    weaponClass: string | null;
    locked: boolean;
    targetUid: string | null;
    targetName: string | null;
    cueText: string;
  };
}

export interface WsoHost {
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  /** Sun elevation above horizon (degrees) for Pave Spike daylight-only check. */
  sunElevDeg?: number;
  weightOnWheels?: boolean;
  fuelKg?: number;
  fuelCapacityKg?: number;
  /** Player reheat [0..1] so WSO warns to cut burners on IR missile threats. */
  reheat?: number;
}

export interface WsoAirThreat {
  id: string;
  name: string;
  pos: Vec3;
  vel: Vec3;
  inReheat?: boolean;
  visualAreaM2?: number;
}

export interface WsoIncomingMissile {
  id: string;
  name: string;
  pos: Vec3;
  kind?: 'sam' | 'aam-sarh' | 'aam-ir';
}

const NM_M = 1852;
const FT_PER_M = 3.28084;

function clockFromDeg(deg: number): string {
  const n = Math.round((((deg % 360) + 360) % 360) / 30) % 12;
  return `${n === 0 ? 12 : n} o'clock`;
}

function milesText(rangeM: number): string {
  const nm = rangeM / NM_M;
  if (nm < 1.0) return `${Math.max(0.2, nm).toFixed(1)} miles`;
  const r = Math.round(nm);
  return r === 1 ? '1 mile' : `${r} miles`;
}

/** Authentic 1986 NATO hostile altitude brevity (never "Angels", which is friendly-only!). */
function hostileAltStr(altM: number): string {
  const ft = Math.max(0, altM * FT_PER_M);
  if (ft <= 450) return 'on the deck';
  if (ft <= 1500) return 'low';
  const k = Math.max(2, Math.round(ft / 1000));
  return `${k},000 ft`;
}

function toSpoken(text: string): string {
  return text
    .replace(/\bSAM\b/g, 'Sam')
    .replace(/\bSTT\b/g, 'single target track')
    .replace(/\bTWS\b/g, 'track while scan')
    .replace(/\bGMTI\b/g, 'ground search')
    .replace(/\bRWR\b/g, 'R W R')
    .replace(/\bECM\b/g, 'E C M')
    .replace(/\bRTB\b/g, 'return to base')
    .replace(/\bLGB\b/g, 'laser guided bomb')
    .replace(/\bTIALD\b/g, 'tye-ald')
    .replace(/\bNM\b/g, 'miles')
    .replace(/·/g, ',')
    .replace(/—/g, ',');
}

function relBearingAndRange(host: WsoHost, pos: Vec3): { rangeM: number; relBearingDeg: number; azDeg: number; elDeg: number } {
  const d = sub(pos, host.pos);
  const rangeM = length(d);
  if (rangeM < 1e-3) return { rangeM: 0, relBearingDeg: 0, azDeg: 0, elDeg: 0 };
  const body = qRotateInv(host.q, normalize(d));
  const azDeg = Math.atan2(body.y, body.x) / DEG;
  const elDeg = Math.atan2(-body.z, Math.hypot(body.x, body.y)) / DEG;
  return { rangeM, relBearingDeg: azDeg, azDeg, elDeg };
}

function pickPriorityGroundTarget(
  hostPos: Vec3,
  ground: ReadonlyArray<GroundTarget>,
  weaponClass: string | null,
  excludeUid: string | null = null,
): GroundTarget | null {
  // For anti-ship missiles (Sea Eagle), strictly prioritize live hostile warships over land targets.
  const hasLiveShips = weaponClass === 'ashm' && ground.some((g) => !g.destroyed && g.uid !== excludeUid && g.type.faction !== 'nato' && g.type.kind === 'ship');
  let best: GroundTarget | null = null;
  let bestScore = Infinity;
  for (const g of ground) {
    if (g.destroyed || g.uid === excludeUid || g.type.faction === 'nato' || g.type.scoring) continue;
    if (hasLiveShips && g.type.kind !== 'ship') continue;
    const dist = length(sub(g.pos, hostPos));
    let bias = 1.0;
    if (weaponClass === 'agm-arm' && (g.type.kind === 'sam' || g.type.kind === 'radar')) bias = 0.25;
    else if (weaponClass === 'ashm' && g.type.kind === 'ship') bias = 0.20;
    else if (g.type.kind === 'sam' || g.type.kind === 'radar') bias = 0.65;
    if (g.burning || g.withdrawing) bias *= 2.5; // prefer active combat-effective threats over burning withdrawing hulls
    const score = dist * bias;
    if (score < bestScore) {
      bestScore = score;
      best = g;
    }
  }
  return best;
}

function pickPriorityBandit(contacts: ReadonlyArray<RadarContact>): RadarContact | null {
  let best: RadarContact | null = null;
  let bestScore = Infinity;
  for (const c of contacts) {
    if (c.kind !== 'air') continue;
    const hotFactor = c.closingMs > 40 ? 0.75 : 1.0;
    const azPenalty = 1 + Math.abs(c.azDeg) / 90;
    const score = c.rangeM * hotFactor * azPenalty;
    if (score < bestScore) {
      bestScore = score;
      best = c;
    }
  }
  return best;
}

export class WsoDirector {
  readonly profile: WsoProfile;
  autoLase = true;
  autoDefend = true;
  autoBay: boolean;
  status: WsoPodStatus;

  private callouts: WsoCallout[] = [];
  private cooldowns = new Map<string, number>();
  private lastSpikeId = '';
  private warnedSamIds = new Set<string>();
  private announcedBandits = new Set<string>();
  private lastDesignatedUid: string | null = null;
  private lastDesignatedWasAlive = false;
  private ip10CalledUid: string | null = null;
  private ip3CalledUid: string | null = null;
  private wsoOpenedBay = false;
  private chaffCooldownS = 0;
  private flareCooldownS = 0;
  private bingoStage: 0 | 1 | 2 = 0;
  private lastAutoRadarKey = '';
  private wasNavalTracked = false;
  private wasCapAlerted = false;
  private wasNavalDistracted = false;
  private simTimeS = 0;
  private spikeLaunchS = 0;
  private readonly sightings = new Map<string, { sinceS: number; lastS: number }>();

  constructor(aircraftId?: string | null) {
    this.profile = wsoProfileFor(aircraftId);
    this.autoBay = this.profile.hasBombBay;
    this.status = {
      callsign: this.profile.callsign,
      podName: 'NO POD',
      hasPod: false,
      mode: 'NONE',
      targetUid: null,
      targetName: null,
      targetPos: null,
      slantRangeM: 0,
      azDeg: 0,
      elDeg: 0,
      autoLase: this.autoLase,
      autoDefend: this.autoDefend,
      autoBay: this.autoBay,
      laserOn: false,
      laserReason: 'NO POD',
      weaponLock: { weaponClass: null, locked: false, targetUid: null, targetName: null, cueText: '' },
    };
  }

  /** Pull pending structured crew callouts for intercom audio + text popup. */
  drainCallouts(): WsoCallout[] {
    if (this.callouts.length === 0) return [];
    const out = [...this.callouts];
    this.callouts.length = 0;
    return out;
  }

  /** Pull pending formatted crew callout strings (legacy helper & test compatibility). */
  drainMessages(): string[] {
    return this.drainCallouts().map((c) => `${c.callsign}: ${c.text}`);
  }

  private say(text: string, key?: string, minIntervalS = 6.0, priority: WsoCalloutPriority = 'normal'): void {
    if (key) {
      const readyAt = this.cooldowns.get(key) ?? -1e9;
      if (this.simTimeS < readyAt) return;
      this.cooldowns.set(key, this.simTimeS + minIntervalS);
    }
    this.callouts.push({
      callsign: this.profile.callsign,
      text,
      spoken: toSpoken(text),
      priority,
    });
  }

  /** Weapon-release brevity calls ("Bombs away!", "Fox One!", "Fox Two!", "Magnum!", "Rifle!", "Bruiser!"). */
  notifyWeaponRelease(weaponClass: WeaponClass, weaponName?: string): void {
    if (weaponClass === 'lgb') {
      this.say('Bombs away — lasing target!', 'rel:bomb', 2.5);
    } else if (weaponClass === 'bomb' || weaponClass === 'bomb-retarded' || weaponClass === 'cluster') {
      this.say('Bombs away!', 'rel:bomb', 2.5);
    } else if (weaponClass === 'aam-ir') {
      this.say('Fox Two!', 'rel:fox2', 2.0);
    } else if (weaponClass === 'aam-sarh') {
      this.say('Fox One — holding lock!', 'rel:fox1', 2.0);
    } else if (weaponClass === 'agm-arm') {
      this.say('Magnum! Anti-radiation missile away!', 'rel:arm', 2.5);
    } else if (weaponClass === 'agm-tv') {
      this.say('Rifle! Maverick away!', 'rel:mav', 2.5);
    } else if (weaponClass === 'ashm') {
      this.say('Bruiser! Sea Eagle away!', 'rel:ashm', 2.5);
    } else if (weaponName) {
      this.say(`${weaponName} away!`, 'rel:other', 2.5);
    }
  }

  /** Mark an incoming missile ID as already announced (prevents duplicate launch speech from event router + WSO tick). */
  markMissileWarned(missileId: string): void {
    this.warnedSamIds.add(missileId);
  }

  /** Call out a confirmed air-to-air kill. */
  notifyAirKill(targetName: string): void {
    this.say(`Splash one! ${targetName} going down!`, `kill:air:${targetName}`, 3.0);
  }

  /** Call out a confirmed ground/ship kill (deduplicated with automatic target handoff). */
  notifyGroundKill(uid: string, targetName: string): void {
    this.say(`Shack! ${targetName} destroyed!`, `kill:gnd:${uid}`, 4.0);
  }

  /** Acknowledge pilot HUD-boresight target cue and immediately slew pod tracking state. */
  notifyTargetCued(targetName: string, rangeM: number, hasPod: boolean): void {
    this.status.targetName = targetName;
    this.status.slantRangeM = rangeM;
    if (hasPod || this.status.hasPod) this.status.mode = 'TRACK';
    const msg = hasPod || this.status.hasPod
      ? `Tally ${targetName}, ${milesText(rangeM)} — slewing ${this.profile.tialdLabel}, cleared hot.`
      : `Target cued — ${targetName}, ${milesText(rangeM)}.`;
    this.say(msg, 'cue', 1.5, 'normal');
  }

  /** Find a targeting pod (TIALD or Pave Spike) among carried stores. */
  targetingPod(stores: ReadonlyArray<CarriedStore>): WeaponSpec | null {
    for (const s of stores) {
      if (s.weapon.class === 'pod' && s.weapon.pod && !s.weapon.pod.ecmDb) return s.weapon;
    }
    return null;
  }

  /** Execute a tactical order from the Tab menu (optional — WSO already works automatically). */
  executeOrder(
    order: WsoOrder,
    ctx: {
      stores: ReadonlyArray<CarriedStore>;
      ground: ReadonlyArray<GroundTarget>;
      radar: AirborneRadar;
      rwr: RwrSystem;
      designateGround: (uid: string) => void;
      hostPos?: Vec3;
      designatedUid?: string | null;
      selectedAgWeaponClass?: string | null;
      setBayDoor?: (cmd: 'open' | 'closed') => void;
    },
  ): string {
    const p = this.profile;
    const reply = (msg: string) => {
      this.say(msg);
      return `${p.callsign}: ${msg}`;
    };

    switch (order) {
      case 'acquireThreat': {
        const em = ctx.rwr.primaryEmitter();
        if (em) {
          ctx.designateGround(em.id);
          return reply(`Slewing to ${em.name}, ${clockFromDeg(em.relBearingDeg)}, ${milesText(em.rangeM)}.`);
        }
        const hostPos = ctx.hostPos ?? { x: 0, y: 0, z: 0 };
        const liveSam = pickPriorityGroundTarget(hostPos, ctx.ground, 'agm-arm');
        if (liveSam && (liveSam.type.kind === 'sam' || liveSam.type.kind === 'radar' || liveSam.type.kind === 'spaag')) {
          ctx.designateGround(liveSam.uid);
          return reply(`No active spikes — targeting ${liveSam.type.name}.`);
        }
        return reply('No hostile SAM or radar threats found.');
      }
      case 'lockBandit': {
        if (ctx.radar.mode === 'OFF' || ctx.radar.mode === 'SEA' || ctx.radar.mode === 'GMTI') {
          ctx.radar.setMode('TWS');
        }
        const best = pickPriorityBandit(ctx.radar.contacts);
        if (!best) {
          return reply(`${p.radarName} in TWS — no air contacts in cone yet.`);
        }
        ctx.radar.selectedId = best.id;
        ctx.radar.lockSelected();
        return reply(`Locked ${best.name} STT — ${milesText(best.rangeM)}, ${hostileAltStr(best.altitudeM)}!`);
      }
      case 'cycleBandit': {
        if (ctx.radar.mode === 'OFF' || ctx.radar.mode === 'SEA' || ctx.radar.mode === 'GMTI') {
          ctx.radar.setMode('TWS');
        }
        const airOnly = ctx.radar.contacts.filter((c) => c.kind === 'air');
        if (airOnly.length === 0) return reply(`${p.radarName} — no air contacts to cycle.`);
        const curIdx = airOnly.findIndex((c) => c.id === ctx.radar.selectedId);
        const next = airOnly[(curIdx + 1) % airOnly.length]!;
        ctx.radar.selectedId = next.id;
        if (ctx.radar.mode === 'STT') ctx.radar.lockSelected();
        return reply(`Stepped to ${next.name}, ${milesText(next.rangeM)}, ${hostileAltStr(next.altitudeM)}.`);
      }
      case 'nextGroundTarget': {
        const hostPos = ctx.hostPos ?? { x: 0, y: 0, z: 0 };
        const next = pickPriorityGroundTarget(hostPos, ctx.ground, ctx.selectedAgWeaponClass ?? null, ctx.designatedUid ?? this.status.targetUid);
        if (!next) return reply('No remaining hostile ground or sea targets.');
        ctx.designateGround(next.uid);
        const rng = length(sub(next.pos, hostPos));
        return reply(`Target shifted to ${next.type.name}, ${milesText(rng)}.`);
      }
      case 'slewDesignated': {
        if (this.status.targetName) {
          return reply(`Pod slaved on ${this.status.targetName}, ${milesText(this.status.slantRangeM)}.`);
        }
        const hostPos = ctx.hostPos ?? { x: 0, y: 0, z: 0 };
        const pick = pickPriorityGroundTarget(hostPos, ctx.ground, ctx.selectedAgWeaponClass ?? null);
        if (pick) {
          ctx.designateGround(pick.uid);
          const rng = length(sub(pick.pos, hostPos));
          return reply(`Picked ${pick.type.name}, ${milesText(rng)} — slewing pod.`);
        }
        return reply('No ground target designated.');
      }
      case 'toggleAutoDefend': {
        this.autoDefend = !this.autoDefend;
        this.status.autoDefend = this.autoDefend;
        return reply(this.autoDefend ? 'Auto-Defense ON.' : 'Auto-Defense STANDBY.');
      }
      case 'toggleAutoLase': {
        this.autoLase = !this.autoLase;
        this.status.autoLase = this.autoLase;
        return reply(this.autoLase ? 'Auto-lase ON.' : 'Auto-lase STANDBY.');
      }
      case 'toggleAutoBay': {
        if (!p.hasBombBay) return reply('No internal bomb bay on this airframe.');
        this.autoBay = !this.autoBay;
        this.status.autoBay = this.autoBay;
        if (!this.autoBay && this.wsoOpenedBay) {
          ctx.setBayDoor?.('closed');
          this.wsoOpenedBay = false;
        }
        return reply(this.autoBay ? 'Auto Bomb-Bay ON.' : 'Auto Bomb-Bay MANUAL.');
      }
      case 'cycleRadarMode': {
        const orderModes: Array<'TWS' | 'SEA' | 'GMTI'> = ['TWS', 'SEA', 'GMTI'];
        const cur = ctx.radar.mode === 'SEA' ? 1 : ctx.radar.mode === 'GMTI' ? 2 : 0;
        const next = orderModes[(cur + 1) % orderModes.length]!;
        ctx.radar.setMode(next);
        const desc = next === 'TWS' ? 'Air-to-Air TWS' : next === 'SEA' ? 'SEA maritime search' : 'GMTI ground search';
        return reply(`${p.radarName} in ${desc}.`);
      }
      case 'radarAir': {
        ctx.radar.setMode('TWS');
        return reply(`${p.radarName} in Air-to-Air TWS.`);
      }
      case 'radarSea': {
        ctx.radar.setMode('SEA');
        return reply(`${p.radarName} in SEA maritime search.`);
      }
      case 'radarGround': {
        ctx.radar.setMode('GMTI');
        return reply(`${p.radarName} in GMTI ground search.`);
      }
      case 'toggleEcm': {
        const res = ctx.rwr.toggleEcm(ctx.stores, p.ecmName);
        return reply(res.message);
      }
      case 'status': {
        const ecm = ctx.rwr.ecmOn ? `${p.ecmName} ON` : `${p.ecmName} STBY`;
        const pod = this.status.hasPod ? `${this.status.podName} ${this.status.mode}` : 'No pod';
        const airCount = ctx.radar.contacts.filter((c) => c.kind === 'air').length;
        return reply(`${pod} · ${p.radarName} ${ctx.radar.mode} (${airCount} air) · ${ecm} · ${ctx.rwr.threats.length} RWR.`);
      }
    }
  }

  /** Step fully automatic WSO / RIO pod tracking, laser designation, BVR STT, auto-defense, bomb-bay assist, and comms. */
  step(
    dt: number,
    host: WsoHost,
    opts: {
      stores: ReadonlyArray<CarriedStore>;
      ground: ReadonlyArray<GroundTarget>;
      designatedUid: string | null;
      selectedAgWeapon: WeaponSpec | null;
      lgbInFlight: boolean;
      radar: AirborneRadar;
      rwr: RwrSystem;
      env: SensorEnvironment;
      airThreats?: ReadonlyArray<WsoAirThreat>;
      incomingSams?: ReadonlyArray<WsoIncomingMissile>;
      /** Live Soviet shipborne air-search radar status on the player's jet. */
      navalRadar?: PlayerNavalRadarStatus;
      /** Number of hostile CAP fighters currently alerted & vectored by Soviet shipborne GCI. */
      capAlertedCount?: number;
      selectedAaWeapon?: WeaponSpec | null;
      sarhInFlight?: boolean;
      masterArm?: boolean;
      bayCommand?: 'open' | 'closed';
      bayBombsLeft?: number;
      setBayDoor?: (cmd: 'open' | 'closed') => void;
      designateGround?: (uid: string) => void;
      dispense?: (kind: DecoyKind) => boolean;
      /** How long the back-seater takes to react, s (the difficulty sets it; 0 is instant). */
      crewReactionS?: number;
      /** Share of the full time to pick up an aircraft by eye (0: at once). */
      crewSpotFactor?: number;
    },
  ): WsoPodStatus {
    this.simTimeS += dt;
    if (this.chaffCooldownS > 0) this.chaffCooldownS = Math.max(0, this.chaffCooldownS - dt);
    if (this.flareCooldownS > 0) this.flareCooldownS = Math.max(0, this.flareCooldownS - dt);

    const p = this.profile;
    const airborne = !host.weightOnWheels;

    // 0. Smart automatic radar mode selection matching the pilot's active weapon when airborne
    if (airborne && opts.radar.mode !== 'OFF') {
      const agClass = opts.selectedAgWeapon?.class ?? null;
      const aaClass = opts.selectedAaWeapon?.class ?? null;
      const desiredKey = agClass === 'ashm' ? 'SEA' : aaClass === 'aam-sarh' ? 'TWS' : '';
      if (desiredKey && desiredKey !== this.lastAutoRadarKey) {
        this.lastAutoRadarKey = desiredKey;
        if (desiredKey === 'SEA' && opts.radar.mode !== 'SEA') {
          opts.radar.setMode('SEA');
          // Sea Eagle reaches 60 NM (110 km) — step SEA radar scope to at least 80 NM so surface fleets appear immediately.
          if (opts.radar.rangeIndex < 3) opts.radar.rangeIndex = 3;
          this.say(`${p.radarName} in sea search for Sea Eagle.`, 'auto-rdr-sea', 15.0);
        } else if (desiredKey === 'TWS' && (opts.radar.mode === 'SEA' || opts.radar.mode === 'GMTI')) {
          opts.radar.setMode('TWS');
          this.say(`${p.radarName} in air-to-air.`, 'auto-rdr-tws', 15.0);
        }
      }
    }

    // 1. Incoming SAM & Hostile AAM launch warnings, break calls, Auto-ECM, and Auto-Chaff / Auto-Flare defense
    const activeSams = opts.incomingSams ?? [];
    let closestRadarDist = Infinity;
    let closestRadar: WsoIncomingMissile | null = null;
    let closestIrDist = Infinity;
    let closestIr: WsoIncomingMissile | null = null;
    for (const m of activeSams) {
      const d = length(sub(m.pos, host.pos));
      if (m.kind === 'aam-ir') {
        // 1986 jets have zero IR missile approach warners: WSO/RIO can only spot an IR missile plume visually!
        const losOpt = !opts.env.los || lineOfSight(opts.env.los, host.pos, m.pos, { k: K_OPTICAL }).clear;
        const visT = transmission(opts.env.air, host.pos, m.pos, 'visible').t;
        const sunZ = host.sunElevDeg !== undefined ? Math.sin(host.sunElevDeg * DEG) : opts.env.sunDir.z;
        const dayF = daylightVisualFactor(sunZ, true);
        if (!losOpt || visT < 0.18 || d > 6_500 * Math.max(0.5, dayF) * Math.sqrt(visT)) continue;
        if (d < closestIrDist) {
          closestIrDist = d;
          closestIr = m;
        }
      } else if (d < closestRadarDist) {
        closestRadarDist = d;
        closestRadar = m;
      }
      if (!this.warnedSamIds.has(m.id)) {
        this.warnedSamIds.add(m.id);
        const rel = relBearingAndRange(host, m.pos);
        const breakDir = rel.relBearingDeg >= 0 ? 'break left' : 'break right';
        if (m.kind === 'aam-ir') {
          const flareNote = this.autoDefend ? ', flares out!' : '!';
          const cutNote = (host.reheat ?? 0) > 0.15 ? 'cut reheat, ' : '';
          this.say(
            `Missile launch! ${m.name}, ${clockFromDeg(rel.relBearingDeg)}, ${milesText(rel.rangeM)} — ${cutNote}${breakDir}${flareNote}`,
            `aam:${m.id}`,
            3.0,
            'urgent',
          );
        } else if (m.kind === 'aam-sarh') {
          const chaffNote = this.autoDefend ? ', chaff out!' : '!';
          this.say(
            `Fox One threat! ${m.name}, ${clockFromDeg(rel.relBearingDeg)}, ${milesText(rel.rangeM)} — notch & ${breakDir}${chaffNote}`,
            `aam:${m.id}`,
            3.0,
            'urgent',
          );
        } else {
          const chaffNote = this.autoDefend ? ', chaff out!' : '!';
          this.say(
            `SAM launch! ${clockFromDeg(rel.relBearingDeg)}, ${milesText(rel.rangeM)} — ${breakDir}${chaffNote}`,
            `sam:${m.id}`,
            3.0,
            'urgent',
          );
        }
      }
    }
    if (this.warnedSamIds.size > 0 && activeSams.length === 0) this.warnedSamIds.clear();

    const spike = opts.rwr.primaryThreat ? opts.rwr.primaryThreat() : opts.rwr.primaryEmitter();
    this.spikeLaunchS = spike?.level === 'launch' ? this.spikeLaunchS + dt : 0;
    const launchHeard = spike?.level === 'launch' && this.spikeLaunchS >= (opts.crewReactionS ?? 0);
    if (spike && (spike.level === 'launch' || spike.level === 'lock')) {
      if (this.autoDefend && airborne && opts.rwr.ensureEcmOn(opts.stores)) {
        this.say(`${p.ecmName} ECM on — jamming ${spike.name}`, 'auto-ecm', 12.0);
      }
      if (launchHeard && activeSams.length === 0) {
        const breakDir = spike.relBearingDeg >= 0 ? 'break left' : 'break right';
        const prefix = spike.isEmitter ? 'SAM launch!' : 'Missile launch!';
        this.say(
          `${prefix} ${spike.name}, ${clockFromDeg(spike.relBearingDeg)}, ${milesText(spike.rangeM)} — ${breakDir}!`,
          `launch:${spike.id}`,
          5.0,
          'urgent',
        );
      } else if (spike.level === 'lock' && spike.id !== this.lastSpikeId) {
        this.lastSpikeId = spike.id;
        this.say(
          `Spike! ${spike.name}, ${clockFromDeg(spike.relBearingDeg)}, ${milesText(spike.rangeM)}`,
          `spike:${spike.id}`,
          6.0,
          'urgent',
        );
      }
    } else if (!spike) {
      this.lastSpikeId = '';
    }

    if (this.autoDefend && airborne && opts.dispense && this.chaffCooldownS <= 0) {
      const radarThreatRange = closestRadar?.kind === 'aam-sarh' ? 12_500 : 7_500;
      if ((closestRadar && closestRadarDist < radarThreatRange) || (spike && launchHeard && spike.rangeM < 12_500)) {
        if (opts.dispense('chaff')) {
          this.chaffCooldownS = 1.4;
        }
      }
    }
    if (this.autoDefend && airborne && opts.dispense && this.flareCooldownS <= 0 && closestIr && closestIrDist < 5_000) {
      if (opts.dispense('flare')) {
        this.flareCooldownS = 1.2;
      }
    }

    // 1b. Soviet Shipborne Radar Painting & Carrier CAP GCI Vector Warnings
    const nr = opts.navalRadar;
    const capAlerted = (opts.capAlertedCount ?? 0) > 0;
    if (airborne && nr) {
      if (nr.tracked && capAlerted && !this.wasCapAlerted) {
        const ship = nr.detectingShipName ?? 'Soviet warship';
        const radar = nr.radarName ?? 'shipboard search radar';
        const rng = Number.isFinite(nr.rangeM) ? `, ${milesText(nr.rangeM)}` : '';
        this.say(
          `${ship} ${radar} painting us${rng} — carrier CAP vectoring to intercept! Drop low or push speed!`,
          'naval-gci-cap',
          28.0,
          'urgent',
        );
      } else if (nr.detected && nr.tracked && !this.wasNavalTracked) {
        const ship = nr.detectingShipName ?? 'Soviet warship';
        const radar = nr.radarName ?? 'shipboard search radar';
        const rng = Number.isFinite(nr.rangeM) ? `, ${milesText(nr.rangeM)}` : '';
        this.say(
          `Painted by ${ship} ${radar}${rng} — recommend drop below radar horizon or terrain mask.`,
          'naval-gci-paint',
          35.0,
        );
      } else if (!nr.detected && nr.bestBlockedBy === 'distracted' && !this.wasNavalDistracted) {
        this.say(
          'Soviet radar fixated on high cover — we\'re masked low!',
          'naval-distracted',
          35.0,
        );
      } else if (!nr.tracked && this.wasNavalTracked && nr.activeRadarShips > 0) {
        const why = nr.bestBlockedBy === 'terrain'
          ? 'terrain masked'
          : nr.bestBlockedBy === 'horizon'
            ? 'below radar horizon'
            : nr.bestBlockedBy === 'clutter' || nr.bestBlockedBy === 'notch'
              ? 'lost in clutter'
              : 'clear of coverage';
        this.say(`Broke Soviet shipboard radar track — ${why}.`, 'naval-gci-clear', 25.0);
      }
      this.wasNavalTracked = nr.tracked;
      this.wasCapAlerted = nr.tracked && capAlerted;
      this.wasNavalDistracted = !nr.detected && nr.bestBlockedBy === 'distracted';
    }

    // 2. Air-to-Air RIO / WSO Duties: Bandit BRA callouts, Check-Six, Auto-STT for BVR SARH, Gimbal Guard
    const airContacts = opts.radar.contacts.filter((c) => c.kind === 'air');
    const hotBandit = pickPriorityBandit(airContacts);
    if (hotBandit && !this.announcedBandits.has(hotBandit.id) && hotBandit.rangeM < 75_000) {
      this.announcedBandits.add(hotBandit.id);
      const aspect = hotBandit.closingMs > 60 ? ', hot' : '';
      this.say(
        `Bandit, ${clockFromDeg(hotBandit.azDeg)}, ${milesText(hotBandit.rangeM)}, ${hostileAltStr(hotBandit.altitudeM)}${aspect}`,
        `bandit:${hotBandit.id}`,
        14.0,
      );
    }

    // Visual / close bandit callouts (respecting optical LOS, cloud/rain, twilight/night, target size,
    // look-down ground camo, and cockpit rear-window visibility limits)
    if (airborne && opts.airThreats && opts.airThreats.length > 0) {
      const sunZ = host.sunElevDeg !== undefined ? Math.sin(host.sunElevDeg * DEG) : opts.env.sunDir.z;
      for (const b of opts.airThreats) {
        const rel = relBearingAndRange(host, b.pos);
        const absBrg = Math.abs(rel.relBearingDeg);
        const isRear = absBrg > 115;
        const baseCap = isRear ? (p.aircraftId === 'tsr2' ? 4_500 : 7_500) : 11_500;
        if (rel.rangeM >= baseCap * 1.85) continue;
        if (opts.env.los && !lineOfSight(opts.env.los, host.pos, b.pos, { k: K_OPTICAL }).clear) continue;
        const visT = transmission(opts.env.air, host.pos, b.pos, 'visible').t;
        if (visT < 0.12) continue;
        const bExt = b as { inReheat?: boolean; visualAreaM2?: number };
        const dayF = daylightVisualFactor(sunZ, Boolean(bExt.inReheat));
        const sizeF = visualSizeFactor(bExt.visualAreaM2);
        const gnd = opts.env.los ? Math.max(0, opts.env.los.heightAt(b.pos.x, b.pos.y)) : 0;
        const bAgl = Math.max(0, b.pos.z - gnd);
        const lookDownCamo = rel.elDeg < -4 && bAgl < 650 ? (bExt.inReheat ? 0.55 : 0.35) : 1.0;
        const effMax = baseCap * Math.sqrt(visT) * dayF * sizeF * lookDownCamo;
        if (rel.rangeM > effMax) continue;

        // Eyes take a moment: longer the nearer to the limit of what can be seen.
        const needS = spotTimeS(rel.rangeM, effMax) * (opts.crewSpotFactor ?? 0);
        let seen = this.sightings.get(b.id);
        if (!seen || this.simTimeS - seen.lastS > 1.5) this.sightings.set(b.id, (seen = { sinceS: this.simTimeS, lastS: this.simTimeS }));
        seen.lastS = this.simTimeS;
        if (this.simTimeS - seen.sinceS < needS - 1e-9) continue;

        if (isRear) {
          this.say(
            `Check six! Bandit, ${clockFromDeg(rel.relBearingDeg)}, ${milesText(rel.rangeM)} — break!`,
            `six:${b.id}`,
            9.0,
            'urgent',
          );
          if (this.autoDefend && opts.dispense && rel.rangeM < 3_500 && this.flareCooldownS <= 0) {
            if (opts.dispense('flare')) this.flareCooldownS = 1.6;
          }
          break;
        } else if (!this.announcedBandits.has(b.id)) {
          this.announcedBandits.add(b.id);
          this.say(
            `Bandit, ${clockFromDeg(rel.relBearingDeg)}, ${milesText(rel.rangeM)}, ${hostileAltStr(b.pos.z)}`,
            `visbandit:${b.id}`,
            12.0,
          );
          break;
        }
      }
    }

    // Auto-STT acquisition when BVR radar missile is selected and a bandit enters 28 NM inside cone
    if (
      airborne &&
      opts.selectedAaWeapon?.class === 'aam-sarh' &&
      opts.radar.mode !== 'OFF' &&
      opts.radar.mode !== 'STT' &&
      hotBandit &&
      hotBandit.rangeM <= 52_000 &&
      Math.abs(hotBandit.azDeg) <= 50
    ) {
      opts.radar.selectedId = hotBandit.id;
      opts.radar.lockSelected();
      this.say(
        `Locked ${hotBandit.name} STT, ${milesText(hotBandit.rangeM)}, ${hostileAltStr(hotBandit.altitudeM)} — Fox One ready!`,
        `autostt:${hotBandit.id}`,
        12.0,
      );
    }

    // Gimbal-limit warning while illuminating a live SARH missile
    if (opts.sarhInFlight && opts.radar.mode === 'STT' && opts.radar.lockedId) {
      const locked = opts.radar.contacts.find((c) => c.id === opts.radar.lockedId);
      if (locked && Math.abs(locked.azDeg) > 48) {
        const turnDir = locked.azDeg > 0 ? 'right' : 'left';
        this.say(`Gimbal limit! Turn ${turnDir} to hold lock!`, 'gimbal-sarh', 4.5, 'urgent');
      }
    }

    // 3. Automatic Strike Target Selection & Handoff after a kill
    const rawDesignated = opts.designatedUid ? opts.ground.find((g) => g.uid === opts.designatedUid) ?? null : null;
    if (
      rawDesignated &&
      rawDesignated.destroyed &&
      this.lastDesignatedUid === rawDesignated.uid &&
      this.lastDesignatedWasAlive &&
      opts.designateGround
    ) {
      const next = pickPriorityGroundTarget(host.pos, opts.ground, opts.selectedAgWeapon?.class ?? null, rawDesignated.uid);
      if (next) {
        opts.designateGround(next.uid);
        const rng = length(sub(next.pos, host.pos));
        this.say(`Shack! ${rawDesignated.type.name} destroyed — shifting to ${next.type.name}, ${milesText(rng)}.`, `kill:gnd:${rawDesignated.uid}`, 4.0);
      } else {
        this.say(`Shack! ${rawDesignated.type.name} destroyed — target area clear!`, `kill:gnd:${rawDesignated.uid}`, 4.0);
      }
    } else if (opts.designateGround && airborne && opts.selectedAgWeapon && opts.ground.length > 0) {
      const isAshm = opts.selectedAgWeapon.class === 'ashm';
      const isArm = opts.selectedAgWeapon.class === 'agm-arm';
      const maxAutoRangeM = isAshm ? 115_000 : 80_000;
      const needsShipReassign = isAshm && rawDesignated && !rawDesignated.destroyed && rawDesignated.type.kind !== 'ship';
      if (!opts.designatedUid || needsShipReassign) {
        // Gate automatic target designation to real onboard radar contacts, emitting SAMs (ARM), or clear optical LOS <= 22 km
        const radarDetectedIds = new Set(opts.radar.contacts.map((c) => c.id));
        const sensorGround = opts.ground.filter((g) => {
          if (g.destroyed || g.type.faction === 'nato' || g.type.scoring) return false;
          if (radarDetectedIds.has(g.uid)) return true;
          if (isArm && (g.type.kind === 'sam' || g.type.kind === 'radar') && g.type.id !== 'sa-13-telar') return true;
          const gPos: Vec3 = { x: g.pos.x, y: g.pos.y, z: g.pos.z + Math.max(2, g.type.sizeM[2] * 0.5) };
          const d = length(sub(gPos, host.pos));
          if (d <= 22_000) {
            const losOk = !opts.env.los || lineOfSight(opts.env.los, host.pos, gPos, { k: K_OPTICAL }).clear;
            if (losOk) return true;
          }
          return false;
        });
        const autoPick = pickPriorityGroundTarget(host.pos, sensorGround, opts.selectedAgWeapon.class);
        if (autoPick && (!needsShipReassign || autoPick.type.kind === 'ship') && length(sub(autoPick.pos, host.pos)) <= maxAutoRangeM) {
          opts.designateGround(autoPick.uid);
        }
      }
    }

    const activeUid = rawDesignated && !rawDesignated.destroyed ? rawDesignated.uid : opts.designatedUid;
    const designated = activeUid ? opts.ground.find((g) => g.uid === activeUid && !g.destroyed) ?? null : null;
    this.lastDesignatedUid = designated?.uid ?? rawDesignated?.uid ?? null;
    this.lastDesignatedWasAlive = !!designated;

    // 4. TSR-2 Nav-Attack IP countdown, Master Arm check & Auto Bomb-Bay Doors
    if (airborne && designated) {
      const dVec = sub(designated.pos, host.pos);
      const tgtDist = length(dVec);
      const closing = tgtDist > 1 ? dot(host.vel, normalize(dVec)) > 20 : false;
      const rel = relBearingAndRange(host, designated.pos);

      if (closing && tgtDist <= 10.5 * NM_M && tgtDist > 6 * NM_M && this.ip10CalledUid !== designated.uid) {
        this.ip10CalledUid = designated.uid;
        this.say(`10 miles to ${designated.type.name}, ${clockFromDeg(rel.relBearingDeg)}`, `ip10:${designated.uid}`, 20.0);
      }
      if (closing && tgtDist <= 3.5 * NM_M && this.ip3CalledUid !== designated.uid) {
        this.ip3CalledUid = designated.uid;
        if (opts.masterArm === false) {
          this.say(`3 miles to ${designated.type.name} — Master Arm is SAFE!`, `ip3:${designated.uid}`, 10.0, 'urgent');
        } else {
          this.say(`3 miles to ${designated.type.name} — cleared hot!`, `ip3:${designated.uid}`, 15.0);
        }
      }

      if (p.hasBombBay && this.autoBay && opts.setBayDoor) {
        const hasBayBombs = (opts.bayBombsLeft ?? 0) > 0;
        const isBombSelected = !!opts.selectedAgWeapon && (
          opts.selectedAgWeapon.class === 'bomb' ||
          opts.selectedAgWeapon.class === 'bomb-retarded' ||
          opts.selectedAgWeapon.class === 'cluster' ||
          opts.selectedAgWeapon.class === 'lgb'
        );
        if (hasBayBombs && isBombSelected && closing && tgtDist <= 3.8 * NM_M && opts.bayCommand === 'closed') {
          opts.setBayDoor('open');
          this.wsoOpenedBay = true;
          this.say('Opening bomb bay doors.', 'auto-bay-open', 10.0);
        } else if (this.wsoOpenedBay && opts.bayCommand === 'open' && (!hasBayBombs || (!closing && tgtDist > 5.0 * NM_M))) {
          opts.setBayDoor('closed');
          this.wsoOpenedBay = false;
          this.say('Clear of target — closing bomb bay doors.', 'auto-bay-close', 10.0);
        }
      }
    } else if (p.hasBombBay && this.wsoOpenedBay && opts.setBayDoor && opts.bayCommand === 'open' && (opts.bayBombsLeft ?? 0) === 0) {
      opts.setBayDoor('closed');
      this.wsoOpenedBay = false;
      this.say('Bay empty — closing bomb bay doors.', 'auto-bay-close', 10.0);
    }

    // 5. Bingo / Emergency Fuel Warnings
    if (airborne && host.fuelKg !== undefined && host.fuelCapacityKg && host.fuelCapacityKg > 0) {
      const frac = host.fuelKg / host.fuelCapacityKg;
      if (frac <= 0.09 && this.bingoStage < 2) {
        this.bingoStage = 2;
        this.say(`Emergency fuel! ${Math.round(host.fuelKg)} kilos left — divert now!`, 'fuel-emerg', 30.0, 'urgent');
      } else if (frac <= 0.18 && this.bingoStage < 1) {
        this.bingoStage = 1;
        this.say(`Bingo fuel — ${Math.round(host.fuelKg)} kilos remaining, recommend RTB.`, 'fuel-bingo', 45.0, 'urgent');
      }
    }

    // 6. Targeting Pod Tracking & Auto-Lase (TIALD / Pave Spike)
    const pod = this.targetingPod(opts.stores);
    const st = this.status;
    st.callsign = p.callsign;
    st.hasPod = !!pod;
    st.podName = pod ? (pod.id === 'tiald' ? p.tialdLabel : 'PAVE SPIKE') : 'NO POD';
    st.autoLase = this.autoLase;
    st.autoDefend = this.autoDefend;
    st.autoBay = this.autoBay;
    st.laserOn = false;

    if (!pod || !pod.pod) {
      st.mode = 'NONE';
      st.targetUid = designated?.uid ?? null;
      st.targetName = designated?.type.name ?? null;
      st.targetPos = designated ? { ...designated.pos } : null;
      st.slantRangeM = designated ? length(sub(designated.pos, host.pos)) : 0;
      st.azDeg = 0;
      st.elDeg = 0;
      st.laserReason = 'NO POD';
    } else if (!designated) {
      st.mode = 'STBY';
      st.targetUid = null;
      st.targetName = null;
      st.targetPos = null;
      st.slantRangeM = 0;
      st.azDeg = 0;
      st.elDeg = 0;
      st.laserReason = 'NO TARGET';
    } else {
      const targetPos = { x: designated.pos.x, y: designated.pos.y, z: designated.pos.z + Math.max(1, designated.type.sizeM[2] * 0.4) };
      const rel = relBearingAndRange(host, targetPos);
      st.targetUid = designated.uid;
      st.targetName = designated.type.name;
      st.targetPos = targetPos;
      st.slantRangeM = rel.rangeM;
      st.azDeg = rel.azDeg;
      st.elDeg = rel.elDeg;

      const gLim = pod.pod.gimbal;
      const inGimbal = Math.abs(rel.azDeg) <= gLim.azDeg && rel.elDeg >= gLim.elMinDeg && rel.elDeg <= gLim.elMaxDeg;
      const dark = pod.pod.daylightOnly && (host.sunElevDeg ?? 20) < 2;
      const losOk = !opts.env.los || lineOfSight(opts.env.los, host.pos, targetPos, { k: K_OPTICAL }).clear;
      const transLaser = transmission(opts.env.air, host.pos, targetPos, 'laser').t;
      const smokeBlocked = isTargetObscuredBySmoke(designated, opts.ground);

      if (dark) {
        st.mode = 'NIGHT';
        st.laserReason = 'DAYLIGHT ONLY';
      } else if (!inGimbal) {
        st.mode = 'MASKED';
        st.laserReason = 'BANK MASKED';
        if (opts.lgbInFlight) this.say('Pod masked — roll level for laser!', 'masked', 5.0, 'urgent');
      } else if (!losOk) {
        st.mode = 'MASKED';
        st.laserReason = 'TERRAIN MASKED';
      } else if (smokeBlocked) {
        st.mode = 'CLOUD';
        st.laserReason = 'SMOKE OBSCURED';
        if (opts.lgbInFlight) this.say('Target popped smoke — laser spot obscured!', 'smoke', 6.0, 'urgent');
      } else if (transLaser < 0.08) {
        st.mode = 'CLOUD';
        st.laserReason = 'CLOUD BLOCKED';
        if (opts.lgbInFlight) this.say('Cloud blocking the laser spot!', 'cloud', 5.0, 'urgent');
      } else {
        st.mode = 'TRACK';
        if (rel.rangeM <= pod.pod.laserRangeM && (this.autoLase || opts.lgbInFlight)) {
          st.laserOn = true;
          st.laserReason = opts.lgbInFlight ? 'LASING LGB' : 'LSR ARMED';
        } else {
          st.laserReason = rel.rangeM > pod.pod.laserRangeM ? 'OUT OF LASER RNG' : 'LSR STBY';
        }
      }
    }

    // 7. Standoff A/G weapon lock handled automatically by AI WSO
    const w = opts.selectedAgWeapon;
    if (!w) {
      st.weaponLock = { weaponClass: null, locked: false, targetUid: null, targetName: null, cueText: '' };
    } else if (w.class === 'lgb') {
      const ok = st.hasPod && st.mode === 'TRACK' && st.slantRangeM <= (pod?.pod?.laserRangeM ?? 15000);
      st.weaponLock = {
        weaponClass: 'lgb',
        locked: ok,
        targetUid: ok ? st.targetUid : null,
        targetName: ok ? st.targetName : null,
        cueText: ok ? `LGB READY (${st.podName} LOCK)` : `LGB: ${st.laserReason}`,
      };
    } else if (w.class === 'agm-tv') {
      let ok = false;
      let cue = 'MAV: SEARCHING';
      if (designated) {
        const targetPos: Vec3 = { x: designated.pos.x, y: designated.pos.y, z: designated.pos.z + Math.max(2, designated.type.sizeM[2] * 0.5) };
        const d = sub(targetPos, host.pos);
        const R = length(d);
        const body = qRotateInv(host.q, normalize(d));
        const off = Math.acos(Math.max(-1, Math.min(1, body.x))) / DEG;
        const losOk = !opts.env.los || lineOfSight(opts.env.los, host.pos, targetPos, { k: K_OPTICAL }).clear;
        const irT = transmission(opts.env.air, host.pos, targetPos, 'ir').t;
        if (R > 16_000) cue = `MAV: CLOSING ${(R / NM_M).toFixed(1)} NM`;
        else if (off > 30) cue = 'MAV: POINT NOSE AT TGT';
        else if (!losOk) cue = 'MAV: TERRAIN BLOCKED';
        else if (isTargetObscuredBySmoke(designated, opts.ground) && R > 4_500) cue = 'MAV: SMOKE OBSCURED';
        else if (irT < 0.08) cue = 'MAV: CLOUD BLOCKED';
        else {
          ok = true;
          cue = `MAV LOCKED · ${designated.type.name}`;
          this.say(`Maverick locked on ${designated.type.name} — shoot!`, `mav:${designated.uid}`, 10.0);
        }
      }
      st.weaponLock = { weaponClass: 'agm-tv', locked: ok, targetUid: ok ? designated!.uid : null, targetName: ok ? designated!.type.name : null, cueText: cue };
    } else if (w.class === 'agm-arm') {
      const em = opts.rwr.primaryEmitter();
      const validDesig = designated && designated.type.id !== 'sa-13-telar' && (designated.type.kind === 'radar' || designated.type.kind === 'sam');
      const targetId = em?.id ?? (validDesig ? designated!.uid : null);
      const targetName = em?.name ?? (validDesig ? designated!.type.name : null);
      const rangeM = em?.rangeM ?? (validDesig ? length(sub(designated!.pos, host.pos)) : Infinity);
      const ok = !!targetId && rangeM <= 93_000;
      if (ok && targetName) this.say(`ALARM locked on ${targetName}, ${milesText(rangeM)} — ready!`, `arm:${targetId}`, 10.0);
      st.weaponLock = {
        weaponClass: 'agm-arm',
        locked: ok,
        targetUid: ok ? targetId : null,
        targetName: ok ? targetName : null,
        cueText: ok
          ? `ALARM LOCK · ${targetName}`
          : designated?.type.id === 'sa-13-telar'
            ? 'ALARM: PASSIVE IR (NO RF)'
            : 'ALARM: NO ACTIVE EMITTER',
      };
    } else if (w.class === 'ashm') {
      // Prefer a locked/selected hostile ship from SEA radar, else designated live ship, else nearest live hostile warship within 110 km (inertial + active terminal radar seeker).
      const seaShip = opts.radar.contacts.find((c) => c.id === opts.radar.selectedId && c.kind === 'ship')
        ?? opts.radar.contacts.find((c) => c.kind === 'ship');
      const designatedShip = designated && designated.type.kind === 'ship' && designated.type.faction !== 'nato' ? designated : null;
      const nearestShip = pickPriorityGroundTarget(host.pos, opts.ground, 'ashm');
      const chosenShip = designatedShip
        ?? (seaShip ? opts.ground.find((g) => g.uid === seaShip.id && !g.destroyed) ?? null : null)
        ?? (nearestShip && nearestShip.type.kind === 'ship' ? nearestShip : null)
        ?? designated;
      const targetId = chosenShip?.uid ?? seaShip?.id ?? null;
      const targetName = chosenShip?.type.name ?? seaShip?.name ?? null;
      const rangeM = chosenShip ? length(sub(chosenShip.pos, host.pos)) : (seaShip?.rangeM ?? Infinity);
      const ok = !!targetId && rangeM <= 110_000;
      if (ok && targetId && opts.designateGround && !designatedShip && chosenShip?.type.kind === 'ship') {
        opts.designateGround(targetId);
      }
      if (ok && targetName) this.say(`Sea Eagle locked on ${targetName}, ${milesText(rangeM)} — shoot!`, `ashm:${targetId}`, 10.0);
      const shortName = targetName ? targetName.split(' (')[0]!.slice(0, 18) : '';
      st.weaponLock = {
        weaponClass: 'ashm',
        locked: ok,
        targetUid: ok ? targetId : null,
        targetName: ok ? targetName : null,
        cueText: ok
          ? `SEA EAGLE LOCK · ${shortName} ${(rangeM / NM_M).toFixed(1)} NM`
          : targetId && Number.isFinite(rangeM)
            ? `SEA EAGLE: CLOSING ${(rangeM / NM_M).toFixed(0)} NM (MAX 60)`
            : 'SEA EAGLE: SEARCHING SEA',
      };
    } else {
      st.weaponLock = { weaponClass: w.class, locked: false, targetUid: designated?.uid ?? null, targetName: designated?.type.name ?? null, cueText: '' };
    }

    return st;
  }
}
