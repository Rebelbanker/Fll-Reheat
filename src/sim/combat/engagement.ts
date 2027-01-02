import { attitudeFromEuler } from '../attitude';
import { atmosphere } from '../atmosphere';
import { registeredAircraftSpec } from '../aircraftRegistry';
import type { AircraftSpec } from '../aircraft';
import { entityRcsAt, type Signatures, type StoresRcsProfile } from '../signatures';
import type { SimState } from '../sim';
import { DEG, G0, add, clamp, dot, length, normalize, qRotate, qRotateInv, scale, sub, type Quat, type Vec3 } from '../vec';
import { weaponCall, type CarriedStore, type WeaponSpec } from '../weapons';
import { standardLoads } from '../weaponRegistry';
import { Battlespace, blankObject, type BattleEntity, type SensorUnit } from '../battle/battlespace';
import { engineHeat } from '../battle/sensorCheck';
import { K_OPTICAL, K_RADAR, lineOfSight } from '../sensors/lineOfSight';
import { daylightVisualFactor, observeHeat, observeSun, sunInCone } from '../sensors/observe';
import { angleBetween, rotateTowards } from '../sensors/seeker';
import { Rng } from '../battle/rng';
import { transmission } from '../sensors/transmission';
import type { CountermeasureFit, DecoyKind } from '../countermeasures';
import { applyBurst, applyDirectHit, boxDistance, extinguishFires, nearestPart, newDamageState, recordBurstSurfaceMarks, recordSurfaceMark, stepFires, type DamageSpec, type DamageState, type PartHit, type SurfaceMarkKind, type WarheadSpec } from './damage';
import { computeAirframeFx, liftFraction, noFx, type AirframeFx } from './airframeFx';
import { needsLimp, startLimp, stepLimp } from './limpFlight';
import { newGunState, shellVsJet, type JetPose, type Shell } from './gun';
import { aiWeaponAvailability, evaluateWeaponDamage, isStationOperable } from './weaponDamage';
import { closestApproach, flightSpecOf, newMissileFlight, stepMissileFlight } from './missileFlight';
import { racetrackState, stepFall, tasFromKias, trackLength, type Racetrack } from './targetFlight';
import { Strike, type StrikePlayer } from './strike';
import { isIdleBridge } from './bridges';
import { insideFootprint, isCivilShip, isTargetObscuredBySmoke, type GroundTarget, type GroundTargetType } from './groundTargets';
import { AirborneRadar } from '../avionics/radar';
import { RwrSystem } from '../avionics/rwr';
import { WsoDirector } from '../avionics/wso';
import { avoidSamThreatRings, isSilentSam, SamDefenseDirector, type HostileSamMissile, type NatoSamIadsContext, type SamIadsContext } from './samSite';
import { flyAiAirframeWithController, createRunwayAiAirframe, missileLoadEffect, setAirframeStores } from '../ai/airframe';
import { stallSpeedMs } from '../ai/hands';
import { missileTtgS } from './dlz';
import {
  AtcTrafficBoard, baseTrafficInitialPose, createAiBaseTrafficState, createAiLandingState, createAiTakeoffState,
  stepAiBaseTraffic, stepAiLanding, type AiRunwayRef,
} from '../ai/runwayOps';
import { windFavouredDirection } from '../scenario';
import type { RunwaySpec } from '../world';
import { QraDirector, type QraBaseConfig } from './qraDirector';
import { casBombWeaponId, createAiCasState, stepAiCas, type AiCasRole } from './aiCas';
import { createAiSeadState, stepAiSead, type AiSeadOrder } from './aiSead';
import { createFighterAi, fighterAiSpecFor, selectFighterTarget, stepFighterAi, type FighterAiState, type FighterTargetCandidate } from './fighterAi';
import { NAVAL_RADAR_SPECS, NavalRadarNetwork } from './navalRadar';
import { SovietIads, sovietBranchForFighterId } from './sovietIads';
import { NATO_RADAR_SPECS, NatoIads } from './natoIads';
import type { AaaSpotReport, AaaThreatCue } from './navalGuns';
import { SOVIET_VESSEL_SPECS } from './navalSpecs';
import {
  DEFENCES, PLAYER, WINGMAN, anyHurt, hotSpots, newCmState, velocityAttitude,
  type CombatEvent, type CombatSetup, type CombatTarget, type CountermeasureState, type MissileInFlight, type PilotReport, type TargetData,
} from './engagementTypes';
import { CREW_ALERTNESS, missileInSight, missileSpotTimeS, newNotice, rememberedPosition, stepNotice, type Contact, type CrewAlertness, type Notice } from '../ai/senses';
import { TRAIL_SEEN_M, trailOutlook, trailShow, upperAir, type TrailAir } from '../contrails';
import { interceptFeasible } from '../ai/decisions';
import { fighterStyle } from '../ai/doctrine';
import { homeTrip, type HomeTrip } from '../ai/fuelPlan';
import { addBlow, cameFrom, clockAndHeight, type BlowKind, type PlayerBlow } from './hitReport';
import { aircraftHasRwr, carriesDecoy, countermeasuresLeftOf, dispenseDecoy, stepAiCrews } from './aiCrewCm';
import { aiIlluminating, checkMissileFuzeAgainstAirframe, computeGuidanceCommand, firedByAi, updateAgMissileTarget } from './combatGuidance';
import { stepCombatGuns, type PlayerGunRuntime } from './combatGuns';
import { resolveAircraftGun } from '../avionics/aircraftTraits';
import { listAgMissilesOnBoard, listAirToAirStores, pickBalancedAgMissileStore, selectNextAgWeaponSlot } from './engagementWeapons';
import { bankedTurn } from './bankedTurn';
import { newHeloState, rotorOf, stepHelo, type HeloCommand, type HeloState } from './heloFlight';
import { HELO_LOAD_KG, TANKS_CHECK_S, homeHeight, isHelicopter, livesFarAway, newTanks, scriptedBurnKgS, scriptedTripHome, type Tanks } from './scriptedFuel';
import { deadOnPaper } from '../exercise';
import { stepEngagementIads, stepFoxhoundRelay } from './engagementIadsStep';
import { computeSamBurstGeometry } from './engagementDamage';

export type MasterMode = 'nav' | 'aa' | 'ag';

/** How long being engaged still counts, for kill credit, after the last missile or attack on an aircraft (seconds). */
const ENGAGE_MEMORY_S = 15;
/** How far out a sweeping Soviet fighter is given the last report to patrol toward (estimated). */
const SWEEP_HEAR_M = 300_000;
/** An F-15C calls a bandit coming for the player inside this range of the player (estimated). */
const EAGLE_WARN_M = 55_000;

export {
  DEFENCES, PLAYER, WINGMAN, velocityAttitude,
  type CombatEvent, type CombatSetup, type CombatTarget, type CountermeasureState, type MissileInFlight, type PilotReport, type TargetData,
};

// The engagement coordinator: ties battlespace sensors, AI flight, guns (combatGuns.ts), countermeasures (aiCrewCm.ts),
// missile guidance/fuzing (combatGuidance.ts), strike, SAMs, naval radars, and WSO/RWR into one pure deterministic hub.

/** Steps between seeker looks: 50 times a second at the sim's 100 Hz, every step in the last two seconds. */
const SEEKER_EVERY = 2;
/** Seconds between a fighter's looks at the fuel it needs to get home. */
const HOME_FUEL_CHECK_S = 4;
/** With less than this share of the fuel for home (which includes the landing reserve) he cannot count on getting there. */
const CANNOT_REACH = 0.85;
/** Fragments are checked against targets out to this distance. */
const BURST_REACH_M = 120;

/** Scale IRST acquisition range by target dry military IR signature relative to a MiG-23MLD baseline (2.65). */
function targetIrScaleOf(sig?: Signatures | null): number {
  const ir = sig?.infrared;
  if (!ir) return 1.0;
  return clamp((ir.tailpipe.military + ir.plume.military) / 2.65, 0.65, 1.65);
}

/** Sample maximum terrain height (m MSL) ahead along an aircraft's horizontal velocity vector. */
/** In an exercise a bomb of the player's that bursts this near an enemy aircraft counts as a kill, as the crews of 1977 claimed it: m. */
const FACE_BOMB_M = 250;

function sampleAheadTerrain(groundAt: (x: number, y: number) => number, pos: Vec3, vel: Vec3, lookS: ReadonlyArray<number> = [0, 2, 5, 9]): number {
  let peak = 0;
  for (const s of lookS) {
    const g = Math.max(0, groundAt(pos.x + vel.x * s, pos.y + vel.y * s));
    if (g > peak) peak = g;
  }
  return peak;
}

/** AI fighter pilots look round this often: in or near a fight, and with no enemy within LOOK_CLOSE_M. */
const LOOK_CLOSE_S = 0.1;
const LOOK_FAR_S = 1;
/** A Lightning calls the same bandit again only after this long. */
const TALLY_REPEAT_S = 120;
const LOOK_CLOSE_M = 80_000;
/** The radar networks and the fighters on alert look twice a second by themselves. The tracks they carry on between looks, which fighters steer by, move this often. */
const IADS_STEP_S = 0.1;

/** A flight-mate this close who has had a missile in view this long calls it. */
const MATE_CALL_RANGE_M = 5_000;
const MATE_CALL_S = 1.5;
/** An escort goes for an enemy fighter this close to the jets it covers, or this close if it is after them (estimated). */
const ESCORT_COMMIT_M = 40_000;
const ESCORT_CHASED_M = 65_000;
/** ... or this close to himself; once he has been drawn this far from his jets, only if it is nearly on him. */
const ESCORT_SELF_M = 25_000;
const ESCORT_LEASH_M = 40_000;
const ESCORT_FAR_M = 15_000;
/** ... and for anything that is not a fighter only this close to them. */
const ESCORT_OTHERS_M = 20_000;
/** A coasting missile can be picked out this far by an AI pilot. Estimated. */
const AI_COASTING_SEE_M = 1_500;

/** A break counts when it is made inside this time to impact. Estimated. */
const BREAK_WINDOW_S = 1.5;

/** A jet from Kiev counts as landed inside this circle, if nobody is near enough to see it or the fuel is nearly gone. */
const DECK_CIRCLE_M = 3_500;
const DECK_LANDING_UNSEEN_M = 9_000;
const DECK_LAST_FUEL_KG = 80;
/** A scripted flight is home once it is at its field this far from the player, or gone once it is this far out over the sea. */
const HOME_UNSEEN_M = 45_000;
const GONE_OFF_MAP_M = 160_000;
/** An attack jet needs fuel for about this long for one more attack, s. */
const CAS_PASS_S = 150;

/** How often an AI pilot's view of his target through the weather is worked out again, s. */
const CLEAR_EVERY_S = 0.25;

export class Engagement {
  readonly b: Battlespace;
  readonly targets: CombatTarget[] = [];
  readonly missiles: MissileInFlight[] = [];
  /** Cannon shells in flight (build D1): the view draws the tracers. */
  readonly shells: Shell[] = [];
  readonly events: CombatEvent[] = [];
  /** Flares and chaff left, by aircraft id. */
  readonly cm = new Map<string, CountermeasureState>();
  /** What is still on the jet. */
  stores: CarriedStore[];
  /** The air-to-air weapon picked (weapon id), or null for none. */
  selected: string | null = null;
  /** The target the player has picked (T), or null. */
  designatedId: string | null = null;
  /** The seeker of the next missile to fire, looking out from its rail (null when no heat-seeker is picked). */
  rail: SensorUnit | null = null;
  /** Bombs, bay doors, master arm, ground targets (build W1). */
  readonly strike: Strike;
  /** Per-aircraft airborne radar (TSR-2 Blue Vixen, F-4J AN/AWG-10, Lightning F.6 AI.23B Airpass). */
  readonly radar: AirborneRadar;
  /** Sky Guardian 200 radar warning receiver, and the jammer's switch. */
  readonly rwr: RwrSystem;
  /** AI-only WSO / RIO backseat director (aircraft-specific: TSR-2 GR.4/GR.3A WSO or F-4J RIO). */
  readonly wso: WsoDirector;
  /** Live hostile Soviet ground SAM & naval air-defence director (active during campaign sorties). */
  readonly samDefense = new SamDefenseDirector();
  /** Live Soviet Northern Fleet shipborne air-search radar & naval GCI fighter-control network. */
  readonly navalRadar = new NavalRadarNetwork();
  /** Siloed 1986 3-branch Soviet IADS C2 relay director (VMF / PVO / Army latency & cueing). */
  readonly iads = new SovietIads();
  /** Blue ground radar + AWACS sensor network (defaults to 1986 Iceland NADGE; injectable per theater). */
  readonly natoIads: NatoIads;
  /** Home operating base for blue escort RTB & radio callouts (defaults to Keflavik at origin). */
  private readonly homeBase: { name: string; x: number; y: number; elevationM?: number };
  /** Operational airfields available for 6-DOF AI RTB landings. */
  readonly runways: readonly AiRunwayRef[];
  /** Shared ATC runway occupancy board preventing double landings & player conflicts. */
  readonly atc = new AtcTrafficBoard();
  /** Live IADS-driven QRA apron & scramble director. */
  readonly qra = new QraDirector();
  private qraLookups: {
    aircraftLookup: (id: string) => AircraftSpec | undefined;
    countermeasureLookup?: (spec: AircraftSpec) => CountermeasureFit | undefined;
  } | null = null;
  /** Enemy aircrew & defensive gunner skill multiplier (0.65 Cadet .. 1.45 Ace, 1.0 Normal). */
  enemySkill = 1.0;
  /** Built-in/pod player cannon capacity (1200× 20mm Vulcan on F-4J; 240× twin 30mm ADEN on Lightning F.6; 0 on TSR-2). */
  readonly playerGunMaxRounds: number;
  readonly playerGunCaliberMm: number;
  readonly playerGunName: string;
  private readonly playerGunMuzzleMs: number;
  private readonly playerGunStepS: number;
  private readonly playerGunRoundsPerBurst: number;
  private readonly playerGunDamage: number;
  private readonly playerGunMuzzleSideM: number;
  private readonly playerGunDispersionRad: number;
  playerGunRounds: number;
  /** True while the player's 20mm Vulcan gunpod is actively firing rounds. */
  playerGunFiring = false;
  private playerGunTrigger = false;
  private playerGunAcc = 0;
  /** What became of an outside pilot's (the wingman's) weapons, for him to call out. */
  private pilotReports: PilotReport[] = [];
  /** Selected standoff air-to-ground missile weapon id (agm-65d / alarm / sea-eagle), or null. */
  selectedAgMissile: string | null = null;
  /** Which kind of weapon Enter fires. Strike Fighters 2 keeps one "current weapon"; Backspace makes it a missile, `\` a bomb or A/G missile. */
  trigger: 'air' | 'ground' = 'air';
  /** Unified 3-way TSR.2 GR.4 Master Mode (NAV / A-A / A-G) synchronizing HUD symbology, Left CRT scope, and weapon routing. */
  masterMode: MasterMode = 'nav';
  /** The player's jet's damage (build D1), and what it does to the flight: the caller hands `playerFx` to the flight model each step. */
  readonly playerSpec: DamageSpec | null;
  playerDamage: DamageState | null;
  playerFx: AirframeFx;
  private readonly playerEngines: number;
  private readonly playerFuelCapKg: number;
  private playerHurt = false;
  private player: SimState;
  private playerPrev: JetPose | null = null;
  private readonly groundAt: (x: number, y: number) => number;
  private readonly windAt: (p: Vec3, t: number) => Vec3;
  private readonly deltaT: number;
  private readonly hostileWeapons: ReadonlyMap<string, WeaponSpec>;
  private readonly playerAircraftId: string;
  /** Pilot id for the local player in the battlespace (defaults to `'me'`, parameterizable for multiplayer). */
  readonly localPilotId: string;
  /** Whether Soviet AI fighters may engage and fire missiles/guns (false during peacetime Turn 1). */
  hostilitiesOpen: boolean;
  /** Live radar-guided AAA UIDs currently tracking the player (from NavalGunSystem). */
  private activeGunLocks?: ReadonlySet<string>;
  /** Per-AI active hostile AAA/flak cues populated by `NavalGunSystem.activeAaaThreatsFor()`. */
  private aiAaaThreats: ReadonlyMap<string, AaaThreatCue[]> = new Map();

  /** Update active Gun Dish / SPAAG radar locks against the player for truthful RWR warnings. */
  setActiveGunLocks(locks: ReadonlySet<string>): void {
    this.activeGunLocks = locks;
  }

  /** Update active AAA/flak threat cues for AI fighters, CAS, SEAD, and transports. */
  setActiveAaaThreats(map: ReadonlyMap<string, AaaThreatCue[]> | null): void {
    this.aiAaaThreats = map ?? new Map();
  }

  private nextId = 1;
  private nextDecoy = 1;
  private storesChanged = false;
  /** Internal bay A/G missile launches waiting for the bomb bay doors to swing open automatically. */
  private pendingAgLaunches: Array<{ weaponId: string; stationId: string; targetUid: string }> = [];
  private agAutoBay = false;
  private agAutoBayCloseAt = -1;
  private nextAgBayReleaseAt = 0;
  /** Per-ship recent AK-630 / Bass Tilt CIWS channel engagement timestamps (models finite fire-control channels). */
  private shipCiwsEngagedAt = new Map<string, number[]>();

  constructor(o: CombatSetup) {
    this.b = new Battlespace(o.env, o.seed ?? 7);
    this.natoIads = new NatoIads(o.blueRadarSpecs);
    this.homeBase = o.homeBase ?? { name: 'Keflavik', x: 0, y: 0, elevationM: 50 };
    this.runways = o.runways ? [...o.runways] : [];
    this.shotRng = new Rng((o.seed ?? 7) ^ 0x51a7);
    this.perfectShots = o.perfectShots ?? false;
    this.stores = [...o.stores];
    this.groundAt = o.groundAt;
    this.windAt = o.windAt ?? (() => ({ x: 0, y: 0, z: 0 }));
    this.deltaT = o.deltaT ?? 0;
    this.samDefense.deltaT = this.deltaT;
    this.hostileWeapons = o.hostileWeapons ?? new Map();
    this.hostilitiesOpen = o.hostilitiesOpen ?? true;
    this.b.env = { ...this.b.env, windAt: this.windAt };
    this.player = o.player;
    this.playerSpec = o.playerDamage ?? null;
    this.playerDamage = this.playerSpec ? newDamageState(this.playerSpec) : null;
    if (o.exercise && this.playerSpec) this.paper = newDamageState(this.playerSpec);
    this.playerAircraftId = o.playerAircraftId ?? 'tsr2';
    this.localPilotId = o.localPilotId ?? PLAYER;
    this.playerEngines = o.playerEngineCount ?? 2;
    this.playerFuelCapKg = o.playerFuelCapacityKg ?? 0;
    const resolvedGun = resolveAircraftGun(this.playerAircraftId, o.playerAircraftSpec);
    if (resolvedGun) {
      this.playerGunMaxRounds = resolvedGun.maxRounds;
      this.playerGunCaliberMm = resolvedGun.caliberMm;
      this.playerGunName = resolvedGun.name;
      this.playerGunMuzzleMs = resolvedGun.muzzleMs;
      this.playerGunStepS = resolvedGun.stepS;
      this.playerGunRoundsPerBurst = resolvedGun.roundsPerBurst;
      this.playerGunDamage = resolvedGun.damage;
      this.playerGunMuzzleSideM = resolvedGun.muzzleSideM ?? 0;
      this.playerGunDispersionRad = resolvedGun.dispersionRad ?? 0.009;
    } else {
      this.playerGunMaxRounds = 0;
      this.playerGunCaliberMm = 0;
      this.playerGunName = 'None';
      this.playerGunMuzzleMs = 0;
      this.playerGunStepS = 0.05;
      this.playerGunRoundsPerBurst = 0;
      this.playerGunDamage = 0;
      this.playerGunMuzzleSideM = 0;
      this.playerGunDispersionRad = 0;
    }
    this.playerGunRounds = this.playerGunMaxRounds;
    this.radar = new AirborneRadar(o.playerAircraftId, o.playerAircraftSpec);
    this.rwr = new RwrSystem(o.playerAircraftSpec);
    this.wso = new WsoDirector(o.playerAircraftId, o.playerAircraftSpec?.avionics?.crewCount);
    this.playerFx = noFx(this.playerEngines);
    this.strike = new Strike({
      stores: () => this.stores,
      removeStore: (c) => { this.stores = this.stores.filter((x) => x !== c); this.storesChanged = true; },
      emit: (e) => {
        this.events.push(e);
        if (e.kind === 'groundKill') {
          if (e.byId) this.report({ ownerId: e.byId, kind: 'groundKill', name: e.name });
          else if (!this.strike.ground.some((g) => g.uid === e.uid && isCivilShip(g))) this.wso.notifyGroundKill(e.uid, e.name);
        } else if (e.kind === 'bombBurst' && e.byId) {
          // A pilot is also told of a ship he has hit but not sunk.
          for (const h of e.hits) {
            if (!h.destroyedNow && this.strike.ground.some((g) => g.uid === h.uid && !g.destroyed && g.type.kind === 'ship')) {
              this.report({ ownerId: e.byId, kind: 'groundHit', name: h.name, weapon: e.weapon });
            }
          }
        } else if (e.kind === 'bombRelease') {
          const b = this.strike.bombs[this.strike.bombs.length - 1];
          this.wso.notifyWeaponRelease(b?.weapon.class ?? 'bomb', b?.weapon);
        }
      },
      groundAt: this.groundAt,
      windAt: this.windAt,
      deltaT: this.deltaT,
      rng: this.b.rng,
      isStationOperable: (stationId) => isStationOperable(this.playerDamage, stationId),
      isBayJammed: () => Boolean(this.playerDamage?.bayJammed),
      onWarheadBurst: (pos, weaponName, w, buried, byId) => { this.applyWarheadBurstToAircraft(pos, weaponName, w, buried, byId); },
    });
    this.strike.autoSelect();
    if (!this.strike.selectedId) {
      const agm = this.agMissilesOnBoard()[0];
      if (agm) this.selectedAgMissile = agm.id;
    }
    // A bomber with bombs or A/G missiles aboard starts in A-G mode; a fighter with A/A missiles only starts in A-A; clean starts in NAV.
    if (this.strike.selectedId || this.selectedAgMissile) {
      this.trigger = 'ground';
      this.masterMode = 'ag';
    } else if (this.airToAir().length > 0) {
      this.trigger = 'air';
      this.masterMode = 'aa';
    } else {
      this.masterMode = 'nav';
    }
    if (o.playerCountermeasures) this.cm.set(PLAYER, newCmState(o.playerCountermeasures));
    this.b.add({
      ...blankObject(PLAYER, o.playerSignatures, o.player.pos),
      name: 'TSR-2', team: 'blue', kind: 'aircraft', storesRcsM2: o.playerStoresRcsM2,
      ...(o.playerStoresRcs ? { storesRcs: o.playerStoresRcs } : {}),
    });
    this.syncPlayer(o.player, o.playerStoresRcsM2, o.playerStoresRcs);
  }

  get time(): number {
    return this.b.time;
  }

  /** Where the player's jet is, for drawing what its damage looks like. */
  get playerPose(): JetPose {
    return { pos: this.player.pos, vel: this.player.vel, q: this.player.q };
  }

  /** Has the player's jet been hit at all? (Lets the view skip the work when it has not.) */
  get playerWasHit(): boolean {
    return this.playerHurt;
  }

  syncPlayer(s: SimState, storesRcsM2: number, storesRcs?: StoresRcsProfile): void {
    this.player = s;
    this.b.sync(PLAYER, {
      pos: s.pos, vel: s.vel, q: s.q, mach: s.data.mach, engine: engineHeat(s.engines), gearDown: s.gearPos,
      bayOpen: this.strike.bayDoor, storesRcsM2, ...(storesRcs ? { storesRcs } : {}), ecmDb: this.rwr.activeEcmDb(this.stores),
    });
  }

  private syncAiWeaponDamage(t: CombatTarget): void {
    if (!t.fighterAi || !t.damage || !t.data.damage) return;
    const avail = aiWeaponAvailability(t.data.damage, t.damage);
    if (!avail.irOperable) t.fighterAi.missilesLeft = 0;
    else t.fighterAi.missilesLeft = Math.min(t.fighterAi.missilesLeft, Math.ceil(t.fighterAi.spec.missiles * avail.irAvailableFrac));
    if (!avail.bvrOperable) t.fighterAi.bvrMissilesLeft = 0;
    else t.fighterAi.bvrMissilesLeft = Math.min(t.fighterAi.bvrMissilesLeft, Math.ceil((t.fighterAi.spec.bvrMissiles ?? 0) * avail.bvrAvailableFrac));
    if (!avail.gunOperable) t.fighterAi.gunRoundsLeft = 0;
    if (!avail.radarOperable) {
      t.fighterAi.radarEmitting = false;
      t.fighterAi.radarLocked = false;
      t.fighterAi.illuminating = false;
    }
  }

  /** Route brief Soviet/NATO AAA & SPAAG spot reports into their respective IADS channels for coarse fighter vectoring. */
  ingestAaaSpots(spots: ReadonlyArray<AaaSpotReport>): void {
    for (const s of spots) {
      if (s.faction === 'soviet') this.iads.ingestAaaSpotReport(s, this.time);
      else if (s.faction === 'nato') this.natoIads.ingestAaaSpotReport(s, this.time);
    }
  }

  /** For the check tools: a hit on one part of a target (index in `targets`), as a round would do it; the effects follow on the next step. */
  hitTargetPart(index: number, partId: string, points: number, incendiary = false, byPlayer = true, byId?: string): PartHit | null {
    const by = byId ?? (byPlayer ? PLAYER : undefined);
    const t = this.targets[index];
    const spec = t?.data.damage;
    if (!t || !spec || !t.damage) return null;
    const wasDestroyed = t.damage.destroyed;
    const h = applyDirectHit(spec, t.damage, partId, points, this.b.rng, incendiary);
    if (h) {
      evaluateWeaponDamage({ spec, state: t.damage, hitPoints: h.points, struckParts: [h], rng: this.b.rng });
      this.syncAiWeaponDamage(t);
      const nEng = Math.max(1, t.data.enginesM?.length ?? 1);
      t.fx = anyHurt(t.damage) ? computeAirframeFx(spec, t.damage, nEng) : null;
      if (by && !wasDestroyed) this.noteDamage(t, by);
      this.events.push({ kind: 'hit', time: this.time, targetId: t.id, targetName: t.data.name, partId, partName: h.name, points: h.points, destroyedNow: h.destroyedNow, fireNow: h.fireNow, pos: { ...t.entity.pos }, byId: by ?? 'ally' });
      if (!wasDestroyed && t.damage.destroyed && !t.fall && !t.down) this.startFall(t);
    }
    return h;
  }

  /** One round or fragment hits one part of the player's jet (see `hitPlayerParts`). */
  hitPlayer(
    partId: string,
    points: number,
    byId: string,
    opts: { incendiary?: boolean; localPos?: Vec3; localDir?: Vec3; caliberMm?: number; markKind?: SurfaceMarkKind; skipAutoMark?: boolean } = {},
  ): PartHit | null {
    return this.hitPlayerParts([{ partId, points }], byId, opts)[0] ?? null;
  }

  /**
   * A hit on the player's jet that damages several parts at once (a shell bursting among them): the damage is applied to each, the flight
   * effects follow, and one 'hit' event is made, for the part that took the most, saying if any part was destroyed or caught fire.
   * `localPos` is where it was, in the jet's body axes.
   */
  hitPlayerParts(
    parts: Array<{ partId: string; points: number }>,
    byId: string,
    opts: { incendiary?: boolean; localPos?: Vec3; localDir?: Vec3; caliberMm?: number; markKind?: SurfaceMarkKind; skipAutoMark?: boolean } = {},
  ): PartHit[] {
    const spec = this.playerSpec;
    const st = this.struck;
    if (!spec || !st || st.destroyed || this.playerOut) return [];
    const hits: PartHit[] = [];
    for (const p of parts) {
      const h = applyDirectHit(spec, st, p.partId, p.points, this.b.rng, opts.incendiary ?? false);
      if (h) hits.push(h);
    }
    if (hits.length === 0) return [];
    if (this.paper) {
      this.judgePlayer(byId);
      return hits;
    }
    this.playerHurt = true;
    const pos = opts.localPos ? add(this.player.pos, qRotate(this.player.q, opts.localPos)) : { ...this.player.pos };
    const lost = hits.find((h) => h.destroyedNow);
    const first = lost ?? hits[0]!;
    if (!opts.skipAutoMark && opts.localPos) {
      const cal = opts.caliberMm ?? 23;
      const kind: SurfaceMarkKind = opts.markKind ?? (cal >= 25 ? 'autocannon' : 'bullet');
      recordSurfaceMark(st, {
        time: this.time,
        partId: first.partId,
        localPos: opts.localPos,
        localDir: opts.localDir ?? { x: -1, y: 0, z: 0 },
        kind,
        caliberMm: cal,
        radiusM: cal >= 30 ? 0.22 : cal >= 23 ? 0.16 : 0.12,
        seed: Math.floor(this.b.rng.next() * 1_000_000),
      });
    }
    const wd = evaluateWeaponDamage({
      spec,
      state: st,
      stores: this.stores,
      hitLocalPos: opts.localPos,
      hitPoints: first.points,
      struckParts: hits,
      rng: this.b.rng,
    });
    if (wd.newInopStations.length > 0) this.setupRail();
    this.events.push({
      kind: 'hit', time: this.time, targetId: PLAYER, targetName: 'TSR-2', partId: first.partId, partName: first.name,
      points: hits.reduce((a, h) => a + h.points, 0), destroyedNow: hits.some((h) => h.destroyedNow), fireNow: hits.some((h) => h.fireNow), pos, byId,
    });
    this.refreshPlayerFx();
    this.checkPlayerDestroyed();
    return hits;
  }

  private refreshPlayerFx(): void {
    if (this.playerSpec && this.playerDamage) this.playerFx = computeAirframeFx(this.playerSpec, this.playerDamage, this.playerEngines);
  }

  private playerKilledReported = false;

  // ---- An exercise: hits are counted on paper (sim/exercise.ts) ----

  /** The damage that the player's jet would have. In an exercise every weapon aimed at it counts here; its own bombs and the ground are real. */
  private paper: DamageState | null = null;
  /** Range control has counted the player out: nobody fights him and nothing of his fires, until he is back alive. */
  playerOut = false;

  get exercise(): boolean {
    return this.paper !== null;
  }

  /** The player is there to be fought. */
  get playerLive(): boolean {
    return !this.player.crashed && !(this.playerDamage?.destroyed ?? false) && !this.playerOut;
  }

  /** Where hits on the player are counted. */
  private get struck(): DamageState | null {
    return this.paper ?? this.playerDamage;
  }

  private judgePlayer(by: string): void {
    if (!this.paper || this.playerOut || !deadOnPaper(this.paper)) return;
    this.playerOut = true;
    this.playerGunTrigger = false;
    this.strike.masterArm = false;
    // What he still had in the air no longer counts.
    for (const m of this.missiles) if (!m.done && !firedByAi(m)) this.end(m, 'was called off: you had already been shot down');
    const shooter = this.targets.find((t) => t.id === by);
    this.events.push({ kind: 'calledDead', time: this.time, targetId: PLAYER, targetName: 'TSR-2', by: shooter ? `Guns, ${shooter.data.id.toUpperCase()}` : by });
  }

  /** Back in the exercise. */
  bringPlayerBack(): void {
    if (!this.paper || !this.playerSpec) return;
    this.paper = newDamageState(this.playerSpec);
    this.playerOut = false;
  }

