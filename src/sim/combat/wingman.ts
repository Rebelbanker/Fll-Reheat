import type { AircraftSpec } from '../aircraft';
import {
  createAiAirframe,
  createRunwayAiAirframe,
  flyAiAirframe,
  flyAiAirframeWithController,
  missileLoadEffect,
  setAirframeStores,
  type AiAirframe,
  type AirframeView,
} from '../ai/airframe';
import { computeBingoJokerKg } from '../ai/fuelPlan';
import { stallSpeedMs, type FlightIntent } from '../ai/hands';
import {
  createAiLandingState,
  createWingmanTakeoffController,
  stepAiLanding,
  type AiLandingState,
  type AiRunwayRef,
  type WingmanTakeoffController,
} from '../ai/runwayOps';
import { RADAR_ACQUIRE_S, spotTimeS } from '../ai/senses';
import { atmosphere } from '../atmosphere';
import { attitudeFromEuler } from '../attitude';
import type { WsoCallout } from '../avionics/wso';
import type { CountermeasureFit, DecoyKind } from '../countermeasures';
import { K_OPTICAL, K_RADAR, lineOfSight } from '../sensors/lineOfSight';
import { daylightVisualFactor, visualSizeFactor } from '../sensors/observe';
import { transmission } from '../sensors/transmission';
import type { SimState } from '../sim';
import { clamp, DEG, dot, length, qRotate, sub, type Vec3 } from '../vec';
import { storesEffect, type CarriedStore, type StationSpec, type StoresEffect, type WeaponClass, type WeaponSpec } from '../weapons';
import type { RunwaySpec } from '../world';
import { aircraftHasRwr } from './aiCrewCm';
import { liftFraction } from './airframeFx';
import { targetDataFromAircraft } from './aiTraffic';
import type { CombatTarget, Engagement } from './engagement';
import { WINGMAN, type TargetData } from './engagementTypes';
import type { GroundTarget } from './groundTargets';
import { avoidSamThreatRings } from './samSite';

// Pure AI Wingman flight & tactical director (VULCAN 2 for TSR-2 GR.2/GR.3A, DEVIL 2 for F-4J Phantom II, LIGHTNING 2 for Lightning F.6).
// - He is a real aircraft: the same flight model as the player's (ai/airframe.ts), the same fuel, and the stores he carries weigh
//   him down. He is one of the aircraft in the engagement, so radars, fighters, SAMs, guns and missiles find him like anyone else,
//   and he can be damaged and shot down.
// - His weapons are real: missiles go through the same seekers and decoys as everyone's, bombs fall and burst like the player's.
// - Flies the agreed mission briefing waypoints (DEP -> ING -> IP -> TGT -> EGR -> RTB) at planned leg altitudes & TFR contour heights.
// - Under threat from Soviet fighters or missiles, TSR-2 wingmen NEVER dogfight: they dive to ~200 ft AGL Terrain-Following (TFR)
//   with multi-point ridge lookahead, light full reheat, terrain-mask and jink with chaff & flares, and may snap off a defensive
//   AIM-9L on the way through before resuming the mission route.
// - Jumped by fighters, a TSR-2 wingman dumps his external attack stores to run faster. He keeps the bay load (it costs no drag),
//   his Sidewinders and his pods. With nothing left to attack with, he rejoins his leader once clear.

export type WingmanOrder = 'fly-route' | 'rejoin' | 'attack-target' | 'engage-air' | 'cover-me' | 'rtb';

/** What the wingman is flying: the aircraft's data, the weapons library and its flare and chaff fit. */
export interface WingmanKit {
  spec: AircraftSpec;
  weapons: ReadonlyMap<string, WeaponSpec>;
  countermeasures?: CountermeasureFit;
}

export type WingmanCondition = 'ok' | 'damaged' | 'lost';

/** Pure sim mirror of an agreed briefing route waypoint (keeps src/sim free of src/mission imports). */
export interface WingmanWaypoint {
  code: string;
  label: string;
  kind: string;
  x: number;
  y: number;
  altitudeFt: number;
}

export interface WingmanWeaponStock {
  weaponId: string;
  name: string;
  weaponClass: WeaponClass;
  count: number;
}

export interface WingmanState extends AirframeView {
  active: boolean;
  alive: boolean;
  condition: WingmanCondition;
  callsign: string;
  aircraftId: string;
  rollRad: number;
  /** 0..1 reheat actually burning (drives 3D reheat cones). */
  reheat: number;
  /** True while executing high-speed low-level threat evasion against Soviet fighters or closing missiles. */
  evading: boolean;
  /** True while Terrain-Following Radar (TFR) contour-hugging is active. */
  tfrActive: boolean;
  /** Current radar height above terrain/sea, metres AGL. */
  aglM: number;
  /** Current waypoint index along the agreed briefing route, or -1 if no route is loaded. */
  waypointIndex: number;
  /** Short code of the active route waypoint (e.g. 'ING', 'IP', 'TGT', 'EGR', 'RTB'), or null. */
  activeWaypointCode: string | null;
  order: WingmanOrder;
  targetId: string | null;
  targetKind: 'air' | 'ground' | null;
  targetName: string | null;
  /** Carried ordnance stocks mirroring the flight's chosen loadout. */
  weapons: WingmanWeaponStock[];
  /** Live counters synced from `weapons` for HUD & test compatibility. */
  aamLeft: number;
  agmLeft: number;
  /** Remaining self-defense chaff & flare cartridges. */
  chaffLeft: number;
  flaresLeft: number;
  /** Safely landed and parked on an operational friendly runway (Stage 2a/4). */
  landed: boolean;
  landedAt: string | null;
  /** Currently rolling on a 6-DOF runway departure before joining formation. */
  onTakeoffRoll: boolean;
  /** True once distance-based Joker call has been made this sortie. */
  jokerCalled: boolean;
  bingoKg: number;
  jokerKg: number;
  rtbAirfieldName: string | null;
}

interface WeaponProfile {
  minRangeM: number;
  maxRangeM: number;
  /** Preferred missile launch range (bombs are released by where they would land instead). */
  releaseRangeM: number;
  approachAglM: number;
  approachSpeedMs: number;
  tfrApproach: boolean;
  /** Forward cone half-angle in radians for release alignment. */
  maxOffBoresightRad: number;
}

/** What the pilot is trying to do this moment; turned into stick and throttle by the flight model's "hands". */
interface Goal {
  pos: Vec3;
  /** Speed to hold, or null for full power. */
  speedMs: number | null;
  /** Follow the ground at `clearanceM` instead of flying to `pos.z`. */
  tfr: boolean;
  clearanceM: number;
  maxG: number;
  hard: boolean;
}

const FT_TO_M = 0.3048;

/**
 * Jumped: a fighter's missile is coming at him, or a fighter he knows about is closing inside the first range, or is inside the
 * second whichever way it is going. A fighter merely somewhere about makes him run, but not throw the attack away.
 */
const JUMP_CLOSING_RANGE_M = 15_000;
const JUMP_CLOSE_RANGE_M = 5_000;

/** Bombs in one stick, and the time between them (s). */
const STICK_BOMBS: Partial<Record<WeaponClass, number>> = { bomb: 4, 'bomb-retarded': 4, cluster: 2, lgb: 1 };
const STICK_GAP_S = 0.08;
/** Height he counts on gaining per metre flown when reading the ground ahead in terrain following (about 5 degrees). */
const CLIMB_CREDIT = 0.09;
/** In terrain following he will still push over until this far above his floor (m). */
const TFR_PUSH_BAND_M = 60;
/** How far off to the side the sight may be when he lets a bomb go (m). */
const STICK_CROSS_M: Partial<Record<WeaponClass, number>> = { bomb: 30, 'bomb-retarded': 30, cluster: 60, lgb: 250 };

function wrapRad(a: number): number {
  let x = a;
  while (x > Math.PI) x -= Math.PI * 2;
  while (x < -Math.PI) x += Math.PI * 2;
  return x;
}

function isAirClass(c: WeaponClass): boolean {
  return c === 'aam-ir' || c === 'aam-sarh';
}

function isGroundClass(c: WeaponClass): boolean {
  return c === 'ashm' || c === 'agm-arm' || c === 'agm-tv' || c === 'lgb' || c === 'bomb' || c === 'bomb-retarded' || c === 'cluster';
}

function isBombClass(c: WeaponClass): boolean {
  return c === 'bomb' || c === 'bomb-retarded' || c === 'cluster' || c === 'lgb';
}

function weaponProfileFor(cls: WeaponClass): WeaponProfile {
  switch (cls) {
    case 'ashm':
      return { minRangeM: 7_000, maxRangeM: 62_000, releaseRangeM: 54_000, approachAglM: 185, approachSpeedMs: 285, tfrApproach: true, maxOffBoresightRad: 35 * DEG };
    case 'agm-arm':
      return { minRangeM: 5_000, maxRangeM: 40_000, releaseRangeM: 34_000, approachAglM: 340, approachSpeedMs: 280, tfrApproach: false, maxOffBoresightRad: 32 * DEG };
    case 'agm-tv':
      return { minRangeM: 2_200, maxRangeM: 14_500, releaseRangeM: 12_500, approachAglM: 460, approachSpeedMs: 260, tfrApproach: false, maxOffBoresightRad: 28 * DEG };
    case 'lgb':
      return { minRangeM: 1_800, maxRangeM: 7_200, releaseRangeM: 6_000, approachAglM: 1_650, approachSpeedMs: 235, tfrApproach: false, maxOffBoresightRad: 22 * DEG };
    case 'cluster':
      // High enough that he is clear of his own bursts as he passes over them.
      return { minRangeM: 400, maxRangeM: 2_300, releaseRangeM: 1_900, approachAglM: 230, approachSpeedMs: 285, tfrApproach: true, maxOffBoresightRad: 22 * DEG };
    case 'bomb-retarded':
      return { minRangeM: 350, maxRangeM: 2_100, releaseRangeM: 1_750, approachAglM: 125, approachSpeedMs: 300, tfrApproach: true, maxOffBoresightRad: 20 * DEG };
    case 'bomb':
      return { minRangeM: 450, maxRangeM: 2_600, releaseRangeM: 2_100, approachAglM: 320, approachSpeedMs: 285, tfrApproach: false, maxOffBoresightRad: 20 * DEG };
    case 'aam-sarh':
      return { minRangeM: 3_000, maxRangeM: 28_000, releaseRangeM: 24_000, approachAglM: 2_500, approachSpeedMs: 340, tfrApproach: false, maxOffBoresightRad: 38 * DEG };
    case 'aam-ir':
    default:
      return { minRangeM: 550, maxRangeM: 5_800, releaseRangeM: 4_800, approachAglM: 1_500, approachSpeedMs: 330, tfrApproach: false, maxOffBoresightRad: 32 * DEG };
  }
}

/** Doctrinal suitability score (<= 0 means weapon should NOT be wasted on this ground/ship target). */
function weaponSuitability(cls: WeaponClass, gt: GroundTarget): number {
  const k = gt.type.kind;
  switch (cls) {
    case 'ashm':
      return k === 'ship' ? 120 : 0; // Sea Eagle is strictly anti-ship!
    case 'agm-arm':
      if (k === 'sam' || k === 'radar') return 115;
      if (k === 'spaag') return 85;
      if (k === 'ship') return 70; // Soviet warships carry heavy search/SAM radars
      return 0; // Never waste ALARM on un-emitting trucks/tanks/hangars
    case 'agm-tv':
      if (k === 'armour' || k === 'sam' || k === 'spaag') return 95;
      if (k === 'vehicle' || k === 'radar' || k === 'bunker') return 82;
      if (k === 'ship') return 45;
      return 55;
    case 'lgb':
      if (k === 'bunker' || k === 'hangar' || k === 'runway') return 105;
      if (k === 'sam' || k === 'radar' || k === 'armour') return 88;
      if (k === 'ship') return 68;
      return 65;
    case 'cluster':
      if (k === 'armour' || k === 'vehicle') return 105;
      if (k === 'sam' || k === 'spaag' || k === 'radar') return 90;
      if (k === 'runway') return 60;
      if (k === 'ship') return 15; // Poor vs steel warships
      return 50;
    case 'bomb':
    case 'bomb-retarded':
      if (k === 'bunker' || k === 'hangar' || k === 'runway' || k === 'infrastructure') return 95;
      if (k === 'armour' || k === 'vehicle' || k === 'sam' || k === 'radar' || k === 'spaag') return 80;
      if (k === 'ship') return 62;
      return 60;
    default:
      return 0;
  }
}

