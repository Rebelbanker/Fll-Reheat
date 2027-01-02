import { registeredAircraftSpec } from '../aircraftRegistry';
import { DEG, clamp, dot, length, normalize, qRotateInv, sub, type Quat, type Vec3 } from '../vec';
import { K_OPTICAL, lineOfSight } from '../sensors/lineOfSight';
import { spotTimeS } from '../ai/senses';
import { daylightVisualFactor, visualSizeFactor, type SensorEnvironment } from '../sensors/observe';
import { transmission } from '../sensors/transmission';
import type { DecoyKind } from '../countermeasures';
import { hudName, weaponCall, weaponTag, type CarriedStore, type WeaponClass, type WeaponSpec } from '../weapons';
import { isIdleBridge } from '../combat/bridges';
import { isCivilShip, isTargetObscuredBySmoke, type GroundTarget } from '../combat/groundTargets';
import type { PlayerNavalRadarStatus } from '../combat/navalRadar';
import { isSilentSam } from '../combat/samCatalog';
import { NAVAL_RADAR_SPECS } from '../combat/navalRadar';
import type { AirborneRadar, RadarContact } from './radar';
import type { RwrSystem } from './rwr';

// Fully automatic AI Backseat WSO (TSR-2 GR.4 / GR.3A) & RIO (F-4J Phantom II) director (pure sim, deterministic).
// Performs backseat duties automatically without requiring the pilot to toggle tasks on/off, communicating via
// concise Cold War cockpit brevity callouts (both visual popup & intercom speech):
// He talks as the crews of the time did: the order first, then the reason; plain words; nothing the pilot can't use. Route, fuel and stores: navigatorCalls.ts.
//  - TSR-2 GR.4  (RAF WSO): Blue Vixen radar, TIALD pod, built-in jammer, auto-lase, auto bomb-bay doors, target handoff.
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
  /** The answer to something the pilot asked for: always said. */
  asked?: boolean;
  /** Only right at this moment ("turn now"): cuts off news and small talk. */
  prompt?: boolean;
  /** Danger to us, or an aircraft lost: said even under radio silence (radioSilence.ts). */
  breaksSilence?: boolean;
  /** One of ours is hit or lost: every aircraft is its own news, and it does not wait for the usual gap between radio calls. */
  casualty?: boolean;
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
  hasBombBay: boolean;
  primaryRole: 'strike' | 'intercept';
  rearVisualCapM?: number;
}