  /** An aircraft is shot down on paper: it is whole again, out of the fight, and goes home. */
  private callDead(t: CombatTarget, cause?: string): void {
    if (t.calledDead) return;
    const why = cause ?? t.damage?.cause ?? 'hit';
    if (t.data.damage) t.damage = newDamageState(t.data.damage);
    t.calledDead = { atS: this.time };
    t.fx = null;
    t.limp = null;
    t.cas = null;
    t.sead = null;
    this.recordLoss(t, why);
    if (this.designatedId === t.id) this.designatedId = null;
    if (!t.fighterAi && !t.externalPilot) this.flyHome(t);
  }

  /** Each AI pilot's picture of the aircraft he is looking for, and of the missiles coming at him. */
  private readonly pilotContacts = new Map<string, Map<string, Contact>>();
  private readonly missileNotices = new Map<string, Map<string, Notice>>();
  /** How much help the player's crew and wingman are (the difficulty sets it). */
  crewAlertness: CrewAlertness = CREW_ALERTNESS.good;

  /**
   * Does the player's crew, or the wingman, know of this missile yet? How much they notice, and how fast, is `crewAlertness`.
   * A radar-guided missile is heard by the warning receiver if the aeroplane has one; anything else must be seen.
   */
  crewKnowsOfMissile(
    who: string, viewer: { pos: Vec3; q: Quat }, missileId: string, pos: Vec3, motorOn: boolean,
    radarGuided: boolean, hasRwr: boolean, dt: number,
  ): boolean {
    let byMissile = this.missileNotices.get(missileId);
    if (!byMissile) this.missileNotices.set(missileId, (byMissile = new Map()));
    let n = byMissile.get(who);
    if (!n) byMissile.set(who, (n = newNotice()));
    const rules = this.crewAlertness;
    const heard = radarGuided && hasRwr;
    const scene = { los: this.b.env.los, air: this.b.env.air, sunDir: this.b.env.sunDir };
    const inView = n.noticedS < 0 && !heard && (
      rules.allSeeing
        ? length(sub(pos, viewer.pos)) <= 12_000 && (!this.b.env.los || lineOfSight(this.b.env.los, viewer.pos, pos, { k: K_OPTICAL }).clear)
        : missileInSight(viewer, { pos, motorOn }, scene, rules)
    );
    return stepNotice(n, dt, {
      electronic: heard,
      inView,
      lookNeedS: rules.allSeeing ? 0 : missileSpotTimeS(viewer, pos) * rules.spotFactor,
      reactionS: rules.reactionS,
    });
  }

  /** What has hit the player's jet, in order, for the debrief. */
  readonly playerBlows: PlayerBlow[] = [];
  /** Who fired each missile at the player and from how far. */
  private readonly shotsAtPlayer = new Map<string, { from: string; rangeM: number }>();
  /** When the crew first knew of each missile, s. */
  private readonly crewWarnedAt = new Map<string, number>();

  private noteBlow(
    kind: BlowKind, weapon: string, hits: ReadonlyArray<PartHit>, fromDir: Vec3,
    o: { from?: string | null; missileId?: string; missM?: number | null; direct?: boolean } = {},
  ): void {
    if (hits.length === 0 || (this.paper && kind !== 'bomb')) return;
    const shot = o.missileId ? this.shotsAtPlayer.get(o.missileId) : undefined;
    const warned = o.missileId ? this.crewWarnedAt.get(o.missileId) : undefined;
    const at = clockAndHeight(this.player.q, fromDir);
    addBlow(this.playerBlows, {
      time: this.time, kind, weapon, from: o.from ?? shot?.from ?? null, clock: at.clock, vertical: at.vertical,
      launchRangeM: shot?.rangeM ?? null, missM: o.missM ?? null, direct: o.direct ?? false,
      parts: hits.map((h) => h.name), destroyed: hits.filter((h) => h.destroyedNow).map((h) => h.name), fire: hits.some((h) => h.fireNow),
      warnedS: warned === undefined ? null : this.time - warned, strikes: 1,
    });
  }

  private warnCrew(w: { missileId: string; source: 'aam' | 'sam'; guidance: 'ir' | 'radar'; weapon: string; pos: Vec3 }): void {
    if (this.crewWarnedAt.has(w.missileId)) return;
    this.crewWarnedAt.set(w.missileId, this.time);
    this.events.push({ kind: 'crewWarned', time: this.time, shooterName: this.shotsAtPlayer.get(w.missileId)?.from ?? null, ...w, pos: { ...w.pos } });
  }

  private readonly radarSightCache = new Map<string, { atS: number; clear: boolean }>();

  /** Whether the ground is out of the way between two aircraft, looked at once a second (the look is slow). */
  private radarSight(key: string, a: Vec3, b: Vec3): boolean {
    if (!this.b.env.los) return true;
    const had = this.radarSightCache.get(key);
    if (had && this.time - had.atS < 1) return had.clear;
    const clear = lineOfSight(this.b.env.los, a, b).clear;
    this.radarSightCache.set(key, { atS: this.time, clear });
    return clear;
  }

  /** The upper air of the flight's weather, which decides who leaves a trail (contrails.ts). Without one: average winter air. */
  trailAir: (x: number, y: number, z: number) => TrailAir = (x, y, z) => upperAir(z, 0.5, 0.3, x, y, 1986);
  private readonly trailCache = new Map<string, { atS: number; show: number }>();

  /** How plainly this aircraft's condensation trail shows where it is, 0..1; looked at once a second. The picture draws the same trail. */
  trailOf(e: BattleEntity): number {
    if (e.pos.z < 4000) return 0;
    const had = this.trailCache.get(e.id);
    if (had && Math.abs(this.time - had.atS) < 1) return had.show;
    const show = trailShow(trailOutlook(this.trailAir(e.pos.x, e.pos.y, e.pos.z), e.engine.power, e.engine.reheat), length(e.vel));
    this.trailCache.set(e.id, { atS: this.time, show });
    return show;
  }

  private contactsOf(id: string): Map<string, Contact> {
    let m = this.pilotContacts.get(id);
    if (!m) this.pilotContacts.set(id, (m = new Map()));
    return m;
  }

  /** When each enemy fighter was last called out to the player by an F-15C. */
  private readonly eagleCalledAt = new Map<string, number>();

  /**
   * An F-15C tells you about a fighter coming for you that he himself has picked up (his own contacts, not the true positions):
   * bearing and distance from you, and its height. One call per fighter every 45 s, and not two calls within 8 s.
   */
  /**
   * Look once for a dangerous fighter the F-15C can sense and pass on its bearing and distance from the player.
   * Uses the Eagle's actual sensed contact track (`known`) rather than omniscient ground-truth target internals.
   */
  private eagleWarning(eagle: CombatTarget): void {
    const last = Math.max(-Infinity, ...this.eagleCalledAt.values());
    if (this.time - last < 8) return;
    const known = this.contactsOf(eagle.id);
    for (const o of this.targets) {
      if (o.team !== 'red' || (!o.fighterAi && !o.fighterRole) || !this.alive(o)) continue;
      const c = known.get(o.id);
      if (!c || c.unseenS > 2) continue;
      const pos = rememberedPosition(c);
      const dx = pos.x - this.player.pos.x;
      const dy = pos.y - this.player.pos.y;
      const range = Math.hypot(dx, dy);
      if (range > EAGLE_WARN_M || this.time - (this.eagleCalledAt.get(o.id) ?? -Infinity) < 45) continue;
      // Only warn if the sensed fighter is heading toward or closing on a lead-intercept against the player.
      const rvx = c.lastVel.x - this.player.vel.x;
      const rvy = c.lastVel.y - this.player.vel.y;
      const closingSpeed = range > 1 ? -(dx * rvx + dy * rvy) / range : 0;
      const vHoriz = Math.hypot(c.lastVel.x, c.lastVel.y);
      const headingCos = vHoriz > 10 && range > 1 ? -(dx * c.lastVel.x + dy * c.lastVel.y) / (range * vHoriz) : 1;
      if (headingCos < 0.25 || (closingSpeed <= 15 && headingCos < 0.45)) continue;
      this.eagleCalledAt.set(o.id, this.time);
      const brg = (Math.round((Math.atan2(dx, dy) * 180) / Math.PI) + 360) % 360;
      const angels = Math.max(1, Math.round((pos.z * 3.28084) / 1000));
      this.events.push({
        kind: 'escortCallout', time: this.time, shooterId: eagle.id, shooterName: eagle.data.name,
        text: `Bandit on you: bearing ${String(brg).padStart(3, '0')}, ${Math.max(1, Math.round(range / 1852))} miles, angels ${angels}.`,
      });
      return;
    }
  }

  /** How clear the air is along a line of sight for eyes or infrared (1 clear, near 0 in cloud), skipping pairs beyond 45 km. */
  private sightClarity(a: Vec3, b: Vec3, band: 'visible' | 'ir' = 'visible'): number {
    const air = this.b.env.air;
    if (!air) return 1;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    if (dx * dx + dy * dy + dz * dz > 60_000 * 60_000) return 1;
    return Math.max(0.02, Math.min(1, Math.sqrt(transmission(air, a, b, band).t)));
  }

  /** A clear view between two places: no hill, and hardly any cloud or haze. */
  seesClearly(a: Vec3, b: Vec3): boolean {
    return this.sightClarity(a, b) > 0.5 && (!this.b.env.los || lineOfSight(this.b.env.los, a, b, { k: K_OPTICAL }).clear);
  }

  /** Bandits whose trails the navigator or the wingman has called: one call for the two of them. */
  readonly trailsCalled = new Set<string>();

  /** Can somebody at this place pick the aircraft out by its condensation trail? */
  seesTrail(from: Vec3, e: BattleEntity): boolean {
    return this.b.env.sunDir.z > 0 && Math.hypot(e.pos.x - from.x, e.pos.y - from.y) < TRAIL_SEEN_M
      && this.trailOf(e) >= 0.4 && this.seesClearly(from, e.pos);
  }

  private trailsKnown: { atS: number; ids: ReadonlySet<string> } = { atS: -Infinity, ids: new Set() };

  /** Enemy aircraft whose trails the player or any NATO crew in the air can see, for the map. Looked at every two seconds. */
  trailsInSight(): ReadonlySet<string> {
    if (Math.abs(this.time - this.trailsKnown.atS) < 2) return this.trailsKnown.ids;
    const eyes = this.targets.filter((t) => t.team === 'blue' && this.alive(t) && !t.landed && !t.limp).map((t) => t.entity.pos);
    if (!this.player.crashed) eyes.push(this.player.pos);
    const ids = new Set(this.targets.filter((t) => t.team === 'red' && this.alive(t) && eyes.some((p) => this.seesTrail(p, t.entity))).map((t) => t.id));
    this.trailsKnown = { atS: this.time, ids };
    return ids;
  }

  /** Is this enemy the business of the escort at `escortPos`? Near the strike jets, after them, or a danger to the escort himself. */
  private escortsBusiness(o: CombatTarget, escortPos: Vec3): boolean {
    const wingman = this.target(WINGMAN);
    const charges = [this.player.pos, ...(wingman && this.alive(wingman) ? [wingman.entity.pos] : [])];
    const nearest = (p: Vec3) => Math.min(...charges.map((c) => length(sub(p, c))));
    const near = nearest(o.entity.pos);
    const ai = o.fighterAi;
    if (!ai) return near < ESCORT_OTHERS_M;
    // The leader's cover first: a wingman who has gone off on his own gets help only when somebody is after him.
    if (length(sub(o.entity.pos, this.player.pos)) < ESCORT_COMMIT_M) return true;
    if ((ai.targetId === PLAYER || ai.targetId === WINGMAN) && ai.mode === 'intercept' && near < ESCORT_CHASED_M) return true;
    return length(sub(o.entity.pos, escortPos)) < (nearest(escortPos) < ESCORT_LEASH_M ? ESCORT_SELF_M : ESCORT_FAR_M);
  }

  /**
   * Does this AI pilot know of that missile yet, and has he had time to react? A radar-guided one is heard by a warning receiver if he has
   * one; otherwise someone has to see it: his own eyes, or a flight-mate near him who calls it.
   */
  private pilotKnowsOfMissile(
    t: CombatTarget, skill: number, missileId: string, pos: Vec3, motorOn: boolean, radarGuided: boolean, dt: number,
  ): boolean {
    const pilot = t.fighterAi;
    if (!pilot) return false;
    let byMissile = this.missileNotices.get(missileId);
    if (!byMissile) this.missileNotices.set(missileId, (byMissile = new Map()));
    let n = byMissile.get(t.id);
    if (!n) byMissile.set(t.id, (n = newNotice()));
    const cockpit = pilot.spec.cockpit;
    const viewer = { pos: t.entity.pos, q: t.entity.q };
    const heard = radarGuided && aircraftHasRwr(t.data.id);
    let called = false;
    for (const [otherId, other] of byMissile) {
      if (otherId === t.id || other.noticedS < MATE_CALL_S) continue;
      const mate = this.targets.find((o) => o.id === otherId);
      if (mate && mate.team === t.team && this.alive(mate) && length(sub(mate.entity.pos, t.entity.pos)) <= MATE_CALL_RANGE_M) called = true;
    }
    const inView = n.noticedS < 0 && !heard && !called && missileInSight(viewer, { pos, motorOn }, { los: this.b.env.los, air: this.b.env.air, sunDir: this.b.env.sunDir }, {
      rearBlindDeg: cockpit?.rearBlindHalfAngleDeg ?? 40,
      bellyBlindDeg: cockpit?.bellyBlindDeg ?? -25,
      coastingSeeM: AI_COASTING_SEE_M,
    });
    return stepNotice(n, dt, {
      electronic: heard || called,
      inView,
      lookNeedS: missileSpotTimeS(viewer, pos) / Math.max(0.35, skill),
      reactionS: (cockpit?.visualReactionDelayS ?? 1.2) / Math.max(0.35, skill),
    });
  }

  /**
   * What is wrong, if anything, with an air-to-air missile as it leaves the rail, and whether this particular heat shot is one that no
   * flare will fool. Drawn from a stream of its own so it does not disturb the rest of the battle's dice.
   */
  private rollShot(w: WeaponSpec): { defect?: 'motor' | 'guidance' | 'fuze'; flareProof: boolean } {
    const base = w.seeker!;
    if (this.perfectShots) return { flareProof: false };
    const defectRoll = this.shotRng.next();
    const kindRoll = this.shotRng.next();
    const proofRoll = this.shotRng.next();
    const fails = defectRoll >= (w.guidance?.reliability ?? 1);
    return {
      defect: !fails ? undefined : kindRoll < 0.2 ? 'motor' : kindRoll < 0.75 ? 'guidance' : 'fuze',
      flareProof: proofRoll < (base.ir?.flareProofChance ?? 0),
    };
  }

  /**
   * A hard turn at the last moment. Once, as the missile comes within the last second and a half, a target pulling hard may out-turn it:
   * likelier the harder the turn against what the missile can follow, and much less likely head-on.
   */
  private judgeBreak(m: MissileInFlight, dt: number): void {
    if (this.perfectShots || m.breakJudged || m.groundTargetPos || m.weapon.guidance?.maxTargetG === undefined) return;
    const tgt = this.b.entity(m.seeker.targetId);
    if (!tgt) return;
    const prev = m.tgtPrevVel;
    m.tgtPrevVel = { ...tgt.vel };
    if (!prev || dt <= 0) return;
    // Load factor: what the aircraft is doing beyond falling freely.
    const g = length({ x: (tgt.vel.x - prev.x) / dt, y: (tgt.vel.y - prev.y) / dt, z: (tgt.vel.z - prev.z) / dt + G0 }) / G0;
    m.tgtG = (m.tgtG ?? 1) + Math.min(1, dt / 0.2) * (Math.min(g, 12) - (m.tgtG ?? 1));
    const to = sub(tgt.pos, m.st.pos);
    const range = length(to);
    if (range < 1) return;
    const closing = dot(sub(m.st.vel, tgt.vel), to) / range;
    const limit = m.weapon.guidance.maxTargetG;
    if (closing <= 0 || range / closing > BREAK_WINDOW_S || m.tgtG < limit * 0.90) return;
    m.breakJudged = true;
    const headOn = dot(normalize(tgt.vel), to) / range < -0.7;
    const over = clamp((m.tgtG - limit * 0.90) / Math.max(0.5, limit * 0.35), 0, 1);
    const chance = over * 0.65 * (headOn ? 0.5 : 1);
    if (this.shotRng.next() < chance) {
      m.outTurned = true;
      m.seeker.state.mode = 'lost';
    }
  }

  private readonly shotRng: Rng;
  private readonly perfectShots: boolean;
  private playerCrippledReported = false;
  private readonly crippledReported = new Set<string>();
  /** Lightnings that have said they are hit. */
  private readonly hitCalled = new Set<string>();

  private checkPlayerDestroyed(): void {
    const st = this.playerDamage;
    if (st?.crippled && !st.destroyed && !this.playerCrippledReported) {
      this.playerCrippledReported = true;
      this.events.push({ kind: 'crippled', time: this.time, targetId: PLAYER, targetName: 'TSR-2', cause: st.crippled.cause });
    }
    if (!st || !st.destroyed || this.playerKilledReported) return;
    this.playerKilledReported = true;
    this.events.push({ kind: 'kill', time: this.time, targetId: PLAYER, targetName: 'TSR-2', cause: st.cause ?? 'destroyed' });
  }

  /** Fires burn on and spread; the flight effects follow the damage. */
  private stepPlayerDamage(dt: number): void {
    const spec = this.playerSpec;
    const st = this.playerDamage;
    if (!spec || !st || !this.playerHurt || st.destroyed) return;
    // Mortally damaged but on the ground: she is not going to fall any further.
    const leftS = st.crippled?.leftS;
    if (st.crippled && this.player.data.weightOnWheels) st.crippled.leftS = Math.max(st.crippled.leftS, dt * 2);
    stepFires(spec, st, dt, this.b.rng);
    if (st.crippled && this.player.data.weightOnWheels && leftS !== undefined) st.crippled.leftS = leftS;
    this.refreshPlayerFx();
    this.checkPlayerDestroyed();
  }

  /** True once since the last call if a store has left the jet (the caller updates the flight model's weight and the drawing). */
  takeStoresChanged(): boolean {
    const c = this.storesChanged;
    this.storesChanged = false;
    return c;
  }

  /** Initialize physical parked QRA apron aircraft and wire live scramble spawns. */
  initQra(
    configs: ReadonlyArray<QraBaseConfig>,
    groundTypes: ReadonlyArray<GroundTargetType>,
    lookups: {
      aircraftLookup: (id: string) => AircraftSpec | undefined;
      countermeasureLookup?: (spec: AircraftSpec) => CountermeasureFit | undefined;
    },
    /** Another base gets its alert pair; the others keep theirs. */
    more = false,
  ): GroundTarget[] {
    this.qraLookups = lookups;
    const parked = this.qra.spawnParkedQra(configs, groundTypes, this.groundAt, more);
    if (parked.length > 0) this.strike.addGround(parked);
    return parked;
  }

  /** The runway of this airfield, if this side can use it now. */
  runwayOf(airfieldId: string | undefined, team: 'blue' | 'red'): AiRunwayRef | null {
    return this.runways.find((r) => r.airfieldId === airfieldId && r.operational && r.faction === (team === 'blue' ? 'nato' : 'soviet')) ?? null;
  }

  /** Put a flight that has just been added somewhere else than on its patrol track; it flies there by itself. */
  moveTo(t: CombatTarget, pos: Vec3): void {
    const e = t.entity;
    const speed = length(e.vel);
    const way = Math.atan2(t.track.px - pos.x, t.track.py - pos.y);
    e.pos = { ...pos };
    e.vel = { x: Math.sin(way) * speed, y: Math.cos(way) * speed, z: 0 };
    e.q = velocityAttitude(e.vel);
  }

  /** After a jump to the target the missiles that were chasing the flight are far behind, so they are gone: no warning comes from them. */
  forgetMissilesAtFlight(): void {
    const at = (id: string | null | undefined): boolean => id === PLAYER || id === WINGMAN;
    for (const m of this.missiles) if (m.team === 'red' && at(m.seeker.targetId)) m.done = true;
    for (let i = this.samDefense.missiles.length - 1; i >= 0; i--) {
      const m = this.samDefense.missiles[i]!;
      if (!at(m.targetId)) continue;
      this.b.remove(m.id);
      this.samDefense.missiles.splice(i, 1);
    }
  }

  /** Bring package SEAD and fighter-escort jets forward ahead of an outbound skip-to-IP arrival. */
  advancePackageForSkip(arrival: { x: number; y: number; headingRad: number; targetM: number }, target: { x: number; y: number }): void {
    const ux = Math.sin(arrival.headingRad);
    const uy = Math.cos(arrival.headingRad);
    const rx = uy;
    const ry = -ux;
    let seadIdx = 0;
    let escortIdx = 0;
    for (const t of this.targets) {
      if (!this.alive(t)) continue;
      const distTgt = Math.hypot(target.x - t.entity.pos.x, target.y - t.entity.pos.y);
      if (t.sead && t.sead.phase === 'ingress' && distTgt > arrival.targetM - 10_000) {
        const lat = seadIdx === 0 ? -1200 : 1200;
        const lag = seadIdx * 900;
        seadIdx++;
        const sx = arrival.x + ux * (16_000 - lag) + rx * lat;
        const sy = arrival.y + uy * (16_000 - lag) + ry * lat;
        const sz = Math.max(0, this.groundAt(sx, sy)) + t.sead.ingressAglM;
        const spd = t.sead.cruiseMs;
        t.entity.pos = { x: sx, y: sy, z: sz };
        t.entity.vel = { x: ux * spd, y: uy * spd, z: 0 };
        t.entity.q = velocityAttitude(t.entity.vel);
      } else if (t.fighterAi?.escortPlayer && distTgt > arrival.targetM - 6_000) {
        const lat = escortIdx === 0 ? 2200 : -2200;
        const lag = escortIdx * 1000;
        escortIdx++;
        const ex = arrival.x + ux * (10_000 - lag) + rx * lat;
        const ey = arrival.y + uy * (10_000 - lag) + ry * lat;
        const ez = Math.max(0, this.groundAt(ex, ey)) + 5200;
        const fa = t.fighterAi;
        const spd = Math.max(220, length(fa.vel));
        t.takeoff = null;
        fa.pos = { x: ex, y: ey, z: ez };
        fa.headingRad = arrival.headingRad;
        fa.vel = { x: ux * spd, y: uy * spd, z: 0 };
        fa.q = velocityAttitude(fa.vel);
        t.entity.pos = { ...fa.pos };
        t.entity.vel = { ...fa.vel };
        t.entity.q = { ...fa.q };
      }
    }
  }

  /** A flight has gone home, out of sight. */
  leave(t: CombatTarget): void {
    t.landed = true;
    t.baseTraffic = null;
    this.atc.release(t.id);
    this.b.remove(t.id);
    if (this.designatedId === t.id) this.designatedId = null;
  }

  /** The radar scan after which the MiG-31s last passed on what they see. */
  private relayedScan = -1;

  /** Fuel this fighter needs to get home and land from where it is, and how to fly there, looked at again every few seconds; null with nowhere to go. */
  private homeFuel(t: CombatTarget, carrier: Vec3 | null): HomeTrip | null {
    const ai = t.fighterAi!;
    if (t.homeFuel && this.time < t.homeFuel.dueS) return t.homeFuel;
    const trip = (to: { x: number; y: number }): HomeTrip => {
      const distM = Math.hypot(to.x - ai.pos.x, to.y - ai.pos.y);
      const h = homeTrip(ai.airframe.spec, distM, ai.pos.z);
      // A holed tank goes on leaking all the way.
      return { ...h, fuelKg: h.fuelKg + (t.fx?.fuelLeakKgS ?? 0) * (distM / (h.mach * 310)) };
    };
    let home: { x: number; y: number } | null = null;
    if (ai.carrierTethered) home = carrier ?? ai.rtbPos ?? null;
    else {
      const mid = (r: AiRunwayRef) => ({ x: 0.5 * (r.runway.ends[0].xM + r.runway.ends[1].xM), y: 0.5 * (r.runway.ends[0].yM + r.runway.ends[1].yM) });
      let rw = this.pickRtbRunway(t);
      // His own base is out of reach even on the landing reserve: the nearest field that will take him.
      if (rw && t.rtbAirfieldId && !t.landing && ai.fuelKg < trip(mid(rw)).fuelKg * CANNOT_REACH) {
        const near = this.pickRtbRunway(t, true);
        if (near && near.airfieldId !== rw.airfieldId) {
          t.rtbAirfieldId = near.airfieldId;
          rw = near;
        }
      }
      if (rw) home = mid(rw);
    }
    if (!home) return null;
    t.homeFuel = { ...trip(home), dueS: this.time + HOME_FUEL_CHECK_S };
    return t.homeFuel;
  }

  /** This escort's place among the living escorts: 0, 1, 2. Each place has its own station. */
  private escortSlot(t: CombatTarget): number {
    let n = 0;
    for (const o of this.targets) if (o.id < t.id && o.team === t.team && o.fighterAi?.escortPlayer && this.alive(o)) n++;
    return n;
  }

  private pickRtbRunway(t: CombatTarget, nearest = false): AiRunwayRef | null {
    const faction: 'nato' | 'soviet' = t.team === 'blue' ? 'nato' : 'soviet';
    const ops = this.runways.filter((r) => r.operational && r.faction === faction);
    if (ops.length === 0) return null;
    if (t.rtbAirfieldId && !nearest) {
      const pref = ops.find((r) => r.airfieldId === t.rtbAirfieldId);
      if (pref) return pref;
    }
    let best: AiRunwayRef | null = null;
    let bestD = Infinity;
    for (const r of ops) {
      const [e0, e1] = r.runway.ends;
      const mx = 0.5 * (e0.xM + e1.xM);
      const my = 0.5 * (e0.yM + e1.yM);
      const d = Math.hypot(mx - t.entity.pos.x, my - t.entity.pos.y);
      if (d < bestD) {
        bestD = d;
        best = r;
      }
    }
    return best;
  }

  /** Where a scripted aircraft goes when its flight is over: a field, its ship, or (null) away over the edge of the map. */
  private scriptedHome(t: CombatTarget, spec: AircraftSpec, nearest = false): { x: number; y: number; z: number; rw: AiRunwayRef | null } | null {
    if (livesFarAway(spec, t.team)) return null;
    if (t.team === 'red' && spec.role?.carrierBased) {
      const kiev = this.strike.ground.find((g) => !g.destroyed && !g.burning && !g.withdrawing && g.type.id === 'ship-kiev');
      if (kiev) return { x: kiev.pos.x, y: kiev.pos.y, z: kiev.pos.z, rw: null };
    }
    const rw = this.pickRtbRunway(t, nearest);
    if (!rw) return null;
    const [e0, e1] = rw.runway.ends;
    return { x: 0.5 * (e0.xM + e1.xM), y: 0.5 * (e0.yM + e1.yM), z: 0.5 * (e0.elevationM + e1.elevationM), rw };
  }

  /** The wind over a runway, as the tower gives it: everybody takes off and lands into it. */
  private windOver(runway: RunwaySpec): { windFromDeg: number; windMs: number } {
    const [a, b] = runway.ends;
    const w = this.windAt({ x: (a.xM + b.xM) / 2, y: (a.yM + b.yM) / 2, z: Math.max(a.elevationM, b.elevationM) + 10 }, this.time);
    return { windFromDeg: (Math.atan2(w.x, w.y) / DEG + 540) % 360, windMs: Math.hypot(w.x, w.y) };
  }

  /** Turn a scripted aircraft for home: to land at its field, back to its ship, or off the map. */
  flyHome(t: CombatTarget): void {
    const spec = t.data.airframe ?? registeredAircraftSpec(t.data.id);
    if (t.baseTraffic?.initialMode === 'arrival' && t.baseTraffic.phase !== 'cruise') return;
    if (t.baseTraffic) this.atc.release(t.id);
    t.baseTraffic = null;
    const home = spec ? this.scriptedHome(t, spec) : null;
    if (home) {
      t.track = { ...t.track, px: home.x, py: home.y, legM: 8_000 };
      if (home.rw) t.baseTraffic = createAiBaseTrafficState(home.rw, t.data.id, { mode: 'arrival', turnaroundDurS: Infinity, ...this.windOver(home.rw.runway) });
    } else {
      t.track = { ...t.track, px: t.entity.pos.x + (t.team === 'red' ? 600_000 : -600_000), py: t.entity.pos.y, legM: 20_000 };
    }
    if (t.tanks) {
      t.tanks.goingHome = true;
      t.tanks.dueS = 0;
    }
  }

  private turnScripted(t: CombatTarget, spec: AircraftSpec | undefined, curHdg: number, wantHdg: number, askDegS: number, dt: number): number {
    if (spec) return bankedTurn(t, spec, length(t.entity.vel), t.entity.pos.z, curHdg, wantHdg, askDegS, dt);
    const most = askDegS * DEG * dt;
    return curHdg + clamp(Math.atan2(Math.sin(wantHdg - curHdg), Math.cos(wantHdg - curHdg)), -most, most);
  }

  /** Rotor, weight and engines of a helicopter that flies. */
  private heloNow(t: CombatTarget, spec: AircraftSpec): { state: HeloState; massKg: number; engines: number } {
    const thrust = t.fx?.thrust;
    const m = spec.mass;
    return {
      state: (t.helo ??= newHeloState(t.entity.vel)),
      massKg: m.emptyKg + m.crewKg + (t.tanks?.fuelKg ?? m.defaultFuelKg) + (t.cas && t.cas.passesLeft > 0 ? HELO_LOAD_KG : 0),
      engines: thrust && thrust.length > 0 ? thrust.reduce((a, b) => a + b, 0) / thrust.length : 1,
    };
  }

  private flyHelo(t: CombatTarget, spec: AircraftSpec, cmd: HeloCommand, dt: number): void {
    const e = t.entity;
    const now = this.heloNow(t, spec);
    const p = stepHelo(now.state, rotorOf(spec), now.massKg, e, cmd, this.groundAt, dt, now.engines);
    e.pos = p.pos;
    e.vel = p.vel;
    e.q = p.q;
    e.mach = length(p.vel) / atmosphere(Math.max(0, p.pos.z)).soundSpeed;
    e.engine = { power: p.power, reheat: 0 };
  }

  /** Burn, bingo and the way home of an aircraft that flies a script. True when its engines have stopped for want of fuel. */
  private stepTanks(t: CombatTarget, tanks: Tanks, dt: number): boolean {
    const e = t.entity;
    const phase = t.baseTraffic?.phase;
    if (phase && phase !== 'cruise' && phase !== 'approach' && phase !== 'final' && phase !== 'go-around') {
      // On the ground the engines hardly count, and before the next trip he is filled up.
      if (phase === 'turnaround' && !tanks.goingHome) tanks.fuelKg = (t.data.airframe ?? registeredAircraftSpec(t.data.id))!.mass.fuelCapacityKg * 0.97;
      tanks.dueS = 0;
      return false;
    }
    const leakKgS = t.fx?.fuelLeakKgS ?? 0;
    tanks.fuelKg = Math.max(0, tanks.fuelKg - (tanks.burnKgS + leakKgS) * dt);
    if (tanks.fuelKg <= 0) return true;
    if (this.time < tanks.dueS) return false;
    tanks.dueS = this.time + TANKS_CHECK_S;
    const spec = (t.data.airframe ?? registeredAircraftSpec(t.data.id))!;
    tanks.burnKgS = scriptedBurnKgS(spec, tanks.fuelKg, {
      altM: e.pos.z, speedMs: length(e.vel), power: e.engine.power, reheat: e.engine.reheat, loaded: Boolean((t.cas && t.cas.passesLeft > 0) || (t.sead && t.sead.alarmsLeft > 0)), powerW: t.helo?.powerW || undefined,
    });
    if (phase && phase !== 'cruise') return false;
    const distTo = (h: { x: number; y: number }) => Math.hypot(h.x - e.pos.x, h.y - e.pos.y);
    let home = this.scriptedHome(t, spec);
    let trip = scriptedTripHome(spec, home ? distTo(home) : null, e.pos.z, leakKgS);
    if (home?.rw && tanks.fuelKg < trip.fuelKg * CANNOT_REACH) {
      const near = this.scriptedHome(t, spec, true);
      if (near?.rw && near.rw.airfieldId !== home.rw.airfieldId) {
        t.rtbAirfieldId = near.rw.airfieldId;
        home = near;
        trip = scriptedTripHome(spec, distTo(home), e.pos.z, leakKgS);
        if (tanks.goingHome) this.flyHome(t);
      }
    }
    tanks.bingoKg = trip.fuelKg;
    if (!tanks.goingHome) {
      if (tanks.fuelKg > trip.fuelKg) return false;
      // An attack jet or a missile hunter breaks off in its own way first, then it is sent home.
      if (this.hostilitiesOpen && ((t.cas && !t.cas.rtbHandedOff) || (t.sead && !t.sead.rtbHandedOff))) return false;
      this.flyHome(t);
    }
    const off = length(sub(this.player.pos, e.pos));
    if (!home) {
      if (Math.abs(t.track.px - e.pos.x) < 440_000 && off > GONE_OFF_MAP_M) this.leave(t);
    } else if (home.rw) {
      // His runway has been closed since he turned for it, or he had none until now.
      if (t.baseTraffic?.ref.airfieldId !== home.rw.airfieldId) this.flyHome(t);
      if (distTo(home) < 15_000 && off > HOME_UNSEEN_M) this.leave(t);
    } else {
      t.track = { ...t.track, px: home.x, py: home.y };
      if (distTo(home) < DECK_CIRCLE_M && (off > DECK_LANDING_UNSEEN_M || tanks.fuelKg < DECK_LAST_FUEL_KG)) this.leave(t);
    }
    if (t.landed) return false;
    t.kias = trip.kias;
    t.track.z = homeHeight(trip.altM, home ? distTo(home) : Infinity, home?.z ?? 0, e.pos.z);
    return false;
  }