/** The fit assumed if nobody says what he is carrying. */
function defaultWeaponsFor(aircraftId: string): WingmanWeaponStock[] {
  if (aircraftId === 'lightning-f6') {
    return [{ weaponId: 'aim-9l', name: 'AIM-9L Sidewinder', weaponClass: 'aam-ir', count: 2 }];
  }
  if (aircraftId === 'f-4j') {
    return [
      { weaponId: 'aim-7m', name: 'AIM-7M Sparrow', weaponClass: 'aam-sarh', count: 4 },
      { weaponId: 'aim-9l', name: 'AIM-9L Sidewinder', weaponClass: 'aam-ir', count: 4 },
    ];
  }
  // TSR-2 default strike mix (when setLoadout is not explicitly provided)
  return [
    { weaponId: 'agm-65d', name: 'AGM-65D Maverick', weaponClass: 'agm-tv', count: 4 },
    { weaponId: 'aim-9l', name: 'AIM-9L Sidewinder', weaponClass: 'aam-ir', count: 2 },
  ];
}

export class WingmanDirector {
  readonly state: WingmanState;
  private readonly kit: WingmanKit;
  private readonly data: TargetData;
  private airframe: AiAirframe | null = null;
  private carried: CarriedStore[] = [];
  /** What was hung on him for this sortie. */
  private loadedStores: CarriedStore[] = [];
  /** The stations he took off with: an empty pylon still drags and weighs. */
  private fittedStations: StationSpec[] = [];
  /** Fighters are on to him now (set by the threat assessment). */
  private jumped = false;
  /** He has dumped stores this sortie. */
  private jettisoned = false;
  /** His jamming pod is transmitting. */
  private jamming = false;
  /** The engagement he is one of the aircraft in. */
  private attached: Engagement | null = null;
  private goingHome: 'damage' | 'bingo' | 'ordered' | null = null;
  private justSpawned = false;
  private saidLimp = false;
  private saidCrippled = false;
  private saidFinal = false;
  private saidGoAround = false;
  private saidFlameout = false;
  private runways: AiRunwayRef[] = [];
  private preferredHomeId = 'BIKF';
  private rtbField: AiRunwayRef | null = null;
  private takeoffCtrl: WingmanTakeoffController | null = null;
  private playerRollStartedAtS: number | null = null;
  private landing: AiLandingState | null = null;
  /** Set when he has gone past a target without being able to let go, and is extending to come round again. */
  private extending = false;
  /** The way out he has chosen, as an angle off "straight away from him", and when he will think about it again. */
  private escapeOffsetRad = 0;
  private nextEscapePickS = 0;
  private illuminatingId: string | null = null;
  private route: WingmanWaypoint[] = [];
  private time = 0;
  private nextWeaponS = 0;
  private nextSpottedCallS = 10;
  private nextCmDropS = 0;
  private lastGroundAt: (x: number, y: number) => number = () => 0;
  private evasionClearSinceS: number | null = null;
  private evasionEnteredAtS = -100;
  private targetPassesDone = 0;
  private readonly spottedIds = new Set<string>();
  private readonly knownBanditUntilS = new Map<string, number>();
  private readonly sightings = new Map<string, { sinceS: number; lastS: number }>();
  private lastThreat: {
    pos: Vec3;
    rangeM: number;
    missileRangeM: number;
    missileKind: 'ir' | 'radar' | null;
    name: string;
    spiked?: boolean;
  } | null = null;
  private readonly announcedWaypoints = new Set<number>();
  private readonly callouts: WsoCallout[] = [];

  constructor(kit: WingmanKit) {
    this.kit = kit;
    const aircraftId = kit.spec.id;
    const callsign = aircraftId === 'f-4j' ? 'DEVIL 2' : aircraftId === 'lightning-f6' ? 'LIGHTNING 2' : 'VULCAN 2';
    const data = targetDataFromAircraft(kit.spec, 450, callsign);
    // His flares and chaff go out when this director says, not by the engagement's crew drill.
    data.countermeasures = kit.countermeasures ? { dispensers: kit.countermeasures.dispensers } : undefined;
    this.data = data;
    const carriedKind = (kind: DecoyKind): number =>
      (kit.countermeasures?.dispensers ?? []).filter((d) => d.kind === kind).reduce((n, d) => n + d.count, 0);
    this.state = {
      active: false,
      alive: true,
      condition: 'ok',
      callsign,
      aircraftId,
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      q: attitudeFromEuler(0, 0, 0),
      headingRad: 0,
      pitchRad: 0,
      rollRad: 0,
      bankRad: 0,
      speedMs: 0,
      fuelKg: kit.spec.mass.defaultFuelKg,
      lastG: 1,
      reheat: 0,
      evading: false,
      tfrActive: false,
      aglM: 0,
      waypointIndex: -1,
      activeWaypointCode: null,
      order: 'rejoin',
      targetId: null,
      targetKind: null,
      targetName: null,
      weapons: defaultWeaponsFor(aircraftId),
      aamLeft: 0,
      agmLeft: 0,
      chaffLeft: carriedKind('chaff'),
      flaresLeft: carriedKind('flare'),
      landed: false,
      landedAt: null,
      onTakeoffRoll: false,
      jokerCalled: false,
      bingoKg: Math.round(kit.spec.mass.fuelCapacityKg * 0.18),
      jokerKg: Math.round(kit.spec.mass.fuelCapacityKg * 0.225),
      rtbAirfieldName: null,
    };
    this.syncWeaponCounts();
  }

  /** Provide the agreed briefing mission route (DEP -> ING/WP -> IP -> TGT -> EGR -> RTB). */
  setRoute(waypoints: ReadonlyArray<WingmanWaypoint>): void {
    this.route = waypoints.map((w) => ({ ...w }));
    this.announcedWaypoints.clear();
    this.targetPassesDone = 0;
    if (this.route.length === 0) {
      this.state.waypointIndex = -1;
      this.state.activeWaypointCode = null;
      return;
    }
    // Start at the first non-departure waypoint once airborne
    const firstLeg = this.route.length > 1 && (this.route[0]!.kind === 'dep' || this.route[0]!.kind === 'home') ? 1 : 0;
    this.state.waypointIndex = firstLeg;
    this.state.activeWaypointCode = this.route[firstLeg]!.code;
  }

  /** Synchronize wingman's route leg after an air-start or Shift+N skip so it flies the right next waypoint. */
  syncRouteIndex(pos: Vec3, preferRtb = false): void {
    if (this.route.length === 0) return;
    if (preferRtb) {
      const rtbIdx = this.route.findIndex((w) => w.kind === 'rtb');
      this.state.waypointIndex = rtbIdx >= 0 ? rtbIdx : this.route.length - 1;
      this.state.activeWaypointCode = this.route[this.state.waypointIndex]!.code;
      return;
    }
    // Find the closest waypoint; if we're already right on DEP/IP, advance to the leg ahead of us
    let bestIdx = 0;
    let bestD = Infinity;
    for (let i = 0; i < this.route.length; i++) {
      const w = this.route[i]!;
      const d = Math.hypot(w.x - pos.x, w.y - pos.y);
      if (d < bestD) { bestD = d; bestIdx = i; }
    }
    if (bestIdx === 0 && this.route.length > 1 && (this.route[0]!.kind === 'dep' || this.route[0]!.kind === 'home')) {
      bestIdx = 1;
    } else if (bestD < 4_500 && bestIdx + 1 < this.route.length && this.route[bestIdx]!.kind !== 'target' && this.route[bestIdx]!.kind !== 'rtb') {
      bestIdx += 1;
    }
    this.state.waypointIndex = bestIdx;
    this.state.activeWaypointCode = this.route[bestIdx]!.code;
  }

  /** Mirror the flight's chosen stores loadout onto the wingman. */
  setLoadout(stores: ReadonlyArray<CarriedStore>): void {
    this.carried = stores.slice();
    this.loadedStores = stores.slice();
    this.fittedStations = stores.map((s) => s.station);
    this.jettisoned = false;
    this.jamming = false;
    const byId = new Map<string, WingmanWeaponStock>();
    for (const s of stores) {
      if (s.weapon.class === 'pod') continue;
      const cur = byId.get(s.weapon.id);
      if (cur) cur.count += 1;
      else byId.set(s.weapon.id, { weaponId: s.weapon.id, name: s.weapon.name, weaponClass: s.weapon.class, count: 1 });
    }
    this.state.weapons = Array.from(byId.values());
    this.syncWeaponCounts();
    this.applyStores();
  }

  /** TSR-2 carries its +2,200 kg internal bomb-bay auxiliary fuel tank when its bay is empty (ADR-003). */
  private maxFuelCapKg(): number {
    const base = this.kit.spec.mass.fuelCapacityKg;
    if (this.kit.spec.id !== 'tsr2') return base;
    const bayLoaded = this.loadedStores.some((s) => s.station.id === 'bay');
    return bayLoaded ? base : base + 2200;
  }

  /**
   * What the sortie has cost the armoury, by weapon id: everything fired, dropped or jettisoned, and the whole load if he
   * is lost (including mortally crippled/limping at sortie end). Pods are not counted, as for the player.
   */
  expendedStores(lostOverride = false): Record<string, number> {
    const used: Record<string, number> = {};
    const add = (c: CarriedStore, n: number): void => {
      if (c.weapon.class !== 'pod') used[c.weapon.id] = (used[c.weapon.id] ?? 0) + n;
    };
    for (const c of this.loadedStores) add(c, 1);
    if (this.state.alive && !lostOverride) for (const c of this.carried) add(c, -1);
    for (const [id, n] of Object.entries(used)) if (n <= 0) delete used[id];
    return used;
  }

  /** Place wingman into starboard echelon formation relative to the player. Does nothing for a wingman who has been lost. */
  spawnInFormation(player: SimState): void {
    if (this.state.condition === 'lost') return;
    const off = qRotate(player.q, { x: -85, y: 105, z: -8 });
    this.state.pos = {
      x: player.pos.x + off.x,
      y: player.pos.y + off.y,
      z: Math.max(player.pos.z + off.z, 30),
    };
    this.state.vel = { ...player.vel };
    this.state.headingRad = player.data.heading;
    this.state.pitchRad = player.data.pitch;
    this.state.rollRad = player.data.roll;
    this.state.bankRad = player.data.roll;
    this.state.speedMs = Math.max(110, player.data.tas);
    this.state.fuelKg = player.fuelKg;
    this.state.lastG = 1;
    this.state.reheat = 0;
    this.state.evading = false;
    this.state.tfrActive = false;
    this.state.q = attitudeFromEuler(this.state.headingRad, this.state.pitchRad, this.state.rollRad);
    this.state.active = true;
    this.state.alive = true;
    this.state.targetId = null;
    this.state.targetKind = null;
    this.state.targetName = null;
    this.airframe = createAiAirframe(this.kit.spec, this.state, this.lastGroundAt, this.maxFuelCapKg(), this.runways.map((r) => r.runway));
    this.applyStores();
    this.justSpawned = true;
    this.goingHome = null;
    this.rtbField = null;
    this.takeoffCtrl = null;
    this.landing = null;
    this.playerRollStartedAtS = null;
    this.state.onTakeoffRoll = false;
    this.state.landed = false;
    this.state.landedAt = null;
    this.state.jokerCalled = false;
    this.state.rtbAirfieldName = null;
    this.saidFinal = false;
    this.saidGoAround = false;
    this.saidFlameout = false;
    this.extending = false;
    this.illuminatingId = null;
    this.evasionClearSinceS = null;
    this.knownBanditUntilS.clear();
    this.sightings.clear();
    this.lastThreat = null;

    if (this.route.length > 0) {
      this.syncRouteIndex(player.pos, false);
      this.state.order = 'fly-route';
      const wp = this.route[this.state.waypointIndex];
      this.pushCallout(
        `Airborne on your right wing — briefed route loaded, next steerpoint ${wp?.code ?? 'IP'}.`,
        'normal',
      );
    } else {
      this.state.order = 'rejoin';
      this.pushCallout('Airborne on your right wing, ready for tasking.', 'normal');
    }
  }

  /** Provide operational friendly runways for 6-DOF takeoff, distance-based fuel planning, and RTB landings. */
  setRunways(runways: ReadonlyArray<AiRunwayRef>, preferredHomeId = 'BIKF'): void {
    this.runways = runways.map((r) => ({ ...r }));
    this.preferredHomeId = preferredHomeId;
  }

  /** Allow tests or immediate scrambles to release wingman takeoff brakes right away. */
  releaseTakeoffBrakes(): void {
    this.takeoffCtrl?.releaseNow();
  }

  /** Set remaining internal fuel directly (kg) across wingman state and 6-DOF airframe. */
  setFuelKg(kg: number): void {
    this.state.fuelKg = clamp(kg, 0, this.maxFuelCapKg());
    if (this.airframe) {
      this.airframe.sim.state.fuelKg = this.state.fuelKg;
    }
  }

