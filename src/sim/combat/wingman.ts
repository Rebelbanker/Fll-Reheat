import { attitudeFromEuler } from '../attitude';
import { clamp, DEG, dot, length, normalize, qRotate, sub, type Quat, type Vec3 } from '../vec';
import { K_OPTICAL, K_RADAR, lineOfSight } from '../sensors/lineOfSight';
import { daylightVisualFactor, visualSizeFactor } from '../sensors/observe';
import { transmission } from '../sensors/transmission';
import type { SimState } from '../sim';
import type { WsoCallout } from '../avionics/wso';
import type { CarriedStore, WeaponClass } from '../weapons';
import type { CountermeasureSpec, Decoy } from '../countermeasures';
import type { GroundTarget } from './groundTargets';
import type { CombatTarget, Engagement } from './engagement';
import { avoidSamThreatRings } from './samSite';

// Pure AI Wingman flight & tactical director (VULCAN 2 for TSR-2 GR.2/GR.3A, DEVIL 2 for F-4J Phantom II, LIGHTNING 2 for Lightning F.6).
// - Flies the agreed mission briefing waypoints (DEP -> ING -> IP -> TGT -> EGR -> RTB) at planned leg altitudes & TFR contour heights.
// - Mirrors the flight's actual carried loadout and prosecutes Soviet forces with weapon-appropriate targeting & release profiles.
// - Under threat from Soviet fighters or missiles, TSR-2 wingmen NEVER dogfight: they dive to ~200 ft AGL Terrain-Following (TFR)
//   with multi-point ridge lookahead, light full Olympus 320 reheat (Mach 1.15-1.25 on the deck), terrain-mask/jink with chaff & flares,
//   and optionally snap off a defensive wingtip AIM-9L on the way through before resuming the mission route.

export type WingmanOrder = 'fly-route' | 'rejoin' | 'attack-target' | 'engage-air' | 'cover-me';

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

export interface WingmanState {
  active: boolean;
  alive: boolean;
  callsign: string;
  aircraftId: string;
  pos: Vec3;
  vel: Vec3;
  q: Quat;
  headingRad: number;
  pitchRad: number;
  rollRad: number;
  speedMs: number;
  /** 0..1 afterburner/reheat throttle fraction (drives Mach dash and 3D reheat cones). */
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
}

interface PendingStrike {
  kind: 'air' | 'ground';
  weaponClass: WeaponClass;
  weaponName: string;
  targetId: string;
  targetName: string;
  impactAtS: number;
}

interface WeaponProfile {
  minRangeM: number;
  maxRangeM: number;
  /** Preferred engagement range to trigger release during approach. */
  releaseRangeM: number;
  approachAglM: number;
  approachSpeedMs: number;
  flightSpeedMs: number;
  tfrApproach: boolean;
  /** Forward cone half-angle in radians for release alignment. */
  maxOffBoresightRad: number;
}

const FT_TO_M = 0.3048;

const WINGMAN_FLARE_SPEC: CountermeasureSpec = {
  schemaVersion: 1,
  id: 'wingman-flare',
  name: 'Wingman IR Flare',
  kind: 'flare',
  flare: { peakHeat: 18, riseS: 0.15, burnS: 4.5, fadeS: 0.8, dragPerM: 0.045, pressureExponent: 0.5 },
  provenance: [],
};

const WINGMAN_CHAFF_SPEC: CountermeasureSpec = {
  schemaVersion: 1,
  id: 'wingman-chaff',
  name: 'Wingman Chaff Bundle',
  kind: 'chaff',
  chaff: { rcsM2: { x: 26, s: 18, vhf: 10 }, bloomS: 0.35, holdS: 6, decayS: 8, slowS: 0.6, fallMs: 1.4, lifeS: 20 },
  provenance: [],
};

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