  // ---- Targets ----

  addTarget(
    data: TargetData,
    track: Racetrack,
    s0: number,
    team: 'blue' | 'red' = 'red',
    opts?: {
      escortPlayer?: boolean;
      weaponIdOverride?: string;
      elementLeadId?: string;
      initialFuelFrac?: number;
      rtbAirfieldId?: string;
      runwayLaunch?: {
        runway: RunwaySpec;
        airfieldId: string;
        reverse?: boolean;
        releaseDelayS?: number;
        alongM?: number;
        offsetM?: number;
        isQra?: boolean;
      };
      baseOps?: { airfieldId: string; mode: 'arrival' | 'departure'; startDelayS?: number };
      casRole?: AiCasRole;
      seadOrder?: AiSeadOrder;
    },
  ): CombatTarget {
    const id = `${data.id}-${this.targets.length + 1}`;
    const kias = data.speedKias ?? data.cruiseMs / 0.514444;
    const tas = data.speedKias ? tasFromKias(data.speedKias, track.z) : data.cruiseMs;
    const st = racetrackState(track, s0, tas);
    const entity = this.b.add({
      ...blankObject(id, data.signatures, st.pos), vel: st.vel, q: st.q, engine: { ...data.power }, mach: tas / atmosphere(track.z).soundSpeed,
      name: data.name, team, kind: 'target', hotSpotsBody: hotSpots(data, []),
    });
    let fighterAi: FighterAiState | null = null;
    let takeoff: CombatTarget['takeoff'] = null;
    let baseTraffic: CombatTarget['baseTraffic'] = null;
    const baseSpec = fighterAiSpecFor(data.id);
    const cas = !baseSpec && opts?.casRole ? createAiCasState(opts.casRole, data.id) : null;
    const sead = !baseSpec && !cas && opts?.seadOrder ? createAiSeadState(opts.seadOrder) : null;
    let elementLeadId = opts?.elementLeadId;
    // Soviet fighters always fly themselves; so does a friendly fighter type that comes with its aircraft data.
    if (baseSpec && (team === 'red' || data.airframe || registeredAircraftSpec(data.id)?.role?.category === 'fighter')) {
      const airframe = data.airframe ?? registeredAircraftSpec(data.id);
      if (!airframe) throw new Error(`${data.name}: a fighter needs its aircraft data (TargetData.airframe) to fly.`);
      const fSpec = opts?.weaponIdOverride ? { ...baseSpec, missileWeaponId: opts.weaponIdOverride } : baseSpec;
      const isCarrierCap = team === 'red' && Boolean(airframe.role?.carrierBased);
      const kiev = isCarrierCap
        ? this.strike.ground.find((g) => !g.destroyed && !g.burning && !g.withdrawing && g.type.id === 'ship-kiev')
        : undefined;
      fighterAi = createFighterAi(
        st.pos,
        track.headingRad,
        tas,
        kiev ? kiev.pos : st.pos,
        isCarrierCap && Boolean(kiev),
        fSpec,
        airframe,
        this.runways.map((r) => r.runway),
      );
      if (opts?.initialFuelFrac !== undefined && Number.isFinite(opts.initialFuelFrac)) {
        const minFuel = Math.min(fighterAi.spec.startFuelKg, fighterAi.spec.bingoFuelKg * 1.15);
        fighterAi.fuelKg = clamp(fighterAi.spec.startFuelKg * opts.initialFuelFrac, minFuel, fighterAi.airframe.maxFuelKg);
      }
      // A pair breaks to opposite sides when configured.
      if (airframe.ai?.alternatingPairBreak) fighterAi.breakSign = this.targets.length % 2 === 0 ? 1 : -1;
      if (team === 'blue' && opts?.escortPlayer) {
        fighterAi.escortPlayer = true;
        fighterAi.rtbPos = { x: this.homeBase.x, y: this.homeBase.y, z: (this.homeBase.elevationM ?? 50) + 2150 };
      } else if (opts?.rtbAirfieldId) {
        const rtbRw = this.runways.find((r) => r.airfieldId === opts.rtbAirfieldId && r.operational);
        if (rtbRw) {
          const [e0, e1] = rtbRw.runway.ends;
          fighterAi.rtbPos = {
            x: 0.5 * (e0.xM + e1.xM),
            y: 0.5 * (e0.yM + e1.yM),
            z: Math.max(e0.elevationM, e1.elevationM) + 1800,
          };
        }
      }
      // Visual-range 6-DOF runway launch (e.g., QRA scrambling within visual range of player).
      // Set fuelKg BEFORE createRunwayAiAirframe and NEVER mutate fighterAi pos/vel/heading/speed afterward!
      if (opts?.runwayLaunch) {
        const rl = opts.runwayLaunch;
        const rwList = this.runways.length > 0 ? this.runways.map((r) => r.runway) : [rl.runway];
        const rwRef: AiRunwayRef = this.runways.find((r) => r.airfieldId === rl.airfieldId) ?? {
          airfieldId: rl.airfieldId,
          name: rl.airfieldId,
          faction: team === 'blue' ? 'nato' : 'soviet',
          operational: true,
          runway: rl.runway,
        };
        const storesFx = missileLoadEffect([
          { weapon: this.hostileWeapons.get(fighterAi.spec.missileWeaponId), count: fighterAi.missilesLeft },
          { weapon: fighterAi.spec.bvrWeaponId ? this.hostileWeapons.get(fighterAi.spec.bvrWeaponId) : undefined, count: fighterAi.bvrMissilesLeft },
        ]);
        const wind = this.windOver(rl.runway);
        const reverse = rl.reverse ?? (wind.windMs > 0.5 && windFavouredDirection(rl.runway, wind.windFromDeg, wind.windMs).reverse);
        fighterAi.airframe = createRunwayAiAirframe(airframe, fighterAi, rl.runway, this.groundAt, {
          reverse,
          alongM: rl.alongM,
          offsetM: rl.offsetM,
          runways: rwList,
          stores: storesFx,
        });
        entity.pos = { ...fighterAi.pos };
        entity.vel = { ...fighterAi.vel };
        entity.q = { ...fighterAi.q };
        entity.mach = 0;
        entity.engine = { power: 0.2, reheat: 0 };
        const vs = stallSpeedMs(airframe, fighterAi.airframe.sim.state.data.massKg, Math.max(0, entity.pos.z));
        const rotateSpeedMs = clamp(vs * 1.18, 62, 88);
        takeoff = createAiTakeoffState(rwRef, {
          reverse,
          rotateSpeedMs,
          releaseAtS: this.time + (rl.releaseDelayS ?? 0),
          startedAtS: this.time,
          isQra: rl.isQra,
        });
      }
      // Auto-link welded-wing Soviet pairs (same aircraft type spawned within 6 km of an existing unlinked lead)
      if (team === 'red' && !elementLeadId) {
        const nearbyLead = this.targets.find(
          (other) => other.team === 'red' && other.data.id === data.id && !other.elementLeadId && this.alive(other)
            && length(sub(other.entity.pos, entity.pos)) < 6_000,
        );
        if (nearbyLead) elementLeadId = nearbyLead.id;
      }
    } else if (opts?.baseOps) {
      const rwRef = this.runways.find((r) => r.airfieldId === opts.baseOps!.airfieldId && r.operational);
      if (rwRef) {
        baseTraffic = createAiBaseTrafficState(rwRef, data.id, {
          mode: opts.baseOps.mode,
          ...this.windOver(rwRef.runway),
          startDelayS: opts.baseOps.startDelayS,
        });
        if (baseTraffic.phase === 'hold-short') {
          const p0 = baseTrafficInitialPose(baseTraffic, this.groundAt);
          entity.pos = p0.pos;
          entity.vel = p0.vel;
          entity.q = p0.q;
          entity.mach = 0;
          entity.engine = { power: p0.power, reheat: 0 };
        }
      }
    }
    const t: CombatTarget = {
      id, team, data, entity, track, s: s0, kias,
      damage: data.damage ? newDamageState(data.damage) : null, fx: null, limp: null,
      gun: data.gun ? newGunState(data.gun) : null, fighterAi, elementLeadId, fall: null, down: false,
      takeoff, baseTraffic, cas, sead,
      rtbAirfieldId: opts?.rtbAirfieldId,
    };
    const spec = data.airframe ?? registeredAircraftSpec(data.id);
    if (!fighterAi && spec) {
      const how = baseTraffic?.initialMode ?? 'patrol';
      t.tanks = newTanks(spec, `${id}${Math.round(track.px + track.py)}`, how, opts?.initialFuelFrac);
    }
    this.targets.push(t);
    if (data.countermeasures) this.cm.set(id, newCmState(data.countermeasures));
    return t;
  }

  // ---- An aircraft flown from outside (the wingman) ----

  /**
   * Put an aircraft that somebody else flies into the shared list of aircraft: radars, fighters, SAMs, guns and missiles
   * find it like any other, and its damage and its fall are handled here. Its pilot reports where it is with `syncPiloted`.
   */
  addPiloted(
    data: TargetData,
    pose: { pos: Vec3; vel: Vec3; q: Quat; mach: number },
    opts: { id?: string; fighterRole?: boolean } = {},
  ): CombatTarget {
    const id = opts.id ?? WINGMAN;
    if (this.b.entity(id)) this.b.remove(id);
    const entity = this.b.add({
      ...blankObject(id, data.signatures, { ...pose.pos }), vel: { ...pose.vel }, q: { ...pose.q }, engine: { ...data.power }, mach: pose.mach,
      name: data.name, team: 'blue', kind: 'target', hotSpotsBody: hotSpots(data, []),
    });
    const t: CombatTarget = {
      id, team: 'blue', data, entity,
      track: { px: pose.pos.x, py: pose.pos.y, headingRad: 0, legM: 1000, turnRadiusM: 1000, z: pose.pos.z, right: true },
      s: 0, kias: 0,
      damage: data.damage ? newDamageState(data.damage) : null, fx: null, limp: null, gun: null, fighterAi: null,
      fall: null, down: false, externalPilot: true, fighterRole: Boolean(opts.fighterRole),
    };
    const had = this.targets.findIndex((x) => x.id === id);
    if (had >= 0) this.targets[had] = t;
    else this.targets.push(t);
    if (data.countermeasures) this.cm.set(id, newCmState(data.countermeasures));
    return t;
  }

  /** Where an outside pilot has flown his aircraft to. Ignored once it is falling, limping on or gone. */
  syncPiloted(
    id: string,
    s: {
      pos: Vec3; vel: Vec3; q: Quat; mach: number; power: number; reheat: number; illuminatingId?: string | null; attackingId?: string | null;
      /** Radar return of what hangs outside him (m²), and how hard his jamming pod is transmitting (dB, 0 when off). */
      storesRcsM2?: number; storesRcs?: StoresRcsProfile; ecmDb?: number; landed?: boolean;
    },
  ): void {
    const t = this.target(id);
    if (!t || !t.externalPilot || !this.alive(t) || t.limp) return;
    if (s.landed) {
      t.landed = true;
      return;
    }
    const e = t.entity;
    e.pos = { ...s.pos };
    e.vel = { ...s.vel };
    e.q = { ...s.q };
    e.mach = s.mach;
    e.engine = { power: s.power, reheat: s.reheat };
    e.storesRcsM2 = s.storesRcsM2 ?? 0;
    if (s.storesRcs !== undefined) e.storesRcs = s.storesRcs;
    e.ecmDb = s.ecmDb ?? 0;
    t.illuminatingId = s.illuminatingId ?? null;
    t.attackingId = s.attackingId ?? null;
  }

  /** An outside pilot's aircraft met the ground. */
  crashPiloted(id: string, cause: string): void {
    const t = this.target(id);
    if (!t || !t.externalPilot || t.down) return;
    this.recordLoss(t, cause);
    this.crashTarget(t);
  }

  /** What has happened to this pilot's weapons since he last asked. */
  drainReports(ownerId: string): PilotReport[] {
    const mine = this.pilotReports.filter((r) => r.ownerId === ownerId);
    if (mine.length > 0) this.pilotReports = this.pilotReports.filter((r) => r.ownerId !== ownerId);
    return mine;
  }

  private report(r: PilotReport): void {
    if (!this.target(r.ownerId)?.externalPilot) return;
    this.pilotReports.push(r);
    if (this.pilotReports.length > 40) this.pilotReports.shift();
  }

  // ---- Who gets the kill ----

  /** Remember who last damaged an aircraft that is still flying. */
  private noteDamage(t: CombatTarget, by: string): void {
    if (t.creditedTo !== undefined || t.down || t.fall || by === t.id) return;
    t.hurtBy = by;
  }

  private noteEngaged(t: CombatTarget, id: string, rank: number): void {
    const e = t.engagedBy;
    if (e && rank < e.rank && this.time - e.atS <= ENGAGE_MEMORY_S) return;
    t.engagedBy = { id, atS: this.time, rank };
  }

  /**
   * Note who each aircraft is up against: first a missile on its way to it, then a fighter attacking it, and failing both the one
   * it was itself attacking or fighting off. This settles who gets an aircraft that flies into the ground without being hit.
   */
  private trackEngagements(): void {
    for (const t of this.targets) {
      if (!this.alive(t)) continue;
      const m = this.missiles.find((x) => !x.done && !x.groundTargetUid && x.seeker.targetId === t.id && (x.team ?? 'blue') !== t.team);
      if (m) {
        this.noteEngaged(t, m.shooterId ?? PLAYER, 2);
        continue;
      }
      const sams = t.team === 'blue' ? this.samDefense.missiles : this.samDefense.friendlyMissiles;
      if (sams.some((x) => !x.done && x.targetId === t.id)) {
        this.noteEngaged(t, DEFENCES, 2);
        continue;
      }
      const attacker = this.targets.find((o) => o.team !== t.team && this.alive(o)
        && (o.attackingId === t.id || (o.fighterAi?.targetId === t.id && (o.fighterAi.mode === 'intercept' || o.fighterAi.mode === 'dogfight'))));
      if (attacker) {
        this.noteEngaged(t, attacker.id, 1);
        continue;
      }
      const fa = t.fighterAi;
      if (fa?.targetId && (fa.mode === 'intercept' || fa.mode === 'dogfight' || fa.mode === 'defensive')) {
        const opposing = fa.targetId === PLAYER ? t.team === 'red' : (this.target(fa.targetId)?.team ?? t.team) !== t.team;
        if (opposing) this.noteEngaged(t, fa.targetId, 0);
      }
    }
  }

  /**
   * An aircraft is lost. The credit goes to whoever last damaged it; if nothing ever hit it, to whoever was engaging it; and to
   * nobody if it was left alone.
   */
  private recordLoss(t: CombatTarget, cause: string): void {
    if (t.creditedTo !== undefined) return;
    const engaged = t.engagedBy && this.time - t.engagedBy.atS <= ENGAGE_MEMORY_S ? t.engagedBy.id : null;
    const by = t.hurtBy ?? engaged;
    t.creditedTo = by;
    const byPlayer = by === PLAYER;
    this.events.push({ kind: 'kill', time: this.time, targetId: t.id, targetName: t.data.name, cause, byPlayer, byId: by, ...(t.calledDead ? { onPaper: true } : {}) });
    if (t.team === 'blue' && t.fighterAi) this.callLost(t);
    if (t.team === 'red' && byPlayer) this.wso.notifyAirKill(t.data.name);
    if (t.team === 'red' && by) this.report({ ownerId: by, kind: 'airKill', name: t.data.name });
  }

  /** One of our fighters leaves the fight because of its damage, and says so once. */
  private callHit(t: CombatTarget, fx: AirframeFx): void {
    const thrust = fx.thrust.reduce((a, b) => a + b, 0) / Math.max(1, fx.thrust.length);
    const leaving = t.fighterAi?.mode === 'rtb'
      && (fx.engineFire.some(Boolean) || fx.fuelLeakKgS > 1.5 || thrust <= 0.1 || liftFraction(fx) < 0.55 || fx.pitch < 0.35);
    const text = t.limp ? "I'm hit, I can't hold her!" : t.damage?.crippled ? "I'm badly hit, she won't last." : leaving ? "I'm hit, heading home." : null;
    if (!text) return;
    this.hitCalled.add(t.id);
    this.events.push({ kind: 'escortCallout', time: this.time, shooterId: t.id, shooterName: t.data.name, text, casualty: true });
  }

  /** One of our fighters is lost: the nearest of the others within sight says so, or else the controller. */
  private callLost(t: CombatTarget): void {
    const away = (o: CombatTarget): number => length(sub(o.entity.pos, t.entity.pos));
    const mate = this.targets
      .filter((o) => o.id !== t.id && o.team === 'blue' && o.fighterAi && !o.takeoff && !o.limp && this.alive(o) && away(o) < 20_000)
      .sort((a, b) => away(a) - away(b))[0];
    const awacs = this.targets.some((o) => o.team === 'blue' && this.alive(o) && (o.data.airframe ?? registeredAircraftSpec(o.data.id))?.role?.category === 'awacs');
    this.events.push({
      kind: 'escortCallout', time: this.time, shooterId: t.id, shooterName: mate?.data.name ?? (awacs ? 'MAGIC 01' : 'LOKI'),
      text: this.paper ? `${t.data.name.split(' (')[0]} is dead and going home.` : `${t.data.name.split(' (')[0]} is down.`, casualty: true,
    });
  }

  /** The missiles a fighter still carries weigh it down and slow it; refit its flight model whenever the count changes. */
  private syncFighterStores(fa: FighterAiState): void {
    const key = fa.missilesLeft * 100 + fa.bvrMissilesLeft;
    if (fa.storesKey === key) return;
    fa.storesKey = key;
    setAirframeStores(fa.airframe, missileLoadEffect([
      { weapon: this.hostileWeapons.get(fa.spec.missileWeaponId), count: fa.missilesLeft },
      { weapon: fa.spec.bvrWeaponId ? this.hostileWeapons.get(fa.spec.bvrWeaponId) : undefined, count: fa.bvrMissilesLeft },
    ]));
  }

  target(id: string | null): CombatTarget | undefined {
    return id ? this.targets.find((t) => t.id === id) : undefined;
  }

  private alive(t: CombatTarget): boolean {
    return !t.calledDead && !t.fall && !t.down && !t.landed && !(t.damage?.destroyed ?? false);
  }

  /** Honest RWR + daylight/weather/LOS-gated air-threat sensor query for non-fighter AI (CAS, SEAD, bombers, transports). */
  private detectNonFighterAirThreat(
    t: CombatTarget,
    hasRwr: boolean,
    maxVisualM: number,
  ): { pos: Vec3; vel: Vec3; rangeM: number; viaRwr: boolean } | null {
    if (!this.hostilitiesOpen) return null;
    const e = t.entity;
    const los = this.b.env.los;
    const air = this.b.env.air;
    const sunZ = this.b.env.sunDir.z;
    const velLen = Math.hypot(e.vel.x, e.vel.y);
    const fwdX = velLen > 1 ? e.vel.x / velLen : 0;
    const fwdY = velLen > 1 ? e.vel.y / velLen : 1;

    let best: { pos: Vec3; vel: Vec3; rangeM: number; viaRwr: boolean } | null = null;
    const consider = (candPos: Vec3, candVel: Vec3, lockingMe: boolean, inReheat: boolean) => {
      const to = sub(candPos, e.pos);
      const R = length(to);
      if (hasRwr && lockingMe && R <= 30_000) {
        if (!los || lineOfSight(los, e.pos, candPos, { k: K_RADAR }).clear) {
          if (!best || R < best.rangeM) best = { pos: { ...candPos }, vel: { ...candVel }, rangeM: R, viaRwr: true };
          return;
        }
      }
      const daylight = Math.max(0.25, daylightVisualFactor(sunZ, inReheat));
      const cosOff = R > 1 ? (to.x * fwdX + to.y * fwdY) / R : 1;
      const rearFactor = cosOff < -0.5 ? 0.55 : 1.0;
      const effVisM = maxVisualM * daylight * rearFactor;
      if (R > effVisM) return;
      if (air && transmission(air, e.pos, candPos, 'visible').t < 0.15) return;
      if (los && !lineOfSight(los, e.pos, candPos, { k: K_OPTICAL }).clear) return;
      if (!best || R < best.rangeM) best = { pos: { ...candPos }, vel: { ...candVel }, rangeM: R, viaRwr: false };
    };

    for (const o of this.targets) {
      if (o.team === t.team || !this.alive(o) || (!o.fighterAi && !o.fighterRole)) continue;
      const lockingMe = Boolean(o.fighterAi?.radarLocked && o.fighterAi.targetId === t.id);
      const inReheat = (o.entity.engine.reheat ?? 0) > 0.1;
      consider(o.entity.pos, o.entity.vel, lockingMe, inReheat);
    }
    if (t.team === 'red' && this.playerLive) {
      const lockingMe = this.radar.isIlluminating(t.id) || (this.radar.mode !== 'OFF' && this.radar.lockedId === t.id);
      const inReheat = this.player.engines.some((en) => en.reheat > 0.1);
      consider(this.player.pos, this.player.vel, lockingMe, inReheat);
    }
    return best;
  }

  /** Is this fighter in or near a fight: an enemy aircraft within LOOK_CLOSE_M, or his own radar-guided missile on its way? */
  private fightIsClose(t: CombatTarget, playerAlive: boolean): boolean {
    const p = t.entity.pos;
    const near = (q: Vec3): boolean => (q.x - p.x) ** 2 + (q.y - p.y) ** 2 + (q.z - p.z) ** 2 < LOOK_CLOSE_M ** 2;
    if (t.team === 'red' && playerAlive && near(this.player.pos)) return true;
    if (this.targets.some((o) => o.team !== t.team && near(o.entity.pos) && this.alive(o))) return true;
    return this.missiles.some((m) => !m.done && m.shooterId === t.id && m.weapon.class === 'aam-sarh');
  }

  /** Time since the radar networks last ran; full at the start, so that they run on the first step. */
  private iadsDueS = IADS_STEP_S;