  /** Place wingman on the runway behind and staggered right of the leader for a real 6-DOF takeoff roll (Stage 2a). */
  spawnOnRunway(
    player: SimState,
    runway: RunwaySpec,
    opts: { reverse?: boolean; groundAt?: (x: number, y: number) => number; alongM?: number; offsetM?: number; immediateRelease?: boolean } = {},
  ): void {
    if (this.state.condition === 'lost') return;
    if (opts.groundAt) this.lastGroundAt = opts.groundAt;
    this.state.fuelKg = player.fuelKg;
    this.state.evading = false;
    this.state.tfrActive = false;
    this.state.active = true;
    this.state.alive = true;
    this.state.landed = false;
    this.state.landedAt = null;
    this.state.onTakeoffRoll = true;
    this.state.jokerCalled = false;
    this.state.targetId = null;
    this.state.targetKind = null;
    this.state.targetName = null;
    this.goingHome = null;
    this.rtbField = null;
    this.landing = null;
    this.saidFinal = false;
    this.saidGoAround = false;
    this.saidFlameout = false;
    this.playerRollStartedAtS = opts.immediateRelease ? -99 : null;

    this.airframe = createRunwayAiAirframe(this.kit.spec, this.state, runway, this.lastGroundAt, {
      reverse: opts.reverse,
      alongM: opts.alongM ?? 42,
      offsetM: opts.offsetM ?? -12,
      maxFuelKg: this.maxFuelCapKg(),
      runways: this.runways.map((r) => r.runway),
      stores: this.storesNow(),
    });
    const massKg = this.airframe.sim.state.data.massKg;
    const rotMs = Math.max(70, stallSpeedMs(this.kit.spec, massKg, this.state.pos.z) * 1.24);
    this.takeoffCtrl = createWingmanTakeoffController(runway, {
      reverse: opts.reverse,
      rotateSpeedMs: rotMs,
      releaseAtS: opts.immediateRelease ? 0 : undefined,
      climbAltAglM: 150,
    });
    this.state.order = this.route.length > 0 ? 'fly-route' : 'rejoin';
    this.pushCallout('Ready for departure in trail on your right.', 'normal');
  }

  /** Issue a radio order from the Tab menu. */
  issueOrder(order: WingmanOrder, eng: Engagement, weaponsFree: boolean): string {
    const cs = this.state.callsign;
    if (!this.state.alive) {
      return `No reply from ${cs}`;
    }
    if (this.state.landed) {
      return `${cs}: Parked safe on deck at ${this.state.landedAt ?? 'base'}.`;
    }
    if (!this.state.active) {
      return `${cs} will join on your wing once you are airborne`;
    }
    if (this.goingHome && order !== 'rtb') {
      const msg = this.goingHome === 'damage'
        ? 'Negative — I am damaged and heading home.'
        : this.goingHome === 'ordered'
          ? 'Copy, already returning to base for landing.'
          : 'Negative — bingo fuel, heading home.';
      this.pushCallout(msg, 'normal');
      return `${cs}: ${msg}`;
    }

    if (order === 'rtb') {
      const est = computeBingoJokerKg(
        this.kit.spec,
        this.state.pos,
        this.state.fuelKg,
        this.maxFuelCapKg(),
        this.storesNow().dragAreaM2,
        this.runways,
        this.preferredHomeId,
      );
      this.rtbField = est.targetField ?? this.runways.find((r) => r.operational && r.faction === 'nato') ?? null;
      this.state.rtbAirfieldName = this.rtbField?.name ?? null;
      this.landing = null;
      this.saidFinal = false;
      this.goingHome = 'ordered';
      this.state.order = 'rtb';
      this.state.targetId = null;
      this.state.targetKind = null;
      this.state.targetName = null;
      this.extending = false;
      const where = this.rtbField ? this.rtbField.name : 'home plate';
      const msg = `Copy, breaking off — RTB ${where} for landing.`;
      this.pushCallout(msg, 'normal');
      return `${cs}: ${msg}`;
    }

    if (order === 'fly-route') {
      this.state.targetId = null;
      this.state.targetKind = null;
      this.state.targetName = null;
      if (this.route.length === 0) {
        this.state.order = 'rejoin';
        const msg = 'No briefed waypoints loaded — holding echelon on your wing.';
        this.pushCallout(msg, 'normal');
        return `${cs}: ${msg}`;
      }
      this.state.order = 'fly-route';
      const wp = this.route[clamp(this.state.waypointIndex, 0, this.route.length - 1)]!;
      const msg = `Copy, proceeding on briefed route via ${wp.code} (${Math.round(wp.altitudeFt)} ft) — will prosecute Soviet targets along track.`;
      this.pushCallout(msg, 'normal');
      return `${cs}: ${msg}`;
    }

    if (order === 'rejoin') {
      this.state.order = 'rejoin';
      this.state.targetId = null;
      this.state.targetKind = null;
      this.state.targetName = null;
      const msg = 'Copy, breaking off and rejoining your right wing.';
      this.pushCallout(msg, 'normal');
      return `${cs}: ${msg}`;
    }

    if (order === 'cover-me') {
      this.state.order = 'cover-me';
      this.state.targetId = null;
      this.state.targetKind = null;
      this.state.targetName = null;
      const msg = this.isStrikeJet()
        ? 'Roger, combat spread watching your six — ready to hit the deck and run if fighters jump us.'
        : 'Roger, checking your six and covering you!';
      this.pushCallout(msg, 'normal');
      return `${cs}: ${msg}`;
    }

    if (!weaponsFree) {
      const msg = 'Negative, ROE is Weapons Hold — staying on route and holding fire.';
      this.state.order = this.route.length > 0 ? 'fly-route' : 'rejoin';
      this.pushCallout(msg, 'normal');
      return `${cs}: ${msg}`;
    }

    if (order === 'engage-air') {
      // TSR-2 cannot turn with Soviet interceptors — refuse dogfight orders and stay fast/low!
      if (this.isStrikeJet()) {
        this.state.order = this.route.length > 0 ? 'fly-route' : 'cover-me';
        const msg = 'Negative — TSR-2 cannot turn with MiGs! Staying low and fast; I will snap an AIM-9L if one crosses my nose.';
        this.pushCallout(msg, 'urgent');
        return `${cs}: ${msg}`;
      }
      this.state.order = 'engage-air';
      const air = this.findDetectedHostileAir(eng, this.state.pos, this.lastGroundAt, 90_000, { immediate: true })?.target ?? null;
      if (!air) {
        this.state.order = 'cover-me';
        const msg = 'No hostile aircraft within 50 NM — holding combat spread on your wing.';
        this.pushCallout(msg, 'normal');
        return `${cs}: ${msg}`;
      }
      this.state.targetId = air.id;
      this.state.targetKind = 'air';
      this.state.targetName = air.data.name;
      const msg = `Tally ${air.data.name}! Breaking to engage.`;
      this.pushCallout(msg, 'urgent');
      return `${cs}: ${msg}`;
    }

    // 'attack-target': prefer player's designated air target (only if fighter, or non-fighter bandit), else designated Soviet ground/ship target, else best matched Soviet target
    this.state.order = 'attack-target';
    this.extending = false;
    if (eng.trigger === 'air' && eng.designatedId && !this.isStrikeJet()) {
      const air = eng.targets.find((t) => t.id === eng.designatedId && !t.down && !t.fall && t.team === 'red');
      if (air && this.state.aamLeft > 0) {
        this.state.targetId = air.id;
        this.state.targetKind = 'air';
        this.state.targetName = air.data.name;
        const msg = `Copy, engaging your bandit — ${air.data.name}!`;
        this.pushCallout(msg, 'urgent');
        return `${cs}: ${msg}`;
      }
    }
    if (eng.strike.designatedUid) {
      const gt = eng.strike.ground.find(
        (g) => g.uid === eng.strike.designatedUid && !g.destroyed && g.type.faction !== 'nato' && g.type.faction !== 'neutral' && !g.type.scoring,
      );
      if (gt) {
        const w = this.pickBestWeaponForGround(gt, true);
        if (w) {
          this.state.targetId = gt.uid;
          this.state.targetKind = 'ground';
          this.state.targetName = gt.type.name;
          const msg = `Roger, rolling in on ${gt.type.name} with ${w.name}!`;
          this.pushCallout(msg, 'urgent');
          return `${cs}: ${msg}`;
        }
      }
    }
    const picked = this.pickBestGroundTarget(eng, this.state.pos, 80_000);
    if (picked) {
      this.state.targetId = picked.target.uid;
      this.state.targetKind = 'ground';
      this.state.targetName = picked.target.type.name;
      const msg = `Copy, attacking ${picked.target.type.name} with ${picked.weapon.name}!`;
      this.pushCallout(msg, 'urgent');
      return `${cs}: ${msg}`;
    }
    this.state.order = this.route.length > 0 ? 'fly-route' : 'cover-me';
    const msg = this.state.agmLeft === 0
      ? 'Winchester air-to-ground ordnance — staying on route.'
      : 'No suitable Soviet target in range — staying on your wing.';
    this.pushCallout(msg, 'normal');
    return `${cs}: ${msg}`;
  }