export function wsoProfileFor(aircraftId?: string | null, crewCount?: 1 | 2): WsoProfile {
  const spec = registeredAircraftSpec(aircraftId);
  const b = spec?.avionics?.backseat;
  if (b) {
    return {
      aircraftId: spec!.id,
      ...b,
    };
  }
  const effCrew = crewCount ?? spec?.avionics?.crewCount ?? 1;
  if (aircraftId) {
    return {
      aircraftId,
      callsign: effCrew === 2 ? 'WSO' : 'GCI',
      accent: 'en-GB',
      menuTitle: effCrew === 2 ? 'WSO · RADAR AND DEFENCES' : 'GROUND CONTROL · RADAR AND DEFENCES',
      radarName: spec?.avionics?.radar?.name ?? 'Radar',
      ecmName: 'ECM',
      hasBombBay: Boolean(spec?.stations?.some((s) => s.kind === 'bay')),
      primaryRole: spec?.role?.category === 'strike' ? 'strike' : 'intercept',
      rearVisualCapM: 7_500,
    };
  }
  return {
    aircraftId: 'tsr2',
    callsign: 'WSO',
    accent: 'en-GB',
    menuTitle: 'WSO · TSR-2 GR.4 NAV-ATTACK',
    radarName: 'Blue Vixen',
    ecmName: 'Jammer',
    hasBombBay: true,
    primaryRole: 'strike',
    rearVisualCapM: 4_500,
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
  /** False for transports, bombers and the like, which are reported but never a reason to break. */
  isFighter?: boolean;
}

export interface WsoIncomingMissile {
  id: string;
  name: string;
  pos: Vec3;
  kind?: 'sam' | 'aam-sarh' | 'aam-ir';
}

const NM_M = 1852;
/** A lock lost for longer than this is news again when it comes back, s. */
const SPIKE_FORGET_S = 12;
/** A missile further off than this is put on the beam; nearer, he calls the break. */
const BREAK_WITHIN_M = 13_000;
/** Nothing has looked at us for this long, s: "we're clean". */
const CLEAN_AFTER_S = 6;
const FT_PER_M = 3.28084;

export function clockFromDeg(deg: number): string {
  const n = Math.round((((deg % 360) + 360) % 360) / 30) % 12;
  if (n === 0) return 'on the nose';
  return `${n} o'clock`;
}

export function milesText(rangeM: number): string {
  const nm = rangeM / NM_M;
  if (nm < 0.35) return 'very close';
  if (nm < 0.75) return 'half a mile';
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

export function toSpoken(text: string): string {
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

/** What a man would call it in a hurry: "SA-6", "Kirov", "Bar Lock radar", without type numbers and staff-college words. */
export function plainName(name: string): string {
  let bare = name.replace(/\s*[([][^)\]]*[)\]]/g, '').trim();
  // "Otchayanny — Sovremenny-class Destroyer": a ship goes by its name, a numbered one ("BDK-62") by its class.
  const [own, type] = bare.split(' — ');
  if (own && type) {
    if (!/\d/.test(own)) return own;
    bare = type;
  }
  const flight = /^([A-Z])([A-Z]{3,}) \d+$/.exec(bare);
  if (flight) return flight[1]! + flight[2]!.toLowerCase(); // an enemy pair, "FOXHOUND 1"
  const sam = /^SA-(?:N-)?\d+/.exec(bare);
  if (sam) return sam[0];
  const ship = /^(\w+(?: II?)?)(?:-class| (?:S-300F|M-22|M-11|M-1|M-4)\b)/.exec(bare.replace(/\/II\b/, ''));
  if (ship) return ship[1]!;
  return bare.replace(/^P-\d+ (.*) EWR$/, '$1 radar').replace(/ VHF\b| SPAAG$| \d+mm\b/g, '');
}

/** How to break a radar's lock from here: get down, or stay down and put ground in between. */
function hideCall(host: WsoHost, env: SensorEnvironment): string {
  const ground = env.los ? Math.max(0, env.los.heightAt(host.pos.x, host.pos.y)) : 0;
  return host.pos.z - ground > 200 ? 'Get low' : ground > 5 ? 'Stay low, put a hill between us' : 'Stay low';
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

/** The ship and its radar, or just the radar for one that stands on land. */
function radarOwner(nr: PlayerNavalRadarStatus): string {
  const ship = nr.detectingShipName ?? 'Soviet warship';
  const radar = nr.radarName ?? 'search radar';
  // Passed on by a MiG-31 (combat/engagementIadsStep.ts): the pair's callsign means nothing to us.
  if (radar.includes('APD-518')) return 'A Foxhound';
  return ship.includes(radar) ? plainName(ship) : ship === 'Soviet warship' ? 'A warship' : `The ${plainName(ship)}`;
}

/** The shorter turn that puts a threat on the beam: away from one ahead, into one behind. */
function shorterTurn(relBearingDeg: number): 'left' | 'right' {
  const right = relBearingDeg >= 0;
  return right === (Math.abs(relBearingDeg) > 90) ? 'right' : 'left';
}

/** How fast the gap to an aircraft is shrinking, m/s (negative: it is falling behind). */
function closingSpeedMs(host: WsoHost, b: WsoAirThreat): number {
  const d = sub(b.pos, host.pos);
  return length(d) < 1 ? 0 : dot(sub(host.vel, b.vel), normalize(d));
}

/** A fighter behind that is really attacking: flying at us, and either in gun range or catching up. */
function isAttackingFromBehind(host: WsoHost, b: WsoAirThreat, rangeM: number): boolean {
  if (b.isFighter === false || rangeM < 1 || length(b.vel) < 30) return false;
  const noseOn = dot(normalize(b.vel), normalize(sub(host.pos, b.pos))) > Math.cos(35 * DEG);
  const closing = closingSpeedMs(host, b);
  return noseOn && (closing > 20 || (rangeM < 2_000 && closing > -20));
}

function pickPriorityGroundTarget(
  hostPos: Vec3,
  ground: ReadonlyArray<GroundTarget>,
  weaponClass: string | null,
  excludeUid: string | null = null,
): GroundTarget | null {
  // For anti-ship missiles (Sea Eagle), strictly prioritize live hostile warships over land targets.
  const hasLiveShips = weaponClass === 'ashm' && ground.some((g) => !g.destroyed && g.uid !== excludeUid && g.type.faction !== 'nato' && g.type.kind === 'ship' && !isCivilShip(g));
  let best: GroundTarget | null = null;
  let bestScore = Infinity;
  for (const g of ground) {
    if (g.destroyed || g.uid === excludeUid || g.type.faction === 'nato' || g.type.scoring || isIdleBridge(g) || isCivilShip(g)) continue;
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

/** How long the navigator goes on counting a ship as found after losing it, s. */
const SHIP_MEMORY_S = 180;
/** He says once that a missile is ready for a target, and again only after this long. */
const WEAPON_READY_REPEAT_S = 120;
/** How far the crew can pick out a ship or a site by eye or with the pod, m. */
const CREW_SIGHT_M = 22_000;

/** Clear view by eye or pod from the jet, near enough to make the target out. */
function inCrewSight(hostPos: Vec3, g: GroundTarget, env: SensorEnvironment): boolean {
  const at: Vec3 = { x: g.pos.x, y: g.pos.y, z: g.pos.z + Math.max(2, g.type.sizeM[2] * 0.5) };
  if (length(sub(at, hostPos)) > CREW_SIGHT_M) return false;
  return !env.los || lineOfSight(env.los, hostPos, at, { k: K_OPTICAL }).clear;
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
  /** Drops chaff and flares by himself. */
  autoDefend = true;
  /** Switches the jammer on by himself when a radar locks on. */
  autoJam = true;
  autoBay: boolean;
  status: WsoPodStatus;

  private callouts: WsoCallout[] = [];
  private cooldowns = new Map<string, number>();
  /** When each kind of radar last held a lock on us, by its warning-receiver symbol. */
  private readonly lockHeardS = new Map<string, number>();
  private warnedSamIds = new Set<string>();
  private announcedBandits = new Set<string>();
  private lastDesignatedUid: string | null = null;
  private lastDesignatedWasAlive = false;
  private minuteCalledUid: string | null = null;
  private tenCalledUid: string | null = null;
  private wsoOpenedBay = false;
  private chaffCooldownS = 0;
  private flareCooldownS = 0;
  private lastAutoRadarKey = '';
  private wasNavalTracked = false;
  private wasCapAlerted = false;
  private wasNavalDistracted = false;
  private simTimeS = 0;
  /** When each ship was last on the radar, heard or seen, s. */
  private readonly shipFoundAtS = new Map<string, number>();
  private nextShipLookS = 0;
  private spikeLaunchS = 0;
  /** He has warned of a lock or a missile and still owes the "we're clean". */
  private warnedOfLock = false;
  private lastThreatS = -Infinity;
  private missileCalledS = -Infinity;
  private lastSaidS = -Infinity;
  /** Missiles called while still far away: the break is still to come. */
  private readonly farMissileIds = new Set<string>();
  private turning: { side: 'left' | 'right'; atS: number } = { side: 'left', atS: -Infinity };
  private readonly sightings = new Map<string, { sinceS: number; lastS: number }>();

  constructor(aircraftId?: string | null, crewCount?: 1 | 2) {
    this.profile = wsoProfileFor(aircraftId, crewCount);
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

  /** A radar is locked on or a missile is in the air, or was a moment ago: no time for small talk. */
  get underThreat(): boolean { return this.simTimeS - this.lastThreatS < 3; }

  /** He has just said something. */
  get talking(): boolean { return this.simTimeS - this.lastSaidS < 4; }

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
    this.lastSaidS = this.simTimeS;
    this.callouts.push({
      callsign: this.profile.callsign,
      text,
      spoken: toSpoken(text),
      priority,
    });
  }

  /** Which way to turn. Once called it stands for some seconds: "left, no, right" kills crews. */
  private breakSide(relBearingDeg: number): 'left' | 'right' {
    const side = this.simTimeS - this.turning.atS < 8 ? this.turning.side : shorterTurn(relBearingDeg);
    this.turning = { side, atS: this.simTimeS };
    return side;
  }

  /** Weapon-release brevity calls ("Bombs away!", "Fox One!", "Fox Two!", "Magnum!", "Rifle!", "Bruiser!"). */
  notifyWeaponRelease(weaponClass: WeaponClass, weapon?: WeaponSpec): void {
    const call = weapon ? weaponCall(weapon) : 'Weapon';
    if (weaponClass === 'lgb') {
      this.say('Bomb gone, lasing. Turn away gently.', 'rel:bomb', 2.5);
    } else if (weapon?.runwayDispenser) {
      this.say('Running. Hold it straight, then home. We only get one pass.', 'rel:bomb', 15);
    } else if (weaponClass === 'bomb' || weaponClass === 'bomb-retarded' || weaponClass === 'cluster') {
      this.say('Bombs gone.', 'rel:bomb', 2.5);
    } else if (weaponClass === 'aam-ir') {
      this.say('Fox two.', 'rel:fox2', 2.0);
    } else if (weaponClass === 'aam-sarh') {
      this.say('Fox one. Keep him in front of us.', 'rel:fox1', 2.0);
    } else if (weaponClass === 'agm-arm') {
      this.say(`Magnum, ${call} away.`, 'rel:arm', 2.5);
    } else if (weaponClass === 'agm-tv') {
      this.say(`Rifle, ${call} away.`, 'rel:mav', 2.5);
    } else if (weaponClass === 'ashm') {
      this.say(`${call} away.`, 'rel:ashm', 2.5);
    } else if (weapon) {
      this.say(`${weapon.name} away.`, 'rel:other', 2.5);
    }
  }

  /** Mark an incoming missile ID as already announced (prevents duplicate launch speech from event router + WSO tick). */
  markMissileWarned(missileId: string): void {
    this.warnedSamIds.add(missileId);
  }

  /** Call out a confirmed air-to-air kill. */
  notifyAirKill(targetName: string): void {
    this.say(`Splash one. ${plainName(targetName)} going down.`, `kill:air:${targetName}`, 3.0);
  }

  /** Call out a confirmed ground/ship kill (deduplicated with automatic target handoff). */
  notifyGroundKill(uid: string, targetName: string): void {
    this.say(`Good hit. ${plainName(targetName)} destroyed.`, `kill:gnd:${uid}`, 4.0);
  }

  /** BVR SARH crank, gimbal limit, and missile outcome brevity calls for two-seat WSO jets (TSR-2 / F-4J). */
  notifyPlayerMissile(
    kind: 'launch-sarh' | 'gimbal-warn' | 'splash' | 'miss',
    opts: { targetName?: string | null; wasSarh?: boolean; rangeM?: number },
  ): void {
    if (this.profile.callsign === 'GCI') return;
    if (kind === 'launch-sarh' && (opts.rangeM ?? 0) >= 10_000) {
      this.say('Crank forty degrees, keep him inside the cone.', 'msl:crank', 4.0);
    } else if (kind === 'gimbal-warn') {
      this.say('Easy on the crank — radar gimbal limit.', 'msl:gimbal', 4.5, 'urgent');
    } else if (kind === 'splash') {
      this.say(opts.targetName ? `Impact on ${plainName(opts.targetName)}.` : 'Impact on target.', 'msl:splash', 3.0);
    } else if (kind === 'miss') {
      this.say(opts.wasSarh ? 'Missile missed — clear to break lock.' : 'Missile missed.', 'msl:miss', 3.5);
    }
  }

  /** Acknowledge pilot HUD-boresight target cue and immediately slew pod tracking state. */
  notifyTargetCued(targetName: string, rangeM: number, hasPod: boolean, civil = false): void {
    this.status.targetName = targetName;
    this.status.slantRangeM = rangeM;
    if (hasPod || this.status.hasPod) this.status.mode = 'TRACK';
    const msg = hasPod || this.status.hasPod
      ? `${plainName(targetName)}, ${milesText(rangeM)}. ${civil ? 'Camera on it. Hold your fire until we know who it is' : "Got it on the pod"}.`
      : `${plainName(targetName)}, ${milesText(rangeM)}. That's our target.`;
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
          return reply(`Target is the ${plainName(em.name)}, ${clockFromDeg(em.relBearingDeg)}, ${milesText(em.rangeM)}.`);
        }
        const hostPos = ctx.hostPos ?? { x: 0, y: 0, z: 0 };
        const liveSam = pickPriorityGroundTarget(hostPos, this.known(ctx.ground), 'agm-arm');
        if (liveSam && (liveSam.type.kind === 'sam' || liveSam.type.kind === 'radar' || liveSam.type.kind === 'spaag')) {
          ctx.designateGround(liveSam.uid);
          return reply(`Nobody is on us. Target is the ${plainName(liveSam.type.name)}.`);
        }
        return reply('No missile sites or radars that I can find.');
      }
      case 'lockBandit': {
        if (ctx.radar.mode === 'OFF' || ctx.radar.mode === 'SEA' || ctx.radar.mode === 'GMTI') {
          ctx.radar.setMode('TWS');
        }
        const best = pickPriorityBandit(ctx.radar.contacts);
        if (!best) {
          return reply('Nothing in the air ahead of us yet.');
        }
        ctx.radar.selectedId = best.id;
        ctx.radar.lockSelected();
        return reply(`Locked, ${plainName(best.name)}, ${milesText(best.rangeM)}, ${hostileAltStr(best.altitudeM)}.`);
      }
      case 'cycleBandit': {
        if (ctx.radar.mode === 'OFF' || ctx.radar.mode === 'SEA' || ctx.radar.mode === 'GMTI') {
          ctx.radar.setMode('TWS');
        }
        const airOnly = ctx.radar.contacts.filter((c) => c.kind === 'air');
        if (airOnly.length === 0) return reply('Nothing else in the air ahead of us.');
        const curIdx = airOnly.findIndex((c) => c.id === ctx.radar.selectedId);
        const next = airOnly[(curIdx + 1) % airOnly.length]!;
        ctx.radar.selectedId = next.id;
        if (ctx.radar.mode === 'STT') ctx.radar.lockSelected();
        return reply(`Next one, ${plainName(next.name)}, ${milesText(next.rangeM)}, ${hostileAltStr(next.altitudeM)}.`);
      }
      case 'nextGroundTarget': {
        const hostPos = ctx.hostPos ?? { x: 0, y: 0, z: 0 };
        const next = pickPriorityGroundTarget(hostPos, this.known(ctx.ground), ctx.selectedAgWeaponClass ?? null, ctx.designatedUid ?? this.status.targetUid);
        if (!next) return reply('No targets left that I know of.');
        ctx.designateGround(next.uid);
        const rng = length(sub(next.pos, hostPos));
        return reply(`New target, ${plainName(next.type.name)}, ${milesText(rng)}.`);
      }
      case 'slewDesignated': {
        if (this.status.targetName) {
          return reply(`Pod is on the ${plainName(this.status.targetName)}, ${milesText(this.status.slantRangeM)}.`);
        }
        const hostPos = ctx.hostPos ?? { x: 0, y: 0, z: 0 };
        const pick = pickPriorityGroundTarget(hostPos, this.known(ctx.ground), ctx.selectedAgWeaponClass ?? null);
        if (pick) {
          ctx.designateGround(pick.uid);
          const rng = length(sub(pick.pos, hostPos));
          return reply(`Target is the ${plainName(pick.type.name)}, ${milesText(rng)}.`);
        }
        return reply('We have no target yet.');
      }
      case 'toggleAutoDefend': {
        this.autoDefend = !this.autoDefend;
        this.status.autoDefend = this.autoDefend;
        return reply(this.autoDefend ? 'I have the chaff and flares.' : 'Chaff and flares are yours.');
      }
      case 'toggleAutoLase': {
        this.autoLase = !this.autoLase;
        this.status.autoLase = this.autoLase;
        return reply(this.autoLase ? 'I have the laser.' : 'Laser off until a bomb is falling.');
      }
      case 'toggleAutoBay': {
        if (!p.hasBombBay) return reply('No internal bomb bay on this airframe.');
        this.autoBay = !this.autoBay;
        this.status.autoBay = this.autoBay;
        if (!this.autoBay && this.wsoOpenedBay) {
          ctx.setBayDoor?.('closed');
          this.wsoOpenedBay = false;
        }
        return reply(this.autoBay ? 'I have the bay doors.' : 'Bay doors are yours.');
      }
      case 'cycleRadarMode': {
        const orderModes: Array<'TWS' | 'SEA' | 'GMTI'> = ['TWS', 'SEA', 'GMTI'];
        const cur = ctx.radar.mode === 'SEA' ? 1 : ctx.radar.mode === 'GMTI' ? 2 : 0;
        const next = orderModes[(cur + 1) % orderModes.length]!;
        ctx.radar.setMode(next);
        return reply(`Radar looking for ${next === 'TWS' ? 'aircraft' : next === 'SEA' ? 'ships' : 'vehicles'}.`);
      }
      case 'radarAir': {
        ctx.radar.setMode('TWS');
        return reply('Radar looking for aircraft.');
      }
      case 'radarSea': {
        ctx.radar.setMode('SEA');
        return reply('Radar looking for ships.');
      }
      case 'radarGround': {
        ctx.radar.setMode('GMTI');
        return reply('Radar looking for vehicles.');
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

  /** Has the crew found this ship lately? Sites on land are known from the briefing, but ships move. */
  knowsOf(g: GroundTarget): boolean {
    return g.type.kind !== 'ship' || this.simTimeS - (this.shipFoundAtS.get(g.uid) ?? -Infinity) <= SHIP_MEMORY_S;
  }

  private known(ground: ReadonlyArray<GroundTarget>): GroundTarget[] {
    return ground.filter((g) => this.knowsOf(g));
  }

  /** Notes, once a second, which ships are on the radar, heard transmitting, or in clear sight. */
  private lookForShips(hostPos: Vec3, opts: { ground: ReadonlyArray<GroundTarget>; radar: AirborneRadar; rwr: RwrSystem; env: SensorEnvironment }): void {
    if (this.simTimeS < this.nextShipLookS) return;
    this.nextShipLookS = this.simTimeS + 1;
    const found = new Set([...opts.radar.contacts.map((c) => c.id), ...opts.rwr.threats.map((t) => t.id)]);
    for (const g of opts.ground) {
      if (g.type.kind !== 'ship' || g.destroyed) continue;
      if (found.has(g.uid) || inCrewSight(hostPos, g, opts.env)) this.shipFoundAtS.set(g.uid, this.simTimeS);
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
      /** False before the shooting starts: strangers are bogeys, and nobody is told to break from one. */
      hostilitiesOpen?: boolean;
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
          this.say('Radar looking for ships.', 'auto-rdr-sea', 15.0);
        } else if (desiredKey === 'TWS' && (opts.radar.mode === 'SEA' || opts.radar.mode === 'GMTI')) {
          opts.radar.setMode('TWS');
          this.say('Radar looking for aircraft.', 'auto-rdr-tws', 15.0);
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
        // The order comes first: he must be turning before he hears the rest.
        const infrared = m.kind === 'aam-ir';
        const decoys = this.autoDefend ? (infrared ? ' Flares going.' : ' Chaff going.') : infrared ? ' Flares!' : ' Chaff!';
        const burners = infrared && (host.reheat ?? 0) > 0.15 ? ' Burners off!' : '';
        const what = `${m.kind === 'sam' || !m.kind ? 'Sam' : 'Missile'}, ${clockFromDeg(rel.relBearingDeg)}, ${milesText(rel.rangeM)}`;
        // Far away a hard turn only throws speed away: put it on the beam, and break when it comes close.
        const far = rel.rangeM > BREAK_WITHIN_M;
        if (far) this.farMissileIds.add(m.id);
        this.missileCalledS = this.simTimeS;
        this.say(
          far ? `${what}. Turn ${this.breakSide(rel.relBearingDeg)}, put it on the beam.` : `Break ${this.breakSide(rel.relBearingDeg)}! ${what}.${burners}${decoys}`,
          far ? 'missile:far' : `missile:${m.id}`,
          far ? 8.0 : 3.0,
          'urgent',
        );
        this.warnedOfLock = true;
      } else if (d < BREAK_WITHIN_M * 0.6 && this.farMissileIds.delete(m.id)) {
        const rel = relBearingAndRange(host, m.pos);
        this.missileCalledS = this.simTimeS;
        this.say(`Break ${this.breakSide(rel.relBearingDeg)}! Missile, ${clockFromDeg(rel.relBearingDeg)}, ${milesText(rel.rangeM)}.`, 'missile:near', 4.0, 'urgent');
      }
    }
    if (this.warnedSamIds.size > 0 && activeSams.length === 0) { this.warnedSamIds.clear(); this.farMissileIds.clear(); }

    const spike = opts.rwr.primaryThreat ? opts.rwr.primaryThreat() : opts.rwr.primaryEmitter();
    this.spikeLaunchS = spike?.level === 'launch' ? this.spikeLaunchS + dt : 0;
    const launchHeard = spike?.level === 'launch' && this.spikeLaunchS >= (opts.crewReactionS ?? 0);
    if (spike && (spike.level === 'launch' || spike.level === 'lock')) {
      if (this.autoJam && airborne && opts.rwr.ensureEcmOn(opts.stores)) {
        this.say("Jammer's on.", 'auto-ecm', 12.0);
      }
      if (launchHeard && activeSams.length === 0 && this.simTimeS - this.missileCalledS > 6) {
        this.say(
          `${spike.rangeM > BREAK_WITHIN_M ? `Turn ${this.breakSide(spike.relBearingDeg)}, put it on the beam.` : `Break ${this.breakSide(spike.relBearingDeg)}!`} ${spike.isEmitter ? 'Sam launch' : 'Missile'}, ${plainName(spike.name)}, ${clockFromDeg(spike.relBearingDeg)}, ${milesText(spike.rangeM)}.`,
          `launch:${spike.id}`,
          5.0,
          'urgent',
        );
        this.warnedOfLock = true;
      } else if (spike.level === 'lock' && this.simTimeS - (this.lockHeardS.get(spike.symbol) ?? -Infinity) > SPIKE_FORGET_S) {
        // "Spike" is a fighter's radar. For a missile site he says which one it is and what to do about it.
        const where = `${clockFromDeg(spike.relBearingDeg)}, ${milesText(spike.rangeM)}`;
        this.say(
          spike.isEmitter ? `${plainName(spike.name)} locked on, ${where}. ${hideCall(host, opts.env)}.` : `Spike, ${plainName(spike.name)}, ${where}.`,
          `spike:${spike.id}`,
          6.0,
          'urgent',
        );
        this.warnedOfLock = true;
      }
    }
    if (activeSams.length > 0 || (spike && spike.level !== 'search')) this.lastThreatS = this.simTimeS;
    else if (this.warnedOfLock && this.simTimeS - this.lastThreatS > CLEAN_AFTER_S) {
      this.warnedOfLock = false;
      if (airborne) this.say("We're clean.", 'clean', 20.0);
    }
    for (const t of opts.rwr.threats) if (t.level !== 'search') this.lockHeardS.set(t.symbol, this.simTimeS);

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
        const radar = radarOwner(nr);
        const rng = Number.isFinite(nr.rangeM) ? `, ${milesText(nr.rangeM)}` : '';
        this.say(
          this.wasNavalTracked ? 'Fighters are coming for us.' : `${radar} can see us${rng}, and fighters are coming. ${hideCall(host, opts.env)}.`,
          'naval-gci-cap',
          28.0,
          'urgent',
        );
      } else if (nr.detected && nr.tracked && !this.wasNavalTracked) {
        const radar = radarOwner(nr);
        const rng = Number.isFinite(nr.rangeM) ? `, ${milesText(nr.rangeM)}` : '';
        this.say(
          `${radar} can see us${rng}. ${hideCall(host, opts.env)}.`,
          'naval-gci-paint',
          35.0,
        );
      } else if (!nr.detected && nr.bestBlockedBy === 'distracted' && !this.wasNavalDistracted) {
        this.say(
          "Their radar is busy with our friends up high. Stay low.",
          'naval-distracted',
          35.0,
        );
      } else if (!nr.tracked && this.wasNavalTracked && nr.activeRadarShips > 0) {
        const why = nr.bestBlockedBy === 'terrain'
          ? 'behind the hills'
          : nr.bestBlockedBy === 'horizon'
            ? 'below the horizon'
            : nr.bestBlockedBy === 'clutter' || nr.bestBlockedBy === 'notch'
              ? 'lost in the ground returns'
              : 'out of range';
        this.say(`They've lost us, ${why}.`, 'naval-gci-clear', 25.0);
      }
      this.wasNavalTracked = nr.tracked;
      this.wasCapAlerted = nr.tracked && capAlerted;
      this.wasNavalDistracted = !nr.detected && nr.bestBlockedBy === 'distracted';
    }

    // 2. Air-to-Air RIO / WSO Duties: Bandit BRA callouts, Check-Six, Auto-STT for BVR SARH, Gimbal Guard
    const atWar = opts.hostilitiesOpen !== false;
    const stranger = atWar ? 'Bandit' : 'Bogey';
    const airContacts = opts.radar.contacts.filter((c) => c.kind === 'air');
    const hotBandit = pickPriorityBandit(airContacts);
    if (hotBandit && activeSams.length === 0 && !this.announcedBandits.has(hotBandit.id) && hotBandit.rangeM < 75_000) {
      this.announcedBandits.add(hotBandit.id);
      const aspect = hotBandit.closingMs > 60 ? ', hot' : '';
      this.say(
        `${stranger}, ${clockFromDeg(hotBandit.azDeg)}, ${milesText(hotBandit.rangeM)}, ${hostileAltStr(hotBandit.altitudeM)}${aspect}`,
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
        const baseCap = isRear ? (p.rearVisualCapM ?? 7_500) : 11_500;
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

        if (isRear && atWar && isAttackingFromBehind(host, b, rel.rangeM)) {
          this.announcedBandits.add(b.id);
          this.say(
            `Break ${this.breakSide(rel.relBearingDeg)}! Fighter behind us, ${clockFromDeg(rel.relBearingDeg)}, ${milesText(rel.rangeM)}.`,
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
          const opening = isRear && closingSpeedMs(host, b) < -10 ? ', falling behind' : '';
          this.say(
            `${stranger}, ${clockFromDeg(rel.relBearingDeg)}, ${milesText(rel.rangeM)}, ${hostileAltStr(b.pos.z)}${opening}`,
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
        `Locked, ${plainName(hotBandit.name)}, ${milesText(hotBandit.rangeM)}, ${hostileAltStr(hotBandit.altitudeM)}. Shoot when in range.`,
        `autostt:${hotBandit.id}`,
        12.0,
      );
    }

    // Gimbal-limit warning while illuminating a live SARH missile
    if (opts.sarhInFlight && opts.radar.mode === 'STT' && opts.radar.lockedId) {
      const locked = opts.radar.contacts.find((c) => c.id === opts.radar.lockedId);
      if (locked && Math.abs(locked.azDeg) > 48) {
        const turnDir = locked.azDeg > 0 ? 'right' : 'left';
        this.say(`Turn ${turnDir}, I'm losing the lock!`, 'gimbal-sarh', 4.5, 'urgent');
      }
    }

    this.lookForShips(host.pos, opts);

    // 3. Automatic Strike Target Selection & Handoff after a kill
    const rawDesignated = opts.designatedUid ? opts.ground.find((g) => g.uid === opts.designatedUid) ?? null : null;
    if (
      rawDesignated &&
      rawDesignated.destroyed &&
      this.lastDesignatedUid === rawDesignated.uid &&
      this.lastDesignatedWasAlive &&
      opts.designateGround
    ) {
      const next = pickPriorityGroundTarget(host.pos, this.known(opts.ground), opts.selectedAgWeapon?.class ?? null, rawDesignated.uid);
      if (next) {
        opts.designateGround(next.uid);
        const rng = length(sub(next.pos, host.pos));
        if (!isCivilShip(rawDesignated)) this.say(`Good hit. ${plainName(rawDesignated.type.name)} destroyed. Next, ${plainName(next.type.name)}, ${milesText(rng)}.`, `kill:gnd:${rawDesignated.uid}`, 4.0);
      } else if (!isCivilShip(rawDesignated)) {
        this.say(`Good hit. ${plainName(rawDesignated.type.name)} destroyed. Nothing left here.`, `kill:gnd:${rawDesignated.uid}`, 4.0);
      }
    } else if (opts.designateGround && airborne && opts.selectedAgWeapon && opts.ground.length > 0) {
      const isAshm = opts.selectedAgWeapon.class === 'ashm';
      const isArm = opts.selectedAgWeapon.class === 'agm-arm';
      const maxAutoRangeM = opts.selectedAgWeapon.employment?.designateRangeM ?? 80_000;
      const needsShipReassign = isAshm && rawDesignated && !rawDesignated.destroyed && rawDesignated.type.kind !== 'ship';
      if (!opts.designatedUid || needsShipReassign) {
        // Only what the jet has found: on its radar, heard transmitting (ALARM), or in clear sight.
        const radarDetectedIds = new Set(opts.radar.contacts.map((c) => c.id));
        const heardIds = new Set(opts.rwr.threats.filter((t) => t.isEmitter).map((t) => t.id));
        const sensorGround = opts.ground.filter((g) => {
          if (g.destroyed || g.type.faction === 'nato' || g.type.scoring || isIdleBridge(g) || isCivilShip(g)) return false;
          if (radarDetectedIds.has(g.uid)) return true;
          if (isArm && g.type.kind !== 'ship' && heardIds.has(g.uid)) return true;
          return inCrewSight(host.pos, g, opts.env);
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
      const closingMs = tgtDist > 1 ? dot(host.vel, normalize(dVec)) : 0;
      const closing = closingMs > 20;
      const rel = relBearingAndRange(host, designated.pos);

      // The run-in is flown by the clock: one minute to check the switches, ten seconds to fly straight.
      const toGoS = closingMs > 60 ? tgtDist / closingMs : Infinity;
      const safe = opts.masterArm === false && !!opts.selectedAgWeapon && !isCivilShip(designated);
      const name = plainName(designated.type.name);
      if (toGoS <= 60 && toGoS > 25 && this.minuteCalledUid !== designated.uid) {
        this.minuteCalledUid = designated.uid;
        const lowRun = !!designated.runway && !!opts.selectedAgWeapon?.runwayDispenser;
        const check = isCivilShip(designated) ? ' Hold your fire until we know who it is.' : lowRun ? ` Line up along it and get down below 300 feet.${safe ? ' Master arm to live.' : ''}` : safe ? ' Master arm to live.' : '';
        this.say(`One minute. ${name}, ${clockFromDeg(rel.relBearingDeg)}.${check}`, `minute:${designated.uid}`, 20.0);
      }
      if (toGoS <= 12 && this.tenCalledUid !== designated.uid) {
        this.tenCalledUid = designated.uid;
        if (safe) this.say('Master arm is still safe!', `ten:${designated.uid}`, 10.0, 'urgent');
        else if (opts.selectedAgWeapon && !isCivilShip(designated)) this.say('Ten seconds. Steady.', `ten:${designated.uid}`, 15.0);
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
          this.say('Bay doors opening.', 'auto-bay-open', 10.0);
        } else if (this.wsoOpenedBay && opts.bayCommand === 'open' && (!hasBayBombs || (!closing && tgtDist > 5.0 * NM_M))) {
          opts.setBayDoor('closed');
          this.wsoOpenedBay = false;
          this.say('Bay doors closing.', 'auto-bay-close', 10.0);
        }
      }
    } else if (p.hasBombBay && this.wsoOpenedBay && opts.setBayDoor && opts.bayCommand === 'open' && (opts.bayBombsLeft ?? 0) === 0) {
      opts.setBayDoor('closed');
      this.wsoOpenedBay = false;
      this.say('Bay doors closing.', 'auto-bay-close', 10.0);
    }

    // 5. Targeting Pod Tracking & Auto-Lase (TIALD / Pave Spike)
    const pod = this.targetingPod(opts.stores);
    const st = this.status;
    st.callsign = p.callsign;
    st.hasPod = !!pod;
    st.podName = pod ? hudName(pod) : 'NO POD';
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
        if (opts.lgbInFlight) this.say("Roll level, the pod can't see it!", 'masked', 5.0, 'urgent');
      } else if (!losOk) {
        st.mode = 'MASKED';
        st.laserReason = 'TERRAIN MASKED';
      } else if (smokeBlocked) {
        st.mode = 'CLOUD';
        st.laserReason = 'SMOKE OBSCURED';
        if (opts.lgbInFlight) this.say("Smoke over the target, I've lost the laser!", 'smoke', 6.0, 'urgent');
      } else if (transLaser < 0.08) {
        st.mode = 'CLOUD';
        st.laserReason = 'CLOUD BLOCKED';
        if (opts.lgbInFlight) this.say("Cloud in the way, I've lost the laser!", 'cloud', 5.0, 'urgent');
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

    // 6. Standoff A/G weapon lock handled automatically by AI WSO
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
      const lim = w.employment ?? {};
      const tag = weaponTag(w);
      let cue = `${tag}: SEARCHING`;
      if (designated) {
        const targetPos: Vec3 = { x: designated.pos.x, y: designated.pos.y, z: designated.pos.z + Math.max(2, designated.type.sizeM[2] * 0.5) };
        const d = sub(targetPos, host.pos);
        const R = length(d);
        const body = qRotateInv(host.q, normalize(d));
        const off = Math.acos(Math.max(-1, Math.min(1, body.x))) / DEG;
        const losOk = !opts.env.los || lineOfSight(opts.env.los, host.pos, targetPos, { k: K_OPTICAL }).clear;
        const irT = transmission(opts.env.air, host.pos, targetPos, 'ir').t;
        if (R > (lim.maxRangeM ?? Infinity)) cue = `${tag}: CLOSING ${(R / NM_M).toFixed(1)} NM`;
        else if (off > (lim.maxOffNoseDeg ?? 180)) cue = `${tag}: POINT NOSE AT TGT`;
        else if (!losOk) cue = `${tag}: TERRAIN BLOCKED`;
        else if (isTargetObscuredBySmoke(designated, opts.ground) && R > (lim.smokeRangeM ?? 0)) cue = `${tag}: SMOKE OBSCURED`;
        else if (irT < (lim.minIrClearness ?? 0)) cue = `${tag}: CLOUD BLOCKED`;
        else {
          ok = true;
          cue = `${tag} LOCKED · ${designated.type.name}`;
          this.say(`${weaponCall(w)}'s locked, ${plainName(designated.type.name)}. Shoot.`, `mav:${designated.uid}`, 10.0);
        }
      }
      st.weaponLock = { weaponClass: 'agm-tv', locked: ok, targetUid: ok ? designated!.uid : null, targetName: ok ? designated!.type.name : null, cueText: cue };
    } else if (w.class === 'agm-arm') {
      const em = opts.rwr.primaryEmitter();
      const validDesig = designated && !isSilentSam(designated.type.id) && (
        designated.type.kind === 'radar'
        || designated.type.kind === 'sam'
        || (designated.type.kind === 'ship' && designated.type.faction !== 'nato' && !isCivilShip(designated) && Boolean(NAVAL_RADAR_SPECS[designated.type.id]))
      );
      const targetId = em?.id ?? (validDesig ? designated!.uid : null);
      const targetName = em?.name ?? (validDesig ? designated!.type.name : null);
      const rangeM = em?.rangeM ?? (validDesig ? length(sub(designated!.pos, host.pos)) : Infinity);
      const ok = !!targetId && rangeM <= (w.employment?.maxRangeM ?? Infinity);
      if (ok && targetName) {
        // A chosen site that is silent or behind high ground can still be fired at: the missile flies to where it stands and listens there.
        if (em) this.say(`${weaponCall(w)} can hear the ${plainName(targetName)}, ${milesText(rangeM)}. Ready.`, `arm:${targetId}`, WEAPON_READY_REPEAT_S);
        else this.say(`${weaponCall(w)} is set for the ${plainName(targetName)}, ${milesText(rangeM)}. Can't hear it from here.`, `armset:${targetId}`, 30.0);
      }
      st.weaponLock = {
        weaponClass: 'agm-arm',
        locked: ok,
        targetUid: ok ? targetId : null,
        targetName: ok ? targetName : null,
        cueText: ok
          ? `${weaponTag(w)} LOCK · ${targetName}`
          : designated && isSilentSam(designated.type.id)
            ? `${weaponTag(w)}: PASSIVE IR (NO RF)`
            : `${weaponTag(w)}: NO ACTIVE EMITTER`,
      };
    } else if (w.class === 'ashm') {
      // Prefer a locked/selected hostile ship from SEA radar, else designated live ship, else the nearest hostile warship the crew have found within 110 km (inertial + active terminal radar seeker).
      const seaShip = opts.radar.contacts.find((c) => c.id === opts.radar.selectedId && c.kind === 'ship')
        ?? opts.radar.contacts.find((c) => c.kind === 'ship' && !c.civil);
      const designatedShip = designated && designated.type.kind === 'ship' && designated.type.faction !== 'nato' ? designated : null;
      const nearestShip = pickPriorityGroundTarget(host.pos, this.known(opts.ground), 'ashm');
      const chosenShip = designatedShip
        ?? (seaShip ? opts.ground.find((g) => g.uid === seaShip.id && !g.destroyed && g.type.kind === 'ship') ?? null : null)
        ?? (nearestShip && nearestShip.type.kind === 'ship' ? nearestShip : null); // never a swimming tank
      const targetId = chosenShip?.uid ?? null;
      const targetName = chosenShip?.type.name ?? null;
      const rangeM = chosenShip ? length(sub(chosenShip.pos, host.pos)) : Infinity;
      const ok = !!targetId && rangeM <= (w.employment?.maxRangeM ?? Infinity);
      if (ok && targetId && opts.designateGround && !designatedShip && chosenShip?.type.kind === 'ship') {
        opts.designateGround(targetId);
      }
      if (ok && targetName) this.say(`${weaponCall(w)}'s ready, ${plainName(targetName)}, ${milesText(rangeM)}.`, `ashm:${targetId}`, WEAPON_READY_REPEAT_S);
      const shortName = targetName ? targetName.split(' (')[0]!.slice(0, 18) : '';
      st.weaponLock = {
        weaponClass: 'ashm',
        locked: ok,
        targetUid: ok ? targetId : null,
        targetName: ok ? targetName : null,
        cueText: ok
          ? `${hudName(w)} LOCK · ${shortName} ${(rangeM / NM_M).toFixed(1)} NM`
          : targetId && Number.isFinite(rangeM)
            ? `${hudName(w)}: CLOSING ${(rangeM / NM_M).toFixed(0)} NM (MAX ${Math.ceil((w.employment?.maxRangeM ?? 0) / NM_M)})`
            : `${hudName(w)}: SEARCHING SEA`,
      };
    } else {
      st.weaponLock = { weaponClass: w.class, locked: false, targetUid: designated?.uid ?? null, targetName: designated?.type.name ?? null, cueText: '' };
    }

    return st;
  }
}