  private stepTargets(dt: number): void {
    const redJammers = this.targets
      .filter((o) => o.team === 'red' && this.alive(o) && ((o.data.airframe ?? registeredAircraftSpec(o.data.id))?.avionics?.standoffJammerDb ?? 0) > 0)
      .map((o) => ({ id: o.id, pos: o.entity.pos, powerDb: (o.data.airframe ?? registeredAircraftSpec(o.data.id))?.avionics?.standoffJammerDb ?? 7 }));
    const blueEnemySamZones = this.samDefense.liveThreatZones(this.strike.ground, this.time);
    const redEnemySamZones = this.samDefense.liveFriendlyThreatZones(this.strike.ground, this.time);
    for (const t of this.targets) {
      if (t.down || t.landed) continue;
      const e = t.entity;
      if (t.fall) {
        const r = stepFall(t.fall, e.pos, dt);
        e.vel = { ...t.fall.vel };
        e.pos = r.pos;
        e.q = r.q;
        e.engine = { power: 0, reheat: 0 };
        if (e.pos.z <= Math.max(this.groundAt(e.pos.x, e.pos.y), 0)) this.crashTarget(t);
        continue;
      }
      if (this.paper && t.damage && !t.calledDead && deadOnPaper(t.damage)) this.callDead(t);
      if (t.damage?.crippled && !t.damage.destroyed && !this.crippledReported.has(t.id)) {
        this.crippledReported.add(t.id);
        this.events.push({ kind: 'crippled', time: this.time, targetId: t.id, targetName: t.data.name, cause: t.damage.crippled.cause, byPlayer: t.hurtBy === PLAYER });
      }
      // Destroyed by anything (a missile, a fire, a round): it falls.
      if (t.damage?.destroyed) {
        this.startFall(t);
        continue;
      }
      // Build D1: what its damage does to the flight. Severe control/wing/total-engine loss puts non-fighter targets into limp flight.
      const spec = t.data.damage;
      const nEng = Math.max(1, t.data.enginesM?.length ?? 1);
      if (t.damage && spec && !this.paper) {
        t.fx = anyHurt(t.damage) ? computeAirframeFx(spec, t.damage, nEng) : null;
        if (!t.limp && t.fx && !t.fighterAi && !t.externalPilot && needsLimp(t.fx)) t.limp = startLimp(e.pos, e.vel, e.q);
        if ((t.fighterAi || t.externalPilot) && !t.limp && t.fx && (liftFraction(t.fx) < 0.35 || t.fx.pitch < 0.15 || t.fx.roll < 0.15)) {
          t.limp = startLimp(e.pos, e.vel, e.q);
        }
      }
      if (t.team === 'blue' && t.fighterAi && !this.hitCalled.has(t.id) && (t.fx || t.damage?.crippled)) this.callHit(t, t.fx ?? noFx(nEng));
      if (t.limp && t.fx && t.damage && spec) {
        const r = stepLimp(t.limp, t.fx, dt);
        e.pos = r.pos;
        e.vel = r.vel;
        e.q = r.q;
        e.mach = r.mach;
        e.engine = { power: t.data.power.power * (t.fx.thrust.reduce((a, b) => a + b, 0) / nEng), reheat: 0 };
        const outN = t.damage.enginesOut.length;
        if (outN !== (e.hotSpotsBody ? nEng - e.hotSpotsBody.length : 0)) e.hotSpotsBody = hotSpots(t.data, t.damage.enginesOut);
        if (stepFires(spec, t.damage, dt, this.b.rng, true)) {
          this.startFall(t);
          continue;
        }
        if (e.pos.z <= Math.max(this.groundAt(e.pos.x, e.pos.y), 0)) {
          this.recordLoss(t, 'it lost control and hit the ground');
          this.crashTarget(t);
        }
        continue;
      }
      // Somebody else is flying it (the wingman): only its fires are looked after here.
      if (t.externalPilot) {
        const nOut = t.damage?.enginesOut.length ?? 0;
        if (nOut !== (e.hotSpotsBody ? nEng - e.hotSpotsBody.length : 0)) e.hotSpotsBody = hotSpots(t.data, t.damage?.enginesOut ?? []);
        if (t.damage && spec && stepFires(spec, t.damage, dt, this.b.rng, true)) this.startFall(t);
        continue;
      }
      // Active team-vs-team Fighter AI:
      //  - Red Soviet interceptors (Yak-38M, MiG-23MLD, MiG-29, Su-27S, MiG-31): Lazur GCI, EMCON radar, IRST, blind-six!
      //  - Blue RAF BAC Lightning F.6 escorts & QRA: high-cover hit-and-run bounces against Soviet aircraft!
      if (t.fighterAi) {
        const isBlue = t.team === 'blue';
        // Real 6-DOF visual-range runway takeoff roll (QRA scramble within visual range or staggered departure).
        if (t.takeoff) {
          const to = t.takeoff;
          const rwMidX = to.rw.x0 + to.rw.ux * (to.rw.length * 0.5);
          const rwMidY = to.rw.y0 + to.rw.uy * (to.rw.length * 0.5);
          const rwCratered = this.strike.ground.some(
            (g) => g.destroyed && g.type.kind === 'runway' && Math.hypot(g.pos.x - rwMidX, g.pos.y - rwMidY) <= 2_500,
          );
          if (
            !to.cleared
            && !rwCratered
            && this.time >= to.releaseAtS
            && this.atc.isRunwayClear(to.ref.airfieldId, t.id, this.time, this.player.pos, to.rw)
          ) {
            this.atc.claim(to.ref.airfieldId, t.id, 'runway', this.time);
            to.ctrl.releaseNow();
            to.cleared = true;
            this.events.push({
              kind: 'aiTakeoff',
              time: this.time,
              targetId: t.id,
              name: t.data.name,
              team: t.team,
              airfieldId: to.ref.airfieldId,
              airfieldName: to.ref.name,
              runwayId: to.runwayId,
              isQra: to.isQra,
            });
          }
          t.fighterAi.radarLocked = false;
          t.fighterAi.radarEmitting = false;
          t.fighterAi.illuminating = false;
          flyAiAirframeWithController(
            t.fighterAi.airframe,
            t.fighterAi,
            (sim) => to.ctrl.step(sim),
            t.fx,
            this.groundAt,
            dt,
          );
          t.fighterAi.crashed = t.fighterAi.airframe.crashed;
          e.pos = { ...t.fighterAi.pos };
          e.vel = { ...t.fighterAi.vel };
          e.q = { ...t.fighterAi.q };
          e.mach = t.fighterAi.speedMs / atmosphere(Math.max(0, e.pos.z)).soundSpeed;
          e.engine = { power: t.fighterAi.airframe.power, reheat: t.fighterAi.airframe.reheat };
          const dSim = t.fighterAi.airframe.sim.state.data;
          if (to.cleared && (dSim.weightOnWheels || dSim.altitudeAgl < 90)) {
            this.atc.claim(to.ref.airfieldId, t.id, 'runway', this.time);
          }
          if (t.fighterAi.crashed) {
            t.takeoff = null;
            this.atc.release(t.id);
            this.recordLoss(t, 'it crashed during takeoff');
            this.crashTarget(t);
          } else if (
            to.cleared
            && (to.ctrl.isHandoverReady(t.fighterAi.airframe.sim)
              || (!dSim.weightOnWheels && dSim.altitudeAgl > 85 && this.time - to.startedAtS > 55))
          ) {
            this.atc.release(t.id);
            t.takeoff = null;
          }
          continue;
        }
        // Back on Kiev's deck. The hover landing itself isn't flown, so it waits until the player can't watch, or the tanks are dry.
        if (t.fighterAi.mode === 'rtb' && t.fighterAi.carrierTethered) {
          const deck = t.fighterAi.rtbPos ?? t.fighterAi.homePos;
          const unseen = length(sub(this.player.pos, e.pos)) > DECK_LANDING_UNSEEN_M;
          if (Math.hypot(e.pos.x - deck.x, e.pos.y - deck.y) < DECK_CIRCLE_M && (unseen || t.fighterAi.fuelKg < DECK_LAST_FUEL_KG)) {
            this.leave(t);
            continue;
          }
        }
        // Real 6-DOF approach, flare, touchdown, and rollout when an AI fighter returns to an operational runway.
        if (t.fighterAi.mode === 'rtb' && !t.fighterAi.carrierTethered) {
          const rtbRw = t.landing?.ref ?? this.pickRtbRunway(t);
          if (rtbRw) {
            const [e0, e1] = rtbRw.runway.ends;
            const rwMidX = 0.5 * (e0.xM + e1.xM);
            const rwMidY = 0.5 * (e0.yM + e1.yM);
            t.fighterAi.rtbPos = { x: rwMidX, y: rwMidY, z: Math.max(e0.elevationM, e1.elevationM) + 1800 };
            const dRwy = Math.hypot(e.pos.x - rwMidX, e.pos.y - rwMidY);
            if (t.landing || dRwy <= 22_000) {
              if (!t.landing) {
                const w = this.windOver(rtbRw.runway);
                t.landing = createAiLandingState(rtbRw, w.windFromDeg, w.windMs);
              }
              t.fighterAi.radarLocked = false;
              t.fighterAi.radarEmitting = false;
              t.fighterAi.illuminating = false;
              flyAiAirframeWithController(
                t.fighterAi.airframe,
                t.fighterAi,
                (sim, lDt) => stepAiLanding(sim, t.landing!, this.atc, t.id, this.time, this.groundAt, lDt, this.player.pos),
                t.fx,
                this.groundAt,
                dt,
              );
              t.fighterAi.crashed = t.fighterAi.airframe.crashed;
              e.pos = { ...t.fighterAi.pos };
              e.vel = { ...t.fighterAi.vel };
              e.q = { ...t.fighterAi.q };
              e.mach = t.fighterAi.speedMs / atmosphere(Math.max(0, e.pos.z)).soundSpeed;
              e.engine = { power: t.fighterAi.airframe.power, reheat: t.fighterAi.airframe.reheat };
              if (t.fighterAi.crashed) {
                this.atc.release(t.id);
                this.recordLoss(t, 'it crashed during approach or landing');
                this.crashTarget(t);
              } else if (t.landing.phase === 'parked') {
                t.landed = true;
                this.atc.release(t.id);
                this.events.push({
                  kind: 'aiLanded',
                  time: this.time,
                  targetId: t.id,
                  name: t.data.name,
                  team: t.team,
                  airfieldId: rtbRw.airfieldId,
                  airfieldName: rtbRw.name,
                });
              }
              continue;
            }
          }
        }
        const kiev = !isBlue
          ? this.strike.ground.find((g) => !g.destroyed && !g.burning && !g.withdrawing && g.type.id === 'ship-kiev')
          : undefined;
        const playerAlive = this.playerLive;
        const playerEnt = this.b.entity(PLAYER);
        const playerReheat = this.player.engines.some((eng) => eng.reheat > 0.15);

        // The closest incoming missile this pilot actually knows about: a radar warning receiver for radar-guided ones, otherwise eyes,
        // which cannot see behind or underneath, need time, and cannot see a coasting missile far off. A wingman who sees it calls it.
        const pilotSkill = isBlue ? 1.0 : this.enemySkill;
        let threatMsl: MissileInFlight | null = null;
        let threatMslDist = Infinity;
        for (const m of this.missiles) {
          if (m.done || (m.team ?? 'blue') === t.team || m.seeker.targetId !== t.id) continue;
          const d = length(sub(m.st.pos, e.pos));
          if (!this.pilotKnowsOfMissile(t, pilotSkill, m.id, m.st.pos, m.st.motorOn, m.weapon.class === 'aam-sarh' && d < 40_000, dt)) continue;
          if (d < threatMslDist) {
            threatMslDist = d;
            threatMsl = m;
          }
        }
        let threatSam: HostileSamMissile | null = null;
        let threatSamDist = 26_000;
        const samPool = isBlue ? this.samDefense.missiles : this.samDefense.friendlyMissiles;
        for (const sm of samPool) {
          if (sm.done || sm.targetId !== t.id) continue;
          const d = length(sub(sm.st.pos, e.pos));
          if (!this.pilotKnowsOfMissile(t, pilotSkill, sm.id, sm.st.pos, sm.st.motorOn, sm.spec.guidanceMode !== 'ir', dt)) continue;
          if (d < threatSamDist) {
            threatSamDist = d;
            threatSam = sm;
          }
        }

        // Compute atmospheric optical/IR clarity along sightline (Icelandic rain/cloud degrades Soviet IRST & visual pickup!)
        const airRef = this.b.env.air;

        let chosenId: string | null = null;
        let knownFighters = 0;
        let armedFighterNear = false;
        let tgtContrail: number | undefined;
        // The other side's surface-to-air cover: not somewhere to chase into.
        const enemySamZones = isBlue ? blueEnemySamZones : redEnemySamZones;
        // Element partner (Soviet pair via elementLeadId, or nearest Blue escort wingman inside 35 km for Lightning Grinder coordination).
        let mate = this.targets.find((o) => o.id !== t.id && o.team === t.team && this.alive(o) && o.fighterAi
          && (o.id === t.elementLeadId || o.elementLeadId === t.id));
        if (!mate && isBlue && t.fighterAi.escortPlayer) {
          let bestMateD = 35_000;
          for (const o of this.targets) {
            if (o.id === t.id || o.team !== 'blue' || !this.alive(o) || !o.fighterAi?.escortPlayer) continue;
            const dM = length(sub(o.entity.pos, e.pos));
            if (dM < bestMateD) { bestMateD = dM; mate = o; }
          }
        }
        const pairRole: 'lead' | 'wing' | null = t.elementLeadId ? 'wing' : mate ? (t.id < mate.id ? 'lead' : 'wing') : null;
        const mateSpiked = Boolean(
          mate && this.targets.some((o) => o.team !== mate!.team && this.alive(o) && o.fighterAi?.radarLocked && o.fighterAi.targetId === mate!.id),
        );
        const mateTargetId = mate?.fighterAi?.targetId ?? null;
        let tgtPos: Vec3 = this.player.pos;
        let tgtVel: Vec3 = this.player.vel;
        let tgtReheat = playerReheat;
        let tgtIrScale = 1.0;
        let tgtAlive = false;
        let tgtRcsM2 = 5.5;
        let tgtEcmDb = 0;
        let tgtVisualAreaM2 = playerEnt?.signatures?.visual?.presentedAreaM2?.side;
        const playerFwd = qRotate(this.player.q, { x: 1, y: 0, z: 0 });
        const playerRadarEmitting = this.radar.transmitting;
        let tgtRadarEmitting = false;
        let tgtRadarLockingMe = false;
        let tgtBvrArmed = false;
        let tgtDogfighter = false;
        let tgtFwd: Vec3 | undefined = undefined;
        let tgtAcquired = { visual: false, radar: false, irst: false, memory: false };
        let gciVector: ReturnType<NavalRadarNetwork['vectorForFighter']> = null;

        // The pilot's look round, with everything he can sense from, is the costly part, so it is not done at every step.
        const lookEveryS = threatMsl || threatSam || this.fightIsClose(t, playerAlive) ? LOOK_CLOSE_S : LOOK_FAR_S;
        const lookS = t.look ? Math.min(this.time - t.look.atS, LOOK_FAR_S) : dt;
        const lastTarget = t.look?.targetId ? this.b.entity(t.look.targetId) : undefined;
        const targetGone = Boolean(t.look?.targetId) && (!lastTarget || (t.look!.targetId === PLAYER ? !playerAlive : !this.targets.some((o) => o.id === t.look!.targetId && this.alive(o))));
        const looksNow = !t.look || targetGone || lookS >= lookEveryS - 1e-6;
        if (!looksNow) {
          // Between looks he keeps the target he chose, where it is now, or where he reckons it is if he has lost sight of it.
          const l = t.look!;
          chosenId = l.targetId;
          gciVector = l.gciVector;
          if (lastTarget) {
            tgtPos = l.acquired.memory ? { x: l.pos.x + l.vel.x * lookS, y: l.pos.y + l.vel.y * lookS, z: l.pos.z + l.vel.z * lookS } : lastTarget.pos;
            tgtVel = l.acquired.memory ? l.vel : lastTarget.vel;
            ({ reheat: tgtReheat, irScale: tgtIrScale, rcsM2: tgtRcsM2, ecmDb: tgtEcmDb, visualAreaM2: tgtVisualAreaM2, radarEmitting: tgtRadarEmitting,
              radarLockingMe: tgtRadarLockingMe, fwd: tgtFwd, bvrArmed: tgtBvrArmed, dogfighter: tgtDogfighter, acquired: tgtAcquired, knownFighters, armedFighterNear, contrail: tgtContrail } = l);
            tgtAlive = true;
          }
        } else if (isBlue) {
          // Blue NATO fighter / escort: acquire Soviet aircraft through real NADGE/E-3A GCI (when present),
          // per-aircraft onboard radar (AN/APG-63, AI.24, AN/AWG-10, Blue Fox, AI.23B), and Mark-1 visual ID!
          const anchor = t.fighterAi.escortPlayer ? this.player.pos : t.fighterAi.homePos;
          const hasNatoGci = this.strike.ground.some((g) => g.type.faction === 'nato' && Boolean(NATO_RADAR_SPECS[g.type.id]))
            || this.targets.some((o) => o.team === 'blue' && this.alive(o) && (o.data.airframe ?? registeredAircraftSpec(o.data.id))?.role?.category === 'awacs');
          gciVector = hasNatoGci
            ? this.natoIads.vectorForFighter(t.fighterAi.pos, anchor, {
                timeS: this.time,
                maxAlertRadiusM: t.fighterAi.spec.gciAlertRadiusM ?? 185_000,
                maxLeashM: t.fighterAi.spec.maxLeashM,
                fighterSpeedMs: t.fighterAi.speedMs,
              })
            : null;

          const nearbyAllies = this.targets.filter(
            (other) => other.id !== t.id && other.team === 'blue' && this.alive(other) && other.fighterAi && length(sub(other.entity.pos, e.pos)) < 25_000,
          );
          const alliedTargetIds = new Set<string>();
          const allyIds = new Set<string>();
          for (const ally of nearbyAllies) {
            allyIds.add(ally.id);
            if (ally.fighterAi?.targetId) alliedTargetIds.add(ally.fighterAi.targetId);
          }

          const blueCandidates: FighterTargetCandidate[] = [];
          for (const o of this.targets) {
            if (o.team !== 'red' || !this.alive(o)) continue;
            const isHighVal = Boolean((o.data.airframe ?? registeredAircraftSpec(o.data.id))?.role?.highValue);
            const chasingAlly = Boolean(
              o.fighterAi?.targetId && (allyIds.has(o.fighterAi.targetId) || o.fighterAi.targetId === PLAYER || o.fighterAi.targetId === WINGMAN)
              && (o.fighterAi.mode === 'intercept' || o.fighterAi.mode === 'dogfight'),
            );
            // Top cover is for the aircraft it covers: it lets everything else go by.
            if (t.fighterAi.escortPlayer && playerAlive && !this.escortsBusiness(o, e.pos)) {
              if (gciVector?.targetId === o.id) gciVector = null;
              continue;
            }
            const oCosP = Math.cos(o.fighterAi?.pitchRad ?? 0);
            const oFwd: Vec3 | undefined = o.fighterAi
              ? {
                  x: Math.sin(o.fighterAi.headingRad) * oCosP,
                  y: Math.cos(o.fighterAi.headingRad) * oCosP,
                  z: Math.sin(o.fighterAi.pitchRad),
                }
              : undefined;
            blueCandidates.push({
              visibilityFrac: this.sightClarity(e.pos, o.entity.pos, 'visible'),
              irVisibilityFrac: this.sightClarity(e.pos, o.entity.pos, 'ir'),
              id: o.id,
              name: o.data.name,
              pos: o.entity.pos,
              vel: o.entity.vel,
              inReheat: o.entity.engine.reheat > 0.15,
              targetIrScale: targetIrScaleOf(o.entity.signatures),
              rcsM2: entityRcsAt(o.entity, e.pos, 'x', 8.0),
              ecmDb: o.entity.ecmDb ?? 0,
              isFighter: Boolean(o.fighterAi || o.fighterRole),
              bvrArmed: Boolean(o.fighterAi?.spec.bvrMissiles),
              armed: o.fighterAi ? (o.fighterAi.missilesLeft + o.fighterAi.bvrMissilesLeft > 0 || o.fighterAi.gunRoundsLeft > 10) : true,
              isPlayer: false,
              isHighValue: isHighVal,
              visualAreaM2: o.entity.signatures?.visual?.presentedAreaM2?.side,
              threateningAlly: chasingAlly,
              targetRadarEmitting: Boolean(o.fighterAi?.spec.radar && o.fighterAi.radarEmitting),
              targetRadarLockingMe: Boolean(o.fighterAi?.radarLocked && o.fighterAi.targetId === t.id),
              targetFwd: oFwd,
              contrail: this.trailOf(o.entity),
            });
          }
          const picked = selectFighterTarget(t.fighterAi, blueCandidates, {
            senses: { contacts: this.contactsOf(t.id), dt: lookS, skill: pilotSkill },
            hostilitiesOpen: this.hostilitiesOpen,
            gciVector,
            alliedTargetIds,
            jammers: redJammers,
            mateTargetId,
            enemySamZones,
            visibilityFrac: 1.0,
            sunDir: this.b.env.sunDir,
            los: this.b.env.los,
            groundAt: this.groundAt,
            air: this.b.env.air,
            decoys: this.b.decoys,
            fighterQ: e.q,
          });
          if (picked) {
            const c = picked.candidate;
            chosenId = c.id;
            tgtPos = c.pos;
            tgtVel = c.vel;
            tgtReheat = c.inReheat;
            tgtIrScale = c.targetIrScale ?? 1.0;
            tgtAlive = true;
            tgtRcsM2 = c.rcsM2;
            tgtEcmDb = c.ecmDb;
            tgtVisualAreaM2 = c.visualAreaM2;
            tgtRadarEmitting = Boolean(c.targetRadarEmitting);
            tgtRadarLockingMe = Boolean(c.targetRadarLockingMe);
            tgtFwd = c.targetFwd;
            tgtBvrArmed = Boolean(c.bvrArmed);
            tgtDogfighter = fighterStyle(this.target(c.id)?.data.id).closeFight === 'turn';
            tgtAcquired = { visual: picked.visualDetected, radar: picked.radarDetected, irst: picked.irstDetected, memory: picked.remembered };
            knownFighters = picked.knownFighters;
            armedFighterNear = picked.armedFighterNear;
            tgtContrail = c.contrail;
          }
        } else {
          // Red Soviet interceptor: acquire and select across ALL live NATO aircraft (player + AI escorts/SEAD/transports)
          // strictly using real GCI tracks, onboard radar, passive IRST, and Mark-1 cockpit visibility!
          const anchorPos = t.fighterAi.carrierTethered && kiev ? kiev.pos : t.fighterAi.homePos;
          const fighterBranch = sovietBranchForFighterId(t.data.id);
          const hasSovietGci = this.strike.ground.some((g) => g.type.faction !== 'nato' && Boolean(NAVAL_RADAR_SPECS[g.type.id]?.canVectorFighters))
            || this.targets.some((o) => o.team === 'red' && this.alive(o) && (o.data.airframe ?? registeredAircraftSpec(o.data.id))?.role?.category === 'awacs')
            || this.targets.some((o) => o.team === 'red' && this.alive(o) && ((o.data.airframe ?? registeredAircraftSpec(o.data.id))?.avionics?.gciRelayTracks ?? 0) > 0 && (o.fighterAi?.radarEmitting || o.fighterAi?.radarLocked));
          gciVector = hasSovietGci
            ? this.iads.vectorForFighter(t.fighterAi.pos, anchorPos, {
                branch: fighterBranch,
                aircraftId: t.data.id,
                timeS: this.time,
                maxAlertRadiusM: t.fighterAi.spec.gciAlertRadiusM ?? 140_000,
                maxLeashM: t.fighterAi.spec.maxLeashM,
                fighterSpeedMs: t.fighterAi.speedMs,
                preferSternConversion: t.fighterAi.spec.preferSternConversion,
                sourceShipUid: fighterBranch === 'vmf' ? kiev?.uid : undefined,
              })
            : null;
          // A controller does not send a fighter that is still on patrol after something it can never reach.
          if (gciVector && t.fighterAi.mode === 'cap') {
            const fs = t.fighterAi.spec;
            const dashMach = (fs.interceptMach ?? [0.92, 1.3])[t.fighterAi.pos.z > 5000 ? 1 : 0];
            if (!interceptFeasible({
              pos: t.fighterAi.pos,
              homePos: anchorPos,
              targetPos: gciVector.targetPos,
              targetVel: gciVector.targetVel,
              dashMs: dashMach * 300,
              fuelKg: t.fighterAi.fuelKg,
              bingoKg: Math.max(fs.bingoFuelKg, t.homeFuel?.fuelKg ?? 0),
              dashBurnKgS: fighterStyle(fs.aircraftId).dashBurnKgS,
            })) gciVector = null;
          }

          const nearbyRedAllies = this.targets.filter(
            (other) => other.id !== t.id && other.team === 'red' && this.alive(other) && other.fighterAi && length(sub(other.entity.pos, e.pos)) < 25_000,
          );
          const alliedTargetIds = new Set<string>();
          const redAllyIds = new Set<string>();
          for (const ally of nearbyRedAllies) {
            redAllyIds.add(ally.id);
            if (ally.fighterAi?.targetId) alliedTargetIds.add(ally.fighterAi.targetId);
          }

          const playerSpec = registeredAircraftSpec(this.playerAircraftId);
          const playerIsFighter = playerSpec?.role?.category === 'fighter';
          const redCandidates: FighterTargetCandidate[] = [];
          if (playerAlive) {
            redCandidates.push({
              visibilityFrac: this.sightClarity(e.pos, this.player.pos, 'visible'),
              irVisibilityFrac: this.sightClarity(e.pos, this.player.pos, 'ir'),
              id: PLAYER,
              name: playerEnt?.name ?? (playerIsFighter ? this.playerAircraftId.toUpperCase() : 'TSR-2'),
              pos: this.player.pos,
              vel: this.player.vel,
              inReheat: playerReheat,
              targetIrScale: targetIrScaleOf(playerEnt?.signatures),
              rcsM2: playerEnt ? entityRcsAt(playerEnt, e.pos, 'x', 5.5) : 5.5,
              ecmDb: playerEnt?.ecmDb ?? 0,
              isFighter: playerIsFighter,
              armed: this.airToAir().length > 0 || this.playerGunRounds > 10,
              isPlayer: true,
              isHighValue: !playerIsFighter,
              visualAreaM2: playerEnt?.signatures?.visual?.presentedAreaM2?.side,
              targetRadarEmitting: playerRadarEmitting,
              targetRadarLockingMe: this.radar.mode === 'STT' && this.radar.lockedId === t.id,
              targetFwd: playerFwd,
              contrail: playerEnt ? this.trailOf(playerEnt) : undefined,
            });
          }
          for (const o of this.targets) {
            if (o.team !== 'blue' || !this.alive(o)) continue;
            const isHighVal = Boolean((o.data.airframe ?? registeredAircraftSpec(o.data.id))?.role?.highValue);
            const chasingAlly = Boolean(
              o.fighterAi?.targetId && redAllyIds.has(o.fighterAi.targetId) && (o.fighterAi.mode === 'intercept' || o.fighterAi.mode === 'dogfight'),
            );
            const oCosP = Math.cos(o.fighterAi?.pitchRad ?? 0);
            const oFwd: Vec3 | undefined = o.fighterAi
              ? {
                  x: Math.sin(o.fighterAi.headingRad) * oCosP,
                  y: Math.cos(o.fighterAi.headingRad) * oCosP,
                  z: Math.sin(o.fighterAi.pitchRad),
                }
              : undefined;
            redCandidates.push({
              visibilityFrac: this.sightClarity(e.pos, o.entity.pos, 'visible'),
              irVisibilityFrac: this.sightClarity(e.pos, o.entity.pos, 'ir'),
              id: o.id,
              name: o.data.name,
              pos: o.entity.pos,
              vel: o.entity.vel,
              inReheat: o.entity.engine.reheat > 0.15,
              targetIrScale: targetIrScaleOf(o.entity.signatures),
              rcsM2: entityRcsAt(o.entity, e.pos, 'x', 5.5),
              ecmDb: o.entity.ecmDb ?? 0,
              isFighter: Boolean(o.fighterAi || o.fighterRole),
              bvrArmed: Boolean(o.fighterAi?.spec.bvrMissiles),
              armed: o.fighterAi ? (o.fighterAi.missilesLeft + o.fighterAi.bvrMissilesLeft > 0 || o.fighterAi.gunRoundsLeft > 10) : true,
              isPlayer: false,
              isHighValue: isHighVal,
              visualAreaM2: o.entity.signatures?.visual?.presentedAreaM2?.side,
              threateningAlly: chasingAlly,
              targetRadarEmitting: Boolean((o.fighterAi?.spec.radar && o.fighterAi.radarEmitting) || o.illuminatingId),
              targetRadarLockingMe: Boolean((o.fighterAi?.radarLocked && o.fighterAi.targetId === t.id) || o.illuminatingId === t.id),
              targetFwd: o.externalPilot ? qRotate(o.entity.q, { x: 1, y: 0, z: 0 }) : oFwd,
              contrail: this.trailOf(o.entity),
            });
          }

          const picked = selectFighterTarget(t.fighterAi, redCandidates, {
            senses: { contacts: this.contactsOf(t.id), dt: lookS, skill: pilotSkill },
            hostilitiesOpen: this.hostilitiesOpen,
            gciVector,
            alliedTargetIds,
            mateTargetId,
            // A Soviet pair goes in together on one target unless selectFighterTarget senses an armed opposing fighter within 20 km.
            pairAttacks: true,
            mateSplit: mate?.look?.armedFighterNear ?? false,
            enemySamZones,
            visibilityFrac: 1.0,
            sunDir: this.b.env.sunDir,
            los: this.b.env.los,
            groundAt: this.groundAt,
            air: this.b.env.air,
            decoys: this.b.decoys,
            fighterQ: e.q,
          });
          if (picked) {
            const c = picked.candidate;
            chosenId = c.id;
            tgtPos = c.pos;
            tgtVel = c.vel;
            tgtReheat = c.inReheat;
            tgtIrScale = c.targetIrScale ?? 1.0;
            tgtAlive = true;
            tgtRcsM2 = c.rcsM2;
            tgtEcmDb = c.ecmDb;
            tgtVisualAreaM2 = c.visualAreaM2;
            tgtRadarEmitting = Boolean(c.targetRadarEmitting);
            tgtRadarLockingMe = Boolean(c.targetRadarLockingMe);
            tgtFwd = c.targetFwd;
            tgtBvrArmed = Boolean(c.bvrArmed);
            tgtDogfighter = fighterStyle(this.target(c.id)?.data.id).closeFight === 'turn';
            tgtAcquired = { visual: picked.visualDetected, radar: picked.radarDetected, irst: picked.irstDetected, memory: picked.remembered };
            knownFighters = picked.knownFighters;
            armedFighterNear = picked.armedFighterNear;
            tgtContrail = c.contrail;
          }
        }

        // With nothing to intercept yet, a sweeping Soviet fighter still hears where the enemy was last reported by live IADS.
        let spikeFrom: Vec3 | null = null;
        if (isBlue && aircraftHasRwr(t.data.id)) {
          for (const o of this.targets) {
            if (o.team === 'red' && this.alive(o) && o.fighterAi?.radarLocked && o.fighterAi.targetId === t.id
              && (!spikeFrom || length(sub(o.entity.pos, e.pos)) < length(sub(spikeFrom, e.pos)))) spikeFrom = o.entity.pos;
          }
        }
        let sweepToward: Vec3 | null = null;
        if (!looksNow) sweepToward = t.look!.sweepToward;
        else if (!isBlue && !gciVector && t.fighterAi.mode === 'cap' && fighterStyle(t.fighterAi.spec.aircraftId).sweeps) {
          const hasSweepGci = this.strike.ground.some((g) => g.type.faction !== 'nato' && Boolean(NAVAL_RADAR_SPECS[g.type.id]?.canVectorFighters))
            || this.targets.some((o) => o.team === 'red' && this.alive(o) && (o.data.airframe ?? registeredAircraftSpec(o.data.id))?.role?.category === 'awacs')
            || this.targets.some((o) => o.team === 'red' && this.alive(o) && ((o.data.airframe ?? registeredAircraftSpec(o.data.id))?.avionics?.gciRelayTracks ?? 0) > 0 && (o.fighterAi?.radarEmitting || o.fighterAi?.radarLocked));
          if (hasSweepGci) {
            sweepToward = this.iads.vectorForFighter(t.fighterAi.pos, t.fighterAi.homePos, {
              branch: sovietBranchForFighterId(t.data.id), aircraftId: t.data.id, timeS: this.time,
              maxAlertRadiusM: SWEEP_HEAR_M, maxLeashM: SWEEP_HEAR_M, fighterSpeedMs: t.fighterAi.speedMs,
            })?.targetPos ?? null;
          }
        }
        if (looksNow) {
          t.look = {
            atS: this.time, targetId: chosenId, gciVector, sweepToward, pos: tgtPos, vel: tgtVel, reheat: tgtReheat, irScale: tgtIrScale, rcsM2: tgtRcsM2, ecmDb: tgtEcmDb,
            visualAreaM2: tgtVisualAreaM2, radarEmitting: tgtRadarEmitting, radarLockingMe: tgtRadarLockingMe, fwd: tgtFwd, bvrArmed: tgtBvrArmed, dogfighter: tgtDogfighter,
            acquired: tgtAcquired, knownFighters, armedFighterNear, contrail: tgtContrail, irSeekerReady: true,
          };
        }
        if ((t.data.airframe ?? registeredAircraftSpec(t.data.id))?.ai?.friendlyInterceptWarning && isBlue && playerAlive && this.hostilitiesOpen) this.eagleWarning(t);

        if (chosenId !== t.fighterAi.targetId) {
          t.fighterAi.shotAcquireS = 0;
          t.fighterAi.estTargetVel = null;
        }
        t.fighterAi.targetId = chosenId;
        // Cloud and haze along the line change slowly, and they are the dearest thing to work out in bad weather.
        if (chosenId && (t.clear?.targetId !== chosenId || Math.abs(this.time - t.clear.atS) >= CLEAR_EVERY_S)) {
          t.clear = { atS: this.time, targetId: chosenId, visible: this.sightClarity(e.pos, tgtPos, 'visible'), ir: this.sightClarity(e.pos, tgtPos, 'ir') };
        }
        const visibilityFrac = chosenId ? t.clear!.visible : 1.0;
        const irVisibilityFrac = chosenId ? t.clear!.ir : 1.0;
        const sarhMissileInFlight = Boolean(
          chosenId && this.missiles.some(
            (m) => !m.done && m.team === t.team && m.shooterId === t.id && m.weapon.class === 'aam-sarh' && m.seeker.targetId === chosenId,
          ),
        );

        // Real pre-launch IR seeker & friendly-fire lane checks (prevents shooting through clouds, sun, or wingmen!)
        let irSeekerReady = true;
        let friendlyInFireCone = false;
        let alliedMissileClosing = false;
        if (chosenId) {
          const irWid = t.fighterAi.salvoWeaponId ?? t.fighterAi.spec.missileWeaponId;
          const irSpec = this.hostileWeapons.get(irWid)?.seeker;
          const tgtEnt = this.b.entity(chosenId);
          if (irSpec && tgtEnt) {
            const cosPf = Math.cos(t.fighterAi.pitchRad);
            const fFwd: Vec3 = {
              x: Math.sin(t.fighterAi.headingRad) * cosPf,
              y: Math.cos(t.fighterAi.headingRad) * cosPf,
              z: Math.sin(t.fighterAi.pitchRad),
            };
            if (looksNow) t.look!.irSeekerReady = this.irSeekerSees(irSpec, e.pos, fFwd, chosenId);
            irSeekerReady = t.look!.irSeekerReady;
          }
          const toTgtDist = length(sub(tgtPos, e.pos));
          const toTgtDir = toTgtDist > 1 ? scale(sub(tgtPos, e.pos), 1 / toTgtDist) : { x: 1, y: 0, z: 0 };
          for (const ally of this.targets) {
            if (ally.id === t.id || ally.team !== t.team || !this.alive(ally)) continue;
            const dAlly = sub(ally.entity.pos, e.pos);
            const allyDist = length(dAlly);
            if (allyDist > 10 && allyDist < toTgtDist && dot(toTgtDir, scale(dAlly, 1 / allyDist)) > 0.990) {
              friendlyInFireCone = true;
              break;
            }
          }
          if (isBlue && playerAlive) {
            const dMe = sub(this.player.pos, e.pos);
            const meDist = length(dMe);
            if (meDist > 10 && meDist < toTgtDist && dot(toTgtDir, scale(dMe, 1 / meDist)) > 0.990) {
              friendlyInFireCone = true;
            }
          }
          alliedMissileClosing = this.missiles.some(
            (m) => !m.done && m.team === t.team && m.shooterId !== t.id && m.seeker.targetId === chosenId && m.seeker.state.mode !== 'lost',
          );
        }

        const useSamThreat = Boolean(threatSam && (!threatMsl || threatSamDist <= threatMslDist * 1.35));
        const threatSamIsIr = Boolean(useSamThreat && threatSam && threatSam.spec.guidanceMode === 'ir');
        const isRadarMissileThreat = (useSamThreat && !threatSamIsIr) || (!useSamThreat && Boolean(threatMsl && threatMsl.weapon.class === 'aam-sarh'));
        const isIrThreat = threatSamIsIr || (!useSamThreat && Boolean(threatMsl && threatMsl.weapon.class === 'aam-ir'));
        const samShooterPos = isRadarMissileThreat
          ? (useSamThreat && threatSam
            ? (this.strike.ground.find((g) => g.uid === threatSam!.shooterUid)?.pos ?? null)
            : ((threatMsl?.shooterId ? this.targets.find((o) => o.id === threatMsl!.shooterId)?.entity.pos : undefined)
              ?? (threatMsl?.shooterId === PLAYER ? this.player.pos : threatMsl?.st.pos ?? null)))
          : null;
        const playerCountsAsFriendlyFighter = isBlue && playerAlive && this.playerAircraftId !== 'tsr2' && length(sub(this.player.pos, e.pos)) < 20_000;
        const friendsNear = 1 + (playerCountsAsFriendlyFighter ? 1 : 0) + this.targets.filter(
          (o) => o.id !== t.id && o.team === t.team && (o.fighterAi || o.fighterRole) && this.alive(o) && length(sub(o.entity.pos, e.pos)) < 20_000,
        ).length;
        const matePos = mate && chosenId && mateTargetId === chosenId ? mate.entity.pos : null;
        const pairSupport = !isBlue && Boolean(matePos && length(sub(tgtPos, matePos)) < length(sub(tgtPos, e.pos)) - 500);
        // Counted out in an exercise, he goes home in the same way.
        const mortal = Boolean(t.damage?.crippled || t.calledDead);
        const baseAvail = aiWeaponAvailability(spec, t.damage);
        // A mortally damaged aircraft is only trying to get away.
        const weaponAvail = mortal && baseAvail ? { ...baseAvail, irOperable: false, bvrOperable: false, gunOperable: false } : baseAvail;
        const hasFlares = carriesDecoy(this.cm, t.id, 'flare') && countermeasuresLeftOf(this.cm, t.id).flare > 0;
        const bvrWeaponSpec = t.fighterAi.spec.bvrWeaponId ? (this.hostileWeapons.get(t.fighterAi.spec.bvrWeaponId) ?? null) : null;
        const irWeaponSpec = this.hostileWeapons.get(t.fighterAi.salvoWeaponId ?? t.fighterAi.spec.missileWeaponId) ?? null;
        this.syncFighterStores(t.fighterAi);
        const aiOut = stepFighterAi(t.fighterAi, {
          sweepToward,
          spikeFrom,
          playerBvrArmed: tgtBvrArmed,
          playerDogfighter: tgtDogfighter,
          dt,
          hostilitiesOpen: this.hostilitiesOpen,
          playerPos: tgtPos,
          playerVel: tgtVel,
          playerInReheat: tgtReheat,
          playerIrScale: tgtIrScale,
          playerAlive: tgtAlive,
          hasHostileTarget: Boolean(chosenId),
          playerRcsM2: tgtRcsM2,
          playerEcmDb: tgtEcmDb,
          carrierPos: kiev ? kiev.pos : null,
          escortAnchorPos: isBlue && t.fighterAi.escortPlayer && playerAlive ? this.player.pos : null,
          escortAnchorVel: isBlue && t.fighterAi.escortPlayer && playerAlive ? this.player.vel : null,
          slot: t.fighterAi.escortPlayer ? this.escortSlot(t) : pairRole === 'wing' ? 1 : 0,
          homeTrip: this.homeFuel(t, kiev ? kiev.pos : null),
          gciVector,
          sarhMissileInFlight,
          missileThreatClosing: Boolean(threatMsl || threatSam),
          missileThreatPos: useSamThreat ? threatSam!.st.pos : threatMsl ? threatMsl.st.pos : null,
          missileThreatVel: useSamThreat ? threatSam!.st.vel : threatMsl ? threatMsl.st.vel : null,
          missileThreatIsIr: isIrThreat,
          missileAlreadyReacted: Boolean(threatMsl || threatSam),
          missileThreatIsSam: isRadarMissileThreat,
          samEmitterPos: samShooterPos,
          samThreatZones: enemySamZones,
          aaaThreatPos: this.aiAaaThreats.get(t.id)?.find((a) => a.underFire)?.sourcePos ?? null,
          odds: { enemies: knownFighters, friends: friendsNear },
          pairSupport,
          pairRole,
          matePos: mate?.entity.pos ?? null,
          mateMode: mate?.fighterAi?.mode ?? null,
          mateDefensive: mate?.fighterAi?.mode === 'defensive',
          mateSpiked,
          mateDragging: Boolean(mate?.fighterAi && (mate.fighterAi.dragS ?? 0) > 0),
          bvrWeaponSpec,
          irWeaponSpec,
          playerContrail: tgtContrail,
          visibilityFrac,
          irVisibilityFrac,
          acquired: tgtAcquired,
          playerVisualAreaM2: tgtVisualAreaM2,
          sunDir: this.b.env.sunDir,
          playerRadarEmitting: tgtRadarEmitting,
          playerRadarLockingMe: tgtRadarLockingMe,
          playerFwd: tgtFwd,
          irSeekerReady,
          friendlyInFireCone,
          alliedMissileClosing,
          airframeFx: t.fx,
          weaponAvail,
          crippled: mortal,
          hasFlares,
          jammers: isBlue ? redJammers : undefined,
          los: this.b.env.los,
          groundAt: this.groundAt,
          air: this.b.env.air,
          decoys: this.b.decoys,
          fighterQ: e.q,
          skill: isBlue ? 1.0 : this.enemySkill,
        });
        // Rate-limited terminal/midgame defensive countermeasures timed by missile ttgS (prevents burning flares/chaff too early)
        if (t.fighterAi.mode === 'defensive' && (threatMsl || threatSam)) {
          const threatPos = useSamThreat ? threatSam!.st.pos : threatMsl!.st.pos;
          const threatVel = useSamThreat ? threatSam!.st.vel : threatMsl!.st.vel;
          const ttgS = missileTtgS(threatPos, threatVel, e.pos, e.vel);
          const cmGateS = isRadarMissileThreat ? 7.0 : 4.2;
          const nextCm = t.samEvade?.nextChaffS ?? 0;
          if (ttgS <= cmGateS && this.time >= nextCm) {
            const kind: DecoyKind = isRadarMissileThreat ? 'chaff' : 'flare';
            this.dispense(t.id, kind);
            const cadenceS = isRadarMissileThreat ? (ttgS <= 3.0 ? 0.85 : 1.4) : (ttgS <= 2.2 ? 0.65 : 1.1);
            t.samEvade = {
              active: true,
              untilS: this.time + 2.0,
              emitterPos: samShooterPos ?? threatPos,
              emitterUid: threatSam?.shooterUid ?? (threatMsl?.shooterId ?? 'radar'),
              breakSign: t.fighterAi.breakSign,
              nextChaffS: this.time + cadenceS,
            };
          }
        }
        e.pos = { ...t.fighterAi.pos };
        e.vel = { ...t.fighterAi.vel };
        e.q = { ...t.fighterAi.q };
        e.mach = t.fighterAi.speedMs / atmosphere(Math.max(0, e.pos.z)).soundSpeed;
        if (t.fighterAi.crashed) {
          // The aeroplane met the ground or the sea (or broke up) on its own flight model.
          this.atc.release(t.id);
          this.recordLoss(t, 'it flew into the ground or the sea');
          this.crashTarget(t);
          continue;
        }
        // The heat it gives off follows what its engines are really doing.
        const aiThrustMean = t.fx && t.fx.thrust.length > 0 ? t.fx.thrust.reduce((a, b) => a + b, 0) / t.fx.thrust.length : 1;
        const aiBurnOk = aiThrustMean >= 0.7 && !(t.fx?.engineFire.some(Boolean));
        const af = t.fighterAi.airframe;
        e.engine = { power: af.power * aiThrustMean, reheat: aiBurnOk ? af.reheat : 0 };
        const aiOutCount = t.damage?.enginesOut.length ?? 0;
        if (aiOutCount !== (e.hotSpotsBody ? nEng - e.hotSpotsBody.length : 0)) {
          e.hotSpotsBody = hotSpots(t.data, t.damage?.enginesOut ?? []);
        }
        if (e.pos.z <= Math.max(this.groundAt(e.pos.x, e.pos.y), 0) && t.fx && (aiThrustMean <= 0 || needsLimp(t.fx))) {
          this.recordLoss(t, 'it lost control and hit the ground');
          this.crashTarget(t);
          continue;
        }

        if (isBlue && aiOut.jokerCalled && t.fighterAi.escortPlayer) {
          this.events.push({ kind: 'escortCallout', time: this.time, shooterId: t.id, shooterName: t.data.name, text: 'Joker fuel — one more fight, then home.' });
        }
        if (isBlue && aiOut.modeChanged === 'intercept' && chosenId && !(t.tallied?.id === chosenId && this.time - t.tallied.atS < TALLY_REPEAT_S)) {
          t.tallied = { id: chosenId, atS: this.time };
          const bandit = this.targets.find((o) => o.id === chosenId);
          const tgtName = bandit?.data.name ?? 'bandit';
          const nm = bandit ? Math.hypot(bandit.entity.pos.x - e.pos.x, bandit.entity.pos.y - e.pos.y) / 1852 : 0;
          // "Tally" is for what he can see. Further out he goes on the controller's word or his own radar.
          this.events.push({ kind: 'escortCallout', time: this.time, shooterId: t.id, shooterName: t.data.name, text: nm > 10 ? `Committing on ${tgtName}, ${Math.round(nm)} miles.` : `Tally ${tgtName} — diving to bounce!` });
        } else if (isBlue && aiOut.modeChanged === 'rtb' && t.fighterAi.shortOfFuel) {
          this.events.push({ kind: 'escortCallout', time: this.time, shooterId: t.id, shooterName: t.data.name, text: `Bingo fuel — breaking escort, RTB ${this.homeBase.name}!` });
        }

        if (aiOut.launchMissile && chosenId) {
          const wid = aiOut.launchWeaponId ?? t.fighterAi.spec.missileWeaponId;
          const launched = this.hostileWeapons.get(wid);
          if (launched) this.launchAiMissile(t, chosenId, launched);
          if (isBlue) {
            const wSpec = this.hostileWeapons.get(wid);
            const wName = wSpec?.name ?? wid;
            const fox = wSpec?.class === 'aam-sarh' ? 'Fox One' : 'Fox Two';
            const tgtName = this.targets.find((o) => o.id === chosenId)?.data.name ?? 'bandit';
            this.events.push({ kind: 'escortCallout', time: this.time, shooterId: t.id, shooterName: t.data.name, text: `${fox} — ${wName} away on ${tgtName}!` });
          }
        }
        if (aiOut.gunBurstStarted) {
          this.events.push({ kind: 'gunBurst', time: this.time, shooterId: t.id, shooterName: t.data.name, targetId: chosenId ?? '', isTailGun: false, durS: 0.55, pos: { ...e.pos } });
        }
        for (const sh of aiOut.fireGunShells) {
          this.shells.push({ pos: { ...sh.pos }, prevPos: { ...sh.pos }, vel: { ...sh.vel }, ageS: 0, tracer: true, incendiary: true, by: t.id });
        }
        if (t.damage && t.data.damage && stepFires(t.data.damage, t.damage, dt, this.b.rng, true)) this.startFall(t);
        continue;
      }
      // Active SAM & CW BVR A/A missile threat check against non-fighter NATO/Soviet AI (BANSHEE SEAD / Backfire / Badger / Bear)
      const onGroundBaseOps = Boolean(
        t.baseTraffic && (
          t.baseTraffic.phase === 'hold-short'
          || t.baseTraffic.phase === 'lineup'
          || t.baseTraffic.phase === 'takeoff-roll'
          || t.baseTraffic.phase === 'rollout'
          || t.baseTraffic.phase === 'turnaround'
          || t.baseTraffic.phase === 'flare'
        ),
      );
      const hasRwr = aircraftHasRwr(t.data.id);
      const seenMissiles = this.cm.get(t.id)?.seen;
      let activeSamHitThreat: HostileSamMissile | null = null;
      const enemySamPool = t.team === 'blue' ? this.samDefense.missiles : this.samDefense.friendlyMissiles;
      if (!onGroundBaseOps) {
        for (const sm of enemySamPool) {
          if (sm.done || sm.targetId !== t.id) continue;
          const rwrSamAlert = sm.spec.guidanceMode !== 'ir' && hasRwr;
          if (!rwrSamAlert && !seenMissiles?.has(sm.id)) continue;
          if (length(sub(sm.st.pos, e.pos)) < 28_000) {
            activeSamHitThreat = sm;
            break;
          }
        }
      }
      let activeRadarAaThreat: MissileInFlight | null = null;
      if (!onGroundBaseOps && !activeSamHitThreat && this.hostilitiesOpen) {
        for (const m of this.missiles) {
          if (m.done || (m.team ?? 'blue') === t.team || m.seeker.targetId !== t.id) continue;
          const d = length(sub(m.st.pos, e.pos));
          const heavyNoJink = Boolean((t.data.airframe ?? registeredAircraftSpec(t.data.id))?.role?.heavyNoJink);
          const triggerSarh = m.weapon.class === 'aam-sarh' && d < 24_000 && (hasRwr || Boolean(seenMissiles?.has(m.id)));
          const triggerSpottedIr = !heavyNoJink && m.weapon.class === 'aam-ir' && d < 8_000 && Boolean(seenMissiles?.has(m.id));
          if (triggerSarh || triggerSpottedIr) {
            activeRadarAaThreat = m;
            break;
          }
        }
      }
      const enemySamZones = t.team === 'blue' ? blueEnemySamZones : redEnemySamZones;
      const samLockZone = hasRwr ? enemySamZones.find((z) => z.lockingTargetId === t.id) : undefined;
      const aaaCue = this.aiAaaThreats.get(t.id)?.find((a) => a.underFire) ?? null;

      if (activeSamHitThreat) {
        const shooter = this.strike.ground.find((g) => g.uid === activeSamHitThreat!.shooterUid);
        const breakSign: 1 | -1 = t.samEvade?.breakSign ?? (t.id.charCodeAt(t.id.length - 1) % 2 === 0 ? 1 : -1);
        t.samEvade = {
          active: true,
          untilS: this.time + 8.0,
          emitterPos: shooter ? { ...shooter.pos } : { ...activeSamHitThreat.st.pos },
          emitterUid: activeSamHitThreat.shooterUid,
          breakSign,
          nextChaffS: t.samEvade?.nextChaffS ?? this.time,
          kind: activeSamHitThreat.spec.guidanceMode === 'ir' ? 'ir' : 'radar',
        };
      } else if (activeRadarAaThreat) {
        const shooterPos = activeRadarAaThreat.shooterId === PLAYER
          ? this.player.pos
          : (activeRadarAaThreat.shooterId ? this.targets.find((o) => o.id === activeRadarAaThreat!.shooterId)?.entity.pos : undefined)
            ?? activeRadarAaThreat.st.pos;
        const breakSign: 1 | -1 = t.samEvade?.breakSign ?? (t.id.charCodeAt(t.id.length - 1) % 2 === 0 ? 1 : -1);
        t.samEvade = {
          active: true,
          untilS: this.time + 6.5,
          emitterPos: { ...shooterPos },
          emitterUid: activeRadarAaThreat.shooterId ?? 'radar-aa',
          breakSign,
          nextChaffS: t.samEvade?.nextChaffS ?? this.time,
          kind: activeRadarAaThreat.weapon.class === 'aam-ir' ? 'ir' : 'radar',
        };
      } else if (samLockZone && !onGroundBaseOps && !(t.sead && t.sead.alarmsLeft > 0) && !t.cas) {
        const breakSign: 1 | -1 = t.samEvade?.breakSign ?? (t.id.charCodeAt(t.id.length - 1) % 2 === 0 ? 1 : -1);
        t.samEvade = {
          active: true,
          untilS: this.time + 5.0,
          emitterPos: { ...samLockZone.pos },
          emitterUid: samLockZone.uid,
          breakSign,
          nextChaffS: t.samEvade?.nextChaffS ?? this.time,
          kind: 'radar',
        };
      } else if (aaaCue && !onGroundBaseOps && !t.cas && !t.sead && !(t.data.airframe ?? registeredAircraftSpec(t.data.id))?.role?.heavyNoJink) {
        const breakSign: 1 | -1 = t.samEvade?.breakSign ?? (t.id.charCodeAt(t.id.length - 1) % 2 === 0 ? 1 : -1);
        t.samEvade = {
          active: true,
          untilS: this.time + 4.0,
          emitterPos: { ...aaaCue.sourcePos },
          emitterUid: aaaCue.sourceUid,
          breakSign,
          nextChaffS: t.samEvade?.nextChaffS ?? this.time,
          kind: 'ir',
        };
      }

      // Damaged/lost engines reduce cruise speed and output thrust proportionally.
      const out = t.damage?.enginesOut.length ?? 0;
      const engines = Math.max(1, t.data.enginesM?.length ?? 1);
      const meanThrust = t.fx && t.fx.thrust.length > 0 ? t.fx.thrust.reduce((a, b) => a + b, 0) / t.fx.thrust.length : Math.max(0, 1 - out / engines);
      const kias = t.kias * Math.max(0.5, 0.72 + 0.28 * meanThrust);
      const tas = tasFromKias(kias, t.track.z);
      t.s = (t.s + tas * dt) % trackLength(t.track);
      const st = racetrackState(t.track, t.s, tas);
      const ownSpec = t.data.airframe ?? registeredAircraftSpec(t.data.id);
      const rotor = ownSpec && isHelicopter(ownSpec) ? ownSpec : null;
      const trackDisplacement = length(sub(st.pos, e.pos));

      if (t.samEvade?.active && this.time <= t.samEvade.untilS) {
        // Defensive maneuver: beam 90 deg perpendicular to threat, descend, jam vs radar, and dispense flares vs IR or chaff vs radar
        const id = t.data.id;
        const isIrEvade = t.samEvade.kind === 'ir';
        const selfEcmDb = isIrEvade ? 0 : (t.data.airframe?.avionics?.jammerDb ?? ((id === 'tu-22m3' || id === 'tu-16k' || id === 'tu-95') ? 7 : 0));
        if (selfEcmDb > 0) e.ecmDb = Math.max(e.ecmDb ?? 0, selfEcmDb);
        if (this.time >= t.samEvade.nextChaffS) {
          t.samEvade.nextChaffS = this.time + 1.8;
          this.dispense(t.id, isIrEvade ? 'flare' : 'chaff');
        }
        if (rotor) {
          // Side on to it, down to the ground, as fast as he goes.
          const beam = Math.atan2(t.samEvade.emitterPos.x - e.pos.x, t.samEvade.emitterPos.y - e.pos.y) + t.samEvade.breakSign * (Math.PI * 0.5);
          this.flyHelo(t, rotor, { goal: { x: e.pos.x + Math.sin(beam) * 4000, y: e.pos.y + Math.cos(beam) * 4000, z: 0 }, speedMs: 90, clearM: 25, hug: true, hard: true }, dt);
        } else {
        const isTacticalStrike = id === 'tsr2' || id === 'su-25';
        const maxTurnDegS = isTacticalStrike ? 16 : 8;
        const maxSinkMs = isTacticalStrike ? 45 : 22;
        const evadeMult = isTacticalStrike ? 1.15 : 1.06;
        const evVec = sub(t.samEvade.emitterPos, e.pos);
        const emitterHdg = Math.atan2(evVec.x, evVec.y);
        const beamHdg = emitterHdg + t.samEvade.breakSign * (Math.PI * 0.5);
        const localGnd = Math.max(this.groundAt(e.pos.x, e.pos.y), 0);
        const peakGnd = sampleAheadTerrain(this.groundAt, e.pos, e.vel);
        const targetAlt = Math.max(peakGnd + 130, localGnd + 110, Math.min(e.pos.z - maxSinkMs * dt, localGnd + (isTacticalStrike ? 220 : 320)));
        const curHdg = Math.atan2(e.vel.x, e.vel.y);
        const newHdg = this.turnScripted(t, ownSpec, curHdg, beamHdg, maxTurnDegS, dt);
        const dz = Math.max(-maxSinkMs, Math.min(35, (targetAlt - e.pos.z) / Math.max(dt, 1e-3)));
        const evadeTas = tas * evadeMult;
        const horizSpd = Math.sqrt(Math.max(400, evadeTas * evadeTas - dz * dz));
        e.vel = { x: Math.sin(newHdg) * horizSpd, y: Math.cos(newHdg) * horizSpd, z: dz };
        e.pos = add(e.pos, scale(e.vel, dt));
        const nextEvGnd = Math.max(this.groundAt(e.pos.x, e.pos.y), 0);
        if (meanThrust > 0) e.pos.z = Math.max(nextEvGnd + 65, e.pos.z);
        e.q = attitudeFromEuler(newHdg, Math.atan2(dz, horizSpd), t.rollRad ?? 0);
        e.mach = evadeTas / atmosphere(Math.max(0, e.pos.z)).soundSpeed;
        const evReheat = id === 'tsr2' ? 0.85 : id === 'tu-22m3' ? 0.6 : 0;
        e.engine = { power: Math.min(1, t.data.power.power * 1.2 * meanThrust), reheat: evReheat };
        }
      } else {
        if (t.samEvade?.active) {
          t.samEvade.active = false;
          e.ecmDb = 0;
        } else if (t.samEvade?.emitterUid === 'backfire-dash' && this.time > t.samEvade.untilS) {
          t.samEvade.emitterUid = '';
          e.ecmDb = 0;
        }
        // 1) High-value AWACS / Maritime Patrol retrograde: NATO E-3A (<68 km) & P-3C (<45 km) pull west;
        //    Soviet A-50 Mainstay (<72 km from opposing fighters) pulls east toward Kola!
        const tRole = (t.data.airframe ?? registeredAircraftSpec(t.data.id))?.role;
        const isAwacs = t.team === 'blue' && tRole?.category === 'awacs';
        const isRedAwacs = t.team === 'red' && tRole?.category === 'awacs';
        const retroM = tRole?.hvaRetrogradeM ?? (isRedAwacs ? 72_000 : isAwacs ? 68_000 : 0);
        let forceAbortDir: number | null = null;
        let forceAbortSpeedMult = isAwacs ? 1.08 : 0.96;
        let forceAbortReheat = 0;
        if (retroM > 0) {
          const triggerR = retroM;
          const wasRetro = t.samEvade?.emitterUid === 'hva-retro';
          const hystM = wasRetro ? 17_000 : 0;
          // It judges each fighter by what that fighter could do (missile reach plus the ground it covers while this slow aircraft
          // turns away), and only by fighters its own radar could see.
          const seen = (id: string, p: Vec3) => this.radarSight(`${t.id}>${id}`, e.pos, p);
          const threatNear = (f: CombatTarget) => {
            if (!this.alive(f) || (!f.fighterAi && !f.fighterRole)) return false;
            const armed = f.fighterAi ? (f.fighterAi.missilesLeft > 0 || f.fighterAi.bvrMissilesLeft > 0) : true;
            const effTriggerR = f.fighterAi
              ? (armed ? Math.max(triggerR, (f.fighterAi.spec.bvrMaxRangeM ?? 8_000) + 27_000) : Math.min(triggerR, 15_000))
              : triggerR;
            return length(sub(f.entity.pos, e.pos)) < effTriggerR + hystM && seen(f.id, f.entity.pos);
          };
          const fighterNear = isRedAwacs
            ? (this.targets.some((bf) => bf.team === 'blue' && threatNear(bf))
              || (this.playerLive
                && length(sub(this.player.pos, e.pos)) < triggerR + hystM && seen(PLAYER, this.player.pos)))
            : this.targets.some((rf) => rf.team === 'red' && threatNear(rf));
          if (fighterNear) {
            forceAbortDir = isRedAwacs ? Math.PI * 0.5 : -Math.PI * 0.5;
            t.samEvade = { active: false, untilS: this.time + 2, emitterPos: e.pos, emitterUid: 'hva-retro', breakSign: 1, nextChaffS: this.time + 10 };
          } else if (wasRetro && t.samEvade) {
            t.samEvade.emitterUid = '';
          }
        }
        // 1b) Supersonic Tu-22M3 Backfire & Airlifter fighter-bounce survival escape
        if (forceAbortDir === null && this.hostilitiesOpen && !onGroundBaseOps && !t.cas && !t.sead) {
          const isBackfire = tRole?.category === 'supersonic-bomber';
          const isAirlifter = tRole?.category === 'transport' || tRole?.category === 'turboprop-transport';
          if (isBackfire) {
            const airThreat = this.detectNonFighterAirThreat(t, hasRwr, 22_000);
            const holdDash = t.samEvade?.emitterUid === 'backfire-dash' && this.time <= t.samEvade.untilS;
            if ((airThreat && airThreat.rangeM <= 22_000) || holdDash) {
              forceAbortDir = Math.PI * 0.5;
              forceAbortSpeedMult = 1.42;
              forceAbortReheat = 0.9;
              e.ecmDb = Math.max(e.ecmDb ?? 0, 7);
              if (airThreat) {
                t.samEvade = {
                  active: false,
                  untilS: this.time + 10,
                  emitterPos: airThreat.pos,
                  emitterUid: 'backfire-dash',
                  breakSign: 1,
                  nextChaffS: t.samEvade?.nextChaffS ?? this.time,
                };
              }
            }
          } else if (isAirlifter && e.pos.z - Math.max(0, this.groundAt(e.pos.x, e.pos.y)) > 200) {
            const airThreat = this.detectNonFighterAirThreat(t, hasRwr, 16_000);
            const holdAbort = t.samEvade?.emitterUid === 'airlifter-abort' && this.time <= t.samEvade.untilS;
            if ((airThreat && airThreat.rangeM <= 16_000) || holdAbort) {
              if (t.baseTraffic) {
                this.atc.release(t.id);
                t.baseTraffic = null;
              }
              forceAbortDir = t.team === 'red' ? Math.PI * 0.5 : -Math.PI * 0.5;
              forceAbortSpeedMult = 1.05;
              if (airThreat) {
                const nextCm = t.samEvade?.emitterUid === 'airlifter-abort' ? t.samEvade.nextChaffS : this.time;
                t.samEvade = {
                  active: false,
                  untilS: this.time + 8,
                  emitterPos: airThreat.pos,
                  emitterUid: 'airlifter-abort',
                  breakSign: 1,
                  nextChaffS: nextCm,
                };
              }
              if (t.samEvade && this.time >= t.samEvade.nextChaffS) {
                t.samEvade.nextChaffS = this.time + 2.0;
                if (carriesDecoy(this.cm, t.id, 'chaff')) this.dispense(t.id, 'chaff');
                if (carriesDecoy(this.cm, t.id, 'flare')) this.dispense(t.id, 'flare');
              }
            }
          }
        }
        // 2) Crippled non-fighter abort & RTB when >= 50% engines are knocked out (keeps 1-out-of-4 Tu-95 test intact while aborting crippled jets!)
        if (forceAbortDir === null && out >= Math.max(1, Math.ceil(engines * 0.5))) {
          forceAbortDir = t.team === 'red' ? Math.PI * 0.5 : -Math.PI * 0.5;
          forceAbortSpeedMult = 0.96;
          forceAbortReheat = 0;
        }

        if (forceAbortDir !== null) {
          if (t.baseTraffic) {
            this.atc.release(t.id);
            t.baseTraffic = null;
          }
          const curHdg = Math.atan2(e.vel.x, e.vel.y);
          const newHdg = this.turnScripted(t, ownSpec, curHdg, forceAbortDir, 10, dt);
          const spd = tas * forceAbortSpeedMult;
          const peakGnd = sampleAheadTerrain(this.groundAt, e.pos, e.vel);
          const wantAbortZ = Math.max(e.pos.z, peakGnd + 240);
          const dz = meanThrust > 0 ? Math.max(-12, Math.min(28, (wantAbortZ - e.pos.z) * 0.45)) : -10;
          const hSpd = Math.sqrt(Math.max(400, spd * spd - dz * dz));
          e.vel = { x: Math.sin(newHdg) * hSpd, y: Math.cos(newHdg) * hSpd, z: dz };
          e.pos = add(e.pos, scale(e.vel, dt));
          if (meanThrust > 0) e.pos.z = Math.max(Math.max(0, this.groundAt(e.pos.x, e.pos.y)) + 65, e.pos.z);
          e.q = attitudeFromEuler(newHdg, Math.atan2(dz, hSpd), t.rollRad ?? 0);
          e.mach = spd / atmosphere(Math.max(0, e.pos.z)).soundSpeed;
          e.engine = { power: Math.min(1, t.data.power.power * meanThrust * 1.15), reheat: forceAbortReheat * meanThrust };
        } else {
          let handledByBaseOps = false;
          if (t.baseTraffic) {
            const bt = t.baseTraffic;
            const rwMidX = bt.rw.x0 + bt.rw.ux * (bt.rw.length * 0.5);
            const rwMidY = bt.rw.y0 + bt.rw.uy * (bt.rw.length * 0.5);
            const runwayCratered = this.strike.ground.some(
              (g) => g.destroyed && g.type.kind === 'runway' && Math.hypot(g.pos.x - rwMidX, g.pos.y - rwMidY) <= 2_500,
            );
            const res = stepAiBaseTraffic(bt, { pos: e.pos, vel: e.vel }, {
              atc: this.atc,
              actorId: t.id,
              timeS: this.time,
              dt,
              groundAt: this.groundAt,
              viewerPos: this.player.pos,
              extraTrafficPos: this.player.pos,
              runwayCratered,
              helo: rotor ? { ...this.heloNow(t, rotor), rotor: rotorOf(rotor) } : undefined,
              farOut: Boolean(t.tanks?.goingHome) && Math.hypot(e.pos.x - rwMidX, e.pos.y - rwMidY) > 25_000 * bt.circuit,
            });
            if (res.active) {
              handledByBaseOps = true;
              e.pos = res.pos;
              e.vel = res.vel;
              e.q = res.q;
              e.mach = length(res.vel) / atmosphere(Math.max(0, res.pos.z)).soundSpeed;
              e.engine = { power: res.power * meanThrust, reheat: res.reheat };
              if (res.atcNotice) {
                this.events.push({
                  kind: 'aiApproach',
                  time: this.time,
                  targetId: t.id,
                  name: t.data.name,
                  team: t.team,
                  airfieldId: bt.ref.airfieldId,
                  airfieldName: bt.ref.name,
                  runwayId: bt.runwayId,
                  phase: res.atcNotice,
                });
              }
              if (res.takeoffNow) {
                this.events.push({
                  kind: 'aiTakeoff',
                  time: this.time,
                  targetId: t.id,
                  name: t.data.name,
                  team: t.team,
                  airfieldId: bt.ref.airfieldId,
                  airfieldName: bt.ref.name,
                  runwayId: bt.runwayId,
                  isQra: false,
                });
              }
              if (res.landedNow) {
                this.events.push({
                  kind: 'aiLanded',
                  time: this.time,
                  targetId: t.id,
                  name: t.data.name,
                  team: t.team,
                  airfieldId: bt.ref.airfieldId,
                  airfieldName: bt.ref.name,
                });
              }
            }
          }
          let handledCas = false;
          if (!handledByBaseOps && t.cas && !t.cas.rtbHandedOff && this.hostilitiesOpen) {
            const casBombWid = casBombWeaponId(t.cas);
            const casBombSpec = casBombWid ? this.hostileWeapons.get(casBombWid) : undefined;
            const dmgParts = t.damage?.parts ? Object.values(t.damage.parts) : [];
            const totalMaxHp = dmgParts.reduce((s, p) => s + p.maxHp, 0);
            const totalLostHp = dmgParts.reduce((s, p) => s + Math.max(0, p.maxHp - p.hp), 0);
            const hpLossFrac = totalMaxHp > 0 ? totalLostHp / totalMaxHp : 0;
            const brokenFrac = dmgParts.length > 0 ? dmgParts.filter((p) => p.destroyed).length / dmgParts.length : 0;
            const damageFrac = t.damage ? Math.min(1, t.damage.crippled ? 1 : Math.max(hpLossFrac, brokenFrac)) : 0;
            const casRes = stepAiCas(t.cas, { pos: e.pos, vel: e.vel }, {
              team: t.team,
              anchorPos: { x: t.track.px, y: t.track.py },
              ground: this.strike.ground,
              dt,
              groundAt: this.groundAt,
              rng: this.b.rng,
              hostilitiesOpen: this.hostilitiesOpen,
              bombForecast: casBombSpec ? (pos, vel) => this.strike.forecastFrom(casBombSpec, pos, vel) : undefined,
              helo: rotor ? this.heloNow(t, rotor) : undefined,
              threats: {
                samZones: enemySamZones,
                samLockPos: samLockZone?.pos ?? null,
                airThreat: this.detectNonFighterAirThreat(t, hasRwr, t.cas.role === 'gunship' ? 8_500 : 12_000),
                aaaThreat: aaaCue ? { pos: aaaCue.sourcePos, rangeM: aaaCue.rangeM, underFire: aaaCue.underFire } : null,
                damageFrac,
                fuel: !t.tanks || !t.tanks.bingoKg ? null : t.tanks.fuelKg < t.tanks.bingoKg ? 'bingo' : t.tanks.fuelKg < t.tanks.bingoKg + t.tanks.burnKgS * CAS_PASS_S ? 'joker' : null,
              },
            });
            if (casRes.active) {
              handledCas = true;
              e.pos = casRes.pos;
              e.vel = casRes.vel;
              e.q = casRes.q;
              e.mach = length(casRes.vel) / atmosphere(Math.max(0, casRes.pos.z)).soundSpeed;
              e.engine = { power: casRes.power * meanThrust, reheat: casRes.reheat * meanThrust };
              e.ecmDb = casRes.ecmActive ? (t.data.airframe?.avionics?.jammerDb ?? 10) : 0;
              if (casRes.dispenseDecoy) this.dispense(t.id, casRes.dispenseDecoy);
              if (casRes.dropBombs) {
                for (const drop of casRes.dropBombs) {
                  const wSpec = this.hostileWeapons.get(drop.weaponId);
                  if (wSpec) this.strike.dropFrom(wSpec, drop.pos, drop.vel, t.id, drop.aimUid, drop.fuze);
                }
              }
              if (casRes.fireShells) {
                for (const sh of casRes.fireShells) {
                  sh.by = t.id;
                  this.shells.push(sh);
                }
              }
              if (casRes.attack) {
                const att = casRes.attack;
                this.events.push({
                  kind: 'aiCasAttack',
                  time: this.time,
                  attackerId: t.id,
                  attackerName: t.data.name,
                  team: t.team,
                  targetUid: att.targetUid,
                  targetName: att.targetName,
                  weaponLabel: att.weaponLabel,
                  originPos: att.originPos,
                  impactPos: att.impactPos,
                  damageAdded: att.damageAdded,
                  destroyedNow: att.destroyedNow,
                  ...(att.physicalOrdnance ? { physicalOrdnance: true } : {}),
                });
                if (att.destroyedNow) {
                  const victim = this.strike.ground.find((g) => g.uid === att.targetUid);
                  this.events.push({
                    kind: 'groundKill',
                    time: this.time,
                    uid: att.targetUid,
                    name: att.targetName,
                    pos: { ...att.impactPos },
                    burns: Boolean(victim?.type.burns),
                    byId: t.id,
                  });
                }
              }
            }
            if (casRes.rtbReady && !this.strike.bombs.some((b) => b.ownerId === t.id)) {
              t.cas.rtbHandedOff = true;
              this.flyHome(t);
            }
          }
          let handledSead = false;
          if (!handledByBaseOps && !handledCas && t.sead && !t.sead.rtbHandedOff && this.hostilitiesOpen) {
            const activeArmTargetUids = new Set<string>();
            for (const m of this.missiles) {
              if (!m.done && m.weapon.class === 'agm-arm' && m.groundTargetUid) activeArmTargetUids.add(m.groundTargetUid);
            }
            if (t.tanks && t.tanks.fuelKg < t.tanks.bingoKg && t.sead.phase !== 'egress') t.sead.phase = 'egress';
            const seadRes = stepAiSead(t.sead, { pos: e.pos, vel: e.vel }, {
              ground: this.strike.ground,
              isGroundSuppressed: (uid) => this.samDefense.isSuppressed(uid, this.time),
              activeArmTargetUids,
              dt,
              groundAt: this.groundAt,
              hostilitiesOpen: this.hostilitiesOpen,
              threats: {
                samZones: enemySamZones,
                samLock: samLockZone ? { uid: samLockZone.uid, pos: samLockZone.pos } : null,
                airThreat: this.detectNonFighterAirThreat(t, hasRwr, 15_500),
                aaaThreat: aaaCue ? { pos: aaaCue.sourcePos, rangeM: aaaCue.rangeM, underFire: aaaCue.underFire } : null,
              },
            });
            if (seadRes.active) {
              handledSead = true;
              e.pos = seadRes.pos;
              e.vel = seadRes.vel;
              e.q = seadRes.q;
              e.mach = length(seadRes.vel) / atmosphere(Math.max(0, seadRes.pos.z)).soundSpeed;
              e.engine = { power: seadRes.power * meanThrust, reheat: seadRes.reheat * meanThrust };
              e.ecmDb = seadRes.ecmActive ? (t.data.airframe?.avionics?.jammerDb ?? 10) : 0;
              if (seadRes.dispenseDecoy) this.dispense(t.id, seadRes.dispenseDecoy);
              if (seadRes.launchAlarm) {
                const alarmSpec = this.hostileWeapons.get(standardLoads().antiRadiation);
                if (alarmSpec) this.launchAgFrom(t.id, alarmSpec, seadRes.launchAlarm.targetUid);
              }
              if (seadRes.arrivedHome) {
                t.sead.rtbHandedOff = true;
                this.flyHome(t);
              }
            }
          }
          if (!handledByBaseOps && !handledCas && !handledSead) {
            const zones = enemySamZones;
            const lookAheadGoal = zones.length > 0 && trackDisplacement <= 200
              ? racetrackState(t.track, (t.s + 18_000) % trackLength(t.track), tas).pos
              : st.pos;
            const goal = zones.length > 0
              ? avoidSamThreatRings(e.pos, lookAheadGoal, zones, this.groundAt, { bufferM: 3_500, headingRad: Math.atan2(e.vel.x, e.vel.y) })
              : { ...st.pos };
            const peakGnd = sampleAheadTerrain(this.groundAt, e.pos, e.vel);
            const trackGnd = Math.max(0, this.groundAt(st.pos.x, st.pos.y));
            const terrainNeedZ = Math.max(trackGnd, peakGnd) + 180;
            const terrainClimbNeeded = st.pos.z < terrainNeedZ || e.pos.z < terrainNeedZ;
            if (terrainClimbNeeded) {
              goal.z = Math.max(goal.z, Math.max(trackGnd, peakGnd) + 220);
            }
            const deflected = (zones.length > 0 && (
              Math.hypot(goal.x - lookAheadGoal.x, goal.y - lookAheadGoal.y) > 50
              || Math.abs(goal.z - lookAheadGoal.z) > 25
            )) || terrainClimbNeeded;
            if (rotor) {
              // He makes for a point some way ahead on his track, a little faster when he has fallen behind.
              const far = racetrackState(t.track, (t.s + tas * 9) % trackLength(t.track), tas).pos;
              const aim = trackDisplacement > 1500 || deflected ? goal : far;
              const back = (far.x - e.pos.x) * st.vel.x + (far.y - e.pos.y) * st.vel.y;
              const catchUp = trackDisplacement > 1500 ? 1.15 : clamp(back / (tas * Math.max(1, length(st.vel)) * 9), 0.6, 1.2);
              this.flyHelo(t, rotor, { goal: { ...aim, z: goal.z }, speedMs: tas * catchUp, clearM: 60 }, dt);
            } else if (deflected || trackDisplacement > 200) {
              const toGoal = sub(goal, e.pos);
              const distGoal = length(toGoal);
              if (distGoal <= tas * dt * 1.5 && !deflected) {
                e.pos = st.pos;
                e.vel = st.vel;
                e.q = st.q;
                e.mach = tas / atmosphere(t.track.z).soundSpeed;
                e.engine = { power: t.data.power.power * meanThrust, reheat: 0 };
              } else {
                const wantHdg = Math.atan2(toGoal.x, toGoal.y);
                const curHdg = Math.atan2(e.vel.x, e.vel.y);
                const newHdg = this.turnScripted(t, ownSpec, curHdg, wantHdg, 12, dt);
                const dz = Math.max(-28, Math.min(34, (goal.z - e.pos.z) * 0.55));
                const horizSpd = Math.sqrt(Math.max(400, tas * tas - dz * dz));
                e.vel = { x: Math.sin(newHdg) * horizSpd, y: Math.cos(newHdg) * horizSpd, z: dz };
                e.pos = add(e.pos, scale(e.vel, dt));
                if (meanThrust > 0) e.pos.z = Math.max(Math.max(0, this.groundAt(e.pos.x, e.pos.y)) + 65, e.pos.z);
                e.q = attitudeFromEuler(newHdg, Math.atan2(dz, horizSpd), t.rollRad ?? 0);
                e.mach = tas / atmosphere(Math.max(0, e.pos.z)).soundSpeed;
                e.engine = { power: t.data.power.power * meanThrust, reheat: 0 };
              }
            } else {
              e.pos = st.pos;
              if (meanThrust > 0) e.pos.z = Math.max(trackGnd + 65, e.pos.z);
              e.vel = st.vel;
              e.q = st.q;
              e.mach = tas / atmosphere(t.track.z).soundSpeed;
              e.engine = { power: t.data.power.power * meanThrust, reheat: 0 };
            }
          }
        }
      }
      // A stopped engine is no longer a hot spot for a heat-seeker to steer for.
      if (out !== (e.hotSpotsBody ? engines - e.hotSpotsBody.length : 0)) e.hotSpotsBody = hotSpots(t.data, t.damage?.enginesOut ?? []);
      if (t.damage && t.data.damage && stepFires(t.data.damage, t.damage, dt, this.b.rng, true)) this.startFall(t);
      if (t.tanks && !t.fall && this.stepTanks(t, t.tanks, dt)) this.startFall(t, 'it ran out of fuel');
    }
  }