  /** Decide what to do this step, fly it, and tell the engagement where he is. */
  step(
    dt: number,
    player: SimState,
    eng: Engagement,
    groundAt: (x: number, y: number) => number,
    weaponsFree: boolean,
  ): void {
    this.time += dt;
    this.lastGroundAt = groundAt;
    if (this.state.landed) return;
    if (!this.state.alive) {
      this.followWreck(eng);
      return;
    }

    // Auto-join formation once player climbs cleanly off the runway (> 120 m AGL)
    if (!this.state.active) {
      if (!player.data.weightOnWheels && player.data.altitudeAgl > 120 && !player.crashed) {
        this.spawnInFormation(player);
      }
      return;
    }
    if (this.justSpawned) {
      this.justSpawned = false;
      // Formation off a low-flying leader must not put him inside a hillside.
      this.state.pos.z = Math.max(this.state.pos.z, Math.max(0, groundAt(this.state.pos.x, this.state.pos.y)) + 80);
    }

    const me = this.attach(eng);
    if (!me) return;
    this.readReports(eng);
    if (me.down || me.fall || me.damage?.destroyed) {
      this.markLost(eng, 'Ejecting! Ejecting!');
      return;
    }

    // Real 6-DOF takeoff roll in trail behind player on runway starts.
    if (this.state.onTakeoffRoll && this.takeoffCtrl && this.airframe) {
      if (player.data.tas > 12 && this.playerRollStartedAtS === null) this.playerRollStartedAtS = this.time;
      if ((!player.data.weightOnWheels && player.data.altitudeAgl > 10) || (this.playerRollStartedAtS !== null && this.time - this.playerRollStartedAtS >= 8)) {
        this.takeoffCtrl.releaseNow();
      }
      flyAiAirframeWithController(this.airframe, this.state, (sim) => this.takeoffCtrl!.step(sim), me.fx, groundAt, dt);
      this.state.rollRad = this.state.bankRad;
      this.state.reheat = this.airframe.reheat;
      this.state.aglM = Math.max(0, this.state.pos.z - Math.max(0, groundAt(this.state.pos.x, this.state.pos.y)));
      if (this.airframe.crashed) {
        eng.crashPiloted(WINGMAN, `${this.state.callsign} crashed on takeoff`);
        this.markLost(eng, null);
        return;
      }
      this.syncToEngagement(eng, this.airframe);
      if (this.takeoffCtrl.isHandoverReady(this.airframe.sim)) {
        this.state.onTakeoffRoll = false;
        this.takeoffCtrl = null;
        this.pushCallout(this.route.length > 0 ? 'Airborne — joining briefed route.' : 'Airborne — joining your right wing.', 'normal');
      }
      return;
    }

    this.checkDamage(me);
    this.checkFuel();
    if (this.state.fuelKg <= 1 && !this.state.landed && !this.saidFlameout && !this.airframe!.sim.state.data.weightOnWheels) {
      this.saidFlameout = true;
      eng.crashPiloted(WINGMAN, `${this.state.callsign} flamed out — tanks dry`);
      this.markLost(eng, 'Flameout — tanks dry, punching out!');
      return;
    }
    const left = eng.countermeasuresLeft(WINGMAN);
    this.state.chaffLeft = left.chaff;
    this.state.flaresLeft = left.flare;

    // Periodic sensor-gated bogey callout (visual LOS/daylight/camo, forward radar cone, or NATO IADS/AWACS)
    if (this.time >= this.nextSpottedCallS) {
      const bogey = this.findDetectedHostileAir(eng, player.pos, groundAt, 38_000, { excludeIds: this.spottedIds });
      if (bogey) {
        this.spottedIds.add(bogey.target.id);
        this.nextSpottedCallS = this.time + 18;
        const nm = Math.max(1, Math.round(Math.hypot(bogey.target.entity.pos.x - player.pos.x, bogey.target.entity.pos.y - player.pos.y) / 1852));
        const tag = bogey.by === 'visual' ? 'Visual' : bogey.by === 'radar' ? 'Radar contact' : 'AWACS/IADS';
        this.pushCallout(`${tag} ${bogey.target.data.name}, ${nm} NM!`, 'urgent');
      }
    }

    // Past saving: the engagement carries the cripple down; he only goes where it goes.
    if (me.limp) {
      this.followWreck(eng);
      return;
    }

    // Threat assessment: approaching Soviet fighters or closing hostile missiles
    const threat = this.assessThreat(eng, groundAt, dt);
    const shouldEvade = this.evaluateEvasionState(threat);
    // Not in peacetime: a fighter that may not shoot is only shadowing him.
    if (this.jumped && this.isStrikeJet() && eng.hostilitiesOpen) this.jettisonStores();

    if (!this.jamming && this.jammerDb() > 0 && this.isPainted(eng)) {
      this.jamming = true;
      this.pushCallout('Sky Shadow on — jamming.', 'normal');
    }

    // Opportunistic defensive AIM-9L snap-shot on the way through (even while escaping)
    if (weaponsFree && this.time >= this.nextWeaponS) {
      this.tryDefensiveAim9Snap(eng, player);
    }

    // Real 6-DOF pattern, final approach, flare, touchdown, and rollout once returning inside 22 km of friendly base
    if (this.goingHome && !shouldEvade && this.airframe) {
      if (!this.rtbField || !this.rtbField.operational) {
        const est = computeBingoJokerKg(
          this.kit.spec,
          this.state.pos,
          this.state.fuelKg,
          this.maxFuelCapKg(),
          this.storesNow().dragAreaM2,
          this.runways,
          this.preferredHomeId,
        );
        this.rtbField = est.targetField;
        this.state.rtbAirfieldName = this.rtbField?.name ?? null;
      }
      if (this.rtbField) {
        const [e0, e1] = this.rtbField.runway.ends;
        const rwMidX = 0.5 * (e0.xM + e1.xM);
        const rwMidY = 0.5 * (e0.yM + e1.yM);
        const dRwy = Math.hypot(this.state.pos.x - rwMidX, this.state.pos.y - rwMidY);
        if (this.landing || dRwy <= 22_000) {
          this.landing ??= createAiLandingState(this.rtbField);
          this.state.tfrActive = false;
          this.state.evading = false;
          this.illuminatingId = null;
          flyAiAirframeWithController(
            this.airframe,
            this.state,
            (sim, lDt) => stepAiLanding(sim, this.landing!, eng.atc, WINGMAN, eng.time, groundAt, lDt, player.pos),
            me.fx,
            groundAt,
            dt,
          );
          this.state.rollRad = this.state.bankRad;
          this.state.reheat = this.airframe.reheat;
          this.state.aglM = Math.max(0, this.state.pos.z - Math.max(0, groundAt(this.state.pos.x, this.state.pos.y)));
          if (this.airframe.crashed) {
            eng.atc.release(WINGMAN);
            eng.crashPiloted(WINGMAN, `${this.state.callsign} crashed on landing`);
            this.markLost(eng, null);
            return;
          }
          if (this.landing.phase === 'final' && !this.saidFinal) {
            this.saidFinal = true;
            this.saidGoAround = false;
            this.pushCallout(`On final for ${this.rtbField.name}, gear down.`, 'normal');
          } else if (this.landing.phase === 'go-around' && !this.saidGoAround) {
            this.saidGoAround = true;
            this.saidFinal = false;
            this.pushCallout('Going around — runway occupied.', 'urgent');
          } else if (this.landing.phase === 'parked') {
            this.state.landed = true;
            this.state.landedAt = this.rtbField.airfieldId;
            eng.atc.release(WINGMAN);
            this.pushCallout(`${this.state.callsign} safe on deck — clear of runway at ${this.rtbField.name}.`, 'normal', `${this.rtbField.airfieldId} TWR`);
            this.syncToEngagement(eng, this.airframe, true);
            return;
          }
          this.syncToEngagement(eng, this.airframe);
          return;
        }
      }
    }

    const activeThreat = threat ?? this.lastThreat;
    let goal: Goal;
    if (shouldEvade && activeThreat) {
      goal = this.steerEscape(eng, activeThreat, groundAt);
    } else if (this.goingHome && this.rtbField) {
      const [e0, e1] = this.rtbField.runway.ends;
      const rwMidX = 0.5 * (e0.xM + e1.xM);
      const rwMidY = 0.5 * (e0.yM + e1.yM);
      const rtbZ = Math.max(Math.max(e0.elevationM, e1.elevationM) + 600, this.goingHome === 'bingo' ? 6_800 : 2_600);
      goal = {
        pos: { x: rwMidX, y: rwMidY, z: rtbZ },
        speedMs: this.goingHome === 'damage' ? 210 : 245,
        tfr: false,
        clearanceM: 300,
        maxG: 2.5,
        hard: false,
      };
    } else {
      goal = this.steerTasking(eng, player, groundAt, weaponsFree && !this.goingHome, dt);
      // Proactively detour around known unsuppressed Soviet SAM threat rings unless explicitly pressing a SEAD/strike run on that site or final TGT overflight
      const rawZones = eng.samDefense.liveThreatZones(eng.strike.ground, eng.time);
      const curWp = this.state.order === 'fly-route' ? this.route[clamp(this.state.waypointIndex, 0, Math.max(0, this.route.length - 1))] : undefined;
      const zones = curWp?.kind === 'target'
        ? rawZones.filter((z) => Math.hypot(z.pos.x - curWp.x, z.pos.y - curWp.y) > 6_000)
        : rawZones;
      if (zones.length > 0) {
        const ignoreUid = this.state.targetKind === 'ground' ? (this.state.targetId ?? undefined) : undefined;
        goal.pos = avoidSamThreatRings(this.state.pos, goal.pos, zones, groundAt, {
          ignoreUid,
          bufferM: 3_000,
          preferLowM: this.isStrikeJet() ? 75 : undefined,
          headingRad: this.state.headingRad,
        });
      }
    }
    this.state.tfrActive = goal.tfr;
    this.fly(goal, me, groundAt, dt);

    const af = this.airframe!;
    if (af.crashed) {
      eng.atc.release(WINGMAN);
      eng.crashPiloted(WINGMAN, `${this.state.callsign} flew into the ground`);
      this.markLost(eng, null);
      return;
    }
    this.updateIllumination(eng);
    this.syncToEngagement(eng, af);
  }

  private syncToEngagement(eng: Engagement, af: AiAirframe, landed = false): void {
    const sound = atmosphere(Math.max(0, this.state.pos.z)).soundSpeed;
    eng.syncPiloted(WINGMAN, {
      pos: this.state.pos,
      vel: this.state.vel,
      q: this.state.q,
      mach: this.state.speedMs / sound,
      power: af.power,
      reheat: af.reheat,
      illuminatingId: this.illuminatingId,
      attackingId: this.state.targetKind === 'air' ? this.state.targetId : null,
      storesRcsM2: this.storesNow().rcsM2,
      ecmDb: this.jamming ? this.jammerDb() : 0,
      landed,
    });
  }

  drainCallouts(): WsoCallout[] {
    if (this.callouts.length === 0) return [];
    const out = this.callouts.slice();
    this.callouts.length = 0;
    return out;
  }

  // ---- Being one of the aircraft ----

  /** His entry in the engagement's aircraft, made the first time. Null if it has gone (he is lost). */
  private attach(eng: Engagement): CombatTarget | null {
    if (this.attached === eng) {
      const t = eng.target(WINGMAN);
      if (!t) {
        this.markLost(eng, null);
        return null;
      }
      return t;
    }
    this.attached = eng;
    const sound = atmosphere(Math.max(0, this.state.pos.z)).soundSpeed;
    return eng.addPiloted(
      this.data,
      { pos: this.state.pos, vel: this.state.vel, q: this.state.q, mach: this.state.speedMs / sound },
      { fighterRole: !this.isStrikeJet() },
    );
  }

  private followWreck(eng: Engagement): void {
    const t = this.attached === eng ? eng.target(WINGMAN) : undefined;
    if (!t || t.down) return;
    const e = t.entity;
    this.state.pos = { ...e.pos };
    this.state.vel = { ...e.vel };
    this.state.q = { ...e.q };
    this.state.speedMs = length(e.vel);
    this.state.reheat = 0;
  }

  private markLost(eng: Engagement, lastWords: string | null): void {
    this.followWreck(eng);
    this.state.alive = false;
    this.state.condition = 'lost';
    this.state.evading = false;
    this.state.tfrActive = false;
    this.state.reheat = 0;
    this.state.targetId = null;
    this.state.targetKind = null;
    this.state.targetName = null;
    this.illuminatingId = null;
    if (lastWords) this.pushCallout(lastWords, 'urgent');
    else {
      const awacs = eng.targets.some((o) => o.team === 'blue' && o.data.id === 'e-3a' && !o.down && !o.fall);
      this.pushCallout(`${this.state.callsign} is down.`, 'urgent', awacs ? 'MAGIC' : 'LOKI');
    }
  }

  private checkDamage(me: CombatTarget): void {
    if (me.damage?.crippled && !this.saidCrippled) {
      this.saidCrippled = true;
      this.state.condition = 'damaged';
      if (this.goingHome !== 'damage') this.headHome('damage', 'I am badly hit — she will not last. Getting as far as I can.');
      else this.pushCallout('She is coming apart — I will be ejecting soon.', 'urgent');
      return;
    }
    if (me.limp && !this.saidLimp) {
      this.saidLimp = true;
      this.state.condition = 'damaged';
      this.pushCallout('I have lost control — I cannot hold her!', 'urgent');
      return;
    }
    const fx = me.fx;
    if (this.goingHome === 'damage' || !fx || !me.damage) return;
    const thrust = fx.thrust.reduce((a, b) => a + b, 0) / Math.max(1, fx.thrust.length);
    const bad = me.damage.enginesOut.length > 0 || fx.engineFire.some(Boolean) || thrust < 0.8
      || liftFraction(fx) < 0.85 || fx.pitch < 0.7 || fx.roll < 0.7 || fx.fuelLeakKgS > 0.5;
    if (!bad) return;
    this.state.condition = 'damaged';
    this.headHome('damage', this.route.length > 0 ? 'I am hit — breaking off and heading home.' : 'I am hit — holding on your wing.');
  }

  private checkFuel(): void {
    const est = computeBingoJokerKg(
      this.kit.spec,
      this.state.pos,
      this.state.fuelKg,
      this.maxFuelCapKg(),
      this.storesNow().dragAreaM2,
      this.runways,
      this.preferredHomeId,
    );
    this.state.bingoKg = Math.round(est.bingoKg);
    this.state.jokerKg = Math.round(est.jokerKg);
    if (!this.goingHome && !this.state.jokerCalled && this.state.fuelKg <= est.jokerKg) {
      this.state.jokerCalled = true;
      this.pushCallout(`Joker fuel — ${Math.round(this.state.fuelKg)} kg remaining.`, 'normal');
    }
    if (!this.goingHome && this.state.fuelKg <= est.bingoKg) {
      this.rtbField = est.targetField;
      this.state.rtbAirfieldName = this.rtbField?.name ?? null;
      const msg = est.mustDivert && this.rtbField
        ? `Bingo fuel — Keflavík out of range, diverting to ${this.rtbField.name}!`
        : this.rtbField
          ? `Bingo fuel — RTB ${this.rtbField.name} for landing.`
          : this.route.length > 0
            ? 'Bingo fuel — heading home.'
            : 'Bingo fuel — we need to head home.';
      this.headHome('bingo', msg);
    } else if (this.goingHome === 'bingo' && est.mustDivert && est.targetField && this.rtbField?.airfieldId !== est.targetField.airfieldId && !this.landing) {
      this.rtbField = est.targetField;
      this.state.rtbAirfieldName = this.rtbField.name;
      this.pushCallout(`Fuel critical — diverting to closer field ${this.rtbField.name}!`, 'urgent');
    }
  }

  private headHome(why: 'damage' | 'bingo', call: string): void {
    this.goingHome = why;
    this.state.targetId = null;
    this.state.targetKind = null;
    this.state.targetName = null;
    this.extending = false;
    if (this.rtbField) {
      this.state.order = 'rtb';
    } else if (this.route.length > 0) {
      this.state.order = 'fly-route';
      this.syncRouteIndex(this.state.pos, true);
    } else {
      this.state.order = 'rejoin';
    }
    this.pushCallout(call, 'urgent');
  }

