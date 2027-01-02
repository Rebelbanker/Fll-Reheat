import type { RunwayState } from './runwayCuts';
import type { AircraftSpec } from '../aircraft';
import { registeredAircraftSpec } from '../aircraftRegistry';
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
import { computeBingoJokerKg, homeAim, homeTrip } from '../ai/fuelPlan';
import type { LosTerrain } from '../sensors/lineOfSight';
import { stallSpeedMs, type FlightIntent, type GroundFn } from '../ai/hands';
import {
  createAiLandingState,
  createWingmanTakeoffController,
  stepAiLanding,
  type AiLandingState,
  type AiRunwayRef,
  type WingmanTakeoffController,
} from '../ai/runwayOps';
import { RADAR_ACQUIRE_S, spotTimeS } from '../ai/senses';
import { missileTtgS } from './dlz';
import { atmosphere } from '../atmosphere';
import { attitudeFromEuler } from '../attitude';
import { clockFromDeg, milesText, type WsoCallout } from '../avionics/wso';
import { trailSightFactor } from '../contrails';
import type { CountermeasureFit, DecoyKind } from '../countermeasures';
import { K_OPTICAL, K_RADAR, lineOfSight } from '../sensors/lineOfSight';
import { daylightVisualFactor, visualSizeFactor } from '../sensors/observe';
import { jammerAboardDb } from '../sensors/jamming';
import { transmission } from '../sensors/transmission';
import type { SimState } from '../sim';
import { clamp, DEG, dot, length, qRotate, sub, type Vec3 } from '../vec';
import { storesEffect, type CarriedStore, type StationSpec, type StoresEffect, weaponCall, type AiRunSpec, type WeaponClass, type WeaponSpec } from '../weapons';
import { registeredWeapon, standardLoads } from '../weaponRegistry';
import { runwayFrame, type RunwaySpec } from '../world';
import { aircraftHasRwr } from './aiCrewCm';
import { liftFraction } from './airframeFx';
import { targetDataFromAircraft } from './aiTraffic';
import type { CombatTarget, Engagement } from './engagement';
import { WINGMAN, type TargetData } from './engagementTypes';
import type { GroundTarget } from './groundTargets';
import { isTargetObscuredBySmoke } from './groundTargets';
import type { AaaThreatCue } from './navalGuns';
import { isSilentSam, avoidSamThreatRings } from './samSite';

// Pure AI Wingman flight & tactical director (VULCAN 2 for TSR-2 GR.4/GR.3A, DEVIL 2 for F-4J Phantom II, LIGHTNING 2 for Lightning F.6).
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
  /** "VULCAN 1": he is number 2 of that flight. Left out, the aircraft's own. */
  leadCallsign?: string;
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
  /** Engine throttle demand when `speedMs` is null: 0 idle, 1 dry military power, 2 full reheat (default 2). */
  power?: number;
}

type WingmanThreatKind = 'radar-missile' | 'ir-missile' | 'eo-missile' | 'fighter' | 'sam-lock' | 'aaa';

interface WingmanThreat {
  kind: WingmanThreatKind;
  /** Instantaneous position of the incoming missile, fighter, or gun site. */
  pos: Vec3;
  /** Instantaneous velocity of the incoming missile (for ttgS-phased evasion). */
  missileVel?: Vec3 | null;
  /** Estimated missile time-to-go (s). */
  ttgS?: number;
  /** Illuminating radar / launcher origin (for Doppler beaming perpendicular to the emitter). */
  emitterPos: Vec3;
  rangeM: number;
  missileRangeM: number;
  missileKind: 'ir' | 'radar' | null;
  name: string;
  spiked?: boolean;
  clutterFloorM?: number;
}

const FT_TO_M = 0.3048;

/**
 * Jumped: a fighter's missile is coming at him, or a fighter he knows about is coming straight at him inside the first range, or is inside the
 * second whichever way it is going. A fighter merely somewhere about makes him run, but not throw the attack away.
 */
const JUMP_CLOSING_RANGE_M = 15_000;
const JUMP_CLOSE_RANGE_M = 5_000;
/** Closing at this much of his own speed, he is pointing at the wingman and not at somebody else (estimated). */
const JUMP_POINTING_FRAC = 0.8;
/** How near a fighter without long-range missiles has to be to worry him, as a share of the distance for one with them (estimated). */
const SHORT_REACH_FRAC = 0.6;
/** Chased this far from his leader, he does not go on to the target alone (m, estimated). */
const CUT_OFF_M = 30_000;

/** Height of the run in to a target, and how far from it he starts the climb to aim a guided bomb or a TV missile (m). */
const LOW_RUN_M = 75;
/** How far a long-range missile ship or battery is a danger to him at that height (m): from 50 km a low TSR-2 comes home, from 40 half do. */
const LOW_RING_M = 45_000;
/** Below this height he presses on through a radar lock from farther than this (m, estimated). */
const LOW_LOCK_AGL_M = 180;
const LOW_LOCK_M = 15_000;
/** A bridge this near the target waypoint is what the strike was sent to drop (m). */
const BRIEFED_BRIDGE_M = 500;
/** Fastest he follows a leader low down: about 780 knots, inside the TSR-2's 900 knot limit. */
const LOW_DASH_MS = 400;
/** After his first attack he takes a second target only if it lies this near his nose and this little beyond his weapon's reach. */
const SECOND_PASS_NOSE_RAD = 75 * DEG;
const SECOND_PASS_EXTRA_M = 10_000;
/** Anti-ship missiles leave in pairs at one ship, this far apart (s). */
const PAIR_GAP_S = 2;

/** Time between the bombs of one stick (s). */
const STICK_GAP_S = 0.08;
/** Height he counts on gaining per metre flown when reading the ground ahead in terrain following (about 5 degrees). */
const CLIMB_CREDIT = 0.09;
/** How far ahead he reads the ground (s), and how far round into a turn. */
const TFR_LOOK_S = [0.8, 1.8, 3.2, 5.0, 7.2, 10, 13];
const TFR_TURN_LOOK_RAD = 35 * DEG;
/** In terrain following he will still push over until this far above his floor (m). */
const TFR_PUSH_BAND_M = 60;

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

/** For a weapon whose file says nothing: he keeps close and hopes. */
const NO_RUN: AiRunSpec = { minRangeM: 550, maxRangeM: 5_800, releaseRangeM: 4_800, approachAglM: 1_500, approachSpeedMs: 330, tfrApproach: false, maxOffNoseDeg: 32 };

const runOf = (stock: WingmanWeaponStock): AiRunSpec => registeredWeapon(stock.weaponId)?.ai?.run ?? NO_RUN;

/** How well a weapon suits this target, by its file (<= 0: not to be wasted on it). */
function weaponSuitability(w: WeaponSpec, gt: GroundTarget): number {
  if (w.class === 'agm-arm' && isSilentSam(gt.type.id)) return 0; // no radar to home on
  if (gt.type.kind === 'ship' && Math.max(...gt.type.sizeM) < (w.ai?.minShipLengthM ?? 0)) return 0;
  return w.ai?.targets?.[gt.type.kind] ?? w.ai?.targets?.other ?? 0;
}

/** The fit assumed if nobody says what he is carrying. */
function defaultWeaponsFor(spec: AircraftSpec): WingmanWeaponStock[] {
  return standardLoads().wingman[spec.role?.category === 'fighter' ? 'fighter' : 'attack'].flatMap(({ weapon, count }) => {
    const w = registeredWeapon(weapon);
    return w ? [{ weaponId: w.id, name: w.name, weaponClass: w.class, count }] : [];
  });
}