  /** A target reaches the ground (falling wreck or out of control): it is down, there is a crash, it leaves the battlespace. */
  private crashTarget(t: CombatTarget): void {
    const e = t.entity;
    t.down = true;
    t.takeoff = null;
    t.baseTraffic = null;
    t.cas = null;
    t.sead = null;
    this.atc.release(t.id);
    e.pos.z = Math.max(this.groundAt(e.pos.x, e.pos.y), 0);
    this.events.push({ kind: 'crash', time: this.time, targetId: t.id, targetName: t.data.name, pos: { ...e.pos } });
    this.b.remove(t.id);
    if (this.designatedId === t.id) this.designatedId = null;
  }

  private startFall(t: CombatTarget, cause?: string): void {
    if (t.fall) return;
    if (this.paper && cause === undefined) return this.callDead(t);
    t.takeoff = null;
    t.baseTraffic = null;
    t.cas = null;
    t.sead = null;
    this.atc.release(t.id);
    t.fall = { vel: { ...t.entity.vel }, rollRad: 0, rollRateRadS: (this.b.rng.chance(0.5) ? 1 : -1) * (0.15 + 0.5 * this.b.rng.next()), timeS: 0 };
    this.recordLoss(t, cause ?? t.damage?.cause ?? 'destroyed');
    if (this.designatedId === t.id) this.designatedId = null;
    // Welded-wing Soviet pair disruption: when a Soviet flight lead is splashed, its wingman briefly loses SA!
    for (const w of this.targets) {
      if (w.elementLeadId === t.id && this.alive(w) && w.fighterAi) {
        w.fighterAi.disorientedS = Math.max(w.fighterAi.disorientedS, 3.5);
      }
    }
  }