  private readReports(eng: Engagement): void {
    for (const r of eng.drainReports(WINGMAN)) {
      if (r.kind === 'airKill') this.pushCallout(`Splash one ${r.name}!`, 'urgent');
      else if (r.kind === 'groundKill') this.pushCallout(`Direct hit — ${r.name} destroyed!`, 'urgent');
      else if (r.kind === 'groundHit') this.pushCallout(`Direct hit on ${r.name} with ${r.weapon} — she is burning!`, 'urgent');
      else this.pushCallout(`${r.weapon} intercepted by ${r.name} CIWS!`, 'normal');
    }
  }

  // ---- Flying ----

  private fly(goal: Goal, me: CombatTarget, groundAt: (x: number, y: number) => number, dt: number): void {
    const s = this.state;
    const dx = goal.pos.x - s.pos.x;
    const dy = goal.pos.y - s.pos.y;
    const horiz = Math.hypot(dx, dy);
    let intent: FlightIntent;
    if (goal.tfr) {
      const hdg = horiz > 25 ? Math.atan2(dx, dy) : s.headingRad;
      const ahead = clamp(s.speedMs * 4, 900, 2_000);
      const aim = { x: s.pos.x + Math.sin(hdg) * ahead, y: s.pos.y + Math.cos(hdg) * ahead, z: this.sampleTerrainEnvelope(groundAt, goal.clearanceM) };
      intent = { aim, maxG: goal.maxG, speedMs: goal.speedMs, power: 2, hard: true, floorM: Math.max(45, goal.clearanceM * 0.75), pushBandM: TFR_PUSH_BAND_M };
    } else {
      const floorZ = Math.max(0, groundAt(goal.pos.x, goal.pos.y)) + 90;
      intent = { aim: { x: goal.pos.x, y: goal.pos.y, z: Math.max(goal.pos.z, floorZ) }, maxG: goal.maxG, speedMs: goal.speedMs, power: 2, hard: goal.hard, floorM: 100 };
    }
    flyAiAirframe(this.airframe!, s, intent, me.fx, groundAt, dt);
    s.rollRad = s.bankRad;
    s.reheat = this.airframe!.reheat;
    s.aglM = Math.max(0, s.pos.z - Math.max(0, groundAt(s.pos.x, s.pos.y)));
  }

  /** High-speed low-level escape (TSR-2 doctrine) or missile evasion, with flares and chaff. */
  private steerEscape(
    eng: Engagement,
    threat: { pos: Vec3; rangeM: number; missileRangeM: number; missileKind: 'ir' | 'radar' | null },
    groundAt: (x: number, y: number) => number,
  ): Goal {
    const strike = this.isStrikeJet();
    const clearanceM = strike ? 68 : 135; // ~220 ft AGL for the TSR-2
    const escHdg = this.computeEscapeHeading(threat, groundAt);
    const gx = this.state.pos.x + Math.sin(escHdg) * 3_500;
    const gy = this.state.pos.y + Math.cos(escHdg) * 3_500;

    if ((threat.missileRangeM < 11_000 || threat.rangeM < 16_000) && this.time >= this.nextCmDropS) {
      this.nextCmDropS = this.time + (threat.missileRangeM < 8_000 ? 2.0 : 3.4);
      if (threat.missileKind !== 'radar') eng.dispense(WINGMAN, 'flare');
      if (threat.missileKind !== 'ir') eng.dispense(WINGMAN, 'chaff');
      // With no missile seen he does not know what is coming, so both go.
      if (threat.missileKind === 'radar' && threat.missileRangeM < 4_000) eng.dispense(WINGMAN, 'flare');
    }
    return {
      pos: { x: gx, y: gy, z: Math.max(groundAt(gx, gy) + clearanceM, 62) },
      speedMs: null,
      tfr: strike,
      clearanceM,
      maxG: strike ? 4.5 : 6,
      hard: true,
    };
  }

  /** Where he is going when nothing is forcing his hand: fighting, attacking, flying the route or holding formation. */
  private steerTasking(
    eng: Engagement,
    player: SimState,
    groundAt: (x: number, y: number) => number,
    weaponsFree: boolean,
    dt: number,
  ): Goal {
    if (this.state.order === 'cover-me' && !this.isStrikeJet() && weaponsFree && !this.state.targetId && this.state.aamLeft > 0) {
      const bandit = this.findDetectedHostileAir(eng, player.pos, groundAt, 28_000)?.target ?? null;
      if (bandit) {
        this.state.targetId = bandit.id;
        this.state.targetKind = 'air';
        this.state.targetName = bandit.data.name;
        this.pushCallout(`Bandit closing on you — engaging ${bandit.data.name}!`, 'urgent');
      }
    }
    if (this.state.targetId && this.state.targetKind === 'air' && !this.isStrikeJet()) {
      return this.steerAirAttack(eng, player, groundAt, weaponsFree);
    }
    if (this.state.targetId && this.state.targetKind === 'ground') {
      return this.steerGroundAttack(eng, player, groundAt, weaponsFree, dt);
    }
    if (this.state.order === 'fly-route' && this.route.length > 0) {
      return this.steerMissionRoute(player, eng, groundAt, weaponsFree, dt);
    }
    return this.steerFormation(player, groundAt);
  }

  private steerFormation(player: SimState, groundAt: (x: number, y: number) => number): Goal {
    // Leader on the ground or crawling: hold overhead.
    if (player.data.weightOnWheels || player.data.tas < 90) {
      const ang = this.time * 0.07;
      const x = player.pos.x + Math.cos(ang) * 2_500;
      const y = player.pos.y + Math.sin(ang) * 2_500;
      return { pos: { x, y, z: groundAt(x, y) + 600 }, speedMs: 200, tfr: false, clearanceM: 300, maxG: 3, hard: true };
    }
    const fp = this.formationPoint(player);
    const vh = Math.hypot(player.vel.x, player.vel.y);
    const fx = vh > 1 ? player.vel.x / vh : Math.sin(player.data.heading);
    const fy = vh > 1 ? player.vel.y / vh : Math.cos(player.data.heading);
    const ex = fp.x - this.state.pos.x;
    const ey = fp.y - this.state.pos.y;
    const dist = Math.hypot(ex, ey);
    const along = ex * fx + ey * fy; // positive: he is behind his place
    const low = this.isStrikeJet() && player.data.altitudeAgl < 240;
    const far = dist > 3_000;
    const lead = far ? 0 : clamp(player.data.tas * 3, 450, 1_500);
    return {
      pos: { x: fp.x + fx * lead, y: fp.y + fy * lead, z: fp.z + (far ? 0 : player.vel.z * 3) },
      speedMs: far ? player.data.tas + 120 : clamp(player.data.tas + along * 0.12, Math.max(110, player.data.tas - 60), player.data.tas + 120),
      tfr: low,
      clearanceM: low ? clamp(player.data.altitudeAgl, 68, 200) : 120,
      maxG: 4,
      hard: true,
    };
  }

  // ---- Route Following & Target Prosecution ----

  private steerMissionRoute(
    player: SimState,
    eng: Engagement,
    groundAt: (x: number, y: number) => number,
    weaponsFree: boolean,
    dt: number,
  ): Goal {
    const idx = clamp(this.state.waypointIndex, 0, this.route.length - 1);
    const wp = this.route[idx]!;
    this.state.activeWaypointCode = wp.code;

    const toX = wp.x - this.state.pos.x;
    const toY = wp.y - this.state.pos.y;
    const distToWp = Math.hypot(toX, toY);

    // On IP or TGT leg (or inside standoff weapon range of Soviet forces near TGT), prosecute Soviet targets with the right weapons
    if (weaponsFree && this.state.agmLeft > 0 && (wp.kind === 'ip' || wp.kind === 'target')) {
      const tgtWp = this.route.find((w) => w.kind === 'target') ?? wp;
      const maxSearch = Math.max(this.maxCarriedGroundRangeM() + 10_000, 35_000);
      const distToTgtArea = Math.hypot(tgtWp.x - this.state.pos.x, tgtWp.y - this.state.pos.y);
      if (distToTgtArea <= maxSearch && this.time >= this.nextWeaponS) {
        const picked = this.pickBestGroundTarget(eng, { x: tgtWp.x, y: tgtWp.y, z: 0 }, 38_000);
        if (picked) {
          this.state.targetId = picked.target.uid;
          this.state.targetKind = 'ground';
          this.state.targetName = picked.target.type.name;
          this.extending = false;
          this.pushCallout(
            `Tally Soviet ${picked.target.type.name} near ${tgtWp.code} — prosecuting with ${picked.weapon.name}!`,
            'urgent',
          );
          return this.steerGroundAttack(eng, player, groundAt, weaponsFree, dt);
        }
      }
    }

    // Waypoint arrival & automatic leg progression: close to it, or gone past it too near to be worth turning back
    const arrivalRadius = wp.kind === 'rtb' ? 1_800 : 2_200;
    const gonePast = distToWp < 6_000 && toX * this.state.vel.x + toY * this.state.vel.y < 0;
    if ((distToWp <= arrivalRadius || (wp.kind !== 'rtb' && gonePast)) && idx < this.route.length - 1) {
      if (!this.announcedWaypoints.has(idx)) {
        this.announcedWaypoints.add(idx);
        const nextWp = this.route[idx + 1]!;
        if (wp.kind === 'target' && !weaponsFree) {
          this.pushCallout(`Over target area ${wp.code}, ROE Weapons Hold — visual plots recorded, turning for ${nextWp.code}!`, 'normal');
        } else if (wp.kind === 'ip') {
          this.pushCallout(`Passing ${wp.code} — switches hot, inbound ${nextWp.code}!`, 'normal');
        } else if (wp.kind === 'target') {
          this.pushCallout(`Target area clear — turning egress for ${nextWp.code}!`, 'normal');
        } else if (nextWp.kind === 'rtb') {
          this.pushCallout(`Passing ${wp.code} — proceeding RTB ${nextWp.code}.`, 'normal');
        }
      }
      this.state.waypointIndex = idx + 1;
      this.state.activeWaypointCode = this.route[this.state.waypointIndex]!.code;
    }

    const activeWp = this.route[clamp(this.state.waypointIndex, 0, this.route.length - 1)]!;
    const plannedM = Math.max(65, activeWp.altitudeFt * FT_TO_M);
    const lowLeg = activeWp.altitudeFt <= 800;
    const clearanceM = lowLeg ? clamp(plannedM, 65, 240) : 120;

    // Fly slight starboard combat spread (220 m) off the waypoint line so wingman never collides with player on the same route
    let tx = activeWp.x;
    let ty = activeWp.y;
    const legDist = Math.hypot(tx - this.state.pos.x, ty - this.state.pos.y);
    if (legDist > 4_000) {
      const hdg = Math.atan2(tx - this.state.pos.x, ty - this.state.pos.y);
      tx += Math.cos(hdg) * 200;
      ty -= Math.sin(hdg) * 200;
    }

    // At final RTB waypoint, orbit gently or rejoin player
    if (activeWp.kind === 'rtb' && legDist <= 5_000) {
      const around = Math.atan2(this.state.pos.x - activeWp.x, this.state.pos.y - activeWp.y) + 0.7;
      tx = activeWp.x + Math.sin(around) * 3_500;
      ty = activeWp.y + Math.cos(around) * 3_500;
    }

    const groundZ = groundAt(tx, ty);
    const goalZ = lowLeg ? groundZ + clearanceM : Math.max(plannedM, groundZ + 180);

    // Match player cruise speed if nearby on the same corridor, otherwise fly brisk tactical cruise (255-285 m/s)
    const distToPlayer = Math.hypot(player.pos.x - this.state.pos.x, player.pos.y - this.state.pos.y);
    const baseCruise = this.isStrikeJet() ? (lowLeg ? 285 : 255) : 265;
    let speedMs = distToPlayer < 4_500
      ? clamp(player.data.tas, 190, 325)
      : baseCruise;
    if (this.goingHome === 'damage') speedMs = 210;
    else if (this.goingHome === 'bingo') speedMs = 230;

    return { pos: { x: tx, y: ty, z: goalZ }, speedMs, tfr: lowLeg && !this.goingHome, clearanceM, maxG: 3, hard: legDist < 8_000 };
  }