/** The wingman works out his fuel for home this often. */
const FUEL_CHECK_S = 1;
/** More fuel gone than this since the last look (a dropped or holed tank): he looks again at once. */
const FUEL_DROP_KG = 25;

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
  /** His jammer is transmitting. */
  private jamming = false;
  /** The engagement he is one of the aircraft in. */
  private attached: Engagement | null = null;
  private los: LosTerrain | null = null;
  /** The highest ground near a point, as the line-of-sight map has it: the far map he flies over smooths off sharp ridges. */
  private highestAt: GroundFn | undefined;
  private goingHome: 'damage' | 'bingo' | 'ordered' | null = null;
  private saidDead = false;
  private justSpawned = false;
  private saidLimp = false;
  private saidCrippled = false;
  private saidFinal = false;
  private saidPattern = false;
  private saidGoAround = false;
  private saidFlameout = false;
  private runways: AiRunwayRef[] = [];
  private preferredHomeId = 'BIKF';
  private rtbField: AiRunwayRef | null = null;
  private takeoffCtrl: WingmanTakeoffController | null = null;
  private playerRollStartedAtS: number | null = null;
  private playerHasBeenAirborne = false;
  private joiningAfterTakeoffUntilS = -100;
  private landing: AiLandingState | null = null;
  /** Set when he has gone past a target without being able to let go, and is extending to come round again. */
  private extending = false;
  /** The way out he has chosen, as an angle off "straight away from him", and when he will think about it again. */
  private escapeOffsetRad = 0;
  private nextEscapePickS = 0;
  private notchSide: 1 | -1 = 1;
  private nextNotchPickS = 0;
  private nextAaaCallS = -100;
  private attackPhase: 'ingress' | 'popup' | 'delivery' | 'lase-orbit' | 'breakaway' = 'ingress';
  private breakawayUntilS = -100;
  private runwayRunDir: 1 | -1 = 1;
  private onePassDone = false;
  private breakawayHdgRad = 0;
  private breakawayLow = true;
  private laseTargetUid: string | null = null;
  private laseStartS = -100;
  private laseOrbitDir: 1 | -1 = 1;
  private sarhCrankDir: 1 | -1 = 1;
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
  private lastThreat: WingmanThreat | null = null;
  private readonly announcedWaypoints = new Set<number>();
  private readonly callouts: WsoCallout[] = [];
  private leaderDistM = 0;

  constructor(kit: WingmanKit) {
    this.kit = kit;
    const aircraftId = kit.spec.id;
    const leadCallsign = (kit.leadCallsign ?? kit.spec.role?.defaultCallsign ?? 'VULCAN 1').toUpperCase();
    const callsign = leadCallsign.replace(/\s*1$/, ' 2');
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
      weapons: defaultWeaponsFor(kit.spec),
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
    this.onePassDone = false;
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
    const aux = this.kit.spec.role?.bayAuxFuelKg ?? 0;
    if (aux <= 0) return base;
    const bayLoaded = this.loadedStores.some((s) => s.station.kind === 'bay' || s.station.id === 'bay');
    return bayLoaded ? base : base + aux;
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
    this.saidDead = false;
    this.rtbField = null;
    this.takeoffCtrl = null;
    this.landing = null;
    this.playerRollStartedAtS = null;
    this.playerHasBeenAirborne = true;
    this.joiningAfterTakeoffUntilS = -100;
    this.state.onTakeoffRoll = false;
    this.state.landed = false;
    this.state.landedAt = null;
    this.state.jokerCalled = false;
    this.state.rtbAirfieldName = null;
    this.saidFinal = false;
    this.saidPattern = false;
    this.saidGoAround = false;
    this.saidFlameout = false;
    this.extending = false;
    this.attackPhase = 'ingress';
    this.breakawayUntilS = -100;
    this.laseTargetUid = null;
    this.nextAaaCallS = -100;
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
        `Airborne on your right wing — briefed route loaded, ${wp?.kind === 'target' ? 'straight to the target' : `next steerpoint ${wp?.code ?? 'IP'}`}.`,
        'normal',
      );
    } else {
      this.state.order = 'rejoin';
      this.pushCallout('Airborne on your right wing, ready for tasking.', 'normal');
    }
  }

  /**
   * Shift+N took the player ahead in time. A wingman who was with him comes along and keeps his orders;
   * one who was on his way home has landed there by now, and one who had landed stays where he is.
   */
  skipAlong(player: SimState, eng: Engagement, homebound: boolean): void {
    if (this.state.condition === 'lost' || this.state.landed) return;
    if (this.goingHome && this.state.active && this.airframe) {
      const field = this.rtbField ?? this.runways.find((r) => r.airfieldId === this.preferredHomeId) ?? this.runways[0];
      if (field) {
        const rw = runwayFrame(field.runway);
        // Off the runway, half way along it.
        const x = rw.x0 + (rw.ux * rw.length) / 2 + rw.uy * 90;
        const y = rw.y0 + (rw.uy * rw.length) / 2 - rw.ux * 90;
        this.state.pos = { x, y, z: Math.max(0, this.lastGroundAt(x, y)) + 2 };
        this.state.vel = { x: 0, y: 0, z: 0 };
        this.state.speedMs = 0;
        this.state.landed = true;
        this.state.landedAt = field.airfieldId;
        eng.atc.release(WINGMAN);
        this.syncToEngagement(eng, this.airframe, true);
        return;
      }
    }
    const order = this.state.order;
    const joining = !this.state.active;
    const said = this.callouts.length;
    this.spawnInFormation(player);
    if (joining) return;
    this.callouts.length = said;
    this.syncRouteIndex(player.pos, homebound);
    if (order === 'cover-me' || order === 'rejoin') this.state.order = order;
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
    this.saidDead = false;
    this.rtbField = null;
    this.landing = null;
    this.saidFinal = false;
    this.saidPattern = false;
    this.saidGoAround = false;
    this.saidFlameout = false;
    this.extending = false;
    this.attackPhase = 'ingress';
    this.breakawayUntilS = -100;
    this.laseTargetUid = null;
    this.nextAaaCallS = -100;
    this.playerHasBeenAirborne = !player.data.weightOnWheels && player.data.altitudeAgl > 60;
    this.joiningAfterTakeoffUntilS = -100;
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
      climbAltAglM: 210,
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
      if (this.goingHome === 'ordered' && order === 'rejoin') {
        this.goingHome = null;
    this.saidDead = false;
        this.rtbField = null;
        this.state.rtbAirfieldName = null;
        this.landing = null;
        this.saidPattern = false;
        this.saidFinal = false;
        this.saidGoAround = false;
        this.attackPhase = 'ingress';
        this.breakawayUntilS = -100;
        this.laseTargetUid = null;
        eng.strike.setAiLaserSpot(WINGMAN, null);
        eng.atc.release(WINGMAN);
        this.state.order = 'rejoin';
        this.state.targetId = null;
        this.state.targetKind = null;
        this.state.targetName = null;
        const msg = 'Copy, aborting RTB — rejoining your right wing.';
        this.pushCallout(msg, 'normal');
        return `${cs}: ${msg}`;
      }
      const msg = this.goingHome === 'damage'
        ? 'Negative — I am damaged and heading home.'
        : this.goingHome === 'ordered'
          ? 'Copy, already returning to base for landing.'
          : 'Negative — bingo fuel, heading home.';
      this.pushCallout(msg, 'normal');
      return `${cs}: ${msg}`;
    }

    this.attackPhase = 'ingress';
    this.breakawayUntilS = -100;
    this.laseTargetUid = null;
    eng.strike.setAiLaserSpot(WINGMAN, null);
    // What he goes back to when an order cannot be carried out: with the leader if he was there, else the route.
    const withLeader = this.state.order === 'cover-me' || this.state.order === 'rejoin';
    const carryOn: WingmanOrder = withLeader ? this.state.order : this.route.length > 0 ? 'fly-route' : 'cover-me';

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
      const msg = wp.kind === 'rtb' ? 'Copy, back on the briefed route, heading home.'
        : /^EGR/.test(wp.code) ? 'Copy, back on the briefed route, on the way out.'
          : `Copy, proceeding on briefed route via ${wp.code} (${Math.round(wp.altitudeFt)} ft) — will prosecute Soviet targets along track.`;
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
      const msg = `Negative, ROE is Weapons Hold — ${carryOn === 'fly-route' ? 'staying on route' : 'staying with you'} and holding fire.`;
      this.state.order = carryOn;
      this.pushCallout(msg, 'normal');
      return `${cs}: ${msg}`;
    }

    if (order === 'engage-air') {
      // TSR-2 cannot turn with Soviet interceptors — refuse dogfight orders and stay fast/low!
      if (this.isStrikeJet()) {
        this.state.order = carryOn;
        const msg = 'Negative — TSR-2 cannot turn with MiGs! Staying low and fast; I will snap an AIM-9L if one crosses my nose.';
        this.pushCallout(msg, 'urgent');
        return `${cs}: ${msg}`;
      }
      this.state.order = 'engage-air';
      const found = this.findDetectedHostileAir(eng, this.state.pos, this.lastGroundAt, 90_000, { immediate: true });
      const air = found?.target ?? null;
      if (!air) {
        this.state.order = 'cover-me';
        const msg = 'No hostile aircraft within 50 NM — holding combat spread on your wing.';
        this.pushCallout(msg, 'normal');
        return `${cs}: ${msg}`;
      }
      this.state.targetId = air.id;
      this.state.targetKind = 'air';
      this.state.targetName = air.data.name;
      const msg = found!.by === 'trail' ? 'Contrail in sight! Breaking to engage.' : `Tally ${air.data.name}! Breaking to engage.`;
      this.pushCallout(msg, 'urgent');
      return `${cs}: ${msg}`;
    }

    // 'attack-target': prefer player's designated air target (only if fighter, or non-fighter bandit), else designated Soviet ground/ship target, else best matched Soviet target
    this.state.order = 'attack-target';
    this.extending = false;
    if (eng.trigger === 'air' && eng.designatedId && !this.isStrikeJet()) {
      const air = eng.targets.find((t) => t.id === eng.designatedId && !t.down && !t.fall && !t.calledDead && t.team === 'red');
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
        (g) => g.uid === eng.strike.designatedUid && !g.destroyed && g.type.faction !== 'nato' && (g.type.faction !== 'neutral' || g.type.kind === 'bridge') && !g.type.scoring,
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
    const picked = this.pickBestGroundTarget(eng, this.state.pos, 80_000, false, true);
    if (picked) {
      this.state.targetId = picked.target.uid;
      this.state.targetKind = 'ground';
      this.state.targetName = picked.target.type.name;
      const msg = `Copy, attacking ${picked.target.type.name} with ${picked.weapon.name}!`;
      this.pushCallout(msg, 'urgent');
      return `${cs}: ${msg}`;
    }
    this.state.order = carryOn;
    const where = carryOn === 'fly-route' ? 'staying on route' : 'staying on your wing';
    const msg = this.state.agmLeft === 0
      ? `Winchester air-to-ground ordnance — ${where}.`
      : `No suitable Soviet target in range — ${where}.`;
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
    aaaThreats: ReadonlyArray<AaaThreatCue> = [],
  ): void {
    this.time += dt;
    this.lastGroundAt = groundAt;
    const los = eng.b.env.los;
    if (los !== this.los) {
      this.los = los;
      this.highestAt = los ? (x, y) => los.heightAt(x, y) : undefined;
    }
    this.leaderDistM = Math.hypot(player.pos.x - this.state.pos.x, player.pos.y - this.state.pos.y);
    if (!player.data.weightOnWheels && player.data.altitudeAgl > 60) {
      this.playerHasBeenAirborne = true;
    }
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
    // An exercise: counted out, he goes home.
    if (me.calledDead && !this.saidDead) {
      this.saidDead = true;
      this.pushCallout('Two is dead. Switches safe, going home.', 'urgent');
      this.issueOrder('rtb', eng, false);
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
        this.joiningAfterTakeoffUntilS = this.time + 18;
        this.pushCallout(this.route.length > 0 ? 'Airborne — joining briefed route.' : 'Airborne — joining your right wing.', 'normal');
      }
      return;
    }

    this.checkDamage(me);
    this.fuelCheckS -= dt;
    if (this.fuelCheckS <= 0 || this.fuelAtCheckKg - this.state.fuelKg > FUEL_DROP_KG) {
      this.fuelCheckS = FUEL_CHECK_S;
      this.fuelAtCheckKg = this.state.fuelKg;
      this.checkFuel();
    }
    if (this.state.fuelKg <= 1 && !this.state.landed && !this.saidFlameout && !this.airframe!.sim.state.data.weightOnWheels) {
      this.saidFlameout = true;
      eng.crashPiloted(WINGMAN, `${this.state.callsign} flamed out — tanks dry`);
      this.markLost(eng, 'Flameout — tanks dry, punching out!');
      return;
    }
    if (this.goingHome && this.laseTargetUid) {
      this.laseTargetUid = null;
      this.attackPhase = 'ingress';
      eng.strike.setAiLaserSpot(WINGMAN, null);
    }
    const left = eng.countermeasuresLeft(WINGMAN);
    this.state.chaffLeft = left.chaff;
    this.state.flaresLeft = left.flare;

    // Periodic sensor-gated bogey callout (visual LOS/daylight/camo, forward radar cone, or NATO IADS/AWACS)
    if (this.time >= this.nextSpottedCallS) {
      const bogey = this.findDetectedHostileAir(eng, player.pos, groundAt, 38_000, { excludeIds: this.spottedIds, excludeTrails: eng.trailsCalled });
      if (bogey?.by === 'trail') {
        // One call for a formation. What they are he says when he can see them.
        const p = bogey.target.entity.pos;
        for (const t of eng.targets) if (t.team === 'red' && length(sub(t.entity.pos, p)) < 8_000) eng.trailsCalled.add(t.id);
        this.nextSpottedCallS = this.time + 18;
        const off = Math.atan2(p.x - player.pos.x, p.y - player.pos.y) - Math.atan2(player.vel.x, player.vel.y);
        const clock = clockFromDeg(Math.atan2(Math.sin(off), Math.cos(off)) / DEG);
        this.pushCallout(`Contrail, ${clock}, ${milesText(Math.hypot(p.x - player.pos.x, p.y - player.pos.y))}.`, 'urgent');
      } else if (bogey) {
        this.spottedIds.add(bogey.target.id);
        this.nextSpottedCallS = this.time + 18;
        const nm = Math.max(1, Math.round(Math.hypot(bogey.target.entity.pos.x - player.pos.x, bogey.target.entity.pos.y - player.pos.y) / 1852));
        // What the controller sees he tells us himself.
        if (bogey.by === 'visual' || bogey.by === 'radar') this.pushCallout(`${bogey.by === 'visual' ? 'Visual' : 'Radar contact'} ${bogey.target.data.name}, ${nm} NM!`, 'urgent');
      }
    }

    // Past saving: the engagement carries the cripple down; he only goes where it goes.
    if (me.limp) {
      this.laseTargetUid = null;
      eng.strike.setAiLaserSpot(WINGMAN, null);
      this.followWreck(eng);
      return;
    }

    // Threat assessment: approaching Soviet fighters, closing hostile missiles, SAM FCR locks, and active AAA fire
    const threat = this.assessThreat(eng, groundAt, dt, aaaThreats);
    const shouldEvade = this.evaluateEvasionState(threat, eng);
    // Not in peacetime: a fighter that may not shoot is only shadowing him.
    if (this.jumped && this.isStrikeJet() && eng.hostilitiesOpen) this.jettisonStores();

    if (!this.jamming && this.jammerDb() > 0 && this.isPainted(eng, aaaThreats)) {
      this.jamming = true;
      this.pushCallout('Jammer on.', 'normal');
    }

    // Maintain or blank active self-lase spot depending on evasion, gimbal & optical LOS
    this.updateSelfLase(eng);

    // Auto-recover into traffic pattern behind the player when the leader returns to base or lands on deck
    if (!shouldEvade) {
      this.maybeAutoLandBehindLeader(player, eng);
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
          if (!this.landing) {
            const w = this.windForLanding(eng, this.rtbField.runway.ends[0] ? { x: rwMidX, y: rwMidY, z: e0.elevationM } : this.state.pos);
            this.landing = createAiLandingState(this.rtbField, w.windFromDeg, w.windMs);
            if (!this.saidPattern) {
              this.saidPattern = true;
              this.pushCallout(`Entering traffic pattern for ${this.rtbField.name}.`, 'normal');
            }
          }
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
      const trip = this.goingHome === 'bingo' ? homeTrip(this.kit.spec, Math.hypot(rwMidX - this.state.pos.x, rwMidY - this.state.pos.y), this.state.pos.z) : null;
      const rtbZ = Math.max(Math.max(e0.elevationM, e1.elevationM) + 600, trip ? trip.altM : 2_600);
      goal = {
        pos: trip ? homeAim(this.state.pos, { x: rwMidX, y: rwMidY }, rtbZ) : { x: rwMidX, y: rwMidY, z: rtbZ },
        speedMs: trip ? trip.mach * atmosphere(Math.max(0, this.state.pos.z)).soundSpeed : this.goingHome === 'damage' ? 210 : 245,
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
      const heard = this.isStrikeJet() ? rawZones.some((z) => Math.hypot(z.pos.x - this.state.pos.x, z.pos.y - this.state.pos.y) < z.maxRangeM) : false;
      // In reach of missiles he comes down as low as he can hold.
      if (heard && goal.tfr) goal.clearanceM = Math.min(goal.clearanceM, LOW_RUN_M);
      const low = this.isStrikeJet() && goal.tfr;
      const zones = (curWp?.kind === 'target'
        ? rawZones.filter((z) => Math.hypot(z.pos.x - curWp.x, z.pos.y - curWp.y) > 6_000)
        : rawZones
      // Down there the big missiles reach no farther than their radar sees him, so there is no need to leave his leader for more than that.
      ).map((z) => (low && z.maxRangeM > LOW_RING_M ? { ...z, maxRangeM: LOW_RING_M } : z));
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
      storesRcs: this.storesNow().rcsProfile,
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

  private windForLanding(eng: Engagement, atPos: Vec3): { windFromDeg: number; windMs: number } {
    const w = eng.b.env.windAt?.(atPos, eng.time);
    if (!w) return { windFromDeg: 270, windMs: 0 };
    const spd = Math.hypot(w.x, w.y);
    if (spd < 0.25) return { windFromDeg: 270, windMs: 0 };
    // Wind vector (wx, wy) blows TO; meteorological windFromDeg is the opposite azimuth clockwise from North.
    const toRad = Math.atan2(w.x, w.y);
    const fromDeg = ((toRad / DEG) + 180 + 360) % 360;
    return { windFromDeg: fromDeg, windMs: spd };
  }

  private maybeAutoLandBehindLeader(player: SimState, eng: Engagement): void {
    if (this.goingHome || this.state.evading || this.state.onTakeoffRoll || !this.playerHasBeenAirborne || this.runways.length === 0) return;
    if (this.laseTargetUid || this.time < this.joiningAfterTakeoffUntilS) return;

    const curWp = this.state.order === 'fly-route' && this.route.length > 0
      ? this.route[clamp(this.state.waypointIndex, 0, this.route.length - 1)]
      : undefined;
    const eligible = this.state.order === 'rejoin'
      || this.state.order === 'cover-me'
      || (this.state.order === 'fly-route' && (curWp?.kind === 'rtb' || this.state.agmLeft === 0));
    if (!eligible) return;

    const playerOnDeck = player.data.weightOnWheels && player.data.tas < 95;
    const playerOnFinal = player.gearPos > 0.5 && player.data.altitudeAgl < 450 && player.data.tas < 135;
    if (!playerOnDeck && !playerOnFinal) return;

    let bestField: AiRunwayRef | null = null;
    let bestD = 6_500;
    for (const r of this.runways) {
      if (!r.operational || r.faction !== 'nato') continue;
      const [e0, e1] = r.runway.ends;
      const rx = 0.5 * (e0.xM + e1.xM);
      const ry = 0.5 * (e0.yM + e1.yM);
      const d = Math.hypot(player.pos.x - rx, player.pos.y - ry);
      if (d <= bestD) {
        bestD = d;
        bestField = r;
      }
    }
    if (!bestField) return;

    this.goingHome = 'ordered';
    this.rtbField = bestField;
    this.state.rtbAirfieldName = bestField.name;
    this.state.order = 'rtb';
    this.state.targetId = null;
    this.state.targetKind = null;
    this.state.targetName = null;
    this.extending = false;
    this.attackPhase = 'ingress';
    this.breakawayUntilS = -100;
    this.landing = null;
    this.saidPattern = false;
    this.saidFinal = false;
    this.saidGoAround = false;
    this.pushCallout(`Lead is recovering — entering traffic pattern for ${bestField.name}.`, 'normal');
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
    this.laseTargetUid = null;
    this.breakawayUntilS = -100;
    eng.strike.setAiLaserSpot(WINGMAN, null);
    eng.atc.release(WINGMAN);
    if (lastWords) this.pushCallout(lastWords, 'urgent', undefined, 'casualty');
    else {
      const awacs = eng.targets.some((o) => o.team === 'blue' && !o.down && !o.fall && (o.data.airframe ?? registeredAircraftSpec(o.data.id))?.role?.category === 'awacs');
      this.pushCallout(`${this.state.callsign} is down.`, 'urgent', awacs ? 'MAGIC' : 'LOKI', 'casualty');
    }
  }

  private checkDamage(me: CombatTarget): void {
    if (me.damage?.crippled && !this.saidCrippled) {
      this.saidCrippled = true;
      this.state.condition = 'damaged';
      if (this.goingHome !== 'damage') this.headHome('damage', 'I am badly hit — she will not last. Getting as far as I can.');
      else this.pushCallout('She is coming apart — I will be ejecting soon.', 'urgent', undefined, 'casualty');
      return;
    }
    if (me.limp && !this.saidLimp) {
      this.saidLimp = true;
      this.state.condition = 'damaged';
      this.pushCallout('I have lost control — I cannot hold her!', 'urgent', undefined, 'casualty');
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

  /** Seconds to the next look at the fuel. Working out the fuel for home solves the engine for a cruise, too much for every step. */
  private fuelCheckS = 0;
  private fuelAtCheckKg = 0;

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
    this.pushCallout(call, 'urgent', undefined, why === 'damage' ? 'casualty' : false);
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
    // Short of fuel, reheat is only for a missile on its way to him: a few minutes of it is the whole way home.
    const missileInbound = s.evading && (this.lastThreat?.kind.endsWith('missile') ?? false);
    const pwr = s.fuelKg <= s.bingoKg && !missileInbound ? Math.min(1, goal.power ?? 2) : goal.power ?? 2;
    let intent: FlightIntent;
    if (goal.tfr) {
      const hdg = horiz > 25 ? Math.atan2(dx, dy) : s.headingRad;
      const ahead = clamp(s.speedMs * 4, 900, 2_000);
      const aim = { x: s.pos.x + Math.sin(hdg) * ahead, y: s.pos.y + Math.cos(hdg) * ahead, z: this.sampleTerrainEnvelope(groundAt, goal.clearanceM, hdg) };
      intent = { aim, maxG: goal.maxG, speedMs: goal.speedMs, power: pwr, hard: true, floorM: Math.max(45, goal.clearanceM * 0.75), pushBandM: TFR_PUSH_BAND_M, highestAt: this.highestAt };
    } else {
      const floorZ = Math.max(0, groundAt(goal.pos.x, goal.pos.y)) + 90;
      intent = { aim: { x: goal.pos.x, y: goal.pos.y, z: Math.max(goal.pos.z, floorZ) }, maxG: goal.maxG, speedMs: goal.speedMs, power: pwr, hard: goal.hard, floorM: 100, highestAt: this.highestAt };
    }
    flyAiAirframe(this.airframe!, s, intent, me.fx, groundAt, dt);
    s.rollRad = s.bankRad;
    s.reheat = this.airframe!.reheat;
    s.aglM = Math.max(0, s.pos.z - Math.max(0, groundAt(s.pos.x, s.pos.y)));
  }

  /** Threat-matched defensive maneuvering: ttgS-phased Doppler notch, terminal slice, dry-power break vs IR, 3D jinks vs AAA/EO. */
  private steerEscape(
    eng: Engagement,
    threat: WingmanThreat,
    groundAt: (x: number, y: number) => number,
  ): Goal {
    const strike = this.isStrikeJet();
    const ttgS = threat.ttgS ?? (threat.missileRangeM / 650);

    // Threat- and ttgS-gated countermeasure cadence (avoid dumping decoys while threat is still outside terminal seeker gate)
    const inCmRange = threat.kind === 'aaa'
      || (threat.kind === 'ir-missile' && (ttgS <= 4.2 || threat.missileRangeM <= 3_500))
      || (threat.kind === 'radar-missile' && (ttgS <= 7.0 || threat.missileRangeM <= 6_000))
      || (threat.kind === 'sam-lock' && threat.rangeM < 20_000)
      || (threat.kind === 'eo-missile' && (ttgS <= 6.0 || threat.missileRangeM < 8_000));
    if (inCmRange && this.time >= this.nextCmDropS) {
      if (threat.kind === 'ir-missile') {
        this.nextCmDropS = this.time + (ttgS <= 2.2 ? 0.7 : 1.15);
        eng.dispense(WINGMAN, 'flare');
      } else if (threat.kind === 'radar-missile' || threat.kind === 'sam-lock') {
        this.nextCmDropS = this.time + (ttgS <= 3.0 ? 0.9 : 1.45);
        eng.dispense(WINGMAN, 'chaff');
        if (threat.kind === 'radar-missile' && (ttgS <= 3.0 || threat.missileRangeM < 3_500)) eng.dispense(WINGMAN, 'flare');
      } else if (threat.kind === 'aaa') {
        this.nextCmDropS = this.time + 2.2;
        eng.dispense(WINGMAN, 'chaff');
      } else {
        this.nextCmDropS = this.time + (ttgS <= 3.5 ? 1.4 : 2.6);
        if (threat.missileKind !== 'radar') eng.dispense(WINGMAN, 'flare');
        if (threat.missileKind !== 'ir') eng.dispense(WINGMAN, 'chaff');
      }
    }

    if (threat.kind === 'radar-missile' || threat.kind === 'sam-lock') {
      const clearanceM = clamp(Math.min(strike ? 70 : 118, threat.clutterFloorM ?? 110), 62, 130);
      const isTerminal = threat.kind === 'radar-missile' && ttgS <= 4.0;
      const isLongBvr = threat.kind === 'radar-missile' && ttgS > 9.0;
      const refVel = threat.missileVel;
      const hdg = isTerminal && refVel && Math.hypot(refVel.x, refVel.y) > 40
        ? wrapRad(Math.atan2(-refVel.x, -refVel.y) + (Math.sin(this.time * 0.5) >= 0 ? Math.PI / 2 : -Math.PI / 2))
        : this.computeNotchHeading(eng, threat, groundAt);
      const gx = this.state.pos.x + Math.sin(hdg) * 3_500;
      const gy = this.state.pos.y + Math.cos(hdg) * 3_500;
      return {
        pos: { x: gx, y: gy, z: Math.max(groundAt(gx, gy) + clearanceM, 62) },
        // Phase 1 preserves airspeed; Phase 2 holds notch corner speed; Phase 3 pulls max terminal orthogonal break
        speedMs: isLongBvr || isTerminal ? null : 255,
        tfr: true,
        clearanceM,
        maxG: isLongBvr ? (strike ? 4.2 : 4.8) : isTerminal ? (strike ? 5.8 : 7.5) : (strike ? 4.8 : 6.0),
        hard: !isLongBvr,
        power: isLongBvr || isTerminal ? 2 : 1.8,
      };
    }

    if (threat.kind === 'ir-missile') {
      const brg = Math.atan2(threat.pos.x - this.state.pos.x, threat.pos.y - this.state.pos.y);
      const leftH = wrapRad(brg - Math.PI / 2);
      const rightH = wrapRad(brg + Math.PI / 2);
      const pickLeft = Math.abs(wrapRad(leftH - this.state.headingRad)) <= Math.abs(wrapRad(rightH - this.state.headingRad));
      const breakHdg = ttgS > 8.0 ? wrapRad(brg + Math.PI) : (pickLeft ? leftH : rightH);
      const gx = this.state.pos.x + Math.sin(breakHdg) * 3_200;
      const gy = this.state.pos.y + Math.cos(breakHdg) * 3_200;
      const clearanceM = strike ? 72 : 125;
      return {
        pos: { x: gx, y: gy, z: Math.max(groundAt(gx, gy) + clearanceM, 70) },
        speedMs: null,
        tfr: strike,
        clearanceM,
        maxG: ttgS <= 4.0 ? (strike ? 6.0 : 7.5) : ttgS > 8.0 ? (strike ? 4.2 : 5.0) : (strike ? 5.0 : 6.2),
        hard: ttgS <= 8.0,
        // Chop out of reheat before/during terminal flare dispense so flares aren't overpowered by afterburners
        power: ttgS <= 3.2 ? 0 : ttgS <= 4.5 ? 1 : 2,
      };
    }

    if (threat.kind === 'eo-missile') {
      const baseHdg = this.computeEscapeHeading(threat, groundAt);
      const weave = Math.sin(this.time * 2.5) * 52 * DEG;
      const hdg = wrapRad(baseHdg + weave);
      const gx = this.state.pos.x + Math.sin(hdg) * 3_200;
      const gy = this.state.pos.y + Math.cos(hdg) * 3_200;
      const gDest = Math.max(0, groundAt(gx, gy));
      const vertJink = Math.sin(this.time * 2.1) > 0 ? 185 : 95;
      return {
        pos: { x: gx, y: gy, z: gDest + vertJink },
        speedMs: null,
        tfr: false,
        clearanceM: 95,
        maxG: strike ? 5.0 : 6.2,
        hard: true,
        power: 2,
      };
    }

    if (threat.kind === 'aaa') {
      return this.computeAaaEscapeGoal(threat, groundAt);
    }

    // Hostile fighter: TSR-2 low-level TFR Mach 1.1+ dash + terrain masking
    const clearanceM = strike ? 68 : 135; // ~220 ft AGL for the TSR-2
    const escHdg = this.computeEscapeHeading(threat, groundAt);
    const gx = this.state.pos.x + Math.sin(escHdg) * 3_500;
    const gy = this.state.pos.y + Math.cos(escHdg) * 3_500;
    return {
      pos: { x: gx, y: gy, z: Math.max(groundAt(gx, gy) + clearanceM, 62) },
      speedMs: null,
      tfr: strike,
      clearanceM,
      maxG: strike ? 4.5 : 6,
      hard: true,
      power: 2,
    };
  }

  /** Where he is going when nothing is forcing his hand: lasing orbit, breakaway, fighting, attacking, route, or formation. */
  private steerTasking(
    eng: Engagement,
    player: SimState,
    groundAt: (x: number, y: number) => number,
    weaponsFree: boolean,
    dt: number,
  ): Goal {
    if (this.laseTargetUid) {
      return this.steerLaseOrbit(eng, player, groundAt, weaponsFree);
    }
    if (this.time < this.breakawayUntilS) {
      return this.steerBreakaway(groundAt);
    }
    if (this.state.order === 'cover-me' && !this.isStrikeJet() && weaponsFree && !this.state.targetId && this.state.aamLeft > 0) {
      const found = this.findDetectedHostileAir(eng, player.pos, groundAt, 28_000);
      const bandit = found?.target ?? null;
      if (bandit) {
        this.state.targetId = bandit.id;
        this.state.targetKind = 'air';
        this.state.targetName = bandit.data.name;
        this.pushCallout(found!.by === 'trail' ? 'Bandit by his contrail, engaging!' : `Bandit closing on you — engaging ${bandit.data.name}!`, 'urgent', undefined, true);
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
    return this.steerFormation(player, groundAt, weaponsFree);
  }

  private steerBreakaway(groundAt: (x: number, y: number) => number): Goal {
    const hdg = this.breakawayHdgRad;
    const gx = this.state.pos.x + Math.sin(hdg) * 3_500;
    const gy = this.state.pos.y + Math.cos(hdg) * 3_500;
    const clearanceM = this.breakawayLow ? 95 : 220;
    return {
      pos: { x: gx, y: gy, z: Math.max(0, groundAt(gx, gy)) + clearanceM },
      speedMs: 285,
      tfr: this.breakawayLow,
      clearanceM,
      maxG: 4.8,
      hard: true,
      power: 2,
    };
  }

  private steerLaseOrbit(
    eng: Engagement,
    player: SimState,
    groundAt: (x: number, y: number) => number,
    weaponsFree: boolean,
  ): Goal {
    const gt = this.laseTargetUid ? eng.strike.ground.find((g) => g.uid === this.laseTargetUid && !g.destroyed) : undefined;
    const flyingLgb = this.laseTargetUid
      ? eng.strike.bombs.some((b) => b.ownerId === WINGMAN && b.weapon.class === 'lgb' && !b.safe && b.aimUid === this.laseTargetUid && !b.buddyLase)
      : false;
    if (!gt || !flyingLgb || !weaponsFree || this.time - this.laseStartS > 38) {
      const lastPos = gt?.pos ?? this.state.pos;
      this.laseTargetUid = null;
      this.attackPhase = 'ingress';
      eng.strike.setAiLaserSpot(WINGMAN, null);
      if (gt) this.pushCallout('Laser off — breaking away!', 'normal');
      this.startBreakaway(lastPos, eng, 7, this.isStrikeJet());
      this.finishGroundAttack();
      return this.steerBreakaway(groundAt);
    }

    const dx = gt.pos.x - this.state.pos.x;
    const dy = gt.pos.y - this.state.pos.y;
    const d = Math.hypot(dx, dy);
    const brg = Math.atan2(dx, dy);
    // 40-degree crank while holding target cleanly inside pod gimbal; widen to 58 deg inside 3.6 km to avoid overflying AAA
    const crankDeg = d < 3_600 ? 58 : 40;
    const hdg = wrapRad(brg + this.laseOrbitDir * crankDeg * DEG);
    const gx = this.state.pos.x + Math.sin(hdg) * 3_500;
    const gy = this.state.pos.y + Math.cos(hdg) * 3_500;
    const altZ = Math.max(0, groundAt(gt.pos.x, gt.pos.y), groundAt(gx, gy)) + 1_650;
    return {
      pos: { x: gx, y: gy, z: altZ },
      speedMs: 215,
      tfr: false,
      clearanceM: 300,
      maxG: 3.5,
      hard: true,
      power: 1,
    };
  }

  private steerFormation(player: SimState, groundAt: (x: number, y: number) => number, weaponsFree = false): Goal {
    // Leader on the ground or crawling: hold overhead.
    if (player.data.weightOnWheels || player.data.tas < 90) {
      const ang = this.time * 0.07;
      const x = player.pos.x + Math.cos(ang) * 2_500;
      const y = player.pos.y + Math.sin(ang) * 2_500;
      return { pos: { x, y, z: groundAt(x, y) + 600 }, speedMs: 200, tfr: false, clearanceM: 300, maxG: 3, hard: true };
    }
    const combatSpread = this.state.order === 'cover-me' && weaponsFree;
    const fp = this.formationPoint(player, combatSpread);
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
    let gx = fp.x + fx * lead;
    let gy = fp.y + fy * lead;
    let gz = fp.z + (far ? 0 : player.vel.z * 3);

    // Mid-air anti-collision guard: step laterally starboard + slightly higher if leader turns into us
    const dPlayerHoriz = Math.hypot(player.pos.x - this.state.pos.x, player.pos.y - this.state.pos.y);
    if (dPlayerHoriz < 55 && Math.abs(player.pos.z - this.state.pos.z) < 25) {
      gx += fy * 65;
      gy -= fx * 65;
      gz += 18;
    }

    const postTakeoff = this.time < this.joiningAfterTakeoffUntilS;
    const speedMs = far
      ? player.data.tas + (postTakeoff ? 85 : 120)
      : clamp(
          player.data.tas + along * (postTakeoff ? 0.08 : 0.12),
          Math.max(110, player.data.tas - 60),
          player.data.tas + (postTakeoff ? 85 : 120),
        );
    return {
      pos: { x: gx, y: gy, z: gz },
      speedMs,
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
        const picked = this.pickBestGroundTarget(eng, { x: tgtWp.x, y: tgtWp.y, z: 0 }, 38_000, this.targetPassesDone > 0);
        if (picked) {
          this.state.targetId = picked.target.uid;
          this.state.targetKind = 'ground';
          this.state.targetName = picked.target.type.name;
          this.extending = false;
          this.attackPhase = 'ingress';
          this.pushCallout(
            `Tally ${picked.target.bridge || picked.target.runway ? '' : 'Soviet '}${picked.target.type.name} — prosecuting with ${picked.weapon.name}!`,
            'urgent',
          );
          return this.steerGroundAttack(eng, player, groundAt, weaponsFree, dt);
        }
        if (this.targetPassesDone > 0 && this.turnForHome('Nothing more in reach')) return this.steerMissionRoute(player, eng, groundAt, weaponsFree, dt);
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
          this.pushCallout(`Over the target, ROE Weapons Hold — visual plots recorded, on the way out.`, 'normal');
        } else if (wp.kind === 'ip') {
          this.pushCallout(`Passing ${wp.code} — ${weaponsFree ? 'switches hot' : 'holding fire'}, inbound to the target!`, 'normal');
        } else if (wp.kind === 'target') {
          this.pushCallout('Clear of the target area — on the way out.', 'normal');
        } else if (nextWp.kind === 'rtb') {
          this.pushCallout('On the way home.', 'normal');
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

    // Match player cruise speed if nearby on the same corridor, otherwise fly brisk tactical cruise (255-285 m/s).
    // On a low leg speed is the TSR-2's defence (Alex, 2026-12-25), so he runs as fast as his leader does and is not left behind.
    const distToPlayer = Math.hypot(player.pos.x - this.state.pos.x, player.pos.y - this.state.pos.y);
    const baseCruise = this.isStrikeJet() ? (lowLeg ? clamp(player.data.tas, 285, LOW_DASH_MS) : 255) : 265;
    let speedMs = distToPlayer < 4_500
      ? clamp(player.data.tas, 190, lowLeg && this.isStrikeJet() ? LOW_DASH_MS : 325)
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
    const gt = eng.strike.ground.find((g) => g.uid === this.state.targetId && (!g.destroyed || (!!g.runway && this.attackPhase === 'delivery')));
    const stock = gt ? this.pickBestWeaponForGround(gt, this.state.order === 'attack-target') : null;
    const spec = stock ? this.weaponSpec(stock) : null;
    if (!gt || !stock || !spec || !weaponsFree) {
      this.finishGroundAttack();
      return this.steerFormation(player, groundAt, weaponsFree);
    }

    if (spec.runwayDispenser && gt.runway) return this.steerRunwayRun(eng, spec, stock, gt, gt.runway, groundAt);

    const prof = runOf(stock);
    const dx = gt.pos.x - this.state.pos.x;
    const dy = gt.pos.y - this.state.pos.y;
    const d = Math.hypot(dx, dy);
    const brg = Math.atan2(dx, dy);
    const offBore = Math.abs(wrapRad(brg - this.state.headingRad));
    const dropped = isBombClass(stock.weaponClass);
    const agl = Math.max(0, this.state.pos.z - Math.max(0, groundAt(this.state.pos.x, this.state.pos.y)));

    // Too close and pointing the wrong way to get a shot: extend out to come round again.
    if (!this.extending && d < Math.max(2_500, prof.minRangeM) && offBore > 50 * DEG) {
      this.extending = true;
      this.attackPhase = 'ingress';
    }
    if (this.extending && d > Math.max(6_500, prof.minRangeM * 1.5)) {
      this.extending = false;
      this.attackPhase = 'ingress';
    }

    // Weapon-specific vertical / standoff setup profiles
    let approachAglM = prof.approachAglM;
    let approachSpeedMs = prof.approachSpeedMs;
    let tfrApproach = prof.tfrApproach;
    let approachAimOffsetRad = 0;

    if (stock.weaponClass === 'bomb') {
      // Slick iron: stay low TFR until 7.2 km, pop-up to ~820 m AGL, then roll in at 4.6 km for stabilized dive-toss delivery
      if (d > 7_200) {
        this.attackPhase = 'ingress';
        approachAglM = LOW_RUN_M;
        tfrApproach = true;
      } else if (d > 4_600 && agl < 580 && this.attackPhase !== 'delivery') {
        this.attackPhase = 'popup';
        approachAglM = 820;
        approachSpeedMs = 255;
        tfrApproach = false;
        approachAimOffsetRad = 8 * DEG;
      } else {
        this.attackPhase = 'delivery';
        approachAglM = 450;
        approachSpeedMs = 285;
        tfrApproach = false;
      }
    } else if (stock.weaponClass === 'lgb' || stock.weaponClass === 'agm-tv') {
      // Both need height to see the target, and height is where the missiles are: come in low and climb only at the end.
      if (d > (prof.popUpRangeM ?? 0)) {
        approachAglM = LOW_RUN_M;
        approachSpeedMs = 285;
        tfrApproach = true;
      }
    } else if (stock.weaponClass === 'agm-arm') {
      // Radar hunting: stay low, then climb just before the launch so that the missile starts high
      if (d > (prof.popUpRangeM ?? 0)) {
        approachAglM = LOW_RUN_M;
        tfrApproach = true;
      } else {
        approachAglM = prof.approachAglM;
        tfrApproach = false;
      }
    }

    let aimX = gt.pos.x;
    let aimY = gt.pos.y;
    let released = false;
    const isBuddyLase = stock.weaponClass === 'lgb' && Boolean(eng.strike.laserSpot && eng.strike.designatedUid === gt.uid);

    if (!this.extending && this.time >= this.nextWeaponS) {
      if (dropped) {
        const sight = this.bombSight(eng, spec, gt, dt);
        if (sight) {
          aimX = sight.aimX;
          aimY = sight.aimY;
          if (sight.releaseInS !== null && offBore <= 60 * DEG) {
            this.dropStick(eng, spec, stock, gt, sight.releaseInS, isBuddyLase);
            released = true;
          }
        }
      } else if (d <= prof.releaseRangeM && d >= prof.minRangeM * 0.65 && offBore <= prof.maxOffNoseDeg * DEG) {
        if (spec.motor && spec.seeker && eng.launchAgFrom(WINGMAN, spec, gt.uid)) {
          this.consumeWeapon(stock.weaponId);
          released = true;
        }
      }
    }

    if (released && stock.weaponClass === 'ashm' && this.state.agmLeft > 0 && this.inFlightAt(eng, gt.uid) < 2) {
      // The second of the pair: hold the run a moment longer, a lone missile is easily shot down.
      this.nextWeaponS = this.time + PAIR_GAP_S;
      this.pushCallout(this.groundLaunchBrevity(stock, gt.type.name), 'urgent');
      released = false;
    }
    if (released) {
      this.nextWeaponS = this.time + (prof.maxRangeM > 10_000 ? 14 : 9);
      this.targetPassesDone += 1;
      if (stock.weaponClass === 'lgb' && !isBuddyLase) {
        // Enter post-release self-lasing crank orbit until impact
        const gtSpot = { x: gt.pos.x, y: gt.pos.y, z: gt.pos.z + gt.type.sizeM[2] * 0.5 };
        this.laseTargetUid = gt.uid;
        this.laseStartS = this.time;
        this.attackPhase = 'lase-orbit';
        this.laseOrbitDir = this.pickBestTurnSide(gt.pos, eng);
        eng.strike.setAiLaserSpot(WINGMAN, gtSpot);
        this.pushCallout(`${weaponCall(spec)} away — cranking and lasing ${gt.type.name}!`, 'urgent');
        return this.steerLaseOrbit(eng, player, groundAt, weaponsFree);
      }

      if (stock.weaponClass === 'lgb' && isBuddyLase) {
        this.pushCallout(`${weaponCall(spec)} away — buddy-lasing on your spot, breaking off!`, 'urgent');
      } else {
        this.pushCallout(this.groundLaunchBrevity(stock, gt.type.name), 'urgent');
      }

      // Defensive post-release breakaway so we never fly straight through the target's SAM/AAA envelope
      const durS = stock.weaponClass === 'ashm' ? 12 : stock.weaponClass === 'agm-arm' ? 10 : stock.weaponClass === 'agm-tv' || stock.weaponClass === 'lgb' ? 9 : 7;
      const breakLow = stock.weaponClass === 'ashm' || stock.weaponClass === 'agm-arm' || stock.weaponClass === 'bomb-retarded' || stock.weaponClass === 'cluster';
      this.startBreakaway(gt.pos, eng, durS, breakLow);
      this.finishGroundAttack();
      return this.steerBreakaway(groundAt);
    }

    const ahead = Math.min(d, 3_500);
    const baseOver = this.extending ? this.state.headingRad : wrapRad(Math.atan2(aimX - this.state.pos.x, aimY - this.state.pos.y) + approachAimOffsetRad);
    const legX = this.state.pos.x + Math.sin(baseOver) * (this.extending ? 3_000 : ahead);
    const legY = this.state.pos.y + Math.cos(baseOver) * (this.extending ? 3_000 : ahead);
    const z = Math.max(0, groundAt(gt.pos.x, gt.pos.y), groundAt(legX, legY)) + approachAglM;
    return {
      pos: { x: legX, y: legY, z },
      speedMs: approachSpeedMs,
      tfr: tfrApproach,
      clearanceM: tfrApproach ? clamp(approachAglM, 75, 240) : 120,
      maxG: 4.2,
      hard: true,
    };
  }

  /** The low run along a runway with a dispenser: line up from one end, stay down, and fly straight until the last module is empty. */
  private steerRunwayRun(eng: Engagement, spec: WeaponSpec, stock: WingmanWeaponStock, gt: GroundTarget, r: RunwayState, groundAt: (x: number, y: number) => number): Goal {
    const s = this.state;
    const run = spec.runwayDispenser!;
    const dx = s.pos.x - gt.pos.x;
    const dy = s.pos.y - gt.pos.y;
    // Come in from whichever end he is nearer to; once on the run he keeps to it.
    if (this.attackPhase !== 'delivery') this.runwayRunDir = dx * r.ux + dy * r.uy <= 0 ? 1 : -1;
    const ux = r.ux * this.runwayRunDir;
    const uy = r.uy * this.runwayRunDir;
    const toGo = -(dx * ux + dy * uy);
    const off = dx * uy - dy * ux;
    const offHdg = Math.abs(wrapRad(Math.atan2(ux, uy) - s.headingRad));
    if (this.attackPhase !== 'delivery' && toGo > run.runFromM * 0.6 && Math.abs(off) < toGo * 0.12 && offHdg < 40 * DEG) this.attackPhase = 'delivery';
    if (this.attackPhase === 'delivery') {
      const due = eng.strike.untilDispense(gt, s, spec, stock.count);
      if (due.inS <= 0 && due.crossM < r.widthM / 2 + 15 && offHdg < 8 * DEG) {
        const n = stock.count;
        const from = () => (s.alive ? { pos: s.pos, vel: s.vel } : null);
        for (let i = 0; i < n; i++) {
          eng.strike.dispense(spec, from, (i * run.sixEmptyInS) / 6, WINGMAN);
          this.consumeWeapon(stock.weaponId);
        }
        this.pushCallout(`${stock.name} running on ${gt.type.name}!`, 'urgent');
        this.nextWeaponS = this.time + 14;
        this.targetPassesDone += 1;
        // Straight on until they are all gone, then home.
        this.breakawayHdgRad = Math.atan2(ux, uy);
        this.breakawayUntilS = this.time + (n * run.sixEmptyInS) / 6 + 1;
        this.breakawayLow = true;
        this.attackPhase = 'breakaway';
        this.finishGroundAttack();
        return this.steerBreakaway(groundAt);
      }
      if (toGo < -300) {
        // Missed it. The guns are awake now and a second pass is how jets are lost, so he takes the load home.
        this.pushCallout('Missed the runway. Not going round again.', 'urgent');
        this.targetPassesDone = 2;
        this.startBreakaway(gt.pos, eng, 8, true);
        this.finishGroundAttack();
        this.onePassDone = true;
        return this.steerBreakaway(groundAt);
      }
    }
    // On the run he chases a point ahead on the centreline; before it, the gate where the run starts.
    const at = this.attackPhase === 'delivery' ? toGo - 1_500 : run.runFromM;
    const x = gt.pos.x - ux * at;
    const y = gt.pos.y - uy * at;
    return { pos: { x, y, z: Math.max(0, groundAt(x, y)) + run.runAglM }, speedMs: 285, tfr: true, clearanceM: run.runAglM, maxG: 4.2, hard: true };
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
    const lined = Math.abs(cross) <= (spec.ai?.run?.sightCrossM ?? 40);
    const early = spec.class === 'lgb' ? 120 : 0; // a guided bomb can make up a little
    const due = along >= -(hs * dt + early) && along <= 120;
    return {
      aimX: gt.pos.x - uy * cross,
      aimY: gt.pos.y + ux * cross,
      releaseInS: lined && due ? clamp(-along / hs, 0, dt) : null,
    };
  }

  /** Let go a stick centred on the target: the same bombs as the player's, from where he is, with his speed. */
  private dropStick(eng: Engagement, spec: WeaponSpec, stock: WingmanWeaponStock, gt: GroundTarget, inS: number, buddyLase = false): void {
    const n = Math.max(1, Math.min(stock.count, spec.ai?.run?.stick ?? 1));
    const s = this.state;
    for (let i = 0; i < n; i++) {
      const t = inS + (i - (n - 1) / 2) * STICK_GAP_S;
      const pos = { x: s.pos.x + s.vel.x * t, y: s.pos.y + s.vel.y * t, z: s.pos.z + s.vel.z * t - 1.5 };
      eng.strike.dropFrom(spec, pos, { ...s.vel }, WINGMAN, gt.uid, gt.runway ? 'delay' : 'instant', buddyLase);
      this.consumeWeapon(stock.weaponId);
    }
  }

  private pickBestTurnSide(fromPos: Vec3, eng: Engagement): 1 | -1 {
    const brg = Math.atan2(fromPos.x - this.state.pos.x, fromPos.y - this.state.pos.y);
    const safeWp = this.route.find((w) => w.kind === 'rtb') ?? this.route.find((w) => w.kind === 'egress');
    const zones = eng.samDefense.liveThreatZones(eng.strike.ground, eng.time);
    const scoreDir = (dir: 1 | -1): number => {
      const h = wrapRad(brg + dir * 85 * DEG);
      const px = this.state.pos.x + Math.sin(h) * 6_000;
      const py = this.state.pos.y + Math.cos(h) * 6_000;
      let s = 0;
      if (safeWp) {
        const homeHdg = Math.atan2(safeWp.x - this.state.pos.x, safeWp.y - this.state.pos.y);
        s += Math.cos(wrapRad(homeHdg - h)) * 100;
      }
      for (const z of zones) {
        const dz = Math.hypot(px - z.pos.x, py - z.pos.y);
        if (dz < z.maxRangeM) s -= 60;
      }
      return s;
    };
    return scoreDir(1) >= scoreDir(-1) ? 1 : -1;
  }

  private startBreakaway(targetPos: Vec3, eng: Engagement, durationS: number, low: boolean): void {
    const dir = this.pickBestTurnSide(targetPos, eng);
    const brg = Math.atan2(targetPos.x - this.state.pos.x, targetPos.y - this.state.pos.y);
    this.breakawayHdgRad = wrapRad(brg + dir * 105 * DEG);
    this.breakawayUntilS = this.time + durationS;
    this.breakawayLow = low;
    this.attackPhase = 'breakaway';
  }

  /** Still on the way to the target. */
  private inbound(): boolean {
    const kind = this.route[clamp(this.state.waypointIndex, 0, this.route.length - 1)]?.kind;
    return kind !== undefined && kind !== 'egress' && kind !== 'rtb';
  }

  /** Skip to the way out. False if the route has none left ahead of him. */
  private turnForHome(why: string): boolean {
    const egrIdx = this.route.findIndex((w, i) => i > this.state.waypointIndex && (w.kind === 'egress' || w.kind === 'rtb'));
    if (egrIdx < 0) return false;
    this.state.waypointIndex = egrIdx;
    this.state.activeWaypointCode = this.route[egrIdx]!.code;
    this.pushCallout(`${why} — ${this.route[egrIdx]!.kind === 'rtb' ? 'heading home' : 'on the way out'}.`, 'normal');
    return true;
  }

  private finishGroundAttack(): void {
    this.state.targetId = null;
    this.state.targetKind = null;
    this.state.targetName = null;
    this.extending = false;
    if (!this.laseTargetUid && this.attackPhase !== 'breakaway') {
      this.attackPhase = 'ingress';
    }
    if (this.state.order === 'fly-route' && this.route.length > 0) {
      // Advance past IP/TGT onto Egress once ordnance is expended or 2 strike passes completed
      const cur = this.route[clamp(this.state.waypointIndex, 0, this.route.length - 1)];
      if (cur && (cur.kind === 'ip' || cur.kind === 'target') && (this.state.agmLeft === 0 || this.targetPassesDone >= 2)) {
        this.turnForHome('Off target');
      }
    } else if (this.state.order === 'attack-target') {
      this.state.order = this.route.length > 0 ? 'fly-route' : 'rejoin';
    }
  }

  private steerAirAttack(eng: Engagement, player: SimState, groundAt: (x: number, y: number) => number, weaponsFree: boolean): Goal {
    const air = eng.targets.find((t) => t.id === this.state.targetId && !t.down && !t.fall && !t.calledDead && !t.damage?.destroyed);
    if (!air) {
      this.state.targetId = null;
      this.state.targetKind = null;
      this.state.targetName = null;
      if (this.state.order !== 'cover-me') this.state.order = this.route.length > 0 ? 'fly-route' : 'rejoin';
      return this.steerFormation(player, groundAt, weaponsFree);
    }

    const tp = air.entity.pos;
    const d = length(sub(tp, this.state.pos));
    const stock = this.pickBestAirWeapon(d);
    if (weaponsFree && stock && this.time >= this.nextWeaponS) {
      const prof = runOf(stock);
      const brg = Math.atan2(tp.x - this.state.pos.x, tp.y - this.state.pos.y);
      const offBore = Math.abs(wrapRad(brg - this.state.headingRad));
      if (d <= prof.releaseRangeM && d >= prof.minRangeM && offBore <= prof.maxOffNoseDeg * DEG && this.fireAam(eng, player, air, stock)) {
        this.nextWeaponS = this.time + 12;
        if (stock.weaponClass === 'aam-sarh') {
          this.sarhCrankDir = Math.sin(wrapRad(this.state.headingRad - brg)) >= 0 ? 1 : -1;
          this.pushCallout(`Fox One — ${stock.name} on ${air.data.name}, cranking ${this.sarhCrankDir > 0 ? 'right' : 'left'}!`, 'urgent');
        } else {
          this.pushCallout(`Fox Two — ${stock.name} on ${air.data.name}!`, 'urgent');
        }
      }
    }

    // BVR SARH illumination crank: offset 42 degrees off target while keeping radar gimbal (< 60 deg) locked
    if (this.illuminatingId === air.id && d > 5_200) {
      const brg = Math.atan2(tp.x - this.state.pos.x, tp.y - this.state.pos.y);
      const crankHdg = wrapRad(brg + this.sarhCrankDir * 42 * DEG);
      const look = Math.min(d, 8_000);
      return {
        pos: {
          x: this.state.pos.x + Math.sin(crankHdg) * look,
          y: this.state.pos.y + Math.cos(crankHdg) * look,
          z: tp.z,
        },
        speedMs: null,
        tfr: false,
        clearanceM: 180,
        maxG: 5.5,
        hard: true,
        power: 2,
      };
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
    if (!t || t.down || t.fall || t.calledDead || !flying || this.state.evading) {
      this.illuminatingId = null;
      return;
    }
    const to = sub(t.entity.pos, this.state.pos);
    const nose = qRotate(this.state.q, { x: 1, y: 0, z: 0 });
    if (dot(nose, to) < Math.cos(60 * DEG) * length(to)) this.illuminatingId = null;
    // A mountain in between breaks the lock, as it does for every other radar.
    else if (eng.b.env.los && !lineOfSight(eng.b.env.los, this.state.pos, t.entity.pos, { k: K_RADAR }).clear) this.illuminatingId = null;
  }

  private updateSelfLase(eng: Engagement): void {
    if (!this.laseTargetUid) return;
    if (!this.state.alive || this.state.evading || this.goingHome) {
      this.laseTargetUid = null;
      this.attackPhase = 'ingress';
      eng.strike.setAiLaserSpot(WINGMAN, null);
      return;
    }
    const gt = eng.strike.ground.find((g) => g.uid === this.laseTargetUid && !g.destroyed);
    const flyingLgb = eng.strike.bombs.some(
      (b) => b.ownerId === WINGMAN && b.weapon.class === 'lgb' && !b.safe && b.aimUid === this.laseTargetUid && !b.buddyLase,
    );
    if (!gt || !flyingLgb) {
      eng.strike.setAiLaserSpot(WINGMAN, null);
      return;
    }
    const spot: Vec3 = { x: gt.pos.x, y: gt.pos.y, z: gt.pos.z + gt.type.sizeM[2] * 0.5 };
    const horiz = Math.hypot(spot.x - this.state.pos.x, spot.y - this.state.pos.y);
    const hdgX = Math.sin(this.state.headingRad);
    const hdgY = Math.cos(this.state.headingRad);
    const cosH = horiz > 1 ? ((spot.x - this.state.pos.x) * hdgX + (spot.y - this.state.pos.y) * hdgY) / horiz : 1;
    const inGimbal = cosH >= Math.cos(75 * DEG);
    const losOk = !eng.b.env.los || lineOfSight(eng.b.env.los, this.state.pos, spot, { k: K_OPTICAL }).clear;
    const smoked = isTargetObscuredBySmoke(gt, eng.strike.ground);
    const transLaser = transmission(eng.b.env.air, this.state.pos, spot, 'laser').t >= 0.08;
    eng.strike.setAiLaserSpot(WINGMAN, inGimbal && losOk && !smoked && transLaser ? spot : null);
  }

  // ---- Threat Assessment & Realistic Defensive Maneuvers ----

  private assessThreat(
    eng: Engagement,
    groundAt: (x: number, y: number) => number,
    dt: number,
    aaaThreats: ReadonlyArray<AaaThreatCue> = [],
  ): WingmanThreat | null {
    this.jumped = false;
    const hasRwr = aircraftHasRwr(this.kit.spec.id);
    let bestFighter: { t: CombatTarget; d: number; closingMs: number; spiked: boolean } | null = null;
    const natoTrackedIds = new Set(eng.natoIads.tracks(eng.time).map((tr) => tr.targetId));
    for (const t of eng.targets) {
      if (t.down || t.fall || t.calledDead || t.team !== 'red' || !t.fighterAi) continue;
      if (t.damage?.destroyed) continue;
      const dx = this.state.pos.x - t.entity.pos.x;
      const dy = this.state.pos.y - t.entity.pos.y;
      const d = Math.hypot(dx, dy);
      if (d > 26_000) continue;
      const closingMs = d > 1 ? (t.entity.vel.x * dx + t.entity.vel.y * dy) / d : 0;
      // One going the other way, or busy with somebody else well off, is no reason to give up the attack.
      const onHim = t.fighterAi.targetId === WINGMAN && t.fighterAi.radarLocked;
      // A fighter with only short-range missiles has to come much closer to be a danger.
      const reach = t.fighterAi.spec.bvrMissiles ? 1 : SHORT_REACH_FRAC;
      const dangerous = d < 7_000 || (d < 16_000 * reach && closingMs > 0) || (d < 22_000 * reach && closingMs > 30) || onHim
        || (this.state.evading && d < 26_000 * reach && closingMs > 0);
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

      if (d < JUMP_CLOSE_RANGE_M || (d < JUMP_CLOSING_RANGE_M && (onHim || closingMs > JUMP_POINTING_FRAC * length(t.entity.vel)))) this.jumped = true;
      if (!bestFighter || d < bestFighter.d) {
        // Hearing his radar is not a spike: only a lock on us is.
        bestFighter = { t, d, closingMs, spiked: radarEmitting && t.fighterAi.radarLocked && t.fighterAi.targetId === WINGMAN };
      }
    }

    let closestMissile: {
      kind: 'radar-missile' | 'ir-missile' | 'eo-missile' | 'sam-lock';
      pos: Vec3;
      missileVel?: Vec3;
      ttgS?: number;
      emitterPos: Vec3;
      d: number;
      missileKind: 'ir' | 'radar';
      name: string;
      clutterFloorM?: number;
    } | null = null;

    for (const m of eng.missiles) {
      if (m.done || m.team !== 'red') continue;
      const d = Math.hypot(m.st.pos.x - this.state.pos.x, m.st.pos.y - this.state.pos.y);
      const isIr = m.weapon.class === 'aam-ir';
      if (d >= (isIr ? 6_500 : 12_000)) continue;
      if (!eng.crewKnowsOfMissile(WINGMAN, this.state, m.id, m.st.pos, m.st.motorOn, !isIr, hasRwr, dt)) continue;
      const shooter = m.shooterId ? eng.target(m.shooterId) : undefined;
      if (m.seeker.targetId === WINGMAN && shooter?.fighterAi) this.jumped = true;
      if (!closestMissile || d < closestMissile.d) {
        closestMissile = {
          kind: isIr ? 'ir-missile' : 'radar-missile',
          pos: m.st.pos,
          missileVel: m.st.vel,
          ttgS: missileTtgS(m.st.pos, m.st.vel, this.state.pos, this.state.vel),
          emitterPos: shooter?.entity.pos ?? m.st.pos,
          d,
          missileKind: isIr ? 'ir' : 'radar',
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
      const launcher = eng.strike.ground.find((g) => g.uid === sm.shooterUid);
      const emitterPos = launcher?.pos ?? sm.st.pos;
      const distLauncher = Math.hypot(emitterPos.x - this.state.pos.x, emitterPos.y - this.state.pos.y);
      const daylightClear = daylightVisualFactor(eng.b.env.sunDir.z, false) >= 0.45
        && (!eng.b.env.air || transmission(eng.b.env.air, emitterPos, this.state.pos, 'visible').t >= 0.35);
      const isEoActive = sm.spec.guidanceMode === 'command-eo' && daylightClear && distLauncher <= 8_500;
      if (!closestMissile || d < closestMissile.d) {
        closestMissile = {
          kind: irSam ? 'ir-missile' : isEoActive ? 'eo-missile' : 'radar-missile',
          pos: sm.st.pos,
          missileVel: sm.st.vel,
          ttgS: missileTtgS(sm.st.pos, sm.st.vel, this.state.pos, this.state.vel),
          emitterPos,
          d,
          missileKind: irSam ? 'ir' : 'radar',
          name: sm.spec.name,
          clutterFloorM: sm.spec.radar.radar?.multipathAltM ?? 75,
        };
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
          // Already right down and far from a big battery, its radar alone is no reason to break off: a launch is.
          const reachM = this.isStrikeJet() && agl < LOW_LOCK_AGL_M ? Math.min(z.maxRangeM * 0.85, LOW_LOCK_M) : z.maxRangeM * 0.85;
          if (d < reachM && agl > Math.max(70, z.minAltM * 1.15)) {
            if (!closestMissile || d < closestMissile.d) {
              closestMissile = {
                kind: 'sam-lock',
                pos: z.pos,
                emitterPos: z.pos,
                d,
                missileKind: 'radar',
                name: 'Soviet SAM FCR',
                clutterFloorM: Math.max(65, z.minAltM),
              };
            }
          }
        }
      }
    }

    if (closestMissile && (!bestFighter || closestMissile.d < 10_000)) {
      const res: WingmanThreat = {
        kind: closestMissile.kind,
        pos: closestMissile.pos,
        missileVel: closestMissile.missileVel,
        ttgS: closestMissile.ttgS,
        emitterPos: closestMissile.emitterPos,
        rangeM: bestFighter ? bestFighter.d : closestMissile.d,
        missileRangeM: closestMissile.d,
        missileKind: closestMissile.missileKind,
        name: closestMissile.name,
        clutterFloorM: closestMissile.clutterFloorM,
      };
      this.lastThreat = res;
      return res;
    }

    // Fighters only force automatic evasion on strike jets (TSR-2); escort fighters (F-4J/Lightning) engage bandits
    if (bestFighter && this.isStrikeJet()) {
      const res: WingmanThreat = {
        kind: 'fighter',
        pos: bestFighter.t.entity.pos,
        emitterPos: bestFighter.t.entity.pos,
        rangeM: bestFighter.d,
        missileRangeM: closestMissile ? closestMissile.d : Infinity,
        missileKind: closestMissile ? closestMissile.missileKind : null,
        name: bestFighter.t.data.name,
        spiked: bestFighter.spiked,
      };
      this.lastThreat = res;
      return res;
    }

    // Hostile AAA / flak jinking: active gun fire or radar AAA lock inside 4.2 km (unless about to pickle directly on that target)
    if (eng.hostilitiesOpen && aaaThreats.length > 0) {
      const activeAaa = aaaThreats.find((cue) => {
        if (!cue.underFire && !(cue.radarLocked && cue.rangeM < 4_200)) return false;
        if (this.state.targetKind === 'ground' && this.state.targetId === cue.sourceUid && cue.rangeM < 1_800 && !cue.underFire) {
          return false;
        }
        return cue.rangeM < 7_500;
      });
      if (activeAaa) {
        const res: WingmanThreat = {
          kind: 'aaa',
          pos: activeAaa.sourcePos,
          emitterPos: activeAaa.sourcePos,
          rangeM: activeAaa.rangeM,
          missileRangeM: Infinity,
          missileKind: null,
          name: activeAaa.sourceName,
          spiked: activeAaa.radarLocked,
        };
        this.lastThreat = res;
        return res;
      }
    }

    return null;
  }

  private evaluateEvasionState(threat: WingmanThreat | null, eng: Engagement): boolean {
    if (threat) {
      this.evasionClearSinceS = null;
      if (!this.state.evading) {
        this.state.evading = true;
        this.evasionEnteredAtS = this.time;
        this.laseTargetUid = null;
        this.breakawayUntilS = -100;
        this.attackPhase = 'ingress';
        eng.strike.setAiLaserSpot(WINGMAN, null);
        // Drop any current ground-attack lock while defending, preserving order ('fly-route') to resume later
        this.state.targetId = null;
        this.state.targetKind = null;
        this.state.targetName = null;
        this.extending = false;

        if (threat.kind === 'aaa') {
          if (this.time >= this.nextAaaCallS) {
            this.nextAaaCallS = this.time + 12;
            this.pushCallout(`Taking AAA from ${threat.name} — jinking out of the gun ring!`, 'urgent');
          }
        } else if (threat.kind === 'ir-missile') {
          this.pushCallout(`IR missile — ${threat.name}! Cutting reheat, breaking hard — flares out!`, 'urgent');
        } else if (threat.kind === 'eo-missile') {
          this.pushCallout(`Optical SAM — ${threat.name}! Hard 3D jink and terrain masking!`, 'urgent');
        } else if (threat.kind === 'radar-missile' || threat.kind === 'sam-lock') {
          const lead = threat.kind === 'radar-missile' ? `SAM launch — ${threat.name}!` : `Spiked by ${threat.name} —`;
          this.pushCallout(`${lead} Beaming into Doppler notch, diving to clutter — chaff out!`, 'urgent');
        } else if (this.isStrikeJet()) {
          const prefix = threat.spiked === false
            ? `Bandit near — ${threat.name}!`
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
      // Hold evasion briefly so we don't oscillate on threat boundaries
      if (this.evasionClearSinceS === null) this.evasionClearSinceS = this.time;
      const holdS = this.lastThreat?.kind === 'aaa' ? 3.0 : 4.0;
      if (this.time - this.evasionClearSinceS < holdS && this.time - this.evasionEnteredAtS < 20.0) {
        return true;
      }
      const prevKind = this.lastThreat?.kind;
      this.state.evading = false;
      this.evasionClearSinceS = null;
      this.knownBanditUntilS.clear();
      this.lastThreat = null;
      const fighterWord = prevKind === 'fighter' || this.jumped || this.jettisoned;
      if (this.jettisoned && this.state.agmLeft === 0 && !this.goingHome) {
        // Nothing left to attack with: a wingman's place is on his leader.
        this.state.order = 'rejoin';
        this.pushCallout('Clear of bandit — I have nothing left to attack with, rejoining you.', 'normal');
      } else if (this.state.order === 'fly-route' && !this.goingHome && this.leaderDistM > CUT_OFF_M && this.inbound() && this.turnForHome('Clear, but too far from you to press on alone')) {
        // turnForHome says it.
      } else if (fighterWord) {
        this.pushCallout('Clear of bandit — coming out of reheat and resuming briefed track.', 'normal');
      } else {
        this.pushCallout('Clear of threat — resuming briefed track.', 'normal');
      }
    }
    return false;
  }

  /**
   * True Doppler notch relative to the illuminating emitter (`emitterPos`):
   * flies ~92 degrees perpendicular to the emitter line-of-sight so ground/low-altitude clutter
   * zeros radial velocity (`|closing| < 18 m/s`), while picking left vs. right side for egress,
   * terrain masking, and avoiding neighboring SAM envelopes.
   */
  private computeNotchHeading(
    eng: Engagement,
    threat: WingmanThreat,
    groundAt: (x: number, y: number) => number,
  ): number {
    const brgToEmitter = Math.atan2(threat.emitterPos.x - this.state.pos.x, threat.emitterPos.y - this.state.pos.y);
    const safeWp = this.route.find((w) => w.kind === 'rtb') ?? this.route.find((w) => w.kind === 'egress');
    const homeHdg = safeWp ? Math.atan2(safeWp.x - this.state.pos.x, safeWp.y - this.state.pos.y) : null;
    const zones = eng.samDefense.liveThreatZones(eng.strike.ground, eng.time);

    const scoreSide = (side: 1 | -1): number => {
      const h = wrapRad(brgToEmitter + side * 92 * DEG);
      const px = this.state.pos.x + Math.sin(h) * 3_000;
      const py = this.state.pos.y + Math.cos(h) * 3_000;
      const gDest = groundAt(px, py);
      const midX = (px + threat.emitterPos.x) * 0.5;
      const midY = (py + threat.emitterPos.y) * 0.5;
      const gRidge = groundAt(midX, midY);
      const maskBonus = Math.max(0, gRidge - gDest) * 0.4;
      const turnBonus = Math.cos(wrapRad(h - this.state.headingRad)) * 80;
      const homeBonus = homeHdg !== null ? Math.cos(wrapRad(homeHdg - h)) * 45 : 0;
      let samPenalty = 0;
      for (const z of zones) {
        if (Math.hypot(px - z.pos.x, py - z.pos.y) < z.maxRangeM * 0.9) samPenalty += 75;
      }
      return turnBonus + homeBonus + maskBonus - samPenalty;
    };

    if (this.time >= this.nextNotchPickS) {
      this.nextNotchPickS = this.time + 4.5;
      const sCur = scoreSide(this.notchSide) + 25;
      const other: 1 | -1 = this.notchSide > 0 ? -1 : 1;
      if (scoreSide(other) > sCur) this.notchSide = other;
    }
    return wrapRad(brgToEmitter + this.notchSide * 92 * DEG);
  }

  /**
   * 3D out-of-plane AAA/flak jinking: accelerates away from the gun battery while alternating lateral bank/heading
   * and vertical slices every ~2.6 s so crossing rate (`omegaDegS`) and load factor (`nz`) break ballistic lead.
   */
  private computeAaaEscapeGoal(
    threat: WingmanThreat,
    groundAt: (x: number, y: number) => number,
  ): Goal {
    let awayHdg = Math.atan2(this.state.pos.x - threat.emitterPos.x, this.state.pos.y - threat.emitterPos.y);
    const safeWp = this.route.find((w) => w.kind === 'rtb') ?? this.route.find((w) => w.kind === 'egress');
    if (safeWp) {
      const homeHdg = Math.atan2(safeWp.x - this.state.pos.x, safeWp.y - this.state.pos.y);
      awayHdg = wrapRad(awayHdg + clamp(wrapRad(homeHdg - awayHdg), -45 * DEG, 45 * DEG) * 0.6);
    }
    const phase = Math.sin(this.time * 1.25) >= 0 ? 1 : -1;
    const jinkHdg = wrapRad(awayHdg + phase * 42 * DEG);
    const gx = this.state.pos.x + Math.sin(jinkHdg) * 3_200;
    const gy = this.state.pos.y + Math.cos(jinkHdg) * 3_200;
    const gDest = Math.max(0, groundAt(gx, gy));
    const altStep = phase > 0 ? 115 : -75;
    const gz = clamp(Math.max(this.state.pos.z + altStep, gDest + 125), gDest + 125, gDest + 950);
    return {
      pos: { x: gx, y: gy, z: gz },
      speedMs: null,
      tfr: false,
      clearanceM: 120,
      maxG: 4.5,
      hard: true,
      power: 2,
    };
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
  private sampleTerrainEnvelope(groundAt: (x: number, y: number) => number, clearanceM: number, goalHdg: number): number {
    const spd = Math.max(160, this.state.speedMs);
    const localG = groundAt(this.state.pos.x, this.state.pos.y);
    let requiredZ = localG + clearanceM;
    // Look ahead 0.8 s to 13 s (4 km at Mach 1), straight on and, in a turn, where the turn is taking him: a mountainside that comes
    // round the corner is seen too late otherwise. Ground further off only counts for what he could not climb on the way to it, so
    // that he settles into the valleys instead of riding along the tops.
    const turn = clamp(wrapRad(goalHdg - this.state.headingRad), -TFR_TURN_LOOK_RAD, TFR_TURN_LOOK_RAD);
    const looks = Math.abs(turn) > 0.05 ? [0, turn / 2, turn] : [0];
    // Lying on his side in a turn he can hardly pull up, so then he starts to climb earlier.
    const climb = CLIMB_CREDIT * clamp(Math.cos(this.state.bankRad), 0.25, 1);
    for (const off of looks) {
      const sh = Math.sin(this.state.headingRad + off);
      const ch = Math.cos(this.state.headingRad + off);
      for (const t of TFR_LOOK_S) {
        const dist = spd * t;
        const x = this.state.pos.x + sh * dist;
        const y = this.state.pos.y + ch * dist;
        const g = Math.max(groundAt(x, y), this.highestAt ? this.highestAt(x, y) : 0);
        // Slightly tighter margin on far lookahead so we start climbing smoothly ahead of steep ridges
        const need = g + clearanceM + (t >= 3.0 ? 18 : 6) - spd * Math.max(0, t - 2.5) * climb;
        if (need > requiredZ) requiredZ = need;
      }
    }
    return Math.max(requiredZ, clearanceM);
  }

  /** Opportunistic AIM-9L snap-shot if a Soviet fighter crosses inside 4.8 km forward cone while passing/escaping. */
  private tryDefensiveAim9Snap(eng: Engagement, player: SimState): void {
    const ir = this.state.weapons.find((w) => w.weaponClass === 'aam-ir' && w.count > 0);
    if (!ir) return;
    for (const t of eng.targets) {
      if (t.down || t.fall || t.calledDead || t.team !== 'red' || t.damage?.destroyed) continue;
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

  /** How hard his jammer can transmit, built-in and pod together (dB). 0 if he has none. */
  private jammerDb(): number {
    return jammerAboardDb(this.kit.spec, this.carried);
  }

  /**
   * Is a hostile radar on him: a SAM tracking him, a radar-guided AAA Gun Dish locked on, a fighter locked on,
   * or a radar-guided missile coming?
   */
  private isPainted(eng: Engagement, aaaThreats: ReadonlyArray<AaaThreatCue> = []): boolean {
    if (eng.samDefense.activeLockingShooters(WINGMAN).size > 0) return true;
    if (aaaThreats.some((c) => c.radarLocked)) return true;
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

  /** A runway dispenser is for runways and nothing else. */
  private suitability(w: WingmanWeaponStock, gt: GroundTarget): number {
    const spec = this.weaponSpec(w);
    if (!spec) return 0;
    if (spec.runwayDispenser) return gt.runway && !this.onePassDone ? 130 : 0;
    return weaponSuitability(spec, gt);
  }

  private pickBestWeaponForGround(gt: GroundTarget, allowFallback = false): WingmanWeaponStock | null {
    let best: WingmanWeaponStock | null = null;
    let bestScore = 0;
    for (const w of this.state.weapons) {
      if (w.count <= 0 || !isGroundClass(w.weaponClass)) continue;
      const sc = this.suitability(w, gt);
      if (sc > bestScore) {
        bestScore = sc;
        best = w;
      }
    }
    if (best) return best;
    if (allowFallback) {
      return this.state.weapons.find((w) => w.count > 0 && isGroundClass(w.weaponClass) && w.weaponClass !== 'ashm' && !this.weaponSpec(w)?.runwayDispenser) ?? null;
    }
    return null;
  }

  private pickBestGroundTarget(
    eng: Engagement,
    near: Vec3,
    maxRadiusM: number,
    secondPass = false,
    /** Not a briefed target area: a ship must have been found by the leader's crew, or be in his own radar's view. */
    unbriefed = false,
  ): { target: GroundTarget; weapon: WingmanWeaponStock } | null {
    const hostiles = eng.strike.ground.filter(
      (g) => !g.destroyed && g.type.kind !== 'marker' && !g.type.scoring && g.type.faction !== 'nato'
        && (g.type.faction !== 'neutral' || (g.type.kind === 'bridge' && Math.hypot(g.pos.x - near.x, g.pos.y - near.y) < BRIEFED_BRIDGE_M)),
    );
    if (hostiles.length === 0) return null;

    const liveSamUids = new Set(
      eng.samDefense.liveThreatZones(eng.strike.ground, eng.time).map((z) => z.uid),
    );
    const buddyUid = eng.strike.laserSpot ? eng.strike.designatedUid : null;

    let best: { target: GroundTarget; weapon: WingmanWeaponStock; score: number } | null = null;
    for (const gt of hostiles) {
      const dNear = Math.hypot(gt.pos.x - near.x, gt.pos.y - near.y);
      if (dNear > maxRadiusM) continue;
      // Wait to see what is already on its way before sending more (a warship can take a pair).
      if (this.inFlightAt(eng, gt.uid) >= (gt.type.kind === 'ship' ? 2 : 1)) continue;
      const w = this.pickBestWeaponForGround(gt, false);
      if (!w) continue;
      if (unbriefed && !eng.wso.knowsOf(gt) && eng.b.env.los
        && !lineOfSight(eng.b.env.los, this.state.pos, { x: gt.pos.x, y: gt.pos.y, z: gt.pos.z + Math.max(2, gt.type.sizeM[2] * 0.5) }, { k: K_RADAR }).clear) continue;
      const dSelf = Math.hypot(gt.pos.x - this.state.pos.x, gt.pos.y - this.state.pos.y);
      // Turning round over the defences for one more is how attackers are lost: take what lies ahead, or go home.
      if (secondPass) {
        const off = Math.abs(wrapRad(Math.atan2(gt.pos.x - this.state.pos.x, gt.pos.y - this.state.pos.y) - this.state.headingRad));
        if (off > SECOND_PASS_NOSE_RAD || dSelf > runOf(w).maxRangeM + SECOND_PASS_EXTRA_M) continue;
      }
      let score = this.suitability(w, gt) * 2.0 - dSelf / 900;
      // Strongly prefer combat-effective (non-burning, non-withdrawing) warships & actively emitting SAM sites!
      if (!gt.burning && !gt.withdrawing) score += 65;
      if (gt.type.kind === 'sam' || gt.type.kind === 'radar') score += 20;
      if (w.weaponClass === 'agm-arm' && liveSamUids.has(gt.uid)) score += 90;
      if (w.weaponClass === 'lgb' && buddyUid === gt.uid) score += 120;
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
        maxR = Math.max(maxR, runOf(w).maxRangeM);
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

  private groundLaunchBrevity(stock: WingmanWeaponStock, targetName: string): string {
    const w = this.weaponSpec(stock);
    return `${w?.labels?.brevity ?? 'Weapon away'} — ${stock.name} ${w && isBombClass(w.class) ? '' : 'away '}on ${targetName}!`;
  }

  private isStrikeJet(): boolean {
    return Boolean(this.kit.spec.role?.jettisonOnBounce ?? (this.kit.spec.role?.category === 'strike'));
  }

  private formationPoint(player: SimState, combatSpread = false): Vec3 {
    const off = qRotate(player.q, combatSpread ? { x: -115, y: 215, z: 10 } : { x: -85, y: 105, z: -8 });
    return {
      x: player.pos.x + off.x,
      y: player.pos.y + off.y,
      z: Math.max(150, player.pos.z + off.z),
    };
  }

  /** How clear the air is towards each bandit: slow to work out in cloud, and it changes little in a quarter of a second. */
  private readonly clearTo = new Map<string, { atS: number; t: number }>();

  /** Has this sensor had the bandit long enough to call it? The difficulty sets how much of the full time he needs. */
  private pickedUp(eng: Engagement, id: string, by: 'visual' | 'radar' | 'trail', fullS: number): boolean {
    const key = `${by}:${id}`;
    let s = this.sightings.get(key);
    if (!s || this.time - s.lastS > 1.5) this.sightings.set(key, (s = { sinceS: this.time, lastS: this.time }));
    s.lastS = this.time;
    return this.time - s.sinceS >= fullS * eng.crewAlertness.spotFactor - 1e-9;
  }

  /** What the wingman himself has this bandit on: his eyes, his radar, or only its condensation trail far off. */
  private detectBanditSensor(
    eng: Engagement,
    t: CombatTarget,
    groundAt: (x: number, y: number) => number,
    immediate = false,
  ): 'radar' | 'visual' | 'trail' | null {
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

    let byTrail = false;
    // 1. Cockpit visual (14 km baseline, daylight/reheat, target size, look-down ground camo, cloud transmission & optical LOS)
    const losOpt = !eng.b.env.los || lineOfSight(eng.b.env.los, this.state.pos, t.entity.pos, { k: K_OPTICAL }).clear;
    if (losOpt) {
      let clear = this.clearTo.get(t.id);
      if (immediate || !clear || Math.abs(this.time - clear.atS) >= 0.25) {
        this.clearTo.set(t.id, (clear = { atS: this.time, t: transmission(eng.b.env.air, this.state.pos, t.entity.pos, 'visible').t }));
      }
      const visT = clear.t;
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
        // His trail shows a bandit from much farther off than the aircraft itself.
        const maxTrail = maxVis * trailSightFactor(eng.b.env.sunDir.z, eng.trailOf(t.entity));
        byTrail = R > maxVis && R <= maxTrail && (immediate || this.pickedUp(eng, t.id, 'trail', spotTimeS(R, maxTrail)));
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
    return byTrail ? 'trail' : null;
  }

  private findDetectedHostileAir(
    eng: Engagement,
    from: Vec3,
    groundAt: (x: number, y: number) => number,
    maxRangeM: number,
    opts?: { immediate?: boolean; excludeIds?: ReadonlySet<string>; excludeTrails?: ReadonlySet<string> },
  ): { target: CombatTarget; by: 'visual' | 'radar' | 'trail' | 'iads' } | null {
    const natoTrackedIds = new Set(eng.natoIads.tracks(eng.time).map((tr) => tr.targetId));
    let best: { target: CombatTarget; by: 'visual' | 'radar' | 'trail' | 'iads'; d: number } | null = null;
    for (const t of eng.targets) {
      if (t.down || t.fall || t.calledDead || t.team !== 'red' || t.damage?.destroyed) continue;
      if (opts?.excludeIds?.has(t.id)) continue;
      const d = Math.hypot(t.entity.pos.x - from.x, t.entity.pos.y - from.y);
      if (d >= maxRangeM) continue;
      const localBy = this.detectBanditSensor(eng, t, groundAt, opts?.immediate ?? false);
      // Radar control knows what it is; a trail alone does not say.
      const by = natoTrackedIds.has(t.id) && (!localBy || localBy === 'trail') ? 'iads' : localBy;
      if (!by || (by === 'trail' && opts?.excludeTrails?.has(t.id))) continue;
      if (!best || d < best.d) best = { target: t, by, d };
    }
    return best ? { target: best.target, by: best.by } : null;
  }

  /** `breaksSilence`: danger to the leader or a lost aircraft, said even under radio silence. */
  private pushCallout(text: string, priority: WsoCallout['priority'], callsign: string = this.state.callsign, breaksSilence: boolean | 'casualty' = false): void {
    this.callouts.push({
      callsign, text, spoken: `${callsign}, ${text}`, priority,
      ...(breaksSilence ? { breaksSilence: true } : {}), ...(breaksSilence === 'casualty' ? { casualty: true } : {}),
    });
  }
}