  // ---- Guns (build D1) ----

  /** Hold or release the player's 20mm Vulcan gunpod trigger (Space). */
  setGunTrigger(held: boolean): void {
    this.playerGunTrigger = held && !this.playerOut;
  }

  /** Every gunner decides whether to fire; every shell flies a step and may hit the jet or hostile targets. */
  private stepGuns(dt: number): void {
    const gunRuntime: PlayerGunRuntime = {
      trigger: this.playerGunTrigger,
      rounds: this.playerGunRounds,
      firing: this.playerGunFiring,
      acc: this.playerGunAcc,
      caliberMm: this.playerGunCaliberMm,
      name: this.playerGunName,
      muzzleMs: this.playerGunMuzzleMs,
      stepS: this.playerGunStepS,
      roundsPerBurst: this.playerGunRoundsPerBurst,
      damage: this.playerGunDamage,
      muzzleSideM: this.playerGunMuzzleSideM,
      dispersionRad: this.playerGunDispersionRad,
      gunInop: Boolean(this.playerDamage?.gunInop),
    };
    stepCombatGuns({
      dt,
      time: this.time,
      player: this.player,
      playerPrev: this.playerPrev,
      playerSpec: this.playerSpec,
      playerDamage: this.playerOut ? null : this.struck,
      playerGun: gunRuntime,
      targets: this.targets,
      shells: this.shells,
      strike: this.strike,
      b: this.b,
      events: this.events,
      groundAt: this.groundAt,
      windAt: this.windAt,
      deltaT: this.deltaT,
      hitTargetPart: (idx, partId, pts, inc, byPlayer = true, byId) => { this.hitTargetPart(idx, partId, pts, inc, byPlayer, byId); },
      hitPlayerParts: (parts, byId, opts) => {
        const struck = this.hitPlayerParts(parts, byId, opts);
        const shooter = this.targets.find((t) => t.id === byId);
        const travel = opts?.localDir ? qRotate(this.player.q, opts.localDir) : null;
        this.noteBlow('gun', shooter ? 'cannon' : byId, struck, travel ? cameFrom(travel) : sub(shooter?.entity.pos ?? this.player.pos, this.player.pos), { from: shooter?.data.name ?? null });
      },
    });
    this.playerGunRounds = gunRuntime.rounds;
    this.playerGunFiring = gunRuntime.firing;
    this.playerGunAcc = gunRuntime.acc;
  }

  // ---- Choosing a weapon and a target ----

  /** Whether `id` matches the local player pilot id. */
  isLocalPilot(id: string | null | undefined): boolean {
    return id === this.localPilotId;
  }

  /** All live piloted entity IDs in the engagement (local player + externally piloted wingmen/remote peers). */
  pilotedIds(): string[] {
    const out = [this.localPilotId];
    for (const t of this.targets) {
      if (t.externalPilot && !t.down) out.push(t.id);
    }
    return out;
  }

  /** Air-to-air missiles still on the jet (IR Sidewinders and SARH Sky Flash), excluding damaged stations. */
  airToAir(): Array<{ id: string; name: string; count: number }> {
    return listAirToAirStores(this.stores, this.playerDamage);
  }

  /** Standoff air-to-surface missiles still on the jet (AGM-65D Maverick, BAe ALARM, BAe Sea Eagle), excluding damaged stations. */
  agMissilesOnBoard(): Array<{ id: string; name: string; count: number; inBay: number; weapon: WeaponSpec }> {
    return listAgMissilesOnBoard(this.stores, this.playerDamage);
  }

  /** Number of internal bay A/G missiles currently queued while the bomb bay doors open. */
  get pendingAgCount(): number {
    return this.pendingAgLaunches.length;
  }

  private pickAgMissileStore(weaponId: string): CarriedStore | null {
    const queuedStations = new Set(this.pendingAgLaunches.map((p) => p.stationId));
    return pickBalancedAgMissileStore(this.stores, queuedStations, this.playerDamage, weaponId);
  }

  /** Cycle across all A/G weapons on board (bombs + LGBs + cluster + Maverick/ALARM/Sea Eagle) plus none. */
  selectAgNext(dir: 1 | -1 = 1): { kind: 'bomb' | 'agm' | 'none'; id: string | null; name: string | null } {
    const next = selectNextAgWeaponSlot({
      bombs: this.strike.bombsOnBoard(),
      agMissiles: this.agMissilesOnBoard(),
      currentBombId: this.strike.selectedId,
      currentAgMissileId: this.selectedAgMissile,
      dir,
    });
    if (next.kind === 'bomb') {
      this.strike.selectedId = next.id;
      this.selectedAgMissile = null;
      this.masterMode = 'ag';
    } else if (next.kind === 'agm') {
      this.strike.selectedId = null;
      this.selectedAgMissile = next.id;
      this.masterMode = 'ag';
    } else {
      this.strike.selectedId = null;
      this.selectedAgMissile = null;
    }
    return next;
  }

  /** Switch unified 3-way Master Mode (NAV / A-A / A-G), automatically configuring weapons & Blue Vixen radar. */
  setMasterMode(mode: MasterMode): string {
    this.masterMode = mode;
    if (mode === 'aa') {
      this.trigger = 'air';
      if (!this.selected) this.selected = this.airToAir()[0]?.id ?? null;
      this.setupRail();
      if (this.radar.mode === 'SEA' || this.radar.mode === 'GMTI' || this.radar.mode === 'OFF') {
        this.radar.setMode(this.radar.profile.supportedModes.includes('TWS') ? 'TWS' : 'RWS');
      }
      return 'MASTER MODE: A-A (Air-to-Air Radar & Missiles)';
    }
    if (mode === 'ag') {
      this.trigger = 'ground';
      if (!this.strike.selectedId && !this.selectedAgMissile) {
        this.strike.autoSelect();
        if (!this.strike.selectedId) this.selectedAgMissile = this.agMissilesOnBoard()[0]?.id ?? null;
      }
      if (this.radar.mode === 'RWS' || this.radar.mode === 'TWS' || this.radar.mode === 'STT') {
        const hasShips = this.strike.ground.some((g) => !g.destroyed && g.type.kind === 'ship' && g.type.faction !== 'nato' && !isCivilShip(g));
        const agMode = hasShips ? 'SEA' : 'GMTI';
        if (this.radar.profile.supportedModes.includes(agMode)) this.radar.setMode(agMode);
      }
      return 'MASTER MODE: A-G (Ground Attack & TFR)';
    }
    return 'MASTER MODE: NAV (Navigation & Terrain Following)';
  }

  /** Cycle NAV -> A-A -> A-G -> NAV. */
  cycleMasterMode(): string {
    const order: MasterMode[] = ['nav', 'aa', 'ag'];
    const idx = order.indexOf(this.masterMode);
    return this.setMasterMode(order[(idx + 1) % order.length]!);
  }

  /** Discharge one cockpit Halon bottle to extinguish burning engine or fuel fires on the player aircraft. */
  extinguishPlayerFire(): { ok: boolean; message: string; chargesLeft: number } {
    if (!this.playerDamage) {
      return { ok: false, message: 'Fire bottles ready — no active fire', chargesLeft: 2 };
    }
    const res = extinguishFires(this.playerDamage);
    if (res.ok) this.refreshPlayerFx();
    return { ok: res.ok, message: res.message, chargesLeft: res.chargesLeft };
  }

  /** Snap the AI WSO's TIALD targeting pod & designation onto the closest hostile ground/sea/SAM target near the HUD boresight. */
  cueWsoNearBoresight(): { ok: boolean; targetName: string | null; message: string } {
    const me = this.player;
    const fwd = qRotate(me.q, { x: 1, y: 0, z: 0 });
    let bestInCone: { g: GroundTarget; score: number } | null = null;
    let bestAny: { g: GroundTarget; rangeM: number } | null = null;
    for (const g of this.strike.ground) {
      if (g.destroyed || g.type.scoring || g.type.faction === 'nato') continue;
      const to = sub(g.pos, me.pos);
      const rangeM = length(to);
      if (rangeM > 95_000) continue;
      const offDeg = angleBetween(fwd, to) / DEG;
      // The nose has to be on a bridge: vehicles near one come first otherwise.
      if (isIdleBridge(g) && (offDeg > 4 || rangeM > 25_000)) continue;
      if (offDeg <= 24) {
        // An unknown ship has to be right on the nose: anything hostile comes first.
        const score = offDeg + rangeM / 12_000 + (isCivilShip(g) ? 15 : 0);
        if (!bestInCone || score < bestInCone.score) bestInCone = { g, score };
      }
      if (!isCivilShip(g) && (!bestAny || rangeM < bestAny.rangeM)) bestAny = { g, rangeM };
    }
    const chosen = bestInCone?.g ?? bestAny?.g ?? null;
    if (!chosen) {
      return { ok: false, targetName: null, message: 'WSO: No hostile ground or naval contacts in sensor reach' };
    }
    if (chosen.bridge) chosen.tasked = true;
    this.strike.designatedUid = chosen.uid;
    const rangeM = length(sub(chosen.pos, me.pos));
    this.wso.status.targetUid = chosen.uid;
    this.wso.status.targetPos = { ...chosen.pos };
    this.wso.notifyTargetCued(chosen.type.name, rangeM, this.wso.status.hasPod, isCivilShip(chosen));
    const rngNm = (rangeM / 1852).toFixed(1);
    return {
      ok: true,
      targetName: chosen.type.name,
      message: `WSO CUED: ${chosen.type.name} (${rngNm} NM) — tracking & lasing`,
    };
  }

  /** Currently selected air-to-ground weapon spec (bomb, LGB, cluster or standoff A/G missile), or null. */
  selectedAgWeaponSpec(): WeaponSpec | null {
    const id = this.selectedAgMissile ?? this.strike.selectedId;
    if (!id) return null;
    return this.stores.find((c) => c.weapon.id === id)?.weapon ?? null;
  }

  /** Backspace: the next air-to-air weapon, then none. Returns what is now picked. */
  selectNext(): string | null {
    const list = this.airToAir();
    const i = list.findIndex((w) => w.id === this.selected);
    this.selected = i < 0 ? list[0]?.id ?? null : list[i + 1]?.id ?? null;
    if (this.selected) this.masterMode = 'aa';
    this.setupRail();
    return this.selected;
  }

  /** Hostile targets the player could pick, nearest the nose first. */
  candidates(): CombatTarget[] {
    const me = this.b.entity(PLAYER)!;
    const nose = qRotate(me.q, { x: 1, y: 0, z: 0 });
    return this.targets
      .filter((t) => t.team === 'red' && this.alive(t))
      .map((t) => ({ t, off: angleBetween(nose, sub(t.entity.pos, me.pos)), r: length(sub(t.entity.pos, me.pos)) }))
      .sort((a, b) => a.off + a.r / 2e5 - (b.off + b.r / 2e5))
      .map((x) => x.t);
  }

  /**
   * What choosing a missile may pick up by itself: only something the crew could know of. A radar contact, an aircraft in plain
   * sight, or one so near the nose that the seeker itself would find it. (Stepping through targets with T follows the settings.)
   */
  private knownCandidate(): CombatTarget | null {
    const me = this.b.entity(PLAYER)!;
    const nose = qRotate(me.q, { x: 1, y: 0, z: 0 });
    const radar = new Set(this.radar.contacts.map((c) => c.id));
    return this.candidates().find((t) => {
      if (radar.has(t.id)) return true;
      const to = sub(t.entity.pos, me.pos);
      const r = length(to);
      // The cheap questions first: the terrain one is slow.
      if (!(r < 9_000 || (r < 15_000 && angleBetween(nose, to) < 6 * DEG))) return false;
      if (this.b.env.los && !lineOfSight(this.b.env.los, me.pos, t.entity.pos, { k: K_OPTICAL }).clear) return false;
      if (this.sightClarity(me.pos, t.entity.pos) < 0.3) return false;
      return true;
    }) ?? null;
  }

  /** T: the next target (or the nearest the nose with `closest`). */
  designateNext(closest = false): CombatTarget | null {
    const c = this.candidates();
    if (c.length === 0) {
      this.designatedId = null;
    } else if (closest || !this.designatedId) {
      this.designatedId = c[0]!.id;
    } else {
      const i = c.findIndex((t) => t.id === this.designatedId);
      this.designatedId = c[(i + 1) % c.length]!.id;
    }
    if (this.rail) this.rail.targetId = this.designatedId ?? '';
    if (this.rail) this.resetRail();
    return this.target(this.designatedId) ?? null;
  }

  private nextStore(): CarriedStore | null {
    // Alternate sides: the store farther out on the side with more left goes first (a simple, symmetric order), skipping damaged stations.
    const mine = this.stores.filter((c) => c.weapon.id === this.selected && isStationOperable(this.playerDamage, c.station.id));
    if (mine.length === 0) return null;
    const left = mine.filter((c) => c.station.posM[1] < 0);
    const right = mine.filter((c) => c.station.posM[1] >= 0);
    const side = left.length >= right.length ? left : right;
    return side.sort((a, b) => Math.abs(b.station.posM[1]) - Math.abs(a.station.posM[1]))[0] ?? mine[0]!;
  }

  private setupRail(): void {
    if (this.rail) this.b.removeSensor(this.rail.id);
    this.rail = null;
    const store = this.selected ? this.nextStore() : null;
    if (!store || !store.weapon.seeker) return;
    if (!this.designatedId) this.designatedId = this.knownCandidate()?.id ?? null;
    const kind = store.weapon.class === 'aam-sarh' ? 'radar' : 'heat';
    this.rail = this.b.addSensor({
      id: `rail-${store.station.id}`, kind, spec: store.weapon.seeker, hostId: PLAYER, targetId: this.designatedId ?? '',
      everyTicks: SEEKER_EVERY, caged: true, recage: true,
    });
  }

  private resetRail(): void {
    const r = this.rail;
    if (!r) return;
    const me = this.b.entity(PLAYER)!;
    r.state.mode = 'search';
    r.state.pointing = normalize(qRotate(me.q, { x: 1, y: 0, z: 0 }));
    r.state.trackedId = null;
    r.state.settleS = 0;
    r.state.candidateId = null;
    r.state.reason = 'searching';
  }

  /** Point the rail seeker at the picked target (as a radar or a pilot's sight would cue it) while it searches, if the target is inside its gimbal. */
  private slaveRail(dt: number): void {
    const r = this.rail;
    if (!r) return;
    const me = this.b.entity(PLAYER)!;
    const nose = normalize(qRotate(me.q, { x: 1, y: 0, z: 0 }));
    if (!this.designatedId) {
      const found = this.knownCandidate();
      if (found) {
        this.designatedId = found.id;
        r.targetId = found.id;
        this.resetRail();
      }
    }
    const t = this.target(this.designatedId);
    if (r.state.mode !== 'search' || !t || !this.alive(t)) {
      r.caged = r.state.mode === 'search';
      return;
    }
    const to = normalize(sub(t.entity.pos, me.pos));
    if (angleBetween(nose, to) <= r.spec.gimbalDeg * DEG) {
      r.caged = false;
      r.state.pointing = rotateTowards(r.state.pointing, to, r.spec.trackRateDegS * DEG * dt);
    } else {
      r.caged = true;
    }
  }

  // ---- Firing ----

  /** Enter: fire the picked missile. Returns a short message for the HUD. */
  fire(): { ok: boolean; message: string } {
    if (!this.selected) return { ok: false, message: 'No missile selected (Backspace picks one)' };
    const anyLeftOfSelected = this.stores.some((c) => c.weapon.id === this.selected);
    const store = this.nextStore();
    if (!store || !this.rail) {
      if (anyLeftOfSelected) return { ok: false, message: 'Missile pylon/rail damaged — weapon inoperable' };
      return { ok: false, message: 'No missiles of that type left' };
    }
    const me = this.b.entity(PLAYER)!;
    const w = store.weapon;
    const isSarh = w.class === 'aam-sarh';
    if (isSarh && this.playerDamage?.fireControlInop) {
      return { ok: false, message: 'Fire-control avionics damaged — radar missiles inoperable' };
    }
    const fs = flightSpecOf(w);
    const [sx, sy, sz] = store.station.posM;
    const pos = add(me.pos, qRotate(me.q, { x: sx, y: sy, z: sz }));
    const id = `msl-${this.nextId++}`;
    const st = newMissileFlight(fs, pos, me.vel);
    this.b.add({ ...blankObject(id, null, pos), vel: { ...me.vel }, q: { ...me.q }, name: w.name, team: 'blue', kind: 'missile' });
    const rail = this.rail;
    if (isSarh && this.designatedId && !this.radar.isIlluminating(this.designatedId)) {
      // Auto-attempt STT lock on designated target when firing Sky Flash so single-pilot operation feels natural.
      this.radar.selectedId = this.designatedId;
      this.radar.lockSelected();
    }
    const seeker = this.b.addSensor({
      id: `${id}-seeker`, kind: isSarh ? 'radar' : 'heat', spec: w.seeker!, hostId: id, targetId: rail.targetId, everyTicks: SEEKER_EVERY, caged: false, recage: false,
    });
    // The missile's seeker starts exactly where the rail seeker was: locked if it was locked (or illuminated by Blue Vixen STT).
    seeker.state = { ...rail.state, pointing: { ...rail.state.pointing }, aim: { ...rail.state.aim }, rate: { ...rail.state.rate } };
    seeker.last = rail.last;
    const sarhIllum = isSarh && this.radar.isIlluminating(rail.targetId);
    if (sarhIllum && seeker.state.mode !== 'tracking') {
      const tgtEnt = this.b.entity(rail.targetId);
      if (tgtEnt) {
        const toTgt = normalize(sub(tgtEnt.pos, pos));
        seeker.state = {
          ...seeker.state,
          mode: 'tracking',
          pointing: toTgt,
          aim: toTgt,
          trackedId: rail.targetId,
          targetId: rail.targetId,
          jitterDeg: w.seeker!.noiseDeg,
          reason: 'STT illuminated',
        };
      }
    }
    const locked = seeker.state.mode === 'tracking' || sarhIllum;
    const shot = this.rollShot(w);
    seeker.ignoresDecoys = shot.flareProof;
    this.missiles.push({ id, weapon: w, defect: shot.defect, stationId: store.station.id, fs, st, seeker, guide: { u: null, omega: { x: 0, y: 0, z: 0 }, noise: { x: 0, y: 0, z: 0 } }, prevPos: { ...pos }, done: false, outcome: null, closestM: Infinity, fuzeAtS: null, fooledBy: rail.state.mode === 'decoyed' ? rail.state.reason : null });
    this.stores = this.stores.filter((c) => c !== store);
    this.storesChanged = true;
    this.events.push({ kind: 'launch', time: this.time, missileId: id, weapon: w.name, stationId: store.station.id, locked });
    this.wso.notifyWeaponRelease(w.class, w);
    if (isSarh) {
      const tgtEnt = this.b.entity(rail.targetId);
      if (tgtEnt) this.wso.notifyPlayerMissile('launch-sarh', { targetName: tgtEnt.name, rangeM: length(sub(tgtEnt.pos, pos)) });
    }
    this.setupRail();
    if (!this.rail) this.selected = this.airToAir().find((x) => x.id === this.selected)?.id ?? null;
    return { ok: true, message: `${w.name} away${locked ? '' : ' (no lock)'}` };
  }

  /** Launch the selected standoff air-to-surface missile (AGM-65D Maverick, BAe ALARM, or BAe Sea Eagle) using the AI WSO's lock. */
  fireAgMissile(): { ok: boolean; message: string } {
    if (!this.selectedAgMissile) return { ok: false, message: 'No air-to-surface missile selected' };
    if (!this.strike.masterArm) return { ok: false, message: 'MASTER ARM is SAFE (press M to arm)' };
    if (this.player.data.weightOnWheels) return { ok: false, message: 'Cannot launch on the ground' };
    if (this.playerDamage?.fireControlInop) return { ok: false, message: 'Avionics/weapon bus damaged — standoff missiles inoperable' };
    const anyOfSelected = this.stores.some((c) => c.weapon.id === this.selectedAgMissile);
    const store = this.pickAgMissileStore(this.selectedAgMissile);
    if (!store || !store.weapon.motor || !store.weapon.seeker) {
      if (anyOfSelected) return { ok: false, message: 'Weapon pylon damaged — missile inoperable' };
      return { ok: false, message: 'No missiles of that type left' };
    }

    const tgt = this.resolveAgMissileTarget(store.weapon);
    if (!tgt) return { ok: false, message: this.wso.status.weaponLock.cueText || 'WSO needs a target designated (press E or Tab)' };

    const me = this.b.entity(PLAYER)!;
    const w = store.weapon;
    const aimPos: Vec3 = {
      x: tgt.pos.x,
      y: tgt.pos.y,
      z: tgt.pos.z + (w.class === 'ashm' ? Math.max(1.5, Math.min(9, tgt.type.sizeM[2] * 0.25)) : Math.max(2, tgt.type.sizeM[2] * 0.5)),
    };
    const dVec = sub(aimPos, me.pos);
    const R = length(dVec);
    const limits = w.employment ?? {};
    const call = weaponCall(w);
    const maxM = limits.maxRangeM ?? Infinity;
    if (w.class === 'agm-tv') {
      if (R > maxM) return { ok: false, message: `${call} out of range (> ${(maxM / 1852).toFixed(1)} NM)` };
      const body = qRotateInv(me.q, normalize(dVec));
      const offDeg = Math.acos(clamp(body.x, -1, 1)) / DEG;
      if (offDeg > (limits.maxOffNoseDeg ?? 180)) return { ok: false, message: `${call}: point nose within ${limits.maxOffNoseDeg}° of target` };
      if (this.b.env.los && !lineOfSight(this.b.env.los, me.pos, aimPos, { k: K_OPTICAL }).clear) {
        return { ok: false, message: `${call}: terrain blocks seeker line of sight` };
      }
      if (transmission(this.b.env.air, me.pos, aimPos, 'ir').t < (limits.minIrClearness ?? 0)) {
        return { ok: false, message: `${call}: cloud blocks IR seeker` };
      }
      if (isTargetObscuredBySmoke(tgt, this.strike.ground) && R > (limits.smokeRangeM ?? 0)) {
        return { ok: false, message: `${call}: target obscured by smoke` };
      }
    } else if (w.class === 'agm-arm') {
      const maxArmRangeM = w.seeker?.radar?.maxRangeM ?? maxM;
      if (R > maxArmRangeM) return { ok: false, message: `${call} target out of range` };
    } else if (w.class === 'ashm') {
      if (tgt.type.kind !== 'ship' || tgt.type.faction === 'nato' || isCivilShip(tgt)) {
        return { ok: false, message: `${call} requires a hostile warship target` };
      }
      if (R > maxM) return { ok: false, message: `${call} target out of range (> ${(maxM / 1852).toFixed(0)} NM)` };
    }

    // Internal bay Sea Eagle launch: automatically open the bomb bay doors, launch once open, and close them automatically afterward.
    if (store.station.kind === 'bay' && this.strike.bayDoor < 0.95) {
      if (this.playerDamage?.bayJammed) {
        return { ok: false, message: 'Bomb bay doors jammed — internal missiles inoperable' };
      }
      this.strike.bayCommand = 'open';
      this.agAutoBay = true;
      this.agAutoBayCloseAt = -1;
      this.pendingAgLaunches.push({ weaponId: store.weapon.id, stationId: store.station.id, targetUid: tgt.uid });
      return { ok: true, message: `${store.weapon.name}: bay doors opening → ${tgt.type.name}` };
    }

    return this.launchAgMissileNow(store, tgt);
  }