  private steerGroundAttack(
    eng: Engagement,
    player: SimState,
    groundAt: (x: number, y: number) => number,
    weaponsFree: boolean,
    dt: number,
  ): Goal {
    const gt = eng.strike.ground.find((g) => g.uid === this.state.targetId && !g.destroyed);
    const stock = gt ? this.pickBestWeaponForGround(gt, this.state.order === 'attack-target') : null;
    const spec = stock ? this.weaponSpec(stock) : null;
    if (!gt || !stock || !spec || !weaponsFree) {
      this.finishGroundAttack();
      return this.steerFormation(player, groundAt);
    }

    const prof = weaponProfileFor(stock.weaponClass);
    const dx = gt.pos.x - this.state.pos.x;
    const dy = gt.pos.y - this.state.pos.y;
    const d = Math.hypot(dx, dy);
    const brg = Math.atan2(dx, dy);
    const offBore = Math.abs(wrapRad(brg - this.state.headingRad));
    const dropped = isBombClass(stock.weaponClass);

    // Too close and pointing the wrong way to get a shot: go out far enough to come round again.
    if (!this.extending && d < Math.max(2_500, prof.minRangeM) && offBore > 50 * DEG) this.extending = true;
    if (this.extending && d > Math.max(6_000, prof.minRangeM * 1.5)) this.extending = false;

    let aimX = gt.pos.x;
    let aimY = gt.pos.y;
    let released = false;
    if (!this.extending && this.time >= this.nextWeaponS) {
      if (dropped) {
        const sight = this.bombSight(eng, spec, gt, dt);
        if (sight) {
          aimX = sight.aimX;
          aimY = sight.aimY;
          if (sight.releaseInS !== null && offBore <= 60 * DEG) {
            this.dropStick(eng, spec, stock, gt, sight.releaseInS);
            released = true;
          }
        }
      } else if (d <= prof.releaseRangeM && d >= prof.minRangeM * 0.65 && offBore <= prof.maxOffBoresightRad) {
        if (spec.motor && spec.seeker && eng.launchAgFrom(WINGMAN, spec, gt.uid)) {
          this.consumeWeapon(stock.weaponId);
          released = true;
        }
      }
    }
    if (released) {
      this.nextWeaponS = this.time + (prof.maxRangeM > 10_000 ? 14 : 9);
      this.pushCallout(this.groundLaunchBrevity(stock.weaponClass, stock.name, gt.type.name), 'urgent');
      this.targetPassesDone += 1;
      // After releasing: break off, or re-attack another target if on 'fly-route' with ordnance left
      this.finishGroundAttack();
    }

    const ahead = Math.min(d, 3_500);
    const over = this.extending ? this.state.headingRad : Math.atan2(aimX - this.state.pos.x, aimY - this.state.pos.y);
    const legX = this.state.pos.x + Math.sin(over) * (this.extending ? 3_000 : ahead);
    const legY = this.state.pos.y + Math.cos(over) * (this.extending ? 3_000 : ahead);
    const z = Math.max(0, groundAt(gt.pos.x, gt.pos.y), groundAt(legX, legY)) + prof.approachAglM;
    return {
      pos: { x: legX, y: legY, z },
      speedMs: prof.approachSpeedMs,
      tfr: prof.tfrApproach,
      clearanceM: prof.tfrApproach ? clamp(prof.approachAglM, 75, 240) : 120,
      maxG: 4,
      hard: true,
    };
  }

  /**
   * The bomb sight: where a bomb let go now would fall, how to steer to put that on the target, and whether it is time.
   * `releaseInS` is how far into this step the impact point reaches the target (null if not yet, or not lined up).
   */
  private bombSight(
    eng: Engagement,
    spec: WeaponSpec,
    gt: GroundTarget,
    dt: number,
  ): { aimX: number; aimY: number; releaseInS: number | null } | null {
    const s = this.state;
    const hs = Math.hypot(s.vel.x, s.vel.y);
    if (hs < 80 || !spec.aero) return null;
    const height = Math.max(20, s.pos.z - gt.pos.z);
    const d = Math.hypot(gt.pos.x - s.pos.x, gt.pos.y - s.pos.y);
    // Not worth working out until the target is near the longest the bomb could carry.
    if (d > hs * Math.sqrt((2 * height) / 9.81) + 2_000) return null;
    const hit = eng.strike.forecastFrom(spec, s.pos, s.vel);
    if (!hit) return null;
    const ux = s.vel.x / hs;
    const uy = s.vel.y / hs;
    const ex = hit.pos.x - gt.pos.x;
    const ey = hit.pos.y - gt.pos.y;
    const along = ex * ux + ey * uy; // negative: it would fall short
    const cross = ex * uy - ey * ux;
    const lined = Math.abs(cross) <= (STICK_CROSS_M[spec.class] ?? 40);
    const early = spec.class === 'lgb' ? 120 : 0; // a guided bomb can make up a little
    const due = along >= -(hs * dt + early) && along <= 120;
    return {
      aimX: gt.pos.x - uy * cross,
      aimY: gt.pos.y + ux * cross,
      releaseInS: lined && due ? clamp(-along / hs, 0, dt) : null,
    };
  }

  /** Let go a stick centred on the target: the same bombs as the player's, from where he is, with his speed. */
  private dropStick(eng: Engagement, spec: WeaponSpec, stock: WingmanWeaponStock, gt: GroundTarget, inS: number): void {
    const n = Math.max(1, Math.min(stock.count, STICK_BOMBS[stock.weaponClass] ?? 1));
    const s = this.state;
    for (let i = 0; i < n; i++) {
      const t = inS + (i - (n - 1) / 2) * STICK_GAP_S;
      const pos = { x: s.pos.x + s.vel.x * t, y: s.pos.y + s.vel.y * t, z: s.pos.z + s.vel.z * t - 1.5 };
      eng.strike.dropFrom(spec, pos, { ...s.vel }, WINGMAN, gt.uid);
      this.consumeWeapon(stock.weaponId);
    }
  }

  private finishGroundAttack(): void {
    this.state.targetId = null;
    this.state.targetKind = null;
    this.state.targetName = null;
    this.extending = false;
    if (this.state.order === 'fly-route' && this.route.length > 0) {
      // Advance past IP/TGT onto Egress once ordnance is expended or 2 strike passes completed
      const cur = this.route[clamp(this.state.waypointIndex, 0, this.route.length - 1)];
      if (cur && (cur.kind === 'ip' || cur.kind === 'target') && (this.state.agmLeft === 0 || this.targetPassesDone >= 2)) {
        const egrIdx = this.route.findIndex((w, i) => i > this.state.waypointIndex && (w.kind === 'egress' || w.kind === 'rtb'));
        if (egrIdx >= 0) {
          this.state.waypointIndex = egrIdx;
          this.state.activeWaypointCode = this.route[egrIdx]!.code;
          this.pushCallout(`Off target — turning egress via ${this.route[egrIdx]!.code}!`, 'normal');
        }
      }
    } else if (this.state.order === 'attack-target') {
      this.state.order = this.route.length > 0 ? 'fly-route' : 'rejoin';
    }
  }

  private steerAirAttack(eng: Engagement, player: SimState, groundAt: (x: number, y: number) => number, weaponsFree: boolean): Goal {
    const air = eng.targets.find((t) => t.id === this.state.targetId && !t.down && !t.fall && !t.damage?.destroyed);
    if (!air) {
      this.state.targetId = null;
      this.state.targetKind = null;
      this.state.targetName = null;
      if (this.state.order !== 'cover-me') this.state.order = this.route.length > 0 ? 'fly-route' : 'rejoin';
      return this.steerFormation(player, groundAt);
    }

    const tp = air.entity.pos;
    const d = length(sub(tp, this.state.pos));
    const stock = this.pickBestAirWeapon(d);
    if (weaponsFree && stock && this.time >= this.nextWeaponS) {
      const prof = weaponProfileFor(stock.weaponClass);
      const brg = Math.atan2(tp.x - this.state.pos.x, tp.y - this.state.pos.y);
      const offBore = Math.abs(wrapRad(brg - this.state.headingRad));
      if (d <= prof.releaseRangeM && d >= prof.minRangeM && offBore <= prof.maxOffBoresightRad && this.fireAam(eng, player, air, stock)) {
        this.nextWeaponS = this.time + 12;
        const brevity = stock.weaponClass === 'aam-sarh' ? 'Fox One' : 'Fox Two';
        this.pushCallout(`${brevity} — ${stock.name} on ${air.data.name}!`, 'urgent');
      }
    }

    const lead = clamp(d / 600, 0, 6);
    return {
      pos: { x: tp.x + air.entity.vel.x * lead, y: tp.y + air.entity.vel.y * lead, z: tp.z + air.entity.vel.z * lead },
      speedMs: d > 8_000 ? null : Math.max(260, length(air.entity.vel) + 60),
      tfr: false,
      clearanceM: 150,
      maxG: 6.5,
      hard: true,
    };
  }

  /** Fire one air-to-air missile if its seeker or radar can have the target and the leader is not in the way. */
  private fireAam(eng: Engagement, player: SimState, target: CombatTarget, stock: WingmanWeaponStock): boolean {
    const spec = this.weaponSpec(stock);
    if (!spec?.seeker || !spec.motor) return false;
    // One of his on its way to this one is enough for now.
    if (eng.missiles.some((m) => !m.done && m.shooterId === WINGMAN && m.seeker.targetId === target.id)) return false;
    const to = sub(target.entity.pos, this.state.pos);
    const R = length(to);
    const toPlayer = sub(player.pos, this.state.pos);
    const rp = length(toPlayer);
    if (rp > 10 && rp < R && dot(to, toPlayer) / (R * rp) > 0.99) return false;
    if (stock.weaponClass === 'aam-ir') {
      const nose = qRotate(this.state.q, { x: 1, y: 0, z: 0 });
      if (!eng.irSeekerSees(spec.seeker, this.state.pos, nose, target.id)) return false;
    } else if (eng.b.env.los && !lineOfSight(eng.b.env.los, this.state.pos, target.entity.pos, { k: K_RADAR }).clear) {
      return false;
    }
    if (!eng.launchFrom(WINGMAN, target.id, spec)) return false;
    this.consumeWeapon(stock.weaponId);
    if (stock.weaponClass === 'aam-sarh') this.illuminatingId = target.id;
    return true;
  }

  /** Keep the radar on a semi-active missile's target while it flies, unless he has to turn away. */
  private updateIllumination(eng: Engagement): void {
    const id = this.illuminatingId;
    if (!id) return;
    const t = eng.target(id);
    const flying = eng.missiles.some((m) => !m.done && m.shooterId === WINGMAN && m.weapon.class === 'aam-sarh' && m.seeker.targetId === id);
    if (!t || t.down || t.fall || !flying || this.state.evading) {
      this.illuminatingId = null;
      return;
    }
    const to = sub(t.entity.pos, this.state.pos);
    const nose = qRotate(this.state.q, { x: 1, y: 0, z: 0 });
    if (dot(nose, to) < Math.cos(60 * DEG) * length(to)) this.illuminatingId = null;
  }

  // ---- Threat Assessment & TSR-2 Low-Level Speed + TFR Evasion ----