function weaponProfileFor(cls: WeaponClass): WeaponProfile {
  switch (cls) {
    case 'ashm':
      return {
        minRangeM: 7_000,
        maxRangeM: 62_000,
        releaseRangeM: 54_000,
        approachAglM: 185,
        approachSpeedMs: 285,
        flightSpeedMs: 285,
        tfrApproach: true,
        maxOffBoresightRad: 35 * DEG,
      };
    case 'agm-arm':
      return {
        minRangeM: 5_000,
        maxRangeM: 40_000,
        releaseRangeM: 34_000,
        approachAglM: 340,
        approachSpeedMs: 280,
        flightSpeedMs: 620,
        tfrApproach: false,
        maxOffBoresightRad: 32 * DEG,
      };
    case 'agm-tv':
      return {
        minRangeM: 2_200,
        maxRangeM: 14_500,
        releaseRangeM: 12_500,
        approachAglM: 460,
        approachSpeedMs: 260,
        flightSpeedMs: 315,
        tfrApproach: false,
        maxOffBoresightRad: 28 * DEG,
      };
    case 'lgb':
      return {
        minRangeM: 1_800,
        maxRangeM: 7_200,
        releaseRangeM: 6_000,
        approachAglM: 1_650,
        approachSpeedMs: 235,
        flightSpeedMs: 225,
        tfrApproach: false,
        maxOffBoresightRad: 22 * DEG,
      };
    case 'cluster':
      return {
        minRangeM: 400,
        maxRangeM: 2_300,
        releaseRangeM: 1_900,
        approachAglM: 140,
        approachSpeedMs: 295,
        flightSpeedMs: 245,
        tfrApproach: true,
        maxOffBoresightRad: 22 * DEG,
      };
    case 'bomb-retarded':
      return {
        minRangeM: 350,
        maxRangeM: 2_100,
        releaseRangeM: 1_750,
        approachAglM: 125,
        approachSpeedMs: 300,
        flightSpeedMs: 255,
        tfrApproach: true,
        maxOffBoresightRad: 20 * DEG,
      };
    case 'bomb':
      return {
        minRangeM: 450,
        maxRangeM: 2_600,
        releaseRangeM: 2_100,
        approachAglM: 320,
        approachSpeedMs: 285,
        flightSpeedMs: 250,
        tfrApproach: false,
        maxOffBoresightRad: 20 * DEG,
      };
    case 'aam-sarh':
      return {
        minRangeM: 3_000,
        maxRangeM: 28_000,
        releaseRangeM: 24_000,
        approachAglM: 2_500,
        approachSpeedMs: 340,
        flightSpeedMs: 840,
        tfrApproach: false,
        maxOffBoresightRad: 38 * DEG,
      };
    case 'aam-ir':
    default:
      return {
        minRangeM: 550,
        maxRangeM: 5_800,
        releaseRangeM: 4_800,
        approachAglM: 1_500,
        approachSpeedMs: 330,
        flightSpeedMs: 720,
        tfrApproach: false,
        maxOffBoresightRad: 32 * DEG,
      };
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

function defaultWeaponsFor(aircraftId: string): WingmanWeaponStock[] {
  if (aircraftId === 'lightning-f6') {
    return [{ weaponId: 'red-top', name: 'Red Top', weaponClass: 'aam-ir', count: 2 }];
  }
  if (aircraftId === 'f-4j') {
    return [
      { weaponId: 'aim-7f', name: 'AIM-7F Sparrow', weaponClass: 'aam-sarh', count: 4 },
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
  private route: WingmanWaypoint[] = [];
  private time = 0;
  private nextWeaponS = 0;
  private nextSpottedCallS = 10;
  private nextCmDropS = 0;
  private nextDecoySeq = 1;
  private evasionClearSinceS: number | null = null;
  private evasionEnteredAtS = -100;
  private targetPassesDone = 0;
  private readonly spottedIds = new Set<string>();
  private readonly knownBanditUntilS = new Map<string, number>();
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
  private readonly pending: PendingStrike[] = [];

  constructor(aircraftId: string) {
    const callsign = aircraftId === 'f-4j' ? 'DEVIL 2' : aircraftId === 'lightning-f6' ? 'LIGHTNING 2' : 'VULCAN 2';
    const weapons = defaultWeaponsFor(aircraftId);
    this.state = {
      active: false,
      alive: true,
      callsign,
      aircraftId,
      pos: { x: 0, y: 0, z: 0 },
      vel: { x: 0, y: 0, z: 0 },
      q: attitudeFromEuler(0, 0, 0),
      headingRad: 0,
      pitchRad: 0,
      rollRad: 0,
      speedMs: 0,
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
      weapons,
      aamLeft: 0,
      agmLeft: 0,
      chaffLeft: 30,
      flaresLeft: 24,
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
    const byId = new Map<string, WingmanWeaponStock>();
    for (const s of stores) {
      if (s.weapon.class === 'pod') continue;
      const cur = byId.get(s.weapon.id);
      if (cur) cur.count += 1;
      else byId.set(s.weapon.id, { weaponId: s.weapon.id, name: s.weapon.name, weaponClass: s.weapon.class, count: 1 });
    }
    this.state.weapons = Array.from(byId.values());
    this.syncWeaponCounts();
  }

  /** Place wingman into starboard echelon formation relative to the player. */
  spawnInFormation(player: SimState): void {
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
    this.state.speedMs = Math.max(110, player.data.tas);
    this.state.reheat = 0;
    this.state.evading = false;
    this.state.tfrActive = false;
    this.state.q = attitudeFromEuler(this.state.headingRad, this.state.pitchRad, this.state.rollRad);
    this.state.active = true;
    this.state.alive = true;
    this.state.targetId = null;
    this.state.targetKind = null;
    this.state.targetName = null;
    this.evasionClearSinceS = null;
    this.knownBanditUntilS.clear();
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

  /** Issue a radio order from the Tab menu. */
  issueOrder(order: WingmanOrder, eng: Engagement, weaponsFree: boolean): string {
    const cs = this.state.callsign;
    if (!this.state.active) {
      return `${cs} will join on your wing once you are airborne`;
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
      const air = this.findDetectedHostileAir(eng, this.state.pos, () => 0, 90_000)?.target ?? null;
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

  /** Advance wingman kinematics, route navigation, target engagements, threat evasion, and radio callouts. */
  step(
    dt: number,
    player: SimState,
    eng: Engagement,
    groundAt: (x: number, y: number) => number,
    weaponsFree: boolean,
  ): void {
    this.time += dt;
    if (!this.state.alive) return;

    // Auto-join formation once player climbs cleanly off the runway (> 120 m AGL)
    if (!this.state.active) {
      if (!player.data.weightOnWheels && player.data.altitudeAgl > 120 && !player.crashed) {
        this.spawnInFormation(player);
      }
      return;
    }

    // 1. Resolve in-flight wingman weapon impacts
    this.resolvePendingImpacts(eng);

    // 2. Periodic sensor-gated bogey callout (visual LOS/daylight/camo, forward radar cone, or NATO IADS/AWACS)
    if (this.time >= this.nextSpottedCallS) {
      const bogey = this.findDetectedHostileAir(eng, player.pos, groundAt, 38_000);
      if (bogey && !this.spottedIds.has(bogey.target.id)) {
        this.spottedIds.add(bogey.target.id);
        this.nextSpottedCallS = this.time + 18;
        const nm = Math.max(1, Math.round(Math.hypot(bogey.target.entity.pos.x - player.pos.x, bogey.target.entity.pos.y - player.pos.y) / 1852));
        const tag = bogey.by === 'visual' ? 'Visual' : bogey.by === 'radar' ? 'Radar contact' : 'AWACS/IADS';
        this.pushCallout(`${tag} ${bogey.target.data.name}, ${nm} NM!`, 'urgent');
      }
    }

    // 3. Threat assessment: approaching Soviet fighters or closing hostile missiles!
    const threat = this.assessThreat(eng, groundAt);
    const shouldEvade = this.evaluateEvasionState(threat);

    // 4. Opportunistic defensive AIM-9L snap-shot on the way through (even while escaping!)
    if (weaponsFree && this.time >= this.nextWeaponS) {
      this.tryDefensiveAim9Snap(eng);
    }

    // 5. Compute desired 3D steerpoint, speed, reheat, and TFR mode
    let goalPos: Vec3;
    let wantedSpeed = Math.max(150, player.data.tas);
    let wantedReheat = 0;
    let tfrActive = false;
    let tfrClearanceM = 120;
    let maxTurnRate = 24 * DEG;

    const activeThreat = threat ?? this.lastThreat;
    if (shouldEvade && activeThreat) {
      // ---- HIGH-SPEED LOW-LEVEL TFR ESCAPE (TSR-2 doctrine) / MISSILE EVASION ----
      const isTsr2 = this.isStrikeJet();
      tfrActive = isTsr2;
      tfrClearanceM = isTsr2 ? 68 : 135; // ~220 ft AGL for TSR-2 TFR contour-hugging!
      wantedReheat = 1.0;
      wantedSpeed = isTsr2 ? 452 : this.state.aircraftId === 'lightning-f6' ? 465 : 405; // Mach 1.33 (~878 KIAS) on the deck for TSR-2!
      maxTurnRate = isTsr2 ? 19 * DEG : 28 * DEG; // TSR-2 trades turn rate for blistering straight-line low-level speed!

      const escHdg = this.computeEscapeHeading(activeThreat, groundAt);
      const lookDist = 3_500;
      const gx = this.state.pos.x + Math.sin(escHdg) * lookDist;
      const gy = this.state.pos.y + Math.cos(escHdg) * lookDist;
      const targetGround = groundAt(gx, gy);
      goalPos = { x: gx, y: gy, z: Math.max(targetGround + tfrClearanceM, 62) };

      // Eject real physical chaff/flares into the battlespace when fighter or missile is close!
      if ((activeThreat.missileRangeM < 11_000 || activeThreat.rangeM < 16_000) && this.time >= this.nextCmDropS) {
        this.nextCmDropS = this.time + (activeThreat.missileRangeM < 8_000 ? 2.0 : 3.4);
        this.dropCountermeasures(eng, activeThreat.missileKind === 'ir' ? 'flare' : 'both');
      }
    } else {
      // Not evading: execute fighter cover, active attack target, agreed route, or echelon formation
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
        const res = this.steerAirAttack(eng, player, weaponsFree);
        goalPos = res.goalPos;
        wantedSpeed = res.wantedSpeed;
        wantedReheat = res.wantedReheat;
      } else if (this.state.targetId && this.state.targetKind === 'ground') {
        const res = this.steerGroundAttack(eng, player, groundAt, weaponsFree);
        goalPos = res.goalPos;
        wantedSpeed = res.wantedSpeed;
        wantedReheat = res.wantedReheat;
        tfrActive = res.tfrActive;
        tfrClearanceM = res.tfrClearanceM;
      } else if (this.state.order === 'fly-route' && this.route.length > 0) {
        const res = this.steerMissionRoute(player, eng, groundAt, weaponsFree);
        goalPos = res.goalPos;
        wantedSpeed = res.wantedSpeed;
        wantedReheat = res.wantedReheat;
        tfrActive = res.tfrActive;
        tfrClearanceM = res.tfrClearanceM;
      } else {
        // 'rejoin' / 'cover-me' echelon formation
        goalPos = this.formationPoint(player);
        const dist = Math.hypot(goalPos.x - this.state.pos.x, goalPos.y - this.state.pos.y);
        wantedSpeed = clamp(player.data.tas + (dist - 120) * 0.25, 130, 385);
        wantedReheat = dist > 2_500 || wantedSpeed > 320 ? 0.85 : 0;
        if (this.isStrikeJet() && player.data.altitudeAgl < 240) {
          tfrActive = true;
          tfrClearanceM = clamp(player.data.altitudeAgl, 68, 200);
        }
      }

      // Proactively detour around known unsuppressed Soviet SAM threat rings unless explicitly pressing a SEAD/strike run on that site or final TGT overflight
      const rawZones = eng.samDefense.liveThreatZones(eng.strike.ground, eng.time);
      const curWp = this.state.order === 'fly-route' ? this.route[clamp(this.state.waypointIndex, 0, Math.max(0, this.route.length - 1))] : undefined;
      const zones = curWp?.kind === 'target'
        ? rawZones.filter((z) => Math.hypot(z.pos.x - curWp.x, z.pos.y - curWp.y) > 6_000)
        : rawZones;
      if (zones.length > 0) {
        const ignoreUid = this.state.targetKind === 'ground' ? (this.state.targetId ?? undefined) : undefined;
        goalPos = avoidSamThreatRings(this.state.pos, goalPos, zones, groundAt, {
          ignoreUid,
          bufferM: 3_000,
          preferLowM: this.isStrikeJet() ? 75 : undefined,
          headingRad: this.state.headingRad,
        });
      }
    }

    this.state.tfrActive = tfrActive;
    this.state.reheat += (wantedReheat - this.state.reheat) * Math.min(1, dt * 3.0);

    // 6. Smooth 3D pursuit & Terrain-Following Radar (TFR) contour kinematics
    const dx = goalPos.x - this.state.pos.x;
    const dy = goalPos.y - this.state.pos.y;
    const horiz = Math.hypot(dx, dy);
    const wantedHdg = horiz > 25 ? Math.atan2(dx, dy) : player.data.heading;
    const hdgErr = wrapRad(wantedHdg - this.state.headingRad);
    const turnRate = clamp(hdgErr * 1.45, -maxTurnRate, maxTurnRate);
    this.state.headingRad = wrapRad(this.state.headingRad + turnRate * dt);

    const desiredRoll = horiz > 45 ? clamp(turnRate * 2.3, -58 * DEG, 58 * DEG) : player.data.roll;
    this.state.rollRad += (desiredRoll - this.state.rollRad) * Math.min(1, dt * 4.5);

    // Speed integration: full Olympus 320 reheat accelerates briskly into Mach 1.2 dash!
    const accelRate = this.state.reheat > 0.5 ? 2.4 : 1.45;
    this.state.speedMs += (wantedSpeed - this.state.speedMs) * Math.min(1, dt * accelRate);

    // Multi-point forward terrain lookahead so TFR smoothly climbs ahead of ridges and drops cleanly into valleys!
    const localGround = groundAt(this.state.pos.x, this.state.pos.y);
    const lookaheadZ = this.sampleTerrainEnvelope(groundAt, tfrActive ? tfrClearanceM : 120);
    let wantedZ = tfrActive ? lookaheadZ : Math.max(goalPos.z, lookaheadZ);
    // When TFR is active, command crisp pitch response to hug ridges & valleys tightly
    const dz = wantedZ - this.state.pos.z;
    const pitchDenom = tfrActive ? Math.max(this.state.speedMs * 1.35, 220) : Math.max(horiz, 380);
    const desiredPitch = clamp(Math.atan2(dz, pitchDenom), tfrActive ? -16 * DEG : -20 * DEG, tfrActive ? 24 * DEG : 26 * DEG);
    this.state.pitchRad += (desiredPitch - this.state.pitchRad) * Math.min(1, dt * (tfrActive ? 5.2 : 3.5));

    const cp = Math.cos(this.state.pitchRad);
    this.state.vel = {
      x: Math.sin(this.state.headingRad) * cp * this.state.speedMs,
      y: Math.cos(this.state.headingRad) * cp * this.state.speedMs,
      z: Math.sin(this.state.pitchRad) * this.state.speedMs,
    };
    this.state.pos.x += this.state.vel.x * dt;
    this.state.pos.y += this.state.vel.y * dt;
    const nextGround = groundAt(this.state.pos.x, this.state.pos.y);
    const hardFloor = nextGround + (tfrActive ? 45 : 75);
    this.state.pos.z = Math.max(hardFloor, this.state.pos.z + this.state.vel.z * dt);
    this.state.aglM = Math.max(0, this.state.pos.z - nextGround);
    this.state.q = attitudeFromEuler(this.state.headingRad, this.state.pitchRad, this.state.rollRad);
    void localGround;
  }

  drainCallouts(): WsoCallout[] {
    if (this.callouts.length === 0) return [];
    const out = this.callouts.slice();
    this.callouts.length = 0;
    return out;
  }

  // ---- Route Following & Target Prosecution ----

  private steerMissionRoute(
    player: SimState,
    eng: Engagement,
    groundAt: (x: number, y: number) => number,
    weaponsFree: boolean,
  ): { goalPos: Vec3; wantedSpeed: number; wantedReheat: number; tfrActive: boolean; tfrClearanceM: number } {
    const idx = clamp(this.state.waypointIndex, 0, this.route.length - 1);
    const wp = this.route[idx]!;
    this.state.activeWaypointCode = wp.code;

    const distToWp = Math.hypot(wp.x - this.state.pos.x, wp.y - this.state.pos.y);

    // On IP or TGT leg (or inside standoff weapon range of Soviet forces near TGT), prosecute Soviet targets with the right weapons!
    if (weaponsFree && this.state.agmLeft > 0 && (wp.kind === 'ip' || wp.kind === 'target')) {
      const tgtWp = this.route.find((w) => w.kind === 'target') ?? wp;
      const maxSearch = Math.max(this.maxCarriedGroundRangeM() + 10_000, 35_000);
      const distToTgtArea = Math.hypot(tgtWp.x - this.state.pos.x, tgtWp.y - this.state.pos.y);
      if (distToTgtArea <= maxSearch) {
        const picked = this.pickBestGroundTarget(eng, { x: tgtWp.x, y: tgtWp.y, z: 0 }, 38_000);
        if (picked) {
          this.state.targetId = picked.target.uid;
          this.state.targetKind = 'ground';
          this.state.targetName = picked.target.type.name;
          this.pushCallout(
            `Tally Soviet ${picked.target.type.name} near ${tgtWp.code} — prosecuting with ${picked.weapon.name}!`,
            'urgent',
          );
          return this.steerGroundAttack(eng, player, groundAt, weaponsFree);
        }
      }
    }

    // Waypoint arrival & automatic leg progression
    const arrivalRadius = wp.kind === 'rtb' ? 1_800 : 2_200;
    if (distToWp <= arrivalRadius && idx < this.route.length - 1) {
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
    const tfrActive = lowLeg;
    const tfrClearanceM = lowLeg ? clamp(plannedM, 65, 240) : 120;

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
    if (activeWp.kind === 'rtb' && legDist <= 2_600) {
      const orbitAng = this.time * 0.08;
      tx = activeWp.x + Math.cos(orbitAng) * 3_200;
      ty = activeWp.y + Math.sin(orbitAng) * 3_200;
    }

    const groundZ = groundAt(tx, ty);
    const goalZ = lowLeg ? groundZ + tfrClearanceM : Math.max(plannedM, groundZ + 180);

    // Match player cruise speed if nearby on the same corridor, otherwise fly brisk tactical cruise (255-285 m/s)
    const distToPlayer = Math.hypot(player.pos.x - this.state.pos.x, player.pos.y - this.state.pos.y);
    const baseCruise = this.isStrikeJet() ? (lowLeg ? 285 : 255) : 265;
    const wantedSpeed = distToPlayer < 4_500
      ? clamp(player.data.tas, 190, 325)
      : baseCruise;

    return {
      goalPos: { x: tx, y: ty, z: goalZ },
      wantedSpeed,
      wantedReheat: lowLeg && wantedSpeed > 305 ? 0.5 : 0,
      tfrActive,
      tfrClearanceM,
    };
  }

  private steerGroundAttack(
    eng: Engagement,
    player: SimState,
    groundAt: (x: number, y: number) => number,
    weaponsFree: boolean,
  ): { goalPos: Vec3; wantedSpeed: number; wantedReheat: number; tfrActive: boolean; tfrClearanceM: number } {
    const gt = eng.strike.ground.find((g) => g.uid === this.state.targetId && !g.destroyed);
    const weapon = gt ? this.pickBestWeaponForGround(gt, this.state.order === 'attack-target') : null;
    if (!gt || !weapon || !weaponsFree) {
      this.finishGroundAttack();
      return {
        goalPos: this.formationPoint(player),
        wantedSpeed: Math.max(220, player.data.tas),
        wantedReheat: 0,
        tfrActive: false,
        tfrClearanceM: 120,
      };
    }

    const prof = weaponProfileFor(weapon.weaponClass);
    const gAtTarget = groundAt(gt.pos.x, gt.pos.y);
    const goalPos: Vec3 = {
      x: gt.pos.x,
      y: gt.pos.y,
      z: Math.max(gAtTarget + prof.approachAglM, prof.approachAglM),
    };
    const d = Math.hypot(gt.pos.x - this.state.pos.x, gt.pos.y - this.state.pos.y);
    const brgToTgt = Math.atan2(gt.pos.x - this.state.pos.x, gt.pos.y - this.state.pos.y);
    const offBore = Math.abs(wrapRad(brgToTgt - this.state.headingRad));

    if (d <= prof.releaseRangeM && d >= prof.minRangeM * 0.65 && offBore <= prof.maxOffBoresightRad && this.time >= this.nextWeaponS) {
      this.consumeWeapon(weapon.weaponId);
      this.nextWeaponS = this.time + (prof.maxRangeM > 10_000 ? 14 : 9);
      const tof = clamp(d / prof.flightSpeedMs, 2.2, weapon.weaponClass === 'ashm' ? 28 : 16);
      this.pending.push({
        kind: 'ground',
        weaponClass: weapon.weaponClass,
        weaponName: weapon.name,
        targetId: gt.uid,
        targetName: gt.type.name,
        impactAtS: this.time + tof,
      });
      this.pushCallout(this.groundLaunchBrevity(weapon.weaponClass, weapon.name, gt.type.name), 'urgent');
      this.targetPassesDone += 1;

      // After releasing weapon: break off standoff launch or re-attack another target if on 'fly-route' with ordnance left
      this.finishGroundAttack();
    }

    return {
      goalPos,
      wantedSpeed: prof.approachSpeedMs,
      wantedReheat: prof.tfrApproach && d < 12_000 ? 0.55 : 0,
      tfrActive: prof.tfrApproach,
      tfrClearanceM: prof.tfrApproach ? clamp(prof.approachAglM, 75, 200) : 120,
    };
  }

  private finishGroundAttack(): void {
    this.state.targetId = null;
    this.state.targetKind = null;
    this.state.targetName = null;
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

  private steerAirAttack(
    eng: Engagement,
    player: SimState,
    weaponsFree: boolean,
  ): { goalPos: Vec3; wantedSpeed: number; wantedReheat: number } {
    const air = eng.targets.find((t) => t.id === this.state.targetId && !t.down && !t.fall);
    if (!air) {
      this.state.targetId = null;
      this.state.targetKind = null;
      this.state.targetName = null;
      if (this.state.order !== 'cover-me') this.state.order = this.route.length > 0 ? 'fly-route' : 'rejoin';
      return { goalPos: this.formationPoint(player), wantedSpeed: Math.max(200, player.data.tas), wantedReheat: 0 };
    }

    const d = Math.hypot(
      air.entity.pos.x - this.state.pos.x,
      air.entity.pos.y - this.state.pos.y,
      air.entity.pos.z - this.state.pos.z,
    );
    const weapon = this.pickBestAirWeapon(d);
    if (weaponsFree && weapon && this.time >= this.nextWeaponS) {
      const prof = weaponProfileFor(weapon.weaponClass);
      const brg = Math.atan2(air.entity.pos.x - this.state.pos.x, air.entity.pos.y - this.state.pos.y);
      const offBore = Math.abs(wrapRad(brg - this.state.headingRad));
      if (d <= prof.releaseRangeM && d >= prof.minRangeM && offBore <= prof.maxOffBoresightRad) {
        this.consumeWeapon(weapon.weaponId);
        this.nextWeaponS = this.time + 12;
        const brevity = weapon.weaponClass === 'aam-sarh' ? 'Fox One' : 'Fox Two';
        this.pending.push({
          kind: 'air',
          weaponClass: weapon.weaponClass,
          weaponName: weapon.name,
          targetId: air.id,
          targetName: air.data.name,
          impactAtS: this.time + clamp(d / prof.flightSpeedMs, 3.0, 12.0),
        });
        this.pushCallout(`${brevity} — ${weapon.name} on ${air.data.name}!`, 'urgent');
      }
    }

    const maxInterceptSpeed = this.state.aircraftId === 'lightning-f6' ? 460 : 385;
    return {
      goalPos: air.entity.pos,
      wantedSpeed: Math.min(maxInterceptSpeed, Math.max(290, player.data.tas + 55)),
      wantedReheat: d < 35_000 ? 0.9 : 0.3,
    };
  }

  // ---- Threat Assessment & TSR-2 Low-Level Speed + TFR Evasion ----

  private assessThreat(
    eng: Engagement,
    groundAt: (x: number, y: number) => number,
  ): {
    pos: Vec3;
    rangeM: number;
    missileRangeM: number;
    missileKind: 'ir' | 'radar' | null;
    name: string;
  } | null {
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

      // Require real sensor awareness: emitting fighter radar (RWR), forward radar cone, optical visual, NATO IADS, or recent 20s contact memory
      const radarEmitting = Boolean(t.fighterAi.spec.radar && t.fighterAi.radarEmitting);
      const fwdDetected = this.detectBanditSensor(eng, t, groundAt);
      const iadsTracked = natoTrackedIds.has(t.id);
      if (radarEmitting || fwdDetected || iadsTracked) {
        this.knownBanditUntilS.set(t.id, this.time + 30.0);
      } else {
        const knownUntil = this.knownBanditUntilS.get(t.id);
        if (!knownUntil || knownUntil < this.time) continue;
      }

      if (!bestFighter || d < bestFighter.d) {
        bestFighter = { t, d, closingMs, spiked: radarEmitting };
      }
    }

    let closestMissile: { pos: Vec3; d: number; kind: 'ir' | 'radar'; name: string } | null = null;
    for (const m of eng.missiles) {
      if (m.done || m.team !== 'red') continue;
      const d = Math.hypot(m.st.pos.x - this.state.pos.x, m.st.pos.y - this.state.pos.y);
      const isIr = m.weapon.class === 'aam-ir';
      if (isIr) {
        if (d >= 5_500) continue;
        if (eng.b.env.los && !lineOfSight(eng.b.env.los, this.state.pos, m.st.pos, { k: K_OPTICAL }).clear) continue;
        const visT = transmission(eng.b.env.air, this.state.pos, m.st.pos, 'visible').t;
        const dayF = daylightVisualFactor(eng.b.env.sunDir.z, m.st.motorOn);
        if (visT < 0.15 || d > 5_500 * Math.max(0.45, dayF)) continue;
      } else {
        if (d >= 12_000) continue;
      }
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
      const detectR = sm.targetId === 'wingman' ? 24_000 : 14_000;
      if (d < detectR && (!closestMissile || d < closestMissile.d)) {
        closestMissile = { pos: sm.st.pos, d, kind: 'radar', name: sm.spec.name };
      }
    }

    // Active RWR spike from an unsuppressed Soviet SAM fire-control radar tracking above floor while not prosecuting that site
    if (!closestMissile && eng.samDefense.enabled && !eng.samDefense.holdFire) {
      const locking = eng.samDefense.activeLockingShooters('wingman');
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
        if (this.isStrikeJet()) {
          const prefix = (threat as { spiked?: boolean }).spiked === false
            ? `Bandit closing — ${threat.name}!`
            : `Spiked by ${threat.name}!`;
          this.pushCallout(
            `${prefix} Dropping to 200 ft TFR, full reheat Mach 1.3 — chaff and flares out!`,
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
      this.pushCallout('Clear of bandit — coming out of reheat and resuming briefed track.', 'normal');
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
    let bestHdg = baseHdg;
    let bestScore = -Infinity;
    const candidates = [0, -32 * DEG, 32 * DEG, -58 * DEG, 58 * DEG];
    for (const off of candidates) {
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
      const score = awayAlignment + maskingBonus;
      if (score > bestScore) {
        bestScore = score;
        bestHdg = h;
      }
    }

    // Add tactical S-turn beam jink when missile or fighter is inside 12 km to defeat SARH/gun solutions
    if (threat.missileRangeM < 10_000 || threat.rangeM < 11_000) {
      const jinkPhase = Math.sin(this.time * 0.95);
      bestHdg = wrapRad(bestHdg + jinkPhase * 24 * DEG);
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
    // Look ahead 0.8 s, 1.8 s, 3.2 s, 5.0 s, 7.2 s (up to ~3 km ahead at Mach 1.2)
    const times = [0.8, 1.8, 3.2, 5.0, 7.2];
    for (const t of times) {
      const dist = spd * t;
      const g = groundAt(this.state.pos.x + sh * dist, this.state.pos.y + ch * dist);
      // Slightly tighter margin on far lookahead so we start climbing smoothly ahead of steep ridges
      const need = g + clearanceM + (t >= 3.0 ? 18 : 6);
      if (need > requiredZ) requiredZ = need;
    }
    return Math.max(requiredZ, clearanceM);
  }

  /** Opportunistic AIM-9L snap-shot if a Soviet fighter crosses inside 4.8 km forward cone while passing/escaping. */
  private tryDefensiveAim9Snap(eng: Engagement): void {
    const ir = this.state.weapons.find((w) => w.weaponClass === 'aam-ir' && w.count > 0);
    if (!ir) return;
    for (const t of eng.targets) {
      if (t.down || t.fall || t.team !== 'red' || t.damage?.destroyed) continue;
      const dx = t.entity.pos.x - this.state.pos.x;
      const dy = t.entity.pos.y - this.state.pos.y;
      const dz = t.entity.pos.z - this.state.pos.z;
      const d = Math.hypot(dx, dy, dz);
      if (d < 550 || d > 4_800) continue;
      const brg = Math.atan2(dx, dy);
      const offBore = Math.abs(wrapRad(brg - this.state.headingRad));
      if (offBore > 34 * DEG) continue;
      if (eng.b.env.los && !lineOfSight(eng.b.env.los, this.state.pos, t.entity.pos, { k: K_OPTICAL }).clear) continue;
      if (transmission(eng.b.env.air, this.state.pos, t.entity.pos, 'ir').t < 0.12) continue;
      this.consumeWeapon(ir.weaponId);
      this.nextWeaponS = this.time + 10;
      this.pending.push({
        kind: 'air',
        weaponClass: ir.weaponClass,
        weaponName: ir.name,
        targetId: t.id,
        targetName: t.data.name,
        impactAtS: this.time + clamp(d / 740, 2.2, 7.5),
      });
      this.pushCallout(
        this.state.evading
          ? `Fox Two — defensive ${ir.name} snap-shot on ${t.data.name} on the way through!`
          : `Fox Two — ${ir.name} on ${t.data.name}!`,
        'urgent',
      );
      return;
    }
  }

  /** Eject real chaff/flare decoys into the battlespace so 3D visuals and physical missile seekers see them. */
  private dropCountermeasures(eng: Engagement, mode: 'flare' | 'chaff' | 'both'): void {
    const ejectOne = (kind: 'flare' | 'chaff'): void => {
      if (kind === 'flare') {
        if (this.state.flaresLeft <= 0) return;
        this.state.flaresLeft -= 1;
      } else {
        if (this.state.chaffLeft <= 0) return;
        this.state.chaffLeft -= 1;
      }
      const dir = qRotate(this.state.q, { x: -0.35, y: (this.nextDecoySeq % 2 === 0 ? 0.5 : -0.5), z: 0.78 });
      const decoy: Decoy = {
        id: `${kind}:wm-${this.nextDecoySeq++}`,
        kind,
        ownerId: 'wingman',
        spec: kind === 'flare' ? WINGMAN_FLARE_SPEC : WINGMAN_CHAFF_SPEC,
        pos: { ...this.state.pos },
        vel: {
          x: this.state.vel.x + dir.x * 24,
          y: this.state.vel.y + dir.y * 24,
          z: this.state.vel.z + dir.z * 24,
        },
        ageS: 0,
        done: false,
      };
      eng.b.addDecoy(decoy);
    };
    if (mode === 'flare' || mode === 'both') ejectOne('flare');
    if (mode === 'chaff' || mode === 'both') ejectOne('chaff');
  }

  // ---- Weapon & Target Selection Helpers ----

  private resolvePendingImpacts(eng: Engagement): void {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const p = this.pending[i]!;
      if (this.time < p.impactAtS) continue;
      this.pending.splice(i, 1);
      if (p.kind === 'air') {
        const idx = eng.targets.findIndex((t) => t.id === p.targetId && !t.down);
        if (idx >= 0) {
          const t = eng.targets[idx]!;
          const targetFlared = p.weaponClass === 'aam-ir' && eng.b.decoys.some(
            (d) => d.kind === 'flare' && d.ownerId === p.targetId && d.ageS < 3.5 && length(sub(d.pos, t.entity.pos)) < 600,
          );
          if (targetFlared && eng.b.rng.chance(0.45)) {
            this.pushCallout(`${p.weaponName} spoofed by ${p.targetName} flares!`, 'normal');
            continue;
          }
          if (t.damage && t.data.damage) {
            this.killTargetViaParts(eng, idx);
          } else {
            t.down = true;
            eng.b.remove(t.id);
          }
          this.pushCallout(`Splash one ${p.targetName}!`, 'urgent');
        }
      } else {
        const gt = eng.strike.ground.find((g) => g.uid === p.targetId && !g.destroyed);
        if (!gt) continue;
        if (gt.type.kind === 'ship') {
          // Respect Soviet warship durability, CIWS defenses, and weapon warhead class!
          const isCapital = gt.type.id === 'ship-kiev' || gt.type.id === 'ship-kirov' || gt.type.id === 'ship-slava' || gt.type.id === 'ship-sverdlov';
          const isMissile = p.weaponClass === 'ashm' || p.weaponClass === 'agm-arm' || p.weaponClass === 'agm-tv';
          const ciwsDefeat = isMissile ? (isCapital ? 0.18 : 0.10) : 0.04;
          if (eng.b.rng.chance(ciwsDefeat)) {
            this.pushCallout(`${p.weaponName} intercepted by ${p.targetName} CIWS!`, 'normal');
            continue;
          }
          const baseShipDmg = gt.type.id === 'ship-kiev' ? 0.34
            : gt.type.id === 'ship-kirov' ? 0.36
              : gt.type.id === 'ship-slava' ? 0.58
                : gt.type.id === 'ship-sverdlov' ? 0.48
                  : (gt.type.id === 'ship-kresta2' || gt.type.id === 'ship-sovremenny' || gt.type.id === 'ship-udaloy') ? 0.65
                    : 1.0;
          const classScale = p.weaponClass === 'ashm' ? 1.0
            : p.weaponClass === 'lgb' || p.weaponClass === 'bomb' || p.weaponClass === 'bomb-retarded' ? 0.85
              : p.weaponClass === 'agm-arm' ? 0.48
                : p.weaponClass === 'agm-tv' ? 0.52
                  : 0.25;
          gt.damage = Math.min(1, gt.damage + baseShipDmg * classScale);
          if (gt.damage >= 1) {
            eng.strike.destroyGround(p.targetId);
            this.pushCallout(`Direct hit — ${p.targetName} destroyed!`, 'urgent');
          } else {
            gt.burning = true;
            gt.withdrawing = true;
            gt.anchored = false;
            this.pushCallout(`Direct hit on ${p.targetName} with ${p.weaponName} — she's burning and withdrawing!`, 'urgent');
          }
        } else {
          const destroyed = eng.strike.destroyGround(p.targetId);
          if (destroyed) {
            this.pushCallout(`Direct hit — ${p.targetName} destroyed!`, 'urgent');
          }
          // Cluster weapons (BL755) also saturate adjacent soft/armoured Soviet vehicles within 85 m!
          if (p.weaponClass === 'cluster') {
            let extra = 0;
            for (const other of eng.strike.ground) {
              if (other.destroyed || other.uid === gt.uid || other.type.faction === 'nato' || other.type.faction === 'neutral' || other.type.scoring) continue;
              if (other.type.kind === 'bunker' || other.type.kind === 'ship' || other.type.kind === 'runway') continue;
              if (Math.hypot(other.pos.x - gt.pos.x, other.pos.y - gt.pos.y) <= 85) {
                if (eng.strike.destroyGround(other.uid)) extra += 1;
              }
            }
            if (extra > 0) {
              this.pushCallout(`Cluster pattern on target — ${extra} additional Soviet unit${extra > 1 ? 's' : ''} knocked out!`, 'urgent');
            }
          }
        }
      }
    }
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
    this.syncWeaponCounts();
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
  private detectBanditSensor(
    eng: Engagement,
    t: CombatTarget,
    groundAt: (x: number, y: number) => number,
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
        if (R <= maxVis) return 'visual';
      }
    }

    // 2. Wingman forward radar scan (±55° cone, 42 km clear range, terrain LOS & basic low-level clutter attenuation)
    if (offNoseDeg <= 55 && R <= 42_000) {
      const losRad = !eng.b.env.los || lineOfSight(eng.b.env.los, this.state.pos, t.entity.pos, { k: K_RADAR }).clear;
      if (losRad) {
        const tgtGnd = Math.max(0, eng.b.env.los ? eng.b.env.los.heightAt(t.entity.pos.x, t.entity.pos.y) : groundAt(t.entity.pos.x, t.entity.pos.y));
        const tgtAgl = Math.max(0, t.entity.pos.z - tgtGnd);
        const maxRdr = tgtAgl < 250 && this.state.pos.z - tgtGnd > 1_200 ? 22_000 : 42_000;
        if (R <= maxRdr) return 'radar';
      }
    }
    return null;
  }

  private findDetectedHostileAir(
    eng: Engagement,
    from: Vec3,
    groundAt: (x: number, y: number) => number,
    maxRangeM: number,
  ): { target: CombatTarget; by: 'visual' | 'radar' | 'iads' } | null {
    const natoTrackedIds = new Set(eng.natoIads.tracks(eng.time).map((tr) => tr.targetId));
    let best: { target: CombatTarget; by: 'visual' | 'radar' | 'iads'; d: number } | null = null;
    for (const t of eng.targets) {
      if (t.down || t.fall || t.team !== 'red' || t.damage?.destroyed) continue;
      const d = Math.hypot(t.entity.pos.x - from.x, t.entity.pos.y - from.y);
      if (d >= maxRangeM) continue;
      const localBy = this.detectBanditSensor(eng, t, groundAt);
      const by: 'visual' | 'radar' | 'iads' | null = localBy ?? (natoTrackedIds.has(t.id) ? 'iads' : null);
      if (!by) continue;
      if (!best || d < best.d) best = { target: t, by, d };
    }
    return best ? { target: best.target, by: best.by } : null;
  }

  private killTargetViaParts(eng: Engagement, targetIndex: number): void {
    const t = eng.targets[targetIndex];
    if (!t || !t.data.damage) return;
    for (const p of t.data.damage.parts) {
      if (p.onDestroyed === 'kill') {
        eng.hitTargetPart(targetIndex, p.id, (p.hp ?? 50) * 3, true, false);
        return;
      }
    }
    const first = t.data.damage.parts[0];
    if (first) eng.hitTargetPart(targetIndex, first.id, (first.hp ?? 50) * 3, true, false);
  }

  private pushCallout(text: string, priority: WsoCallout['priority']): void {
    this.callouts.push({ callsign: this.state.callsign, text, spoken: `${this.state.callsign}, ${text}`, priority });
  }
}