  private resolveAgMissileTarget(w: WeaponSpec, preferredUid?: string): GroundTarget | null {
    const me = this.b.entity(PLAYER)!;
    const lock = this.wso.status.weaponLock;
    const byUid = (uid: string | null | undefined) => (uid ? this.strike.ground.find((g) => g.uid === uid && !g.destroyed) ?? null : null);
    if (preferredUid) {
      const pref = byUid(preferredUid);
      if (pref) return pref;
    }
    if (w.class === 'ashm') {
      const lockTgt = byUid(lock.targetUid);
      const desigTgt = byUid(this.strike.designatedUid);
      if (lockTgt && lockTgt.type.kind === 'ship' && lockTgt.type.faction !== 'nato') return lockTgt;
      if (desigTgt && desigTgt.type.kind === 'ship' && desigTgt.type.faction !== 'nato') return desigTgt;
      // Active-radar AShM fallback: the nearest live hostile warship the crew know of within 115 km (preferring forward hemisphere).
      const nose = normalize(qRotate(me.q, { x: 1, y: 0, z: 0 }));
      let best: GroundTarget | null = null;
      let bestScore = Infinity;
      for (const g of this.strike.ground) {
        if (g.destroyed || g.type.kind !== 'ship' || g.type.faction === 'nato' || isCivilShip(g) || !this.wso.knowsOf(g)) continue;
        const d = sub(g.pos, me.pos);
        const R = length(d);
        if (R > (w.employment?.designateRangeM ?? 0)) continue;
        const cosOff = dot(nose, normalize(d));
        const score = R * (cosOff >= 0.2 ? 1.0 : 2.5);
        if (score < bestScore) { bestScore = score; best = g; }
      }
      return best ?? lockTgt ?? desigTgt;
    }
    if (w.class === 'agm-arm') {
      const cand = byUid(lock.targetUid) ?? byUid(this.strike.designatedUid);
      const validShip = Boolean(cand && cand.type.kind === 'ship' && cand.type.faction !== 'nato' && !isCivilShip(cand) && NAVAL_RADAR_SPECS[cand.type.id]);
      if (!cand || isSilentSam(cand.type.id) || (cand.type.kind !== 'radar' && cand.type.kind !== 'sam' && !validShip)) {
        return null;
      }
      return cand;
    }
    return byUid(lock.targetUid) ?? byUid(this.strike.designatedUid);
  }

  private launchAgMissileNow(store: CarriedStore, tgt: GroundTarget): { ok: boolean; message: string } {
    const me = this.b.entity(PLAYER)!;
    const w = store.weapon;
    const fs = flightSpecOf(w);
    const [sx, sy, sz] = store.station.posM;
    const pos = add(me.pos, qRotate(me.q, { x: sx, y: sy, z: sz }));
    // Bay ejectors push internal missiles cleanly downward out of the weapons bay (2.5 m/s along body +z).
    const ejectVel = store.station.kind === 'bay' ? qRotate(me.q, { x: 0, y: 0, z: 2.5 }) : { x: 0, y: 0, z: 0 };
    const vel = add(me.vel, ejectVel);
    const id = this.spawnAgMissile(w, tgt, pos, vel, me.q, store.station.id);
    this.stores = this.stores.filter((c) => c !== store);
    this.storesChanged = true;
    this.events.push({ kind: 'launch', time: this.time, missileId: id, weapon: w.name, stationId: store.station.id, locked: true });
    this.wso.notifyWeaponRelease(w.class, w);
    if (store.station.kind === 'bay') {
      // Automatically close the bomb bay doors once the internal missile(s) clear the bay.
      this.agAutoBay = true;
      this.agAutoBayCloseAt = this.time + 1.8;
    }
    if (this.selectedAgMissile && !this.stores.some((c) => c.weapon.id === this.selectedAgMissile)) {
      this.selectedAgMissile = this.agMissilesOnBoard()[0]?.id ?? null;
    }
    return { ok: true, message: `${w.name} away → ${tgt.type.name}` };
  }

  /** Put an air-to-surface missile into the air on its way to `tgt`; returns its id. */
  private spawnAgMissile(w: WeaponSpec, tgt: GroundTarget, pos: Vec3, vel: Vec3, q: Quat, stationId: string): string {
    const fs = flightSpecOf(w);
    const id = `agm-${this.nextId++}`;
    const st = newMissileFlight(fs, pos, vel);
    this.b.add({ ...blankObject(id, null, pos), vel: { ...vel }, q: { ...q }, name: w.name, team: 'blue', kind: 'missile' });
    const seeker = this.b.addSensor({ id: `${id}-seeker`, kind: 'radar', spec: w.seeker!, hostId: id, targetId: '', everyTicks: 999, caged: false, recage: false });
    const aimZ = w.class === 'ashm' ? Math.max(1.5, Math.min(9, tgt.type.sizeM[2] * 0.25)) : Math.max(1.5, tgt.type.sizeM[2] * 0.45);
    const aimPos = { x: tgt.pos.x, y: tgt.pos.y, z: tgt.pos.z + aimZ };
    const toTgt = normalize(sub(aimPos, pos));
    seeker.state = {
      ...seeker.state,
      mode: 'tracking',
      pointing: toTgt,
      aim: toTgt,
      reason: w.class === 'ashm' ? 'active radar lock' : w.class === 'agm-arm' ? 'home-on-radar' : 'IR lock',
    };
    this.missiles.push({
      id, weapon: w, stationId, fs, st, seeker,
      guide: { u: null, omega: { x: 0, y: 0, z: 0 }, noise: { x: 0, y: 0, z: 0 } },
      prevPos: { ...pos }, done: false, outcome: null, closestM: Infinity, fuzeAtS: null, fooledBy: null,
      groundTargetUid: tgt.uid, groundTargetName: tgt.type.name, groundTargetPos: aimPos,
    });
    return id;
  }

  /**
   * Would an uncaged heat seeker of this type, on an aircraft at `pos` pointing along `fwd`, have the target now? (Cloud,
   * range, aspect, the seeker's field of view and the sun all count.)
   */
  irSeekerSees(spec: NonNullable<WeaponSpec['seeker']>, pos: Vec3, fwd: Vec3, targetId: string): boolean {
    const tgt = this.b.entity(targetId);
    if (!tgt) return false;
    const det = observeHeat(spec, pos, tgt, this.b.env, fwd);
    if (det.obs.blocked !== null || det.obs.snr < spec.acquireSnr * 0.85) return false;
    if (angleBetween(fwd, det.obs.dir) / DEG > spec.gimbalDeg) return false;
    const sunSpoof = Boolean(
      spec.ir && spec.ir.sunSnr > 0 && sunInCone(spec, det.obs.dir, this.b.env.sunDir)
      && observeSun(spec, pos, this.b.env).snr > det.obs.snr * (spec.ir.decoyRejection ?? 1),
    );
    return !sunSpoof;
  }

  /** An air-to-air missile fired by a piloted aircraft: the same missile, seeker and decoys as everyone else's. */
  launchFrom(shooterId: string, targetId: string, w: WeaponSpec): boolean {
    const shooter = this.target(shooterId);
    return Boolean(shooter && this.alive(shooter) && this.launchAiMissile(shooter, targetId, w));
  }

  /** A standoff air-to-surface missile fired by a piloted aircraft at a ground target or ship. */
  launchAgFrom(shooterId: string, w: WeaponSpec, targetUid: string): boolean {
    const shooter = this.target(shooterId);
    const tgt = this.strike.ground.find((g) => g.uid === targetUid && !g.destroyed);
    if (!shooter || !this.alive(shooter) || !tgt || !w.motor || !w.seeker) return false;
    const e = shooter.entity;
    const pos = add(e.pos, qRotate(e.q, { x: 0.5, y: (this.nextId % 2 === 0 ? 1 : -1) * 1.8, z: 1.4 }));
    const id = this.spawnAgMissile(w, tgt, pos, { ...e.vel }, e.q, 'ai');
    const m = this.missiles.find((x) => x.id === id)!;
    m.team = shooter.team;
    m.shooterId = shooter.id;
    m.shooterName = shooter.data.name;
    return true;
  }

  /** Step queued internal-bay A/G missile launches and automatically close the bomb bay doors once clear. */
  private stepAgBayLaunches(): void {
    if (this.pendingAgLaunches.length > 0) {
      if (!this.strike.masterArm || this.player.data.weightOnWheels) {
        this.pendingAgLaunches.length = 0;
        if (this.agAutoBay) {
          this.strike.bayCommand = 'closed';
          this.agAutoBay = false;
        }
        return;
      }
      if (this.strike.bayCommand !== 'open') this.strike.bayCommand = 'open';
      if (this.strike.bayDoor >= 0.95 && this.time >= this.nextAgBayReleaseAt) {
        const next = this.pendingAgLaunches.shift()!;
        const store = this.stores.find((c) => c.station.id === next.stationId && c.weapon.id === next.weaponId);
        if (store) {
          const tgt = this.resolveAgMissileTarget(store.weapon, next.targetUid);
          if (tgt) {
            this.launchAgMissileNow(store, tgt);
            this.nextAgBayReleaseAt = this.time + 0.5;
          }
        }
        if (this.pendingAgLaunches.length === 0 && this.agAutoBay && this.agAutoBayCloseAt < 0) {
          this.agAutoBayCloseAt = this.time + 1.8;
        }
      }
      return;
    }
    if (this.agAutoBay && this.strike.queued === 0 && this.agAutoBayCloseAt >= 0 && this.time >= this.agAutoBayCloseAt) {
      this.strike.bayCommand = 'closed';
      this.agAutoBay = false;
      this.agAutoBayCloseAt = -1;
    }
  }

  // ---- Flares and chaff (delegated to aiCrewCm.ts) ----

  /** Flares and chaff an aircraft has left (zeros if it carries none). */
  countermeasuresLeft(id: string = PLAYER): Record<DecoyKind, number> {
    return countermeasuresLeftOf(this.cm, id);
  }

  /** Does this aircraft carry dispensers of that kind at all? */
  carries(id: string, kind: DecoyKind): boolean {
    return carriesDecoy(this.cm, id, kind);
  }

  /**
   * Throw one flare or one chaff cartridge out of `id`'s next dispenser of that kind (they take turns). Returns false if it has none left.
   */
  dispense(id: string, kind: DecoyKind): boolean {
    return dispenseDecoy({
      cm: this.cm, b: this.b, events: this.events, time: this.time, id, kind,
      allocDecoyId: () => this.nextDecoy++,
    });
  }

  /** X and C: the player throws out a flare or chaff. Returns a short message for the HUD (empty when it worked). */
  drop(kind: DecoyKind): { ok: boolean; message: string } {
    const word = kind === 'flare' ? 'flare' : 'chaff';
    if (!this.carries(PLAYER, kind)) return { ok: false, message: `No ${word} dispensers on this aircraft` };
    if (!this.dispense(PLAYER, kind)) return { ok: false, message: kind === 'flare' ? 'Out of flares' : 'Out of chaff' };
    return { ok: true, message: '' };
  }

  private stepCrews(): void {
    const samMissiles = [
      ...this.samDefense.missiles
        .filter((m) => !m.done)
        .map((m) => ({ id: m.id, team: 'red' as const, targetId: m.targetId, pos: m.st.pos, vel: m.st.vel, ageS: m.st.t, isIr: m.spec.guidanceMode === 'ir' })),
      ...this.samDefense.friendlyMissiles
        .filter((m) => !m.done)
        .map((m) => ({ id: m.id, team: 'blue' as const, targetId: m.targetId, pos: m.st.pos, vel: m.st.vel, ageS: m.st.t, isIr: m.spec.guidanceMode === 'ir' })),
    ];
    stepAiCrews({
      targets: this.targets, missiles: this.missiles, samMissiles, cm: this.cm, b: this.b, events: this.events,
      time: this.time, enemySkill: this.enemySkill, isAlive: (t) => this.alive(t),
      dispense: (id, kind) => this.dispense(id, kind),
    });
  }

  /** A surface-to-air missile goes off by an aircraft: the same burst, whoever's aircraft it is. */
  private samBurstGeometry(
    q: Quat,
    targetPos: Vec3,
    targetVel: Vec3,
    e: { pos: Vec3; vel?: Vec3; rel?: Vec3 },
  ) {
    return computeSamBurstGeometry(q, targetPos, targetVel, e);
  }

  private applySamBurstToAiTarget(idx: number, e: { pos: Vec3; vel?: Vec3; rel?: Vec3; damage: number; warhead: WarheadSpec; contactFuzed?: boolean }): void {
    const victim = this.targets[idx];
    if (!victim) return;
    if (victim.damage && victim.data.damage) {
      const g = this.samBurstGeometry(victim.entity.q, victim.entity.pos, victim.entity.vel, e);
      const rho = atmosphere(Math.max(0, e.pos.z)).density;
      const contact = e.contactFuzed ? nearestPart(victim.data.damage, victim.damage, g.burstBody).part?.id ?? null : null;
      const r = applyBurst(victim.data.damage, victim.damage, e.warhead, g.burstBody, g.axisBody, rho, this.b.rng, contact, g.relSpeed);
      if (r.hits.length > 0) {
        this.noteDamage(victim, DEFENCES);
        evaluateWeaponDamage({ spec: victim.data.damage, state: victim.damage, struckParts: r.hits, rng: this.b.rng });
        this.syncAiWeaponDamage(victim);
        const nEng = Math.max(1, victim.data.enginesM?.length ?? 1);
        victim.fx = anyHurt(victim.damage) ? computeAirframeFx(victim.data.damage, victim.damage, nEng) : null;
        if (victim.damage.destroyed) this.startFall(victim);
      }
    } else {
      victim.down = true;
      victim.creditedTo = DEFENCES;
      this.b.remove(victim.id);
    }
  }

  /** Launch an AI air-to-air missile (Soviet R-60M/R-73/R-24R/R-27R/R-33 OR RAF Lightning F.6 Red Top/AIM-9L) using real seeker & decoy physics. */
  private launchAiMissile(shooter: CombatTarget, targetId: string, w: WeaponSpec): boolean {
    if (!w.motor || !w.seeker) return false;
    const tgtEnt = this.b.entity(targetId);
    if (!tgtEnt) return false;
    const e = shooter.entity;
    const team = shooter.team;
    const id = `${team}-msl-${this.nextId++}`;
    const fs = flightSpecOf(w);
    const pos = add(e.pos, qRotate(e.q, { x: 1.2, y: (this.nextId % 2 === 0 ? 1 : -1) * 2.4, z: 0.4 }));
    const st = newMissileFlight(fs, pos, e.vel);
    this.b.add({ ...blankObject(id, null, pos), vel: { ...e.vel }, q: { ...e.q }, name: w.name, team, kind: 'missile' });
    const seekerKind = w.seeker.kind === 'ir' ? 'heat' : 'radar';
    const shot = this.rollShot(w);
    const seeker = this.b.addSensor({
      id: `${id}-seeker`, kind: seekerKind, spec: w.seeker, hostId: id, targetId, everyTicks: SEEKER_EVERY, caged: false, recage: false,
    });
    const toTgt = normalize(sub(tgtEnt.pos, pos));
    seeker.state = { ...seeker.state, mode: 'tracking', pointing: toTgt, aim: toTgt, trackedId: targetId, targetId, jitterDeg: w.seeker.noiseDeg };
    seeker.ignoresDecoys = shot.flareProof;
    this.missiles.push({
      id, weapon: w, defect: shot.defect, stationId: `pylon-${team}`, team, shooterId: shooter.id, shooterName: shooter.data.name, fs, st, seeker,
      guide: { u: null, omega: { x: 0, y: 0, z: 0 }, noise: { x: 0, y: 0, z: 0 } },
      prevPos: { ...pos }, done: false, outcome: null, closestM: Infinity, fuzeAtS: null, fooledBy: null, illuminationLostS: 0,
    });
    // Only warn the player about hostile missile launches actually aimed at the player (never distant AI-vs-AI shots!)
    if (team === 'red' && targetId === PLAYER) {
      this.shotsAtPlayer.set(id, { from: shooter.data.name, rangeM: length(sub(tgtEnt.pos, pos)) });
      this.events.push({ kind: 'enemyMissileLaunch', time: this.time, missileId: id, shooterId: shooter.id, shooterName: shooter.data.name, targetId, weapon: w.name, pos: { ...pos } });
    }
    return true;
  }

  private finishPlayerBurst(
    burstBody: Vec3,
    hits: PartHit[],
    source: string,
    markKind: 'flak' | 'missile' | 'bomb',
    caliberMm: number,
  ): void {
    const spec = this.playerSpec;
    const st = this.playerDamage;
    if (!spec || !st || hits.length === 0) return;
    if (this.paper && markKind !== 'bomb') return this.judgePlayer(source);
    this.playerHurt = true;
    recordBurstSurfaceMarks(spec, st, hits, burstBody, this.time, this.b.rng, markKind, caliberMm);
    const wd = evaluateWeaponDamage({
      spec,
      state: st,
      stores: this.stores,
      hitLocalPos: burstBody,
      hitRadiusM: markKind === 'bomb' ? 3.5 : 2.2,
      hitPoints: hits[0]!.points,
      struckParts: hits,
      rng: this.b.rng,
    });
    if (wd.newInopStations.length > 0) this.setupRail();
    const lost = hits.find((h) => h.destroyedNow);
    const first = lost ?? hits[0]!;
    const pos = add(this.player.pos, qRotate(this.player.q, burstBody));
    this.events.push({
      kind: 'hit',
      time: this.time,
      targetId: PLAYER,
      targetName: 'TSR-2',
      partId: first.partId,
      partName: first.name,
      points: hits.reduce((a, h) => a + h.points, 0),
      destroyedNow: hits.some((h) => h.destroyedNow),
      fireNow: hits.some((h) => h.fireNow),
      pos,
      byId: source,
    });
    this.refreshPlayerFx();
    this.checkPlayerDestroyed();
  }

  /** Apply a 3D projectile or flak burst hit (AAA, CIWS, Shilka) against the player or an AI aircraft. */
  applyExternalProjectileHit(
    hit: {
      pos: Vec3;
      prevPos: Vec3;
      vel: Vec3;
      caliberMm: number;
      damagePoints: number;
      weapon: string;
      kind: 'direct' | 'flak';
      flakRadiusM?: number;
      shell?: WarheadSpec;
      shipUid?: string;
    },
    targetId: string = PLAYER,
  ): void {
    const isPlayer = targetId === PLAYER;
    const tIdx = isPlayer ? -1 : this.targets.findIndex((x) => x.id === targetId && this.alive(x));
    const target = tIdx >= 0 ? this.targets[tIdx] : undefined;
    const spec = isPlayer ? this.playerSpec : target?.data.damage ?? null;
    const st = isPlayer ? (this.playerOut ? null : this.struck) : target?.damage ?? null;
    if (!spec || !st || st.destroyed) return;

    const tgtPos = isPlayer ? this.player.pos : target!.entity.pos;
    const tgtPrevPos = isPlayer ? (this.playerPrev?.pos ?? sub(tgtPos, scale(this.player.vel, 0.01))) : sub(tgtPos, scale(target!.entity.vel, 0.01));
    const tgtVel = isPlayer ? this.player.vel : target!.entity.vel;
    const tgtQ = isPlayer ? this.player.q : target!.entity.q;

    if (hit.kind === 'direct') {
      const boxStrike = shellVsJet(
        { pos: hit.pos, prevPos: hit.prevPos, vel: hit.vel, ageS: 0, tracer: false, incendiary: false, by: hit.weapon },
        { pos: tgtPrevPos, vel: tgtVel, q: tgtQ },
        { pos: tgtPos, vel: tgtVel, q: tgtQ },
        spec,
      );
      const localPos = boxStrike ? boxStrike.entryBody : qRotateInv(tgtQ, sub(hit.pos, tgtPos));
      const rawRel = sub(hit.vel, tgtVel);
      const localDir = boxStrike
        ? boxStrike.dirBody
        : length(rawRel) > 1e-4
          ? qRotateInv(tgtQ, normalize(rawRel))
          : { x: -1, y: 0, z: 0 };
      const struckPart = boxStrike?.part ?? nearestPart(spec, st, localPos).part ?? spec.parts[0];
      if (!struckPart) return;

      const partList: Array<{ partId: string; points: number }> = [{ partId: struckPart.id, points: hit.damagePoints }];
      // 23–57mm HEI direct hit also splatters minor blast/frag onto adjacent boxes within 1.1 m
      if (hit.caliberMm >= 23) {
        for (const q of spec.parts) {
          if (q.id === struckPart.id || st.parts[q.id]?.destroyed) continue;
          const d = boxDistance(q.box, localPos);
          if (d <= 1.1) {
            partList.push({ partId: q.id, points: hit.damagePoints * 0.35 * (1 - d / 1.2) });
          }
        }
      }

      if (isPlayer) {
        const struck = this.hitPlayerParts(partList, hit.weapon, {
          incendiary: hit.caliberMm <= 57,
          localPos,
          localDir,
          caliberMm: hit.caliberMm,
          markKind: hit.caliberMm >= 25 ? 'autocannon' : 'bullet',
        });
        this.noteBlow('aaa', hit.weapon, struck, cameFrom(rawRel), { from: this.shipName(hit.shipUid) });
      } else if (tIdx >= 0) {
        for (const p of partList) this.hitTargetPart(tIdx, p.partId, p.points, hit.caliberMm <= 57, false, DEFENCES);
        if (st.destroyed) this.startFall(target!);
      }
      return;
    }

    // Proximity flak burst: true 3D burst physics in target body frame
    const burstBody = qRotateInv(tgtQ, sub(hit.pos, tgtPos));
    const relVel = sub(hit.vel, tgtVel);
    const axisBody = length(relVel) > 1e-4 ? qRotateInv(tgtQ, normalize(relVel)) : { x: -1, y: 0, z: 0 };
    const rho = atmosphere(Math.max(0, hit.pos.z)).density;
    if (!hit.shell) return;
    const r = applyBurst(spec, st, hit.shell, burstBody, axisBody, rho, this.b.rng, null, length(relVel));
    // A burst that hits nothing does nothing.
    if (r.hits.length === 0) return;

    if (isPlayer) {
      this.noteBlow('aaa', hit.weapon, r.hits, sub(hit.pos, tgtPos), { from: this.shipName(hit.shipUid) });
      this.finishPlayerBurst(burstBody, r.hits, hit.weapon, 'flak', hit.caliberMm);
    } else if (target) {
      this.noteDamage(target, DEFENCES);
      evaluateWeaponDamage({ spec, state: st, struckParts: r.hits, rng: this.b.rng });
      this.syncAiWeaponDamage(target);
      const nEng = Math.max(1, target.data.enginesM?.length ?? 1);
      target.fx = anyHurt(st) ? computeAirframeFx(spec, st, nEng) : null;
      if (st.destroyed) this.startFall(target);
    }
  }

  private shipName(uid: string | undefined): string | null {
    return this.strike.ground.find((g) => g.uid === uid)?.type.name ?? null;
  }

  /** Apply bomb/AShM/ARM warhead burst physics to nearby low-flying player and AI aircraft. */
  private applyWarheadBurstToAircraft(pos: Vec3, weaponName: string, w: WarheadSpec, buried: boolean, byId: string = PLAYER): void {
    const rho = atmosphere(Math.max(0, pos.z)).density;
    const baseSprayDeg = w.sprayHalfAngleDeg ?? 90;
    const effW: WarheadSpec = buried
      ? { ...w, sprayHalfAngleDeg: baseSprayDeg, explosiveKgTnt: w.explosiveKgTnt * 0.65, fragments: { ...w.fragments, count: Math.round(w.fragments.count * 0.15) } }
      : { ...w, sprayHalfAngleDeg: baseSprayDeg };

    if (this.playerSpec && this.playerDamage && !this.playerDamage.destroyed && length(sub(this.player.pos, pos)) <= 180) {
      const burstBody = qRotateInv(this.player.q, sub(pos, this.player.pos));
      const axisBody = qRotateInv(this.player.q, { x: 0, y: 0, z: -1 });
      const r = applyBurst(this.playerSpec, this.playerDamage, effW, burstBody, axisBody, rho, this.b.rng);
      this.noteBlow('bomb', weaponName, r.hits, sub(pos, this.player.pos), { from: byId === PLAYER ? 'your own drop' : null });
      if (r.hits.length > 0) this.finishPlayerBurst(burstBody, r.hits, weaponName, 'bomb', 120);
    }

    for (const t of this.targets) {
      if (t.down || t.fall || t.calledDead || !t.damage || !t.data.damage) continue;
      const off = length(sub(t.entity.pos, pos));
      if (this.paper && byId === PLAYER && t.team === 'red' && off <= FACE_BOMB_M) {
        this.noteDamage(t, byId);
        this.callDead(t, weaponName);
        continue;
      }
      if (off > 180) continue;
      const burstBody = qRotateInv(t.entity.q, sub(pos, t.entity.pos));
      const axisBody = qRotateInv(t.entity.q, { x: 0, y: 0, z: -1 });
      const r = applyBurst(t.data.damage, t.damage, effW, burstBody, axisBody, rho, this.b.rng);
      if (r.hits.length > 0) {
        this.noteDamage(t, byId);
        evaluateWeaponDamage({ spec: t.data.damage, state: t.damage, struckParts: r.hits, rng: this.b.rng });
        this.syncAiWeaponDamage(t);
        const nEng = Math.max(1, t.data.enginesM?.length ?? 1);
        t.fx = anyHurt(t.damage) ? computeAirframeFx(t.data.damage, t.damage, nEng) : null;
        if (t.damage.destroyed) this.startFall(t);
      }
    }
  }

  // ---- Stepping ----