  private assessThreat(
    eng: Engagement,
    groundAt: (x: number, y: number) => number,
    dt: number,
  ): {
    pos: Vec3;
    rangeM: number;
    missileRangeM: number;
    missileKind: 'ir' | 'radar' | null;
    name: string;
  } | null {
    this.jumped = false;
    const hasRwr = aircraftHasRwr(this.kit.spec.id);
    let bestFighter: { t: CombatTarget; d: number; closingMs: number; spiked: boolean } | null = null;
    const natoTrackedIds = new Set(eng.natoIads.tracks(eng.time).map((tr) => tr.targetId));
    for (const t of eng.targets) {
      if (t.down || t.fall || t.team !== 'red' || !t.fighterAi) continue;
      if (t.damage?.destroyed) continue;
      const dx = this.state.pos.x - t.entity.pos.x;
      const dy = this.state.pos.y - t.entity.pos.y;
      const d = Math.hypot(dx, dy);
      if (d > 26_000) continue;
      const closingMs = d > 1 ? (t.entity.vel.x * dx + t.entity.vel.y * dy) / d : 0;
      const dangerous = d < 16_000 || (d < 22_000 && closingMs > 30) || (this.state.evading && d < 26_000);
      if (!dangerous) continue;

      // Require real sensor awareness: emitting fighter radar (RWR + clear radar LOS), forward radar cone, optical visual, NATO IADS, or recent 30s contact memory
      const radarLosClear = !eng.b.env.los || lineOfSight(eng.b.env.los, this.state.pos, t.entity.pos, { k: K_RADAR }).clear;
      const radarEmitting = hasRwr && Boolean(t.fighterAi.spec.radar && t.fighterAi.radarEmitting) && radarLosClear;
      const fwdDetected = this.detectBanditSensor(eng, t, groundAt);
      const iadsTracked = natoTrackedIds.has(t.id);
      if (radarEmitting || fwdDetected || iadsTracked) {
        this.knownBanditUntilS.set(t.id, this.time + 30.0);
      } else {
        const knownUntil = this.knownBanditUntilS.get(t.id);
        if (!knownUntil || knownUntil < this.time) continue;
      }

      if (d < JUMP_CLOSE_RANGE_M || (d < JUMP_CLOSING_RANGE_M && closingMs > 0)) this.jumped = true;
      if (!bestFighter || d < bestFighter.d) {
        bestFighter = { t, d, closingMs, spiked: radarEmitting };
      }
    }

    let closestMissile: { pos: Vec3; d: number; kind: 'ir' | 'radar'; name: string } | null = null;
    for (const m of eng.missiles) {
      if (m.done || m.team !== 'red') continue;
      const d = Math.hypot(m.st.pos.x - this.state.pos.x, m.st.pos.y - this.state.pos.y);
      const isIr = m.weapon.class === 'aam-ir';
      if (d >= (isIr ? 6_500 : 12_000)) continue;
      if (!eng.crewKnowsOfMissile(WINGMAN, this.state, m.id, m.st.pos, m.st.motorOn, !isIr, hasRwr, dt)) continue;
      if (m.seeker.targetId === WINGMAN && m.shooterId && eng.target(m.shooterId)?.fighterAi) this.jumped = true;
      if (!closestMissile || d < closestMissile.d) {
        closestMissile = {
          pos: m.st.pos,
          d,
          kind: isIr ? 'ir' : 'radar',
          name: m.weapon.name,
        };
      }
    }
    for (const sm of eng.samDefense.missiles) {
      if (sm.done) continue;
      const d = Math.hypot(sm.st.pos.x - this.state.pos.x, sm.st.pos.y - this.state.pos.y);
      const detectR = sm.targetId === WINGMAN ? 24_000 : 14_000;
      if (d >= detectR) continue;
      const irSam = sm.spec.guidanceMode === 'ir';
      if (!eng.crewKnowsOfMissile(WINGMAN, this.state, sm.id, sm.st.pos, sm.st.motorOn, !irSam, hasRwr, dt)) continue;
      if (!closestMissile || d < closestMissile.d) {
        closestMissile = { pos: sm.st.pos, d, kind: irSam ? 'ir' : 'radar', name: sm.spec.name };
      }
    }

    // Active RWR spike from an unsuppressed Soviet SAM fire-control radar tracking above floor while not prosecuting that site
    if (hasRwr && !closestMissile && eng.samDefense.enabled && !eng.samDefense.holdFire) {
      const locking = eng.samDefense.activeLockingShooters(WINGMAN);
      if (locking.size > 0) {
        const agl = Math.max(0, this.state.pos.z - Math.max(groundAt(this.state.pos.x, this.state.pos.y), 0));
        const zones = eng.samDefense.liveThreatZones(eng.strike.ground, eng.time);
        for (const z of zones) {
          if (!z.uid || !locking.has(z.uid)) continue;
          if (this.state.targetKind === 'ground' && this.state.targetId === z.uid) continue;
          const d = Math.hypot(z.pos.x - this.state.pos.x, z.pos.y - this.state.pos.y);
          if (d < z.maxRangeM * 0.85 && agl > Math.max(70, z.minAltM * 1.15)) {
            if (!closestMissile || d < closestMissile.d) {
              closestMissile = { pos: z.pos, d, kind: 'radar', name: 'Soviet SAM FCR' };
            }
          }
        }
      }
    }

    if (closestMissile && (!bestFighter || closestMissile.d < 10_000)) {
      const res = {
        pos: closestMissile.pos,
        rangeM: bestFighter ? bestFighter.d : closestMissile.d,
        missileRangeM: closestMissile.d,
        missileKind: closestMissile.kind,
        name: closestMissile.name,
      };
      this.lastThreat = res;
      return res;
    }
    // Fighters only force automatic evasion on strike jets (TSR-2); escort fighters (F-4J/Lightning) only evade missiles automatically
    if (bestFighter && this.isStrikeJet()) {
      const res = {
        pos: bestFighter.t.entity.pos,
        rangeM: bestFighter.d,
        missileRangeM: closestMissile ? closestMissile.d : Infinity,
        missileKind: closestMissile ? closestMissile.kind : null,
        name: bestFighter.t.data.name,
        spiked: bestFighter.spiked,
      } as { pos: Vec3; rangeM: number; missileRangeM: number; missileKind: 'ir' | 'radar' | null; name: string; spiked?: boolean };
      this.lastThreat = res;
      return res;
    }
    return null;
  }

  private evaluateEvasionState(
    threat: { pos: Vec3; rangeM: number; missileRangeM: number; name: string } | null,
  ): boolean {
    if (threat) {
      this.evasionClearSinceS = null;
      if (!this.state.evading) {
        this.state.evading = true;
        this.evasionEnteredAtS = this.time;
        // Drop any current ground-attack lock while running for our life, preserving order ('fly-route') to resume later
        this.state.targetId = null;
        this.state.targetKind = null;
        this.state.targetName = null;
        this.extending = false;
        if (this.isStrikeJet()) {
          const prefix = (threat as { spiked?: boolean }).spiked === false
            ? `Bandit closing — ${threat.name}!`
            : `Spiked by ${threat.name}!`;
          this.pushCallout(
            `${prefix} Dropping to 200 ft TFR, full reheat — chaff and flares out!`,
            'urgent',
          );
        } else {
          this.pushCallout(`Defending ${threat.name} — beaming and dispensing countermeasures!`, 'urgent');
        }
      }
      return true;
    }

    if (this.state.evading) {
      // Hold evasion briefly so we don't oscillate on the 22-26 km boundary
      if (this.evasionClearSinceS === null) this.evasionClearSinceS = this.time;
      if (this.time - this.evasionClearSinceS < 4.0 && this.time - this.evasionEnteredAtS < 20.0) {
        return true;
      }
      this.state.evading = false;
      this.evasionClearSinceS = null;
      this.knownBanditUntilS.clear();
      this.lastThreat = null;
      if (this.jettisoned && this.state.agmLeft === 0 && !this.goingHome) {
        // Nothing left to attack with: a wingman's place is on his leader.
        this.state.order = 'rejoin';
        this.pushCallout('Clear of bandit — I have nothing left to attack with, rejoining you.', 'normal');
      } else {
        this.pushCallout('Clear of bandit — coming out of reheat and resuming briefed track.', 'normal');
      }
    }
    return false;
  }

  /**
   * Compute an evasive escape heading: runs away from the Soviet fighter, biases toward Egress/RTB when available,
   * prefers putting elevated Icelandic ridges between the TSR-2 and the fighter (terrain masking!), and weaves
   * with defensive beam jinks when the threat or missile is close.
   */
  private computeEscapeHeading(
    threat: { pos: Vec3; rangeM: number; missileRangeM: number },
    groundAt: (x: number, y: number) => number,
  ): number {
    const awayHdg = Math.atan2(this.state.pos.x - threat.pos.x, this.state.pos.y - threat.pos.y);

    // Bias slightly toward Egress/RTB so the wingman runs toward friendly airspace rather than deeper into Soviet territory
    let baseHdg = awayHdg;
    const safeWp = this.route.find((w) => w.kind === 'rtb') ?? this.route.find((w) => w.kind === 'egress');
    if (safeWp) {
      const homeHdg = Math.atan2(safeWp.x - this.state.pos.x, safeWp.y - this.state.pos.y);
      const diff = wrapRad(homeHdg - awayHdg);
      // Only blend up to 40 degrees toward home so we never turn back into the interceptor!
      baseHdg = wrapRad(awayHdg + clamp(diff, -40 * DEG, 40 * DEG) * 0.55);
    }

    // Terrain-masking search: test candidate escape bearings and favor valleys behind higher ridges relative to the fighter
    const score = (off: number): number => {
      const h = wrapRad(baseHdg + off);
      const px = this.state.pos.x + Math.sin(h) * 2_800;
      const py = this.state.pos.y + Math.cos(h) * 2_800;
      const gDest = groundAt(px, py);
      // Sample midpoint between candidate destination and fighter to check for a masking ridge
      const midX = (px + threat.pos.x) * 0.5;
      const midY = (py + threat.pos.y) * 0.5;
      const gRidge = groundAt(midX, midY);
      const maskingBonus = Math.max(0, gRidge - gDest) * 0.35;
      const awayAlignment = Math.cos(off) * 90;
      return awayAlignment + maskingBonus;
    };
    // He picks a way out and holds it. Changing his mind every second costs the speed that is saving him, so another valley
    // has to be clearly better, and it is only reconsidered every few seconds.
    if (this.time >= this.nextEscapePickS) {
      this.nextEscapePickS = this.time + 4;
      let best = this.escapeOffsetRad;
      let bestScore = score(best) + 30;
      for (const off of [0, -32 * DEG, 32 * DEG, -58 * DEG, 58 * DEG]) {
        const s = score(off);
        if (s > bestScore) {
          bestScore = s;
          best = off;
        }
      }
      this.escapeOffsetRad = best;
    }
    const bestHdg = wrapRad(baseHdg + this.escapeOffsetRad);
    // Weave only when something is nearly on him: a missile close behind, or a fighter within gun range.
    if (threat.missileRangeM < 7_000 || threat.rangeM < 3_000) {
      return wrapRad(bestHdg + Math.sin(this.time * 0.95) * 15 * DEG);
    }
    return bestHdg;
  }

  /**
   * Multi-point forward terrain lookahead along current heading & speed.
   * Ensures TFR smoothly climbs ahead of upcoming Icelandic mountains and settles cleanly into valleys after crests.
   */
  private sampleTerrainEnvelope(groundAt: (x: number, y: number) => number, clearanceM: number): number {
    const sh = Math.sin(this.state.headingRad);
    const ch = Math.cos(this.state.headingRad);
    const spd = Math.max(160, this.state.speedMs);
    const localG = groundAt(this.state.pos.x, this.state.pos.y);
    let requiredZ = localG + clearanceM;
    // Look ahead 0.8 s, 1.8 s, 3.2 s, 5.0 s, 7.2 s (up to ~3 km ahead at Mach 1.2). Ground further off only counts for what he
    // could not climb on the way to it, so that he settles into the valleys instead of riding along the tops.
    const times = [0.8, 1.8, 3.2, 5.0, 7.2];
    for (const t of times) {
      const dist = spd * t;
      const g = groundAt(this.state.pos.x + sh * dist, this.state.pos.y + ch * dist);
      // Slightly tighter margin on far lookahead so we start climbing smoothly ahead of steep ridges
      const need = g + clearanceM + (t >= 3.0 ? 18 : 6) - spd * Math.max(0, t - 1.8) * CLIMB_CREDIT;
      if (need > requiredZ) requiredZ = need;
    }
    return Math.max(requiredZ, clearanceM);
  }

  /** Opportunistic AIM-9L snap-shot if a Soviet fighter crosses inside 4.8 km forward cone while passing/escaping. */
  private tryDefensiveAim9Snap(eng: Engagement, player: SimState): void {
    const ir = this.state.weapons.find((w) => w.weaponClass === 'aam-ir' && w.count > 0);
    if (!ir) return;
    for (const t of eng.targets) {
      if (t.down || t.fall || t.team !== 'red' || t.damage?.destroyed) continue;
      const dx = t.entity.pos.x - this.state.pos.x;
      const dy = t.entity.pos.y - this.state.pos.y;
      const dz = t.entity.pos.z - this.state.pos.z;
      const d = Math.hypot(dx, dy, dz);
      if (d < 550 || d > 4_800) continue;
      const offBore = Math.abs(wrapRad(Math.atan2(dx, dy) - this.state.headingRad));
      if (offBore > 34 * DEG) continue;
      if (!this.fireAam(eng, player, t, ir)) continue;
      this.nextWeaponS = this.time + 10;
      this.pushCallout(
        this.state.evading
          ? `Fox Two — defensive ${ir.name} snap-shot on ${t.data.name} on the way through!`
          : `Fox Two — ${ir.name} on ${t.data.name}!`,
        'urgent',
      );
      return;
    }
  }

  // ---- Weapon & Target Selection Helpers ----

  /** How hard the jamming pod he carries can transmit (dB). 0 if he has none. */
  private jammerDb(): number {
    return this.carried.reduce((best, c) => Math.max(best, c.weapon.pod?.ecmDb ?? 0), 0);
  }

  /**
   * Is a hostile radar on him: a SAM tracking him, a fighter locked on, or a radar-guided missile coming? These are the
   * same cues on which the player's back-seater switches the pod on, and like his it then stays on.
   */
  private isPainted(eng: Engagement): boolean {
    if (eng.samDefense.activeLockingShooters(WINGMAN).size > 0) return true;
    if (eng.targets.some((t) => t.team === 'red' && !t.down && !t.fall && t.fighterAi?.radarLocked && t.fighterAi.targetId === WINGMAN)) return true;
    return eng.missiles.some((m) => !m.done && m.team === 'red' && m.weapon.class === 'aam-sarh' && m.seeker.targetId === WINGMAN);
  }