  step(dt: number): void {
    this.stepPlayerDamage(dt);
    // Step Soviet shipborne air-search radars, IADS, NATO IADS, AWACS, QRA, and MiG-31 relays BEFORE fighters choose vectors!
    const playerEnt = this.b.entity(PLAYER);
    this.iadsDueS += dt;
    if (playerEnt && this.iadsDueS >= IADS_STEP_S - 1e-6) {
      const iadsDt = Math.round(this.iadsDueS * 1000) / 1000; // exact, so that the networks' own half seconds add up
      this.iadsDueS = 0;
      stepEngagementIads({
        dt: iadsDt,
        time: this.time,
        localPilotId: this.localPilotId,
        playerEnt,
        playerAlive: this.playerLive,
        playerPos: this.player.pos,
        targets: this.targets,
        ground: this.strike.ground,
        env: this.b.env,
        groundAt: this.groundAt,
        rng: this.b.rng,
        navalRadar: this.navalRadar,
        iads: this.iads,
        natoIads: this.natoIads,
        qra: this.qra,
        qraLookups: this.qraLookups,
        isAlive: (t) => this.alive(t),
        entityOf: (id) => this.b.entity(id),
        onQraSpawn: (sp) => {
          this.addTarget(sp.data, sp.track, 0, sp.team, {
            weaponIdOverride: sp.weaponIdOverride,
            rtbAirfieldId: sp.rtbAirfieldId,
            runwayLaunch: sp.runwayLaunch ? { ...sp.runwayLaunch, isQra: true } : undefined,
          });
        },
        events: this.events,
      });
    }
    // Once per scan of the radar network: a scan clears what the relay added, and the controllers take a new report no sooner than that.
    if (playerEnt && this.relayedScan !== this.navalRadar.scans) {
      this.relayedScan = this.navalRadar.scans;
      stepFoxhoundRelay({
        time: this.time,
        localPilotId: this.localPilotId,
        playerEnt,
        playerAlive: this.playerLive,
        env: this.b.env,
        groundAt: this.groundAt,
        targets: this.targets,
        isAlive: (t) => this.alive(t),
        iads: this.iads,
        navalRadar: this.navalRadar,
      });
    }
    this.trackEngagements();
    this.stepTargets(dt);
    this.stepGuns(dt);
    this.stepCrews();
    this.slaveRail(dt * SEEKER_EVERY);
    for (const m of this.missiles) {
      if (m.done) continue;
      const e = this.b.entity(m.id);
      if (!e) continue;
      e.pos = { ...m.st.pos };
      e.vel = { ...m.st.vel };
      e.q = velocityAttitude(m.st.vel);
      // Every step in the last two seconds before it reaches the target; pause autonomous radar looks when SARH illumination is lost.
      const tgt = this.b.entity(m.seeker.targetId);
      const ttg = tgt ? length(sub(tgt.pos, m.st.pos)) / Math.max(m.st.speedMs, 1) : Infinity;
      if (m.weapon.class === 'aam-sarh') {
        const sarhIllum = firedByAi(m)
          ? (() => {
            const shooter = m.shooterId ? this.targets.find((t) => t.id === m.shooterId) : undefined;
            return Boolean(shooter && this.alive(shooter) && aiIlluminating(shooter, m.seeker.targetId));
          })()
          : this.radar.isIlluminating(m.seeker.targetId);
        m.seeker.everyTicks = sarhIllum ? (ttg < 2 ? 1 : SEEKER_EVERY) : 999_999;
      } else {
        m.seeker.everyTicks = ttg < 2 ? 1 : SEEKER_EVERY;
      }
    }
    this.b.step(dt);
    // Step live hostile Soviet SAM batteries & naval air-defence missiles (when enabled for campaign sorties).
    const me = this.b.entity(PLAYER)!;
    const liveBlueTargets = this.targets.filter((t) => t.team === 'blue' && this.alive(t));
    const redAircraftPositions = this.targets.filter((t) => t.team === 'red' && this.alive(t)).map((t) => t.entity.pos);
    const incomingOrdnancePositions = this.missiles
      .filter((m) => !m.done && (m.weapon.class === 'ashm' || m.weapon.class === 'agm-arm' || m.weapon.class === 'agm-tv'))
      .map((m) => m.st.pos);
    const alertPositions: Vec3[] = [];
    for (const c of this.strike.craters) {
      if (this.time - c.time <= 180) alertPositions.push(c.pos);
    }
    for (const sm of this.samDefense.missiles) {
      if (!sm.done) alertPositions.push(sm.st.pos);
    }
    const samIadsCtx: SamIadsContext = {
      isSiteCued: (uid, branch, pos) => this.iads.isUnitCued(uid, branch, pos, this.time),
      redAircraftPositions,
      incomingOrdnancePositions,
      alertPositions,
    };
    const armMissiles = this.missiles
      .filter((m) => !m.done && m.weapon.class === 'agm-arm')
      .map((m) => ({ pos: m.st.pos, vel: m.st.vel }));
    this.samDefense.stepArmBlink(armMissiles, this.time, dt, this.strike.ground, this.b.rng, this.b.env.los);
    const samEvents = this.samDefense.step(
      dt,
      this.time,
      me,
      this.strike.ground,
      this.b.decoys,
      this.b.env,
      this.groundAt,
      this.b.rng,
      liveBlueTargets.map((t) => ({ id: t.id, obj: t.entity, damageSpec: t.data.damage ?? null })),
      this.playerSpec,
      samIadsCtx,
    );
    for (const se of samEvents) {
      this.events.push(se);
      if (se.kind === 'samLaunch' && (!se.targetId || se.targetId === PLAYER)) {
        this.shotsAtPlayer.set(se.missileId, { from: `${se.systemName} site`, rangeM: length(sub(me.pos, se.pos)) });
      }
      if (se.kind !== 'samHit') continue;
      if (!se.targetId || se.targetId === PLAYER) {
        if (this.playerSpec && this.struck && !this.struck.destroyed && !this.playerOut) {
          const g = this.samBurstGeometry(me.q, me.pos, me.vel, se);
          const rho = atmosphere(Math.max(0, se.pos.z)).density;
          const contact = se.contactFuzed ? nearestPart(this.playerSpec, this.struck, g.burstBody).part?.id ?? null : null;
          const r = applyBurst(this.playerSpec, this.struck, se.warhead, g.burstBody, g.axisBody, rho, this.b.rng, contact, g.relSpeed);
          this.noteBlow('sam', se.systemName, r.hits, se.vel ? cameFrom(sub(se.vel, me.vel)) : sub(se.pos, me.pos), {
            missileId: se.missileId, missM: length(g.burstBody), direct: Boolean(se.contactFuzed),
          });
          if (r.hits.length > 0) this.finishPlayerBurst(g.burstBody, r.hits, this.paper ? se.systemName : se.missileId, 'missile', 130);
        }
      } else {
        const idx = this.targets.findIndex((t) => t.id === se.targetId && this.alive(t));
        if (idx >= 0) this.applySamBurstToAiTarget(idx, se);
      }
    }
    // Step Blue Vixen radar, Sky Guardian RWR & AI WSO backseat.
    const liveRedTargets = this.targets.filter((t) => t.team === 'red' && this.alive(t));
    // Step live NATO Western airfield SAMs (MIM-23B I-HAWK & BAe Rapier) defending against Soviet raiders!
    const playerLiveForSams = this.playerLive;
    const blueAircraftPositions = [
      ...(playerLiveForSams ? [this.player.pos] : []),
      ...liveBlueTargets.map((t) => t.entity.pos),
    ];
    const natoAlertPositions: Vec3[] = [];
    for (const c of this.strike.craters) {
      if (this.time - c.time <= 180) natoAlertPositions.push(c.pos);
    }
    for (const fsm of this.samDefense.friendlyMissiles) {
      if (!fsm.done) natoAlertPositions.push(fsm.st.pos);
    }
    const natoIadsCtx: NatoSamIadsContext = {
      isSiteCued: (uid, pos) => this.natoIads.isUnitCued(uid, pos, this.time),
      blueAircraftPositions,
      incomingOrdnancePositions,
      alertPositions: natoAlertPositions,
      onOpticalSpot: (sp) => {
        this.natoIads.ingestAaaSpotReport({
          ...sp,
          faction: 'nato',
          isPlayer: false,
        }, this.time);
      },
    };
    const natoSamEvents = this.samDefense.stepFriendlySams(
      dt,
      this.time,
      liveRedTargets.map((t) => ({ id: t.id, obj: t.entity, damageSpec: t.data.damage ?? null })),
      this.strike.ground,
      this.b.env,
      this.groundAt,
      this.b.rng,
      this.b.decoys,
      natoIadsCtx,
    );
    for (const nse of natoSamEvents) {
      this.events.push(nse);
      if (nse.kind !== 'natoSamHit') continue;
      const idx = this.targets.findIndex((t) => t.id === nse.targetId && this.alive(t));
      if (idx >= 0) this.applySamBurstToAiTarget(idx, nse);
    }
    const liveAir = liveRedTargets.map((t) => ({ id: t.id, name: t.data.name, obj: t.entity, isFighter: Boolean(t.fighterAi) }));
    const rwrAir = liveRedTargets.map((t) => {
      const fAi = t.fighterAi;
      if (fAi) {
        const rdr = fAi.spec.radar;
        // Radar-less Yak-38M OR Soviet Lazur GCI radar-off EMCON: zero RWR emissions until radar snaps ON!
        if (!rdr || !fAi.radarEmitting) return { id: t.id, name: t.data.name, pos: t.entity.pos, symbol: null };
        const lockingPlayer = fAi.radarLocked && fAi.targetId === PLAYER;
        const launchingSarh = this.missiles.some(
          (m) => !m.done && m.team === 'red' && m.shooterId === t.id && m.seeker.targetId === PLAYER && m.weapon.class === 'aam-sarh',
        );
        return {
          id: t.id,
          name: t.data.name,
          pos: t.entity.pos,
          symbol: rdr.rwrSymbol,
          locking: lockingPlayer,
          launching: launchingSarh && lockingPlayer,
          maxRangeM: rdr.maxRangeM,
          fwd: qRotate(t.entity.q, { x: 1, y: 0, z: 0 }),
          fovDeg: rdr.fovDeg,
        };
      }
      const emitter = (t.data.airframe ?? registeredAircraftSpec(t.data.id))?.avionics?.searchEmitter;
      if (emitter) {
        return {
          id: t.id,
          name: t.data.name,
          pos: t.entity.pos,
          symbol: emitter.symbol,
          locking: false,
          launching: false,
          maxRangeM: emitter.maxRangeM,
          ...(emitter.fovDeg ? { fwd: qRotate(t.entity.q, { x: 1, y: 0, z: 0 }), fovDeg: emitter.fovDeg } : {}),
        };
      }
      return { id: t.id, name: t.data.name, pos: t.entity.pos, symbol: null };
    });
    const radarJammers = this.targets
      .filter((t) => t.team === 'red' && this.alive(t) && ((t.data.airframe ?? registeredAircraftSpec(t.data.id))?.avionics?.standoffJammerDb ?? 0) > 0)
      .map((t) => ({ id: t.id, pos: t.entity.pos, powerDb: (t.data.airframe ?? registeredAircraftSpec(t.data.id))?.avionics?.standoffJammerDb ?? 7 }));
    this.radar.step(dt, { pos: me.pos, vel: me.vel, q: me.q }, liveAir, this.strike.ground, this.b.env, false, radarJammers);
    const samRwr = this.samDefense.rwrState(this.strike.ground, this.time, PLAYER);
    const hasPlayerRwr = aircraftHasRwr(this.playerAircraftId);
    if (hasPlayerRwr) {
      this.rwr.step(
        dt, { pos: me.pos, q: me.q }, this.stores, this.strike.ground,
        rwrAir, this.b.env, false,
        samRwr.launching, this.samDefense.holdFire, { ...samRwr, activeGunLocks: this.activeGunLocks },
      );
    } else {
      this.rwr.threats = [];
    }
    const sunElevDeg = Math.asin(Math.max(-1, Math.min(1, this.b.env.sunDir.z))) / DEG;
    const lgbInFlight = this.strike.bombs.some((b) => b.weapon.class === 'lgb' && !b.safe);
    const sarhInFlight = this.missiles.some((m) => !m.done && !firedByAi(m) && m.weapon.class === 'aam-sarh');
    const selectedAaWeapon = this.trigger === 'air' && this.selected
      ? this.stores.find((s) => s.weapon.id === this.selected)?.weapon ?? null
      : null;
    const incomingSams = [
      ...this.samDefense.missiles
        .filter((m) => !m.done && (!m.targetId || m.targetId === PLAYER)
          && this.crewKnowsOfMissile(PLAYER, me, m.id, m.st.pos, m.st.motorOn, m.spec.guidanceMode !== 'ir', hasPlayerRwr, dt))
        .map((m) => ({
          id: m.id,
          name: m.spec.name,
          pos: m.st.pos,
          kind: (m.spec.guidanceMode === 'ir' ? 'aam-ir' : 'sam') as 'aam-ir' | 'sam',
        })),
      ...this.missiles
        .filter((m) => {
          if (m.done || m.team !== 'red' || m.seeker.targetId !== PLAYER) return false;
          // A radar-guided missile is heard on the warning receiver; without one, and for every heat seeker, it must be seen.
          return this.crewKnowsOfMissile(PLAYER, me, m.id, m.st.pos, m.st.motorOn, m.weapon.class === 'aam-sarh', hasPlayerRwr, dt);
        })
        .map((m) => ({
          id: m.id,
          name: m.weapon.name,
          pos: m.st.pos,
          kind: (m.weapon.class === 'aam-sarh' ? 'aam-sarh' : 'aam-ir') as 'aam-sarh' | 'aam-ir',
        })),
    ];
    for (const m of incomingSams) {
      this.warnCrew({ missileId: m.id, source: this.samDefense.missiles.some((x) => x.id === m.id) ? 'sam' : 'aam', guidance: m.kind === 'aam-ir' ? 'ir' : 'radar', weapon: m.name, pos: m.pos });
    }
    const airThreats = liveAir.map((a) => ({
      id: a.id,
      name: a.name,
      pos: a.obj.pos,
      vel: a.obj.vel,
      inReheat: (a.obj.engine?.reheat ?? 0) > 0.15,
      visualAreaM2: a.obj.signatures?.visual?.presentedAreaM2?.side,
      isFighter: a.isFighter,
    }));
    const capAlertedCount = this.targets.filter(
      (t) => t.team === 'red' && this.alive(t) && t.fighterAi && t.fighterAi.gciAlerted
        && t.fighterAi.targetId === PLAYER
        && (t.fighterAi.mode === 'intercept' || t.fighterAi.mode === 'dogfight'),
    ).length;
    const bayBombsLeft = this.stores.filter((s) => s.station.kind === 'bay').length;
    const wsoSt = this.wso.step(
      dt,
      {
        pos: me.pos,
        vel: me.vel,
        q: me.q,
        sunElevDeg,
        weightOnWheels: this.player.data.weightOnWheels,
        fuelKg: this.player.fuelKg,
        fuelCapacityKg: this.playerFuelCapKg,
        reheat: engineHeat(this.player.engines).reheat,
      },
      {
        stores: this.stores,
        ground: this.strike.ground,
        designatedUid: this.strike.designatedUid,
        selectedAgWeapon: this.selectedAgWeaponSpec(),
        lgbInFlight,
        radar: this.radar,
        rwr: this.rwr,
        env: this.b.env,
        airThreats,
        hostilitiesOpen: this.hostilitiesOpen,
        incomingSams,
        navalRadar: this.navalRadar.playerStatus,
        capAlertedCount,
        selectedAaWeapon,
        sarhInFlight,
        masterArm: this.strike.masterArm,
        bayCommand: this.strike.bayCommand,
        bayBombsLeft,
        setBayDoor: (cmd) => { this.strike.bayCommand = cmd; },
        designateGround: (uid) => { this.strike.designatedUid = uid; },
        dispense: (kind) => this.dispense(PLAYER, kind),
        crewReactionS: this.crewAlertness.reactionS,
        crewSpotFactor: this.crewAlertness.spotFactor,
      },
    );
    // If RIO/WSO acquired an STT air lock for a BVR shot, sync player's air target designation cleanly.
    if (this.radar.mode === 'STT' && this.radar.lockedId && this.targets.some((t) => t.id === this.radar.lockedId && this.alive(t))) {
      this.designatedId = this.radar.lockedId;
    }
    this.strike.laserSpot = wsoSt.laserOn ? wsoSt.targetPos : null;

    this.stepAgBayLaunches();
    for (const m of this.missiles) if (!m.done) this.stepMissile(m, dt);
    // Warn WSO if an active player SARH shot's illuminated target approaches radar gimbal limits during BVR crank
    const sarhMaxOffDeg = this.radar.profile.spec.gimbalDeg - 8;
    const myNose = qRotate(this.player.q, { x: 1, y: 0, z: 0 });
    for (const m of this.missiles) {
      if (m.done || m.team === 'red' || (m.shooterId && m.shooterId !== PLAYER) || m.weapon.class !== 'aam-sarh') continue;
      const tEnt = m.seeker.targetId ? this.b.entity(m.seeker.targetId) : undefined;
      if (!tEnt) continue;
      const d = sub(tEnt.pos, this.player.pos);
      const lenD = length(d);
      if (lenD > 1 && Math.acos(clamp(dot(myNose, d) / lenD, -1, 1)) / DEG >= sarhMaxOffDeg) {
        this.wso.notifyPlayerMissile('gimbal-warn', { targetName: tEnt.name });
        break;
      }
    }
    for (let i = this.missiles.length - 1; i >= 0; i--) {
      if (this.missiles[i]!.done) {
        this.b.remove(this.missiles[i]!.id);
        this.missiles.splice(i, 1);
      }
    }
    this.strike.step(dt, this.strikePlayer());
    this.playerPrev = { pos: { ...this.player.pos }, vel: { ...this.player.vel }, q: { ...this.player.q } };
  }

  /** The jet's state as the strike system reads it. */
  strikePlayer(): StrikePlayer {
    const s = this.player;
    return { pos: s.pos, vel: s.vel, q: s.q, omega: s.omega, weightOnWheels: s.data.weightOnWheels };
  }

  /** Enter: fire the current weapon, the picked bomb/A/G missile or the picked A/A missile. */
  fireCurrent(): { ok: boolean; message: string } {
    if (this.playerOut) return { ok: false, message: 'Switches safe: we have been shot down' };
    if (this.trigger === 'ground') {
      return this.selectedAgMissile ? this.fireAgMissile() : this.strike.pickle(this.strikePlayer());
    }
    return this.fire();
  }

  private updateAgTarget(m: MissileInFlight): GroundTarget | null {
    const los = this.b.env.los;
    const isTv = m.weapon.class === 'agm-tv';
    const inView = (g: GroundTarget): boolean =>
      !los || lineOfSight(los, m.st.pos, { x: g.pos.x, y: g.pos.y, z: g.pos.z + Math.max(2, g.type.sizeM[2] * 0.5) }, { k: isTv ? K_OPTICAL : K_RADAR }).clear;
    const irClear = (g: GroundTarget): boolean =>
      transmission(this.b.env.air, m.st.pos, { x: g.pos.x, y: g.pos.y, z: g.pos.z + Math.max(1.5, g.type.sizeM[2] * 0.45) }, 'ir').t >= 0.08;
    return updateAgMissileTarget(m, this.strike.ground, (uid) => this.samDefense.isSuppressed(uid, this.time), inView, irClear);
  }

  private guidanceCommand(m: MissileInFlight, dt: number): Vec3 {
    const targetEnt = m.seeker.targetId ? this.b.entity(m.seeker.targetId) : undefined;
    return computeGuidanceCommand({
      m, dt, groundAt: this.groundAt, targets: this.targets,
      isAlive: (t) => this.alive(t),
      isPlayerRadarIlluminating: (targetId) => Boolean(targetId && this.radar.isIlluminating(targetId)),
      targetPos: targetEnt ? targetEnt.pos : null,
      targetVel: targetEnt ? targetEnt.vel : null,
      rng: this.b.rng,
    });
  }

  private stepMissile(m: MissileInFlight, dt: number): void {
    const liveAgTgt = m.groundTargetPos ? this.updateAgTarget(m) : null;
    if (!m.fooledBy && m.seeker.state.mode === 'decoyed') m.fooledBy = m.seeker.state.reason;
    if (m.defect === 'motor') {
      m.fs = { ...m.fs, boostThrustN: 0, sustainThrustN: 0 };
      if (m.st.t > 1.5) return this.end(m, 'motor did not light');
    }
    if (m.defect === 'guidance' && m.st.t > 4) return this.end(m, 'guidance failed');
    this.judgeBreak(m, dt);
    if (m.outTurned && m.seeker.state.mode !== 'lost') m.seeker.state.mode = 'lost';
    const cmd = this.guidanceCommand(m, dt);
    m.prevPos = { ...m.st.pos };
    stepMissileFlight(m.fs, m.st, cmd, this.windAt(m.st.pos, this.time), dt, this.deltaT);
    const w = m.weapon;
    const armed = m.st.t >= (w.fuze?.armingS ?? 0.5);
    // Air-to-surface missile impact / proximity detonation against its ground/sea target.
    if (m.groundTargetPos) {
      const distToTgt = length(sub(m.st.pos, m.groundTargetPos));
      m.closestM = Math.min(m.closestM, distToTgt);
      // Soviet shipboard AK-630 30mm CIWS (MR-123 Bass Tilt) & PK-2/PK-16 chaff terminal defense vs Sea Eagle.
      // Historically calibrated (1986 Northern Fleet + Slava/Moskva lessons):
      //  - Effective Bass Tilt sea-skimmer engagement window is ~1.85 km down to ~250 m (~5 s).
      //  - Finite Bass Tilt channels per engaged flank (2 on Kirov/Kiev/Slava, 1 on escorts) saturate against salvos!
      //  - Rough weather/rain sea clutter and prior ship damage further degrade intercept probability. The launching jet's own jammer does not help.
      if (w.class === 'ashm' && !m.ciwsChecked && distToTgt <= (w.profile?.seaSkim?.gunDefenceRangeM ?? 0) && this.samDefense.enabled && !this.samDefense.holdFire && m.groundTargetUid) {
        m.ciwsChecked = true;
        const ship = liveAgTgt ?? this.strike.ground.find((g) => g.uid === m.groundTargetUid && !g.destroyed);
        const vessel = ship ? SOVIET_VESSEL_SPECS[ship.type.id] : undefined;
        if (ship && vessel && vessel.aaArmament.seaSkimmerDefProb > 0) {
          const maxChannels = vessel.aaArmament.closeInChannels ?? 1;
          const prevTimes = (this.shipCiwsEngagedAt.get(ship.uid) ?? []).filter((t0) => this.time - t0 < 6.0);
          if (prevTimes.length < maxChannels) {
            prevTimes.push(this.time);
            this.shipCiwsEngagedAt.set(ship.uid, prevTimes);
            // Count simultaneous Sea Eagles closing inside 7 km on this ship (salvo saturation degrades Bass Tilt slew/re-lock)
            let salvoCount = 0;
            for (const other of this.missiles) {
              if (!other.done && other.weapon.class === 'ashm' && other.groundTargetUid === ship.uid && length(sub(other.st.pos, ship.pos)) <= 7_000) {
                salvoCount++;
              }
            }
            const salvoScale = salvoCount >= 3 ? 0.45 : salvoCount === 2 ? 0.65 : 1.0;
            const rainFrac = this.b.env.air ? Math.max(0, Math.min(1, this.b.env.air.rainMmH(m.st.pos.x, m.st.pos.y, m.st.pos.z) / 20)) : 0;
            const weatherScale = 1 - 0.35 * rainFrac;
            const dmgFrac = Math.max(0, Math.min(1, ship.damage));
            const dmgScale = (1 - 0.5 * dmgFrac) * (ship.burning || ship.withdrawing ? 0.30 : 1.0);
            const pDef = Math.min(
              0.35,
              vessel.aaArmament.seaSkimmerDefProb * salvoScale * weatherScale * dmgScale * Math.min(1.2, this.samDefense.lethalityScale),
            );
            if (this.b.rng.chance(pDef)) {
              m.fooledBy = vessel.aaArmament.chaffSystem ? 'chaff' : null;
              return this.end(m, `intercepted by ${ship.type.name} ${vessel.aaArmament.chaffSystem ?? 'close-in gun'} defense`);
            }
          }
        }
      }
      const prox = Math.max(w.fuze?.proximityM ?? 10, 14);
      const ground = Math.max(this.groundAt(m.st.pos.x, m.st.pos.y), 0);
      const hullHit = Boolean(
        liveAgTgt &&
        insideFootprint(liveAgTgt, m.st.pos.x, m.st.pos.y) &&
        m.st.pos.z <= liveAgTgt.pos.z + Math.max(4, liveAgTgt.type.sizeM[2] + 3),
      );
      const directHit = hullHit || distToTgt <= prox;
      if (armed && (directHit || m.st.pos.z <= ground + 1)) {
        const sapBuried = directHit && w.fuze?.type === 'impact-delay';
        if (w.warhead) this.strike.burstWarhead({ ...m.st.pos, z: Math.max(m.st.pos.z, ground + 0.5) }, w.name, w.warhead, sapBuried, this.strikePlayer(), firedByAi(m) ? m.shooterId : undefined);
        if (w.class === 'agm-arm' && directHit && liveAgTgt && !liveAgTgt.destroyed && liveAgTgt.type.kind === 'ship') {
          this.samDefense.suppressSite(liveAgTgt.uid, this.time, 120, this.strike.ground);
        }
        if (!firedByAi(m) && directHit) {
          this.wso.notifyPlayerMissile('splash', { targetName: m.groundTargetName });
        }
        m.done = true;
        m.outcome = directHit ? 'hit' : 'impact';
        return;
      }
      const midPos = scale(add(m.prevPos, m.st.pos), 0.5);
      const midGnd = Math.max(this.groundAt(midPos.x, midPos.y), 0);
      if (m.st.pos.z <= ground || midPos.z <= midGnd) return this.end(m, 'hit the ground');
      // BAe ALARM parachute-retarded loiter: when emitter blinks dark after motor burnout, hang aloft on chute (up to 95 s) waiting for radar restart
      const hang = w.profile?.antiRadiation;
      const alarmLoitering = hang !== undefined && w.class === 'agm-arm' && m.seeker.state.mode === 'memory' && !m.st.motorOn;
      if (alarmLoitering) {
        const hSpd = Math.hypot(m.st.vel.x, m.st.vel.y);
        if (hSpd > hang.loiterSpeedMs) {
          const scH = hang.loiterSpeedMs / hSpd;
          m.st.vel.x *= scH;
          m.st.vel.y *= scH;
        }
        m.st.vel.z = Math.max(m.st.vel.z, -hang.loiterSinkMs);
        m.st.speedMs = length(m.st.vel);
      }
      const maxAgFlightLimit = alarmLoitering ? Math.max(m.fs.maxFlightS, hang.loiterS) : m.fs.maxFlightS;
      if (m.st.t > maxAgFlightLimit) return this.end(m, 'ran out of time and self-destructed');
      if (!alarmLoitering && !m.st.motorOn && m.st.speedMs < m.fs.minSpeedMs) return this.end(m, 'ran out of speed and self-destructed');
      return;
    }
    // Every SARH missile (player or AI) needs continuous shooter STT radar illumination on its target.
    if (m.weapon.class === 'aam-sarh') {
      const fromAi = firedByAi(m);
      const shooter = fromAi && m.shooterId ? this.targets.find((t) => t.id === m.shooterId) : undefined;
      const shooterAlive = fromAi ? Boolean(shooter && this.alive(shooter)) : true;
      const illuminating = fromAi
        ? Boolean(shooterAlive && aiIlluminating(shooter!, m.seeker.targetId))
        : this.radar.isIlluminating(m.seeker.targetId);
      if (illuminating) {
        m.illuminationLostS = 0;
      } else {
        m.illuminationLostS = (m.illuminationLostS ?? 0) + dt;
        m.seeker.state.mode = 'memory';
        m.seeker.state.reason = 'illumination lost';
        const maxCoastS = shooterAlive ? Math.min(2.4, w.seeker?.memoryS ?? 2.4) : 0.6;
        if (m.illuminationLostS >= maxCoastS) {
          m.seeker.state.mode = 'lost';
          return this.end(m, shooterAlive ? 'lost illumination (defeated)' : 'shooter destroyed (lost illumination)');
        }
      }
    }
    // Check physical contact (even unarmed kinetic impact!) & armed proximity/direct fuze against the player's airframe boxes
    const me = this.b.entity(PLAYER);
    const playerAlive = Boolean(me && this.playerLive);
    if (m.team === 'red' && me && playerAlive) {
      const mePrev = this.playerPrev?.pos ?? sub(me.pos, scale(me.vel, dt));
      const ca = closestApproach(sub(m.prevPos, mePrev), sub(m.st.vel, me.vel), dt);
      if (m.seeker.targetId === PLAYER) m.closestM = Math.min(m.closestM, ca.distanceM);
      const res = checkMissileFuzeAgainstAirframe(
        m, PLAYER, me.pos, mePrev, me.vel, me.q, this.playerSpec, this.playerDamage, dt, this.time, armed,
      );
      if (res) {
        if (!armed) {
          const partId = res.partId ?? this.playerSpec?.parts[0]?.id;
          const burstBody = qRotateInv(me.q, sub(res.pos, me.pos));
          const axisBody = qRotateInv(me.q, normalize(sub(m.st.vel, me.vel)));
          if (partId && this.playerSpec && this.playerDamage) {
            const struck = this.hitPlayerParts([{ partId, points: 18 }], m.weapon.name, {
              incendiary: false,
              localPos: burstBody,
              localDir: axisBody,
              caliberMm: 57,
              markKind: 'autocannon',
            });
            this.noteBlow('aam', m.weapon.name, struck, cameFrom(sub(m.st.vel, me.vel)), { missileId: m.id, from: m.shooterName ?? null, direct: true });
          }
          return this.end(m, 'kinetic impact (unarmed)');
        }
        const burstWorld = res.pos;
        const rho = atmosphere(burstWorld.z).density;
        const burstBody = qRotateInv(me.q, sub(burstWorld, me.pos));
        const rel = sub(m.st.vel, me.vel);
        const axisBody = qRotateInv(me.q, normalize(rel));
        if (this.playerSpec && this.struck && w.warhead) {
          const r = applyBurst(
            this.playerSpec,
            this.struck,
            w.warhead,
            burstBody,
            axisBody,
            rho,
            this.b.rng,
            res.direct ? (res.partId ?? this.playerSpec.parts[0]?.id ?? null) : null,
            length(rel),
          );
          this.noteBlow('aam', m.weapon.name, r.hits, cameFrom(rel), { missileId: m.id, from: m.shooterName ?? null, missM: res.distanceM, direct: res.direct });
          if (r.hits.length > 0) this.finishPlayerBurst(burstBody, r.hits, m.weapon.name, 'missile', 90);
        }
        this.events.push({
          kind: 'burst', time: this.time, missileId: m.id, pos: burstWorld, targetId: PLAYER,
          targetName: 'your aircraft', missM: res.distanceM, direct: res.direct, hits: [],
          killed: Boolean(this.struck?.destroyed), cause: this.struck?.cause ?? m.weapon.name,
        });
        m.done = true;
        m.outcome = 'hit';
        return;
      }
    }

    // The fuze: physical contact (even unarmed) or armed proximity/delayed burst against any live opposite-team air target
    const mTeam = m.team ?? 'blue';
    for (const t of this.targets) {
      if (t.down || t.calledDead || t.team === mTeam) continue;
      const e = t.entity;
      const tgtPrevPos = sub(e.pos, scale(e.vel, dt));
      const res = checkMissileFuzeAgainstAirframe(
        m, t.id, e.pos, tgtPrevPos, e.vel, e.q, t.data.damage ?? null, t.damage, dt, this.time, armed,
      );
      if (res) {
        if (!armed) {
          const partId = res.partId ?? t.data.damage?.parts[0]?.id;
          if (partId && t.damage && t.data.damage) {
            this.hitTargetPart(this.targets.indexOf(t), partId, 18, false, !m.shooterId || m.shooterId === PLAYER, m.shooterId ?? PLAYER);
          }
          return this.end(m, 'kinetic impact (unarmed)');
        }
        this.burst(m, res.pos, t, res.direct, res.partId, res.distanceM);
        return;
      }
    }

    if (m.team === 'red' && m.seeker.targetId === PLAYER && me) {
      const relMe = sub(m.st.pos, me.pos);
      if (m.st.t > 1.2 && m.seeker.state.mode === 'lost' && dot(relMe, sub(m.st.vel, me.vel)) > 0 && length(relMe) > 250) {
        return this.end(m, 'lost lock (defeated)');
      }
      const gnd = Math.max(this.groundAt(m.st.pos.x, m.st.pos.y), 0);
      if (m.st.pos.z <= gnd) return this.end(m, 'hit the ground');
      if (m.st.t > m.fs.maxFlightS) return this.end(m, 'ran out of fuel');
      if (!m.st.motorOn && m.st.speedMs < m.fs.minSpeedMs) return this.end(m, 'ran out of speed');
      return;
    }

    const tgt = this.target(m.seeker.targetId);
    if (tgt) {
      const tgtPrevPos = sub(tgt.entity.pos, scale(tgt.entity.vel, dt));
      m.closestM = Math.min(m.closestM, closestApproach(sub(m.prevPos, tgtPrevPos), sub(m.st.vel, tgt.entity.vel), dt).distanceM);
    }
    // A seeker that has lost everything cannot find the target again from behind it: once it is flying away from the target, it has missed.
    // (It would fly on until its speed ran out; the game calls the miss here so the message and the weapon camera do not wait for that.)
    if (tgt && m.seeker.state.mode === 'lost' && m.st.t > 1) {
      const rel = sub(m.st.pos, tgt.entity.pos);
      if (dot(rel, sub(m.st.vel, tgt.entity.vel)) > 0 && length(rel) > 300) return this.end(m, 'lost its target');
    }
    const ground = Math.max(this.groundAt(m.st.pos.x, m.st.pos.y), 0);
    const midPos = scale(add(m.prevPos, m.st.pos), 0.5);
    const midGnd = Math.max(this.groundAt(midPos.x, midPos.y), 0);
    if (m.st.pos.z <= ground || midPos.z <= midGnd) return this.end(m, 'hit the ground');
    if (m.st.t > m.fs.maxFlightS) return this.end(m, 'ran out of time and self-destructed');
    if (!m.st.motorOn && m.st.speedMs < m.fs.minSpeedMs) return this.end(m, 'ran out of speed and self-destructed');
  }

  private burst(m: MissileInFlight, pos: Vec3, primary: CombatTarget, direct: boolean, partId: string | null, missM: number): void {
    const w = m.weapon;
    let hits: PartHit[] = [];
    let killed = false;
    let cause: string | null = null;
    const byPlayer = !m.shooterId || m.shooterId === PLAYER;
    if (w.warhead) {
      const rho = atmosphere(pos.z).density;
      for (const t of this.targets) {
        if (t.down || t.calledDead || !t.damage || !t.data.damage) continue;
        if (length(sub(t.entity.pos, pos)) > BURST_REACH_M) continue;
        const burstBody = qRotateInv(t.entity.q, sub(pos, t.entity.pos));
        // The fragments fly out from a warhead that is itself moving fast past the target: in the target's frame the belt leans forwards.
        const rel = sub(m.st.vel, t.entity.vel);
        const axisBody = qRotateInv(t.entity.q, normalize(rel));
        const wasDestroyed = t.damage.destroyed;
        const r = applyBurst(t.data.damage, t.damage, w.warhead, burstBody, axisBody, rho, this.b.rng, t === primary && direct ? partId : null, length(rel));
        if (r.hits.length > 0) {
          this.noteDamage(t, m.shooterId ?? PLAYER);
          evaluateWeaponDamage({ spec: t.data.damage, state: t.damage, struckParts: r.hits, rng: this.b.rng });
          this.syncAiWeaponDamage(t);
          const nEng = Math.max(1, t.data.enginesM?.length ?? 1);
          t.fx = anyHurt(t.damage) ? computeAirframeFx(t.data.damage, t.damage, nEng) : null;
        }
        if (t === primary) hits = r.hits;
        if (t.damage.destroyed && !wasDestroyed) {
          if (t === primary) { killed = true; cause = t.damage.cause; }
          this.startFall(t);
        }
      }
    }
    this.events.push({ kind: 'burst', time: this.time, missileId: m.id, pos, targetId: primary.id, targetName: primary.data.name, missM, direct, hits, killed, cause, byPlayer });
    if (byPlayer && !killed) this.wso.notifyPlayerMissile('splash', { targetName: primary.data.name });
    m.done = true;
    m.outcome = killed ? 'kill' : 'hit';
  }

  private end(m: MissileInFlight, reason: string): void {
    m.done = true;
    m.outcome = reason;
    const byPlayer = !m.shooterId || m.shooterId === PLAYER;
    if (byPlayer) {
      this.wso.notifyPlayerMissile('miss', { targetName: m.groundTargetName, wasSarh: m.weapon.class === 'aam-sarh' });
    }
    if (m.shooterId && reason.startsWith('intercepted')) {
      this.report({ ownerId: m.shooterId, kind: 'intercepted', name: m.groundTargetName ?? 'target', weapon: m.weapon.name });
    }
    this.events.push({ kind: 'miss', time: this.time, missileId: m.id, pos: { ...m.st.pos }, reason, closestM: m.closestM, fooledBy: m.fooledBy, byPlayer });
  }
}