  private weaponSpec(stock: WingmanWeaponStock): WeaponSpec | null {
    return this.kit.weapons.get(stock.weaponId) ?? this.carried.find((c) => c.weapon.id === stock.weaponId)?.weapon ?? null;
  }

  /**
   * Let go of everything outside the bay that only slows him down: attack stores, and radar missiles he will not stop to
   * guide. The bay load, Sidewinders and pods stay.
   */
  private jettisonStores(): void {
    const dumped = this.carried.filter(
      (c) => c.station.kind !== 'bay' && (isGroundClass(c.weapon.class) || c.weapon.class === 'aam-sarh'),
    );
    if (dumped.length === 0) return;
    this.carried = this.carried.filter((c) => !dumped.includes(c));
    const byName = new Map<string, number>();
    for (const c of dumped) {
      const stock = this.state.weapons.find((w) => w.weaponId === c.weapon.id && w.count > 0);
      if (stock) stock.count -= 1;
      byName.set(c.weapon.name, (byName.get(c.weapon.name) ?? 0) + 1);
    }
    this.jettisoned = true;
    this.syncWeaponCounts();
    this.applyStores();
    const list = [...byName].map(([name, n]) => `${n} × ${name}`).join(', ');
    this.pushCallout(`Fighters on me — jettisoning ${list}!`, 'urgent');
  }

  /** What the stores still on him weigh and drag. */
  private storesNow(): StoresEffect {
    const eff = storesEffect(this.carried, 0, this.fittedStations);
    // Anything he has that is not hung on a known station (an assumed fit) still weighs something.
    const loose = missileLoadEffect(this.state.weapons.map((w) => ({
      weapon: this.kit.weapons.get(w.weaponId),
      count: w.count - this.carried.filter((c) => c.weapon.id === w.weaponId).length,
    })));
    return { ...eff, massKg: eff.massKg + loose.massKg, dragAreaM2: eff.dragAreaM2 + loose.dragAreaM2 };
  }

  private applyStores(): void {
    if (this.airframe) setAirframeStores(this.airframe, this.storesNow());
  }

  /** How many of this unit's own weapons are already on their way to it. */
  private inFlightAt(eng: Engagement, uid: string): number {
    return eng.missiles.filter((m) => !m.done && m.shooterId === WINGMAN && m.groundTargetUid === uid).length
      + (eng.strike.bombs.some((b) => b.ownerId === WINGMAN && b.aimUid === uid) ? 2 : 0);
  }

  private pickBestWeaponForGround(gt: GroundTarget, allowFallback = false): WingmanWeaponStock | null {
    let best: WingmanWeaponStock | null = null;
    let bestScore = 0;
    for (const w of this.state.weapons) {
      if (w.count <= 0 || !isGroundClass(w.weaponClass)) continue;
      const sc = weaponSuitability(w.weaponClass, gt);
      if (sc > bestScore) {
        bestScore = sc;
        best = w;
      }
    }
    if (best) return best;
    if (allowFallback) {
      return this.state.weapons.find((w) => w.count > 0 && isGroundClass(w.weaponClass) && w.weaponClass !== 'ashm') ?? null;
    }
    return null;
  }

  private pickBestGroundTarget(
    eng: Engagement,
    near: Vec3,
    maxRadiusM: number,
  ): { target: GroundTarget; weapon: WingmanWeaponStock } | null {
    const hostiles = eng.strike.ground.filter(
      (g) => !g.destroyed && g.type.kind !== 'marker' && !g.type.scoring && g.type.faction !== 'nato' && g.type.faction !== 'neutral',
    );
    if (hostiles.length === 0) return null;

    let best: { target: GroundTarget; weapon: WingmanWeaponStock; score: number } | null = null;
    for (const gt of hostiles) {
      const dNear = Math.hypot(gt.pos.x - near.x, gt.pos.y - near.y);
      if (dNear > maxRadiusM) continue;
      // Wait to see what is already on its way before sending more (a warship can take a pair).
      if (this.inFlightAt(eng, gt.uid) >= (gt.type.kind === 'ship' ? 2 : 1)) continue;
      const w = this.pickBestWeaponForGround(gt, false);
      if (!w) continue;
      const dSelf = Math.hypot(gt.pos.x - this.state.pos.x, gt.pos.y - this.state.pos.y);
      let score = weaponSuitability(w.weaponClass, gt) * 2.0 - dSelf / 900;
      // Strongly prefer combat-effective (non-burning, non-withdrawing) warships & active SAM sites!
      if (!gt.burning && !gt.withdrawing) score += 65;
      if (gt.type.kind === 'sam' || gt.type.kind === 'radar') score += 20;
      if (!best || score > best.score) {
        best = { target: gt, weapon: w, score };
      }
    }
    return best ? { target: best.target, weapon: best.weapon } : null;
  }

  private pickBestAirWeapon(rangeM: number): WingmanWeaponStock | null {
    const sarh = this.state.weapons.find((w) => w.weaponClass === 'aam-sarh' && w.count > 0);
    const ir = this.state.weapons.find((w) => w.weaponClass === 'aam-ir' && w.count > 0);
    if (rangeM > 5_500 && sarh) return sarh;
    return ir ?? sarh ?? null;
  }

  private maxCarriedGroundRangeM(): number {
    let maxR = 0;
    for (const w of this.state.weapons) {
      if (w.count > 0 && isGroundClass(w.weaponClass)) {
        maxR = Math.max(maxR, weaponProfileFor(w.weaponClass).maxRangeM);
      }
    }
    return maxR;
  }

  private consumeWeapon(weaponId: string): void {
    const w = this.state.weapons.find((x) => x.weaponId === weaponId && x.count > 0);
    if (w) w.count -= 1;
    // Take the outermost round of a multiple rack first, so the rack stays on until it is empty.
    let at = -1;
    this.carried.forEach((c, i) => {
      if (c.weapon.id === weaponId && (at < 0 || (c.rackIndex ?? 0) >= (this.carried[at]!.rackIndex ?? 0))) at = i;
    });
    if (at >= 0) this.carried.splice(at, 1);
    this.syncWeaponCounts();
    this.applyStores();
  }

  private syncWeaponCounts(): void {
    let aam = 0;
    let agm = 0;
    for (const w of this.state.weapons) {
      if (isAirClass(w.weaponClass)) aam += w.count;
      else if (isGroundClass(w.weaponClass)) agm += w.count;
    }
    this.state.aamLeft = aam;
    this.state.agmLeft = agm;
  }

  private groundLaunchBrevity(cls: WeaponClass, weaponName: string, targetName: string): string {
    switch (cls) {
      case 'ashm': return `Bruiser — ${weaponName} away on ${targetName}!`;
      case 'agm-arm': return `Magnum — ${weaponName} away on ${targetName}!`;
      case 'agm-tv': return `Rifle — ${weaponName} away on ${targetName}!`;
      case 'lgb': return `Paveway away — lasing ${targetName}!`;
      case 'cluster':
      case 'bomb':
      case 'bomb-retarded':
        return `Bombs away — ${weaponName} on ${targetName}!`;
      default:
        return `Weapons away on ${targetName}!`;
    }
  }

  private isStrikeJet(): boolean {
    return this.state.aircraftId === 'tsr2';
  }

  private formationPoint(player: SimState): Vec3 {
    const off = qRotate(player.q, { x: -85, y: 105, z: -8 });
    return {
      x: player.pos.x + off.x,
      y: player.pos.y + off.y,
      z: Math.max(150, player.pos.z + off.z),
    };
  }

  /** Check whether wingman detects `t` via own forward radar cone or cockpit Mark-1 visual (no ESP). */
  /** Has this sensor had the bandit long enough to call it? The difficulty sets how much of the full time he needs. */
  private pickedUp(eng: Engagement, id: string, by: 'visual' | 'radar', fullS: number): boolean {
    const key = `${by}:${id}`;
    let s = this.sightings.get(key);
    if (!s || this.time - s.lastS > 1.5) this.sightings.set(key, (s = { sinceS: this.time, lastS: this.time }));
    s.lastS = this.time;
    return this.time - s.sinceS >= fullS * eng.crewAlertness.spotFactor - 1e-9;
  }

  private detectBanditSensor(
    eng: Engagement,
    t: CombatTarget,
    groundAt: (x: number, y: number) => number,
    immediate = false,
  ): 'radar' | 'visual' | null {
    const to = sub(t.entity.pos, this.state.pos);
    const R = length(to);
    if (R < 1) return 'visual';
    const dir = { x: to.x / R, y: to.y / R, z: to.z / R };
    const cp = Math.cos(this.state.pitchRad);
    const fwd: Vec3 = {
      x: Math.sin(this.state.headingRad) * cp,
      y: Math.cos(this.state.headingRad) * cp,
      z: Math.sin(this.state.pitchRad),
    };
    const offNoseDeg = Math.acos(clamp(dot(fwd, dir), -1, 1)) / DEG;

    // 1. Cockpit visual (14 km baseline, daylight/reheat, target size, look-down ground camo, cloud transmission & optical LOS)
    const losOpt = !eng.b.env.los || lineOfSight(eng.b.env.los, this.state.pos, t.entity.pos, { k: K_OPTICAL }).clear;
    if (losOpt) {
      const visT = transmission(eng.b.env.air, this.state.pos, t.entity.pos, 'visible').t;
      if (visT >= 0.12) {
        const inReheat = (t.entity.engine?.reheat ?? 0) > 0.15;
        const dayF = daylightVisualFactor(eng.b.env.sunDir.z, inReheat);
        const areaM2 = t.entity.signatures?.visual?.presentedAreaM2?.side ?? 45;
        const sizeF = visualSizeFactor(areaM2);
        const tgtGnd = Math.max(0, eng.b.env.los ? eng.b.env.los.heightAt(t.entity.pos.x, t.entity.pos.y) : groundAt(t.entity.pos.x, t.entity.pos.y));
        const tgtAgl = Math.max(0, t.entity.pos.z - tgtGnd);
        const elDeg = Math.asin(clamp(dir.z, -1, 1)) / DEG;
        const lookDownCamo = elDeg < -4 && tgtAgl < 650 ? (inReheat ? 0.55 : 0.35) : 1.0;
        const maxVis = 14_000 * Math.sqrt(visT) * dayF * sizeF * lookDownCamo;
        if (R <= maxVis && (immediate || this.pickedUp(eng, t.id, 'visual', spotTimeS(R, maxVis)))) return 'visual';
      }
    }

    // 2. Wingman forward radar scan (±55° cone, 42 km clear range, terrain LOS & basic low-level clutter attenuation)
    if (offNoseDeg <= 55 && R <= 42_000) {
      const losRad = !eng.b.env.los || lineOfSight(eng.b.env.los, this.state.pos, t.entity.pos, { k: K_RADAR }).clear;
      if (losRad) {
        const tgtGnd = Math.max(0, eng.b.env.los ? eng.b.env.los.heightAt(t.entity.pos.x, t.entity.pos.y) : groundAt(t.entity.pos.x, t.entity.pos.y));
        const tgtAgl = Math.max(0, t.entity.pos.z - tgtGnd);
        const maxRdr = tgtAgl < 250 && this.state.pos.z - tgtGnd > 1_200 ? 22_000 : 42_000;
        if (R <= maxRdr && (immediate || this.pickedUp(eng, t.id, 'radar', RADAR_ACQUIRE_S))) return 'radar';
      }
    }
    return null;
  }

  private findDetectedHostileAir(
    eng: Engagement,
    from: Vec3,
    groundAt: (x: number, y: number) => number,
    maxRangeM: number,
    opts?: { immediate?: boolean; excludeIds?: ReadonlySet<string> },
  ): { target: CombatTarget; by: 'visual' | 'radar' | 'iads' } | null {
    const natoTrackedIds = new Set(eng.natoIads.tracks(eng.time).map((tr) => tr.targetId));
    let best: { target: CombatTarget; by: 'visual' | 'radar' | 'iads'; d: number } | null = null;
    for (const t of eng.targets) {
      if (t.down || t.fall || t.team !== 'red' || t.damage?.destroyed) continue;
      if (opts?.excludeIds?.has(t.id)) continue;
      const d = Math.hypot(t.entity.pos.x - from.x, t.entity.pos.y - from.y);
      if (d >= maxRangeM) continue;
      const localBy = this.detectBanditSensor(eng, t, groundAt, opts?.immediate ?? false);
      const by: 'visual' | 'radar' | 'iads' | null = localBy ?? (natoTrackedIds.has(t.id) ? 'iads' : null);
      if (!by) continue;
      if (!best || d < best.d) best = { target: t, by, d };
    }
    return best ? { target: best.target, by: best.by } : null;
  }

  private pushCallout(text: string, priority: WsoCallout['priority'], callsign: string = this.state.callsign): void {
    this.callouts.push({ callsign, text, spoken: `${callsign}, ${text}`, priority });
  }
}
