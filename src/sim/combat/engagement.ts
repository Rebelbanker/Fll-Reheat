import type { Signatures } from '../signatures';
import { atmosphere } from '../atmosphere';
import { attitudeFromEuler } from '../attitude';
import type { SimState } from '../sim';
import { DEG, add, cross, dot, length, normalize, qRotate, qRotateInv, scale, sub, type Quat, type Vec3 } from '../vec';
import type { CarriedStore, WeaponSpec } from '../weapons';
import { Battlespace, blankObject, type BattleEntity, type BattleEnvironment, type SensorUnit } from '../battle/battlespace';
import { engineHeat } from '../battle/sensorCheck';
import { angleBetween, rotateTowards } from '../sensors/seeker';
import { K_OPTICAL, lineOfSight } from '../sensors/lineOfSight';
import { transmission } from '../sensors/transmission';
import { ejectDecoy, type CountermeasureFit, type DecoyKind } from '../countermeasures';
import { applyBurst, applyDirectHit, nearestPart, newDamageState, stepFires, type DamageSpec, type DamageState, type PartHit } from './damage';
import { computeAirframeFx, noFx, type AirframeFx } from './airframeFx';
import { needsLimp, startLimp, stepLimp, type LimpState } from './limpFlight';
import { muzzleWorld, newGunState, shellDamage, shellVsJet, stepGun, stepShell, SHELL_LIFE_S, type GunSpec, type GunState, type JetPose, type Shell } from './gun';
import { closestApproach, flightSpecOf, newMissileFlight, pnCommand, stepMissileFlight, type MissileFlightSpec, type MissileFlightState } from './missileFlight';
import { racetrackState, stepFall, tasFromKias, trackLength, type FallState, type Racetrack } from './targetFlight';
import { Strike, type StrikeEvent, type StrikePlayer } from './strike';
import { insideFootprint, type GroundTarget } from './groundTargets';
import { AirborneRadar } from '../avionics/radar';
import { RwrSystem } from '../avionics/rwr';
import { WsoDirector } from '../avionics/wso';
import { SamDefenseDirector, type SamEvent } from './samSite';
import { createFighterAi, fighterAiSpecFor, stepFighterAi, type FighterAiState } from './fighterAi';
import { NAVAL_RADAR_SPECS, NavalRadarNetwork, type NavalTrackedAircraft } from './navalRadar';
import { SOVIET_VESSEL_SPECS } from './navalSpecs';

// The engagement: the player's jet, practice targets and the missiles in flight, all in one battlespace (claude/WEAPONS-PLAN.md, build W3).
// The player picks a heat-seeking missile (Backspace), the seeker on the rail looks at the target the player has chosen (T) and growls when
// it sees it; Enter fires. In flight the missile's own seeker re-checks what it can see 50 times a second (every step in the last two seconds):
// terrain, the Earth's curve, cloud, the sun and how hot the target looks from where the missile is (section 4b). Proportional navigation
// steers it; an infrared proximity fuze sets the warhead off at the closest pass; fragments and blast damage the target part by part.
// Flares and chaff (build CM1): the player throws them out with X and C; a target with a crew throws them out when the crew sees a missile
// coming (src/sim/countermeasures.ts). Every seeker sees them as it sees anything else, so they decoy it or not for physical reasons.
// Pure and deterministic like the rest of the sim: tests fly whole engagements without a browser.

export const PLAYER = 'me';

export interface TargetData {
  id: string;
  name: string;
  signatures: Signatures;
  power: { power: number; reheat: number };
  speedKias?: number;
  cruiseMs: number;
  damage?: DamageSpec;
  enginesM?: Array<[number, number, number]>;
  /** A defensive cannon and its gunner (build D1). */
  gun?: GunSpec;
  /** Its flares and chaff, with the crew that uses them. */
  countermeasures?: CountermeasureFit;
}

/** What an aircraft has left to throw out, and (for a target) what its crew has seen and is about to throw out. */
export interface CountermeasureState {
  fit: CountermeasureFit;
  /** Cartridges left in each dispenser, in the fit's order. */
  left: number[];
  /** The next dispenser of each kind to use (they take turns, left and right). */
  turn: Record<DecoyKind, number>;
  /** Missiles the crew has already noticed. */
  seen: Set<string>;
  /** Cartridges due out, with when. */
  queue: Array<{ atS: number; kind: DecoyKind }>;
  nextLookS: number;
}

export interface CombatTarget {
  id: string;
  team: 'blue' | 'red';
  data: TargetData;
  entity: BattleEntity;
  track: Racetrack;
  /** Distance flown round the track, metres. */
  s: number;
  kias: number;
  damage: DamageState | null;
  /** What the damage does to the flight (build D1); null while it is undamaged. */
  fx: AirframeFx | null;
  /** Set once a hurt wing or tail makes it leave its racetrack and fly damaged. */
  limp: LimpState | null;
  /** Its gunner (build D1), if it has a gun. */
  gun: GunState | null;
  /** Active carrier-defense, Soviet interceptor, or RAF Lightning F.6 escort AI. */
  fighterAi?: FighterAiState | null;
  /** Optional flight-lead target ID for welded-wing Soviet pairs (lead loss causes brief disorientation). */
  elementLeadId?: string;
  fall: FallState | null;
  /** The wreck has hit the ground or the sea. */
  down: boolean;
}

export interface MissileInFlight {
  id: string;
  weapon: WeaponSpec;
  stationId: string;
  /** 'blue' = player-launched, 'red' = hostile fighter-launched (e.g. R-60M, R-73, R-24R, R-27R, R-33). */
  team?: 'blue' | 'red';
  shooterId?: string;
  shooterName?: string;
  /** Accumulated seconds a hostile SARH missile has lacked continuous STT illumination from its launching fighter. */
  illuminationLostS?: number;
  fs: MissileFlightSpec;
  st: MissileFlightState;
  seeker: SensorUnit;
  /** Guidance's own estimate of the line of sight and its turn rate, and the seeker's slowly wandering aiming error. */
  guide: { u: Vec3 | null; omega: Vec3; noise: Vec3 };
  prevPos: Vec3;
  done: boolean;
  outcome: string | null;
  /** Closest it has come to its target, metres (for the miss message). */
  closestM: number;
  /** When its proximity fuze saw a target and the warhead will go off (after the fuze delay), seconds; null until then. */
  fuzeAtS: number | null;
  /** What first pulled its seeker off the target ('flare', 'chaff', 'sun'), or null. */
  fooledBy: string | null;
  /** For air-to-surface missiles (AGM-65D / ALARM / Sea Eagle): locked ground/ship target uid, display name, and live aim point. */
  groundTargetUid?: string;
  groundTargetName?: string;
  groundTargetPos?: Vec3;
  /** True once shipboard AK-630 CIWS / PK-2 chaff terminal defense has been evaluated against this AShM. */
  ciwsChecked?: boolean;
}

export type CombatEvent =
  | { kind: 'launch'; time: number; missileId: string; weapon: string; stationId: string; locked: boolean }
  | { kind: 'enemyMissileLaunch'; time: number; missileId: string; shooterId: string; shooterName: string; weapon: string; pos: Vec3 }
  | { kind: 'escortCallout'; time: number; shooterId: string; shooterName: string; text: string }
  | { kind: 'burst'; time: number; missileId: string; pos: Vec3; targetId: string | null; targetName: string | null; missM: number; direct: boolean; hits: PartHit[]; killed: boolean; cause: string | null }
  | { kind: 'miss'; time: number; missileId: string; pos: Vec3; reason: string; closestM: number; fooledBy: string | null }
  | { kind: 'dispense'; time: number; ownerId: string; decoy: DecoyKind; left: number }
  | { kind: 'crewSaw'; time: number; targetId: string; targetName: string; missileId: string }
  | { kind: 'kill'; time: number; targetId: string; targetName: string; cause: string }
  | { kind: 'crash'; time: number; targetId: string; targetName: string; pos: Vec3 }
  /** A round or fragment hit an aircraft (build D1): which part, how hard, and where in the world. */
  /** A gunner opens fire: a burst of `durS` seconds from `pos`. */
  | { kind: 'gunBurst'; time: number; shooterId: string; shooterName: string; durS: number; pos: Vec3 }
  | { kind: 'hit'; time: number; targetId: string; targetName: string; partId: string; partName: string; points: number; destroyedNow: boolean; fireNow: boolean; pos: Vec3; byId: string }
  | SamEvent
  | StrikeEvent;

export interface CombatSetup {
  env: BattleEnvironment;
  player: SimState;
  playerSignatures: Signatures | null;
  playerStoresRcsM2: number;
  stores: CarriedStore[];
  groundAt: (x: number, y: number) => number;
  windAt?: (p: Vec3, t: number) => Vec3;
  /** The player's jet's flares and chaff. */
  playerCountermeasures?: CountermeasureFit;
  /** Where the player's jet can be hurt (build D1). None: it cannot be hit. */
  playerDamage?: DamageSpec;
  playerEngineCount?: number;
  /** Aircraft spec id (e.g. 'tsr2', 'f-4j') to configure authentic WSO / RIO backseat profile. */
  playerAircraftId?: string;
  /** Internal fuel capacity (kg) for WSO/RIO Bingo fuel warnings. */
  playerFuelCapacityKg?: number;
  /** Weapon specs available to hostile AI fighters (e.g. 'r-60m' for Yak-38M Forger). */
  hostileWeapons?: ReadonlyMap<string, WeaponSpec>;
  /** Whether hostilities are open (false in Turn 1 peacetime overflight -> Soviet fighters hold fire). */
  hostilitiesOpen?: boolean;
  seed?: number;
}

/** Steps between seeker looks: 50 times a second at the sim's 100 Hz, every step in the last two seconds. */
const SEEKER_EVERY = 2;
/** Guidance smooths its line-of-sight rate over this long; the seeker's aiming error wanders over this long (estimated). */
const GUIDE_TAU_S = 0.08;
const NOISE_TAU_S = 0.3;
/** No steering for this long after launch, while the missile clears the rail. */
const RAIL_CLEAR_S = 0.15;
/** Fragments are checked against targets out to this distance. */
const BURST_REACH_M = 120;
/** A crew looks round for missiles this often, seconds. */
const CREW_LOOK_S = 0.25;

/** Has anything been hurt, burnt or put out of action? (Cheap: lets undamaged targets skip the flight-effects work.) */
function anyHurt(st: DamageState): boolean {
  if (st.destroyed || st.enginesOut.length > 0) return true;
  for (const k in st.parts) {
    const p = st.parts[k]!;
    if (p.destroyed || p.burning || p.hp < p.maxHp) return true;
  }
  return false;
}

/** The running engines' exhausts, where a heat-seeker steers (the middle of the airframe if it has no engine positions). */
function hotSpots(data: TargetData, enginesOut: number[]): Vec3[] | undefined {
  if (!data.enginesM || data.enginesM.length === 0) return undefined;
  const on = data.enginesM.filter((_, i) => !enginesOut.includes(i)).map(([x, y, z]) => ({ x, y, z }));
  return on.length > 0 ? on : undefined;
}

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
  /** Multi-mode Blue Vixen airborne radar (Phase B: RWS/TWS/STT/SEA/GMTI). */
  readonly radar = new AirborneRadar();
  /** Sky Guardian 200 RWR and Sky Shadow ECM jammer (Phase B). */
  readonly rwr = new RwrSystem();
  /** AI-only WSO / RIO backseat director (aircraft-specific: TSR-2 GR.2/GR.3A WSO or F-4J RIO). */
  readonly wso: WsoDirector;
  /** Live hostile Soviet ground SAM & naval air-defence director (active during campaign sorties). */
  readonly samDefense = new SamDefenseDirector();
  /** Live Soviet Northern Fleet shipborne air-search radar & naval GCI fighter-control network. */
  readonly navalRadar = new NavalRadarNetwork();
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
  playerGunRounds: number;
  /** True while the player's 20mm Vulcan gunpod is actively firing rounds. */
  playerGunFiring = false;
  private playerGunTrigger = false;
  private playerGunAcc = 0;
  /** Selected standoff air-to-ground missile weapon id (agm-65d / alarm / sea-eagle), or null. */
  selectedAgMissile: string | null = null;
  /** Which kind of weapon Enter fires. Strike Fighters 2 keeps one "current weapon"; Backspace makes it a missile, `\` a bomb or A/G missile. */
  trigger: 'air' | 'ground' = 'air';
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
  private readonly hostileWeapons: ReadonlyMap<string, WeaponSpec>;
  /** Whether Soviet AI fighters may engage and fire missiles/guns (false during peacetime Turn 1). */
  hostilitiesOpen: boolean;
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
    this.stores = [...o.stores];
    this.groundAt = o.groundAt;
    this.windAt = o.windAt ?? (() => ({ x: 0, y: 0, z: 0 }));
    this.hostileWeapons = o.hostileWeapons ?? new Map();
    this.hostilitiesOpen = o.hostilitiesOpen ?? true;
    this.b.env = { ...this.b.env, windAt: this.windAt };
    this.player = o.player;
    this.playerSpec = o.playerDamage ?? null;
    this.playerDamage = this.playerSpec ? newDamageState(this.playerSpec) : null;
    this.playerEngines = o.playerEngineCount ?? 2;
    this.playerFuelCapKg = o.playerFuelCapacityKg ?? 0;
    if (o.playerAircraftId === 'f-4j') {
      this.playerGunMaxRounds = 1200;
      this.playerGunCaliberMm = 20;
      this.playerGunName = '20mm Vulcan';
      this.playerGunMuzzleMs = 1030;
      this.playerGunStepS = 0.04;
      this.playerGunRoundsPerBurst = 4;
      this.playerGunDamage = 28;
    } else if (o.playerAircraftId === 'lightning-f6') {
      // Twin 30mm ADEN Mk.4 revolver cannons in F.6 ventral pack (2 × 120 = 240 rounds, 790 m/s, heavy 30mm HEI shells)
      this.playerGunMaxRounds = 240;
      this.playerGunCaliberMm = 30;
      this.playerGunName = '30mm ADEN';
      this.playerGunMuzzleMs = 790;
      this.playerGunStepS = 0.05;
      this.playerGunRoundsPerBurst = 2;
      this.playerGunDamage = 68;
    } else {
      this.playerGunMaxRounds = 0;
      this.playerGunCaliberMm = 0;
      this.playerGunName = 'None';
      this.playerGunMuzzleMs = 0;
      this.playerGunStepS = 0.05;
      this.playerGunRoundsPerBurst = 0;
      this.playerGunDamage = 0;
    }
    this.playerGunRounds = this.playerGunMaxRounds;
    this.wso = new WsoDirector(o.playerAircraftId);
    this.playerFx = noFx(this.playerEngines);
    this.strike = new Strike({
      stores: () => this.stores,
      removeStore: (c) => { this.stores = this.stores.filter((x) => x !== c); this.storesChanged = true; },
      emit: (e) => {
        this.events.push(e);
        if (e.kind === 'groundKill') this.wso.notifyGroundKill(e.uid, e.name);
        else if (e.kind === 'bombRelease') {
          const b = this.strike.bombs[this.strike.bombs.length - 1];
          this.wso.notifyWeaponRelease(b?.weapon.class ?? 'bomb', e.weapon);
        }
      },
      groundAt: this.groundAt,
      windAt: this.windAt,
      rng: this.b.rng,
    });
    this.strike.autoSelect();
    if (!this.strike.selectedId) {
      const agm = this.agMissilesOnBoard()[0];
      if (agm) this.selectedAgMissile = agm.id;
    }
    // A bomber with bombs or A/G missiles aboard starts with air-to-ground as its current weapon; a fighter with A/A missiles only keeps A/A.
    if (this.strike.selectedId || this.selectedAgMissile) this.trigger = 'ground';
    if (o.playerCountermeasures) this.cm.set(PLAYER, newCmState(o.playerCountermeasures));
    this.b.add({ ...blankObject(PLAYER, o.playerSignatures, o.player.pos), name: 'TSR-2', team: 'blue', kind: 'aircraft', storesRcsM2: o.playerStoresRcsM2 });
    this.syncPlayer(o.player, o.playerStoresRcsM2);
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

  syncPlayer(s: SimState, storesRcsM2: number): void {
    this.player = s;
    this.b.sync(PLAYER, {
      pos: s.pos, vel: s.vel, q: s.q, mach: s.data.mach, engine: engineHeat(s.engines), gearDown: s.gearPos,
      bayOpen: this.strike.bayDoor, storesRcsM2, ecmDb: this.rwr.activeEcmDb(this.stores),
    });
  }

  /** For the check tools: a hit on one part of a target (index in `targets`), as a round would do it; the effects follow on the next step. */
  hitTargetPart(index: number, partId: string, points: number, incendiary = false): PartHit | null {
    const t = this.targets[index];
    const spec = t?.data.damage;
    if (!t || !spec || !t.damage) return null;
    const h = applyDirectHit(spec, t.damage, partId, points, this.b.rng, incendiary);
    if (h) this.events.push({ kind: 'hit', time: this.time, targetId: t.id, targetName: t.data.name, partId, partName: h.name, points: h.points, destroyedNow: h.destroyedNow, fireNow: h.fireNow, pos: { ...t.entity.pos }, byId: 'test' });
    return h;
  }

  /** One round or fragment hits one part of the player's jet (see `hitPlayerParts`). */
  hitPlayer(partId: string, points: number, byId: string, opts: { incendiary?: boolean; localPos?: Vec3 } = {}): PartHit | null {
    return this.hitPlayerParts([{ partId, points }], byId, opts)[0] ?? null;
  }

  /**
   * A hit on the player's jet that damages several parts at once (a shell bursting among them): the damage is applied to each, the flight
   * effects follow, and one 'hit' event is made, for the part that took the most, saying if any part was destroyed or caught fire.
   * `localPos` is where it was, in the jet's body axes.
   */
  hitPlayerParts(parts: Array<{ partId: string; points: number }>, byId: string, opts: { incendiary?: boolean; localPos?: Vec3 } = {}): PartHit[] {
    const spec = this.playerSpec;
    const st = this.playerDamage;
    if (!spec || !st || st.destroyed) return [];
    const hits: PartHit[] = [];
    for (const p of parts) {
      const h = applyDirectHit(spec, st, p.partId, p.points, this.b.rng, opts.incendiary ?? false);
      if (h) hits.push(h);
    }
    if (hits.length === 0) return [];
    this.playerHurt = true;
    const pos = opts.localPos ? add(this.player.pos, qRotate(this.player.q, opts.localPos)) : { ...this.player.pos };
    const lost = hits.find((h) => h.destroyedNow);
    const first = lost ?? hits[0]!;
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

  private checkPlayerDestroyed(): void {
    const st = this.playerDamage;
    if (!st || !st.destroyed || this.playerKilledReported) return;
    this.playerKilledReported = true;
    this.events.push({ kind: 'kill', time: this.time, targetId: PLAYER, targetName: 'TSR-2', cause: st.cause ?? 'destroyed' });
  }

  /** Fires burn on and spread; the flight effects follow the damage. */
  private stepPlayerDamage(dt: number): void {
    const spec = this.playerSpec;
    const st = this.playerDamage;
    if (!spec || !st || !this.playerHurt || st.destroyed) return;
    stepFires(spec, st, dt, this.b.rng);
    this.refreshPlayerFx();
    this.checkPlayerDestroyed();
  }

  /** True once since the last call if a store has left the jet (the caller updates the flight model's weight and the drawing). */
  takeStoresChanged(): boolean {
    const c = this.storesChanged;
    this.storesChanged = false;
    return c;
  }

  // ---- Targets ----

  addTarget(
    data: TargetData,
    track: Racetrack,
    s0: number,
    team: 'blue' | 'red' = 'red',
    opts?: { escortPlayer?: boolean; weaponIdOverride?: string; elementLeadId?: string },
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
    let elementLeadId = opts?.elementLeadId;
    const baseSpec = fighterAiSpecFor(data.id);
    if (baseSpec && (team === 'red' || data.id === 'lightning-f6')) {
      const fSpec = opts?.weaponIdOverride ? { ...baseSpec, missileWeaponId: opts.weaponIdOverride } : baseSpec;
      const isCarrierCap = team === 'red' && data.id === 'yak-38';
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
      );
      if (team === 'blue' && opts?.escortPlayer) {
        fighterAi.escortPlayer = true;
        fighterAi.rtbPos = { x: 0, y: 0, z: 2200 }; // Keflavik recovery
      }
      // Auto-link welded-wing Soviet pairs (same aircraft type spawned within 6 km of an existing unlinked lead)
      if (team === 'red' && !elementLeadId) {
        const nearbyLead = this.targets.find(
          (other) => other.team === 'red' && other.data.id === data.id && !other.elementLeadId && this.alive(other)
            && length(sub(other.entity.pos, st.pos)) < 6_000,
        );
        if (nearbyLead) elementLeadId = nearbyLead.id;
      }
    }
    const t: CombatTarget = {
      id, team, data, entity, track, s: s0, kias,
      damage: data.damage ? newDamageState(data.damage) : null, fx: null, limp: null,
      gun: data.gun ? newGunState(data.gun) : null, fighterAi, elementLeadId, fall: null, down: false,
    };
    this.targets.push(t);
    if (data.countermeasures) this.cm.set(id, newCmState(data.countermeasures));
    return t;
  }

  target(id: string | null): CombatTarget | undefined {
    return id ? this.targets.find((t) => t.id === id) : undefined;
  }

  private alive(t: CombatTarget): boolean {
    return !t.fall && !t.down && !(t.damage?.destroyed ?? false);
  }

  private stepTargets(dt: number): void {
    for (const t of this.targets) {
      if (t.down) continue;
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
      // Destroyed by anything (a missile, a fire, a round): it falls.
      if (t.damage?.destroyed) {
        this.startFall(t);
        continue;
      }
      // Build D1: what its damage does to the flight. A hurt wing, tail or fin takes it off the racetrack into damaged flight.
      const spec = t.data.damage;
      const nEng = Math.max(1, t.data.enginesM?.length ?? 1);
      if (t.damage && spec) {
        t.fx = anyHurt(t.damage) ? computeAirframeFx(spec, t.damage, nEng) : null;
        if (!t.limp && t.fx && needsLimp(t.fx)) t.limp = startLimp(e.pos, e.vel, e.q);
      }
      if (t.limp && t.fx && t.damage && spec) {
        const r = stepLimp(t.limp, t.fx, dt);
        e.pos = r.pos;
        e.vel = r.vel;
        e.q = r.q;
        e.mach = r.mach;
        e.engine = { power: t.data.power.power * (t.fx.thrust.reduce((a, b) => a + b, 0) / nEng), reheat: 0 };
        const outN = t.damage.enginesOut.length;
        if (outN !== (e.hotSpotsBody ? nEng - e.hotSpotsBody.length : 0)) e.hotSpotsBody = hotSpots(t.data, t.damage.enginesOut);
        if (stepFires(spec, t.damage, dt, this.b.rng)) {
          this.startFall(t);
          continue;
        }
        if (e.pos.z <= Math.max(this.groundAt(e.pos.x, e.pos.y), 0)) {
          this.events.push({ kind: 'kill', time: this.time, targetId: t.id, targetName: t.data.name, cause: 'it lost control and hit the ground' });
          this.crashTarget(t);
        }
        continue;
      }
      // Active team-vs-team Fighter AI:
      //  - Red Soviet interceptors (Yak-38M, MiG-23MLD, MiG-29, Su-27S, MiG-31): Lazur GCI, EMCON radar, IRST, blind-six!
      //  - Blue RAF BAC Lightning F.6 escorts & QRA: high-cover hit-and-run bounces against Soviet aircraft!
      if (t.fighterAi) {
        const isBlue = t.team === 'blue';
        const kiev = !isBlue
          ? this.strike.ground.find((g) => !g.destroyed && !g.burning && !g.withdrawing && g.type.id === 'ship-kiev')
          : undefined;
        const playerAlive = !this.player.crashed && !(this.playerDamage?.destroyed ?? false);
        const playerEnt = this.b.entity(PLAYER);
        const playerReheat = this.player.engines.some((eng) => eng.reheat > 0.15);

        // Find closest incoming enemy missile targeting this fighter (tracks position & IR vs radar for blind-six lag!)
        let threatMsl: MissileInFlight | null = null;
        let threatMslDist = 6_500;
        for (const m of this.missiles) {
          if (m.done || (m.team ?? 'blue') === t.team || m.seeker.targetId !== t.id) continue;
          const d = length(sub(m.st.pos, e.pos));
          if (d < threatMslDist) {
            threatMslDist = d;
            threatMsl = m;
          }
        }

        // Compute atmospheric optical/IR clarity along sightline (Icelandic rain/cloud degrades Soviet IRST & visual pickup!)
        const airRef = this.b.env.air;

        let chosenId: string | null = null;
        let tgtPos: Vec3 = this.player.pos;
        let tgtVel: Vec3 = this.player.vel;
        let tgtReheat = playerReheat;
        let tgtAlive = false;
        let tgtRcsM2 = 5.5;
        let tgtEcmDb = 0;
        let gciVector: ReturnType<NavalRadarNetwork['vectorForFighter']> | undefined = undefined;

        if (isBlue) {
          // Blue RAF Lightning F.6 escort / QRA: pick highest-priority alive Soviet aircraft within intercept range!
          const anchor = t.fighterAi.escortPlayer ? this.player.pos : t.fighterAi.homePos;
          const maxPickR = t.fighterAi.escortPlayer ? 78_000 : 105_000;
          let bestRed: CombatTarget | null = null;
          let bestScore = Infinity;
          for (const o of this.targets) {
            if (o.team !== 'red' || !this.alive(o)) continue;
            const dAnchor = length(sub(o.entity.pos, anchor));
            const dSelf = length(sub(o.entity.pos, e.pos));
            if (dAnchor > maxPickR && dSelf > 55_000) continue;
            // Prioritize Soviet fighters threatening the TSR-2 package, then heavy bombers (Bear / Backfire / Badger)
            const roleBias = o.fighterAi ? 0.65
              : (o.data.id === 'tu-22m3' || o.data.id === 'tu-95' || o.data.id === 'tu-16k') ? 0.85
                : 1.25;
            const sc = (dAnchor * 0.6 + dSelf * 0.4) * roleBias;
            if (sc < bestScore) {
              bestScore = sc;
              bestRed = o;
            }
          }
          if (bestRed) {
            chosenId = bestRed.id;
            tgtPos = bestRed.entity.pos;
            tgtVel = bestRed.entity.vel;
            tgtReheat = bestRed.entity.engine.reheat > 0.15;
            tgtAlive = true;
            tgtRcsM2 = bestRed.entity.signatures?.radar?.tables?.[0]?.m2?.[1]?.[0] ?? 8.0;
            tgtEcmDb = bestRed.entity.ecmDb ?? 0;
          }
        } else {
          // Red Soviet interceptor: check GCI network (shipborne, land EWR, or MiG-31 airborne relay) + nearest blue target
          const anchorPos = t.fighterAi.carrierTethered && kiev ? kiev.pos : t.fighterAi.homePos;
          const hasSovietGci = this.strike.ground.some((g) => g.type.faction !== 'nato' && Boolean(NAVAL_RADAR_SPECS[g.type.id]))
            || this.targets.some((o) => o.team === 'red' && o.data.id === 'mig-31' && this.alive(o) && o.fighterAi?.radarLocked);
          gciVector = hasSovietGci
            ? this.navalRadar.vectorForFighter(t.fighterAi.pos, anchorPos, {
                maxAlertRadiusM: t.fighterAi.spec.gciAlertRadiusM ?? 140_000,
                maxLeashM: t.fighterAi.spec.maxLeashM,
                fighterSpeedMs: t.fighterAi.speedMs,
                preferSternConversion: t.fighterAi.spec.preferSternConversion,
              })
            : undefined;

          // Choose engaged blue target: follow GCI track target if assigned, else closest threatening blue aircraft (player or Lightning!)
          const gciBlueAi = gciVector && !gciVector.isPlayer
            ? this.targets.find((o) => o.id === gciVector!.targetId && o.team === 'blue' && this.alive(o)) ?? null
            : null;
          let chosenBlueAi: CombatTarget | null = gciBlueAi;
          if (!chosenBlueAi) {
            const distPlayer = playerAlive ? length(sub(this.player.pos, e.pos)) : Infinity;
            let bestDist = distPlayer;
            for (const o of this.targets) {
              if (o.team !== 'blue' || !o.fighterAi || !this.alive(o)) continue;
              const d = length(sub(o.entity.pos, e.pos));
              if (d < bestDist * 0.85 && d < 45_000) {
                bestDist = d;
                chosenBlueAi = o;
              }
            }
          }
          if (chosenBlueAi) {
            chosenId = chosenBlueAi.id;
            tgtPos = chosenBlueAi.entity.pos;
            tgtVel = chosenBlueAi.entity.vel;
            tgtReheat = chosenBlueAi.entity.engine.reheat > 0.15;
            tgtAlive = true;
            tgtRcsM2 = chosenBlueAi.entity.signatures?.radar?.tables?.[0]?.m2?.[1]?.[0] ?? 5.5;
            tgtEcmDb = chosenBlueAi.entity.ecmDb ?? 0;
          } else if (playerAlive) {
            chosenId = PLAYER;
            tgtPos = this.player.pos;
            tgtVel = this.player.vel;
            tgtReheat = playerReheat;
            tgtAlive = true;
            const playerBaseRcs = playerEnt?.signatures?.radar?.tables?.[0]?.m2?.[1]?.[0] ?? 5.5;
            tgtRcsM2 = playerBaseRcs + (playerEnt?.storesRcsM2 ?? 0);
            tgtEcmDb = playerEnt?.ecmDb ?? 0;
          }
        }

        t.fighterAi.targetId = chosenId;
        const visibilityFrac = (airRef && chosenId)
          ? Math.max(0.25, Math.min(1.0, Math.sqrt(transmission(airRef, e.pos, tgtPos, 'ir').t)))
          : 1.0;
        const sarhMissileInFlight = this.missiles.some(
          (m) => !m.done && m.team === t.team && m.shooterId === t.id && m.weapon.class === 'aam-sarh',
        );
        const aiOut = stepFighterAi(t.fighterAi, {
          dt,
          hostilitiesOpen: this.hostilitiesOpen,
          playerPos: tgtPos,
          playerVel: tgtVel,
          playerInReheat: tgtReheat,
          playerAlive: tgtAlive,
          hasHostileTarget: Boolean(chosenId),
          playerRcsM2: tgtRcsM2,
          playerEcmDb: tgtEcmDb,
          carrierPos: kiev ? kiev.pos : null,
          escortAnchorPos: isBlue && t.fighterAi.escortPlayer && playerAlive ? this.player.pos : null,
          gciVector,
          sarhMissileInFlight,
          missileThreatClosing: Boolean(threatMsl),
          missileThreatPos: threatMsl ? threatMsl.st.pos : null,
          missileThreatIsIr: threatMsl ? threatMsl.weapon.class === 'aam-ir' : false,
          visibilityFrac,
          los: this.b.env.los,
          groundAt: this.groundAt,
          skill: isBlue ? 1.0 : this.enemySkill,
        });
        e.pos = { ...t.fighterAi.pos };
        e.vel = { ...t.fighterAi.vel };
        e.q = { ...t.fighterAi.q };
        e.mach = t.fighterAi.speedMs / atmosphere(Math.max(0, e.pos.z)).soundSpeed;
        const hotCombat = t.fighterAi.mode === 'dogfight' || t.fighterAi.mode === 'intercept' || t.fighterAi.mode === 'defensive' || t.fighterAi.mode === 'extend';
        const aiReheat = t.fighterAi.spec.maxMach > 1.05 && hotCombat ? 0.85 : 0;
        e.engine = { power: hotCombat ? 1.0 : 0.78, reheat: aiReheat };

        if (isBlue && aiOut.modeChanged === 'intercept' && chosenId) {
          const tgtName = this.targets.find((o) => o.id === chosenId)?.data.name ?? 'bandit';
          this.events.push({ kind: 'escortCallout', time: this.time, shooterId: t.id, shooterName: t.data.name, text: `Tally ${tgtName} — diving to bounce!` });
        } else if (isBlue && aiOut.modeChanged === 'rtb' && t.fighterAi.fuelKg <= t.fighterAi.spec.bingoFuelKg) {
          this.events.push({ kind: 'escortCallout', time: this.time, shooterId: t.id, shooterName: t.data.name, text: 'Bingo fuel — breaking escort, RTB Keflavik!' });
        }

        if (aiOut.launchMissile && chosenId) {
          const wid = aiOut.launchWeaponId ?? t.fighterAi.spec.missileWeaponId;
          this.launchAiMissile(t, chosenId, wid);
          if (isBlue) {
            const wName = this.hostileWeapons.get(wid)?.name ?? wid;
            const tgtName = this.targets.find((o) => o.id === chosenId)?.data.name ?? 'bandit';
            this.events.push({ kind: 'escortCallout', time: this.time, shooterId: t.id, shooterName: t.data.name, text: `Fox Two — ${wName} away on ${tgtName}!` });
          }
        }
        if (aiOut.gunBurstStarted) {
          this.events.push({ kind: 'gunBurst', time: this.time, shooterId: t.id, shooterName: t.data.name, durS: 0.55, pos: { ...e.pos } });
        }
        for (const sh of aiOut.fireGunShells) {
          this.shells.push({ pos: { ...sh.pos }, prevPos: { ...sh.pos }, vel: { ...sh.vel }, ageS: 0, tracer: true, incendiary: true, by: t.id });
        }
        if (t.damage && t.data.damage && stepFires(t.data.damage, t.damage, dt, this.b.rng)) this.startFall(t);
        continue;
      }
      // Each engine lost costs it some speed (estimated).
      const out = t.damage?.enginesOut.length ?? 0;
      const kias = t.kias * (1 - 0.08 * out);
      const tas = tasFromKias(kias, t.track.z);
      t.s = (t.s + tas * dt) % trackLength(t.track);
      const st = racetrackState(t.track, t.s, tas);
      e.pos = st.pos;
      e.vel = st.vel;
      e.q = st.q;
      e.mach = tas / atmosphere(t.track.z).soundSpeed;
      const engines = Math.max(1, t.data.enginesM?.length ?? 1);
      e.engine = { power: t.data.power.power * (1 - out / engines), reheat: 0 };
      // A stopped engine is no longer a hot spot for a heat-seeker to steer for.
      if (out !== (e.hotSpotsBody ? engines - e.hotSpotsBody.length : 0)) e.hotSpotsBody = hotSpots(t.data, t.damage?.enginesOut ?? []);
      if (t.damage && t.data.damage && stepFires(t.data.damage, t.damage, dt, this.b.rng)) this.startFall(t);
    }
  }

  /** A target reaches the ground (falling wreck or out of control): it is down, there is a crash, it leaves the battlespace. */
  private crashTarget(t: CombatTarget): void {
    const e = t.entity;
    t.down = true;
    e.pos.z = Math.max(this.groundAt(e.pos.x, e.pos.y), 0);
    this.events.push({ kind: 'crash', time: this.time, targetId: t.id, targetName: t.data.name, pos: { ...e.pos } });
    this.b.remove(t.id);
    if (this.designatedId === t.id) this.designatedId = null;
  }

  private startFall(t: CombatTarget): void {
    if (t.fall) return;
    t.fall = { vel: { ...t.entity.vel }, rollRad: 0, rollRateRadS: (this.b.rng.chance(0.5) ? 1 : -1) * (0.15 + 0.5 * this.b.rng.next()), timeS: 0 };
    this.events.push({ kind: 'kill', time: this.time, targetId: t.id, targetName: t.data.name, cause: t.damage?.cause ?? 'destroyed' });
    if (t.team === 'red') this.wso.notifyAirKill(t.data.name);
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
    this.playerGunTrigger = held;
  }

  /** Every gunner decides whether to fire; every shell flies a step and may hit the jet or hostile targets. */
  private stepGuns(dt: number): void {
    const now: JetPose = { pos: this.player.pos, vel: this.player.vel, q: this.player.q };
    const prev = this.playerPrev ?? now;
    const playerLive = !!this.playerSpec && !!this.playerDamage && !this.playerDamage.destroyed;

    // Player aircraft cannon (F-4J SUU-23/A 20mm Vulcan OR BAC Lightning F.6 twin 30mm ADEN Mk.4 cannons)
    const canFireGun = this.playerGunTrigger && this.playerGunRounds > 0 && !this.player.crashed && !this.player.data.weightOnWheels;
    this.playerGunFiring = canFireGun;
    if (canFireGun) {
      this.playerGunAcc += dt;
      const stepS = this.playerGunStepS;
      while (this.playerGunAcc >= stepS && this.playerGunRounds > 0) {
        this.playerGunAcc -= stepS;
        this.playerGunRounds = Math.max(0, this.playerGunRounds - this.playerGunRoundsPerBurst);
        const sideY = this.playerGunCaliberMm === 30 ? ((this.playerGunRounds % 4 === 0 ? 1 : -1) * 0.48) : 0;
        const muzzleOff = qRotate(this.player.q, { x: 2.4, y: sideY, z: 1.05 });
        const muzzlePos = { x: this.player.pos.x + muzzleOff.x, y: this.player.pos.y + muzzleOff.y, z: this.player.pos.z + muzzleOff.z };
        const disp = this.playerGunCaliberMm === 30 ? 0.007 : 0.009;
        const dispY = (this.b.rng.next() - 0.5) * disp;
        const dispZ = (this.b.rng.next() - 0.5) * disp;
        const dirW = qRotate(this.player.q, normalize({ x: 1, y: dispY, z: dispZ }));
        const vel = {
          x: this.player.vel.x + dirW.x * this.playerGunMuzzleMs,
          y: this.player.vel.y + dirW.y * this.playerGunMuzzleMs,
          z: this.player.vel.z + dirW.z * this.playerGunMuzzleMs,
        };
        this.shells.push({ pos: { ...muzzlePos }, prevPos: { ...muzzlePos }, vel, ageS: 0, tracer: true, incendiary: true, by: PLAYER });
      }
    } else {
      this.playerGunAcc = 0;
    }

    for (const t of this.targets) {
      const gun = t.data.gun;
      if (!gun || !t.gun || !t.damage || t.fall || t.down) continue;
      const crew = t.damage.parts[gun.crewPart];
      const e = t.entity;
      const muzzle = muzzleWorld(gun, e.pos, e.q);
      const los = !this.b.env.los || lineOfSight(this.b.env.los, muzzle, now.pos, { k: K_OPTICAL }).clear;
      const r = stepGun(gun, t.gun, { pos: e.pos, vel: e.vel, q: e.q, targetPos: now.pos, targetVel: now.vel, crewAlive: !!crew && !crew.destroyed && playerLive, losClear: los }, dt, this.b.rng);
      for (const s of r.shells) {
        s.by = t.id;
        this.shells.push(s);
      }
      if (r.burstStarted) this.events.push({ kind: 'gunBurst', time: this.time, shooterId: t.id, shooterName: t.data.name, durS: r.burstS, pos: muzzle });
    }
    for (let i = this.shells.length - 1; i >= 0; i--) {
      const s = this.shells[i]!;
      stepShell(s, dt);
      if (s.by === PLAYER) {
        let hitSomething = false;
        // 1. Air-to-air 20mm Vulcan hit check: exact 3D swept airframe box raycast (shellVsJet) when target has damage boxes,
        //    or swept segment closest-approach fallback (7.5 m fighter / 18 m heavy bomber) with zero tunneling.
        for (const t of this.targets) {
          if (t.down || t.team !== 'red') continue;
          const e = t.entity;
          let struckPartId: string | null = null;
          if (t.damage && t.data.damage) {
            const tgtPrevPos = sub(e.pos, scale(e.vel, dt));
            const tgtStrike = shellVsJet(s, { pos: tgtPrevPos, vel: e.vel, q: e.q }, { pos: e.pos, vel: e.vel, q: e.q }, t.data.damage);
            if (tgtStrike) struckPartId = tgtStrike.part.id;
          } else {
            const rHit = t.data.enginesM && t.data.enginesM.length >= 4 ? 18 : 7.5;
            const relPos0 = sub(s.prevPos, sub(e.pos, scale(e.vel, dt)));
            const relVel = sub(s.vel, e.vel);
            if (closestApproach(relPos0, relVel, dt).distanceM <= rHit) {
              struckPartId = '';
            }
          }
          if (struckPartId !== null) {
            hitSomething = true;
            if (t.damage && t.data.damage && struckPartId) {
              this.hitTargetPart(this.targets.indexOf(t), struckPartId, this.playerGunDamage, true);
            } else {
              t.down = true;
              this.b.remove(t.id);
              this.events.push({ kind: 'kill', time: this.time, targetId: t.id, targetName: t.data.name, cause: this.playerGunName });
            }
            break;
          }
        }
        // 2. Air-to-ground 20mm strafing hit check (swept segment against physical target dimensions, zero tunneling)
        if (!hitSomething) {
          for (const gt of this.strike.ground) {
            if (gt.destroyed || gt.type.kind === 'marker' || gt.type.kind === 'runway') continue;
            const hr = Math.max(4.5, gt.type.sizeM[0] * 0.55);
            const hTop = gt.pos.z + Math.max(3.0, gt.type.sizeM[2] + 1.5);
            const seg = sub(s.pos, s.prevPos);
            const segLen2 = dot(seg, seg);
            const tNear = segLen2 > 1e-9 ? Math.max(0, Math.min(1, dot(sub(gt.pos, s.prevPos), seg) / segLen2)) : 1;
            const nearPt = add(s.prevPos, scale(seg, tNear));
            if (nearPt.z <= hTop && nearPt.z >= gt.pos.z - 2 && Math.hypot(nearPt.x - gt.pos.x, nearPt.y - gt.pos.y) <= hr) {
              hitSomething = true;
              const dmg = (gt.type.kind === 'vehicle' || gt.type.kind === 'radar' || gt.type.kind === 'sam' || gt.type.kind === 'spaag')
                ? 0.24
                : gt.type.kind === 'ship'
                  ? 0.025
                  : 0.07;
              gt.damage = Math.min(1, gt.damage + dmg);
              if (gt.damage >= 1) {
                this.strike.destroyGround(gt.uid);
              }
              break;
            }
          }
        }
        if (hitSomething || s.ageS > 2.4 || s.pos.z <= this.groundAt(s.pos.x, s.pos.y)) {
          this.shells.splice(i, 1);
        }
        continue;
      }
      const shooter = this.targets.find((t) => t.id === s.by);
      const shooterTeam = shooter?.team ?? 'red';
      let hitTarget = false;
      // Red shells can hit the player aircraft
      if (shooterTeam === 'red') {
        const dmg = this.playerSpec;
        const strike = dmg && playerLive ? shellVsJet(s, prev, now, dmg) : null;
        if (strike) {
          const gun = shooter?.data.gun;
          const sc = this.samDefense.lethalityScale;
          if (gun && dmg) {
            const hits = shellDamage(gun, dmg, strike.entryBody, strike.dirBody, strike.relSpeed);
            this.hitPlayerParts(sc === 1 ? hits : hits.map((h) => ({ ...h, points: h.points * sc })), s.by, { incendiary: s.incendiary, localPos: strike.entryBody });
          } else if (shooter?.fighterAi && dmg) {
            const near = nearestPart(dmg, this.playerDamage, strike.entryBody);
            const partId = near.part?.id ?? dmg.parts[0]?.id;
            const pts = (shooter.fighterAi.spec.gunDamagePoints ?? 24) * 0.65 * sc;
            if (partId) this.hitPlayerParts([{ partId, points: pts }], s.by, { incendiary: true, localPos: strike.entryBody });
          }
          hitTarget = true;
        }
      }
      // Team-vs-team AI cannon hits (e.g. RAF Lightning F.6 twin 30mm ADENs shredding Soviet fighters/bombers, or Soviet guns vs blue escorts!)
      if (!hitTarget) {
        const aiDmgPts = shooter?.fighterAi?.spec.gunDamagePoints ?? 34;
        for (const t of this.targets) {
          if (t.down || t.team === shooterTeam || t.id === s.by) continue;
          const e = t.entity;
          let struckPartId: string | null = null;
          if (t.damage && t.data.damage) {
            const tgtPrevPos = sub(e.pos, scale(e.vel, dt));
            const tgtStrike = shellVsJet(s, { pos: tgtPrevPos, vel: e.vel, q: e.q }, { pos: e.pos, vel: e.vel, q: e.q }, t.data.damage);
            if (tgtStrike) struckPartId = tgtStrike.part.id;
          } else {
            const rHit = t.data.enginesM && t.data.enginesM.length >= 4 ? 18 : 7.5;
            const relPos0 = sub(s.prevPos, sub(e.pos, scale(e.vel, dt)));
            if (closestApproach(relPos0, sub(s.vel, e.vel), dt).distanceM <= rHit) struckPartId = '';
          }
          if (struckPartId !== null) {
            hitTarget = true;
            if (t.damage && t.data.damage && struckPartId) {
              this.hitTargetPart(this.targets.indexOf(t), struckPartId, aiDmgPts, true);
            } else {
              t.down = true;
              this.b.remove(t.id);
              this.events.push({ kind: 'kill', time: this.time, targetId: t.id, targetName: t.data.name, cause: `${shooter?.data.name ?? 'AI'} cannon` });
            }
            break;
          }
        }
      }
      if (hitTarget || s.ageS > SHELL_LIFE_S || s.pos.z <= this.groundAt(s.pos.x, s.pos.y)) this.shells.splice(i, 1);
    }
  }

  // ---- Choosing a weapon and a target ----

  /** Air-to-air missiles still on the jet (IR Sidewinders and SARH Sky Flash), by weapon id, with how many are left. */
  airToAir(): Array<{ id: string; name: string; count: number }> {
    const out = new Map<string, { id: string; name: string; count: number }>();
    for (const c of this.stores) {
      if ((c.weapon.class !== 'aam-ir' && c.weapon.class !== 'aam-sarh') || !c.weapon.motor) continue;
      const e = out.get(c.weapon.id) ?? { id: c.weapon.id, name: c.weapon.name, count: 0 };
      e.count++;
      out.set(c.weapon.id, e);
    }
    return [...out.values()];
  }

  /** Standoff air-to-surface missiles still on the jet (AGM-65D Maverick, BAe ALARM, BAe Sea Eagle). */
  agMissilesOnBoard(): Array<{ id: string; name: string; count: number; inBay: number; weapon: WeaponSpec }> {
    const out = new Map<string, { id: string; name: string; count: number; inBay: number; weapon: WeaponSpec }>();
    for (const c of this.stores) {
      if (c.weapon.class !== 'agm-tv' && c.weapon.class !== 'agm-arm' && c.weapon.class !== 'ashm') continue;
      const e = out.get(c.weapon.id) ?? { id: c.weapon.id, name: c.weapon.name, count: 0, inBay: 0, weapon: c.weapon };
      e.count++;
      if (c.station.kind === 'bay') e.inBay++;
      out.set(c.weapon.id, e);
    }
    return [...out.values()].sort((a, b) => a.id.localeCompare(b.id));
  }

  /** Number of internal bay A/G missiles currently queued while the bomb bay doors open. */
  get pendingAgCount(): number {
    return this.pendingAgLaunches.length;
  }

  /**
   * Balanced firing order for standoff A/G missiles (e.g. BAe Sea Eagle):
   * 1. Wing pylons first (shedding external drag/weight), innermost-to-outermost, port before starboard at each pair:
   *    port inner -> starboard inner -> port outer -> starboard outer.
   * 2. Internal bomb-bay stations last (port bay -> starboard bay), skipping any bay station already queued for release.
   */
  private pickAgMissileStore(weaponId: string): CarriedStore | null {
    const queuedStations = new Set(this.pendingAgLaunches.map((p) => p.stationId));
    const candidates = this.stores.filter((c) => c.weapon.id === weaponId && !queuedStations.has(c.station.id));
    if (candidates.length === 0) return null;
    candidates.sort((a, b) => {
      const aBay = a.station.kind === 'bay' ? 1 : 0;
      const bBay = b.station.kind === 'bay' ? 1 : 0;
      if (aBay !== bBay) return aBay - bBay;
      const aSpan = Math.abs(a.station.posM[1]);
      const bSpan = Math.abs(b.station.posM[1]);
      if (Math.abs(aSpan - bSpan) > 0.05) return aSpan - bSpan; // innermost first
      if (Math.abs(a.station.posM[1] - b.station.posM[1]) > 0.05) return a.station.posM[1] - b.station.posM[1]; // port (-y) before starboard (+y)
      return b.station.posM[0] - a.station.posM[0]; // forward before aft
    });
    return candidates[0] ?? null;
  }

  /** Cycle across all A/G weapons on board (bombs + LGBs + cluster + Maverick/ALARM/Sea Eagle) plus none. */
  selectAgNext(dir: 1 | -1 = 1): { kind: 'bomb' | 'agm' | 'none'; id: string | null; name: string | null } {
    const slots: Array<{ kind: 'bomb' | 'agm' | 'none'; id: string | null; name: string | null }> = [
      { kind: 'none', id: null, name: null },
      ...this.strike.bombsOnBoard().map((b) => ({ kind: 'bomb' as const, id: b.id, name: b.name })),
      ...this.agMissilesOnBoard().map((m) => ({ kind: 'agm' as const, id: m.id, name: m.name })),
    ];
    const curIdx = this.strike.selectedId
      ? slots.findIndex((s) => s.kind === 'bomb' && s.id === this.strike.selectedId)
      : this.selectedAgMissile
        ? slots.findIndex((s) => s.kind === 'agm' && s.id === this.selectedAgMissile)
        : 0;
    const next = slots[(Math.max(0, curIdx) + dir + slots.length) % slots.length]!;
    if (next.kind === 'bomb') {
      this.strike.selectedId = next.id;
      this.selectedAgMissile = null;
    } else if (next.kind === 'agm') {
      this.strike.selectedId = null;
      this.selectedAgMissile = next.id;
    } else {
      this.strike.selectedId = null;
      this.selectedAgMissile = null;
    }
    return next;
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
    // Alternate sides: the store farther out on the side with more left goes first (a simple, symmetric order).
    const mine = this.stores.filter((c) => c.weapon.id === this.selected);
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
    if (!this.designatedId) this.designatedId = this.candidates()[0]?.id ?? null;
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
    const store = this.nextStore();
    if (!store || !this.rail) return { ok: false, message: 'No missiles of that type left' };
    const me = this.b.entity(PLAYER)!;
    const w = store.weapon;
    const fs = flightSpecOf(w);
    const [sx, sy, sz] = store.station.posM;
    const pos = add(me.pos, qRotate(me.q, { x: sx, y: sy, z: sz }));
    const id = `msl-${this.nextId++}`;
    const st = newMissileFlight(fs, pos, me.vel);
    this.b.add({ ...blankObject(id, null, pos), vel: { ...me.vel }, q: { ...me.q }, name: w.name, team: 'blue', kind: 'missile' });
    const rail = this.rail;
    const isSarh = w.class === 'aam-sarh';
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
    const locked = rail.state.mode === 'tracking' || (isSarh && this.radar.isIlluminating(rail.targetId));
    this.missiles.push({ id, weapon: w, stationId: store.station.id, fs, st, seeker, guide: { u: null, omega: { x: 0, y: 0, z: 0 }, noise: { x: 0, y: 0, z: 0 } }, prevPos: { ...pos }, done: false, outcome: null, closestM: Infinity, fuzeAtS: null, fooledBy: rail.state.mode === 'decoyed' ? rail.state.reason : null });
    this.stores = this.stores.filter((c) => c !== store);
    this.storesChanged = true;
    this.events.push({ kind: 'launch', time: this.time, missileId: id, weapon: w.name, stationId: store.station.id, locked });
    this.wso.notifyWeaponRelease(w.class, w.name);
    this.setupRail();
    if (!this.rail) this.selected = this.airToAir().find((x) => x.id === this.selected)?.id ?? null;
    return { ok: true, message: `${w.name} away${locked ? '' : ' (no lock)'}` };
  }

  /** Launch the selected standoff air-to-surface missile (AGM-65D Maverick, BAe ALARM, or BAe Sea Eagle) using the AI WSO's lock. */
  fireAgMissile(): { ok: boolean; message: string } {
    if (!this.selectedAgMissile) return { ok: false, message: 'No air-to-surface missile selected' };
    if (!this.strike.masterArm) return { ok: false, message: 'MASTER ARM is SAFE (press M to arm)' };
    if (this.player.data.weightOnWheels) return { ok: false, message: 'Cannot launch on the ground' };
    const store = this.pickAgMissileStore(this.selectedAgMissile);
    if (!store || !store.weapon.motor || !store.weapon.seeker) return { ok: false, message: 'No missiles of that type left' };

    const tgt = this.resolveAgMissileTarget(store.weapon);
    if (!tgt) return { ok: false, message: this.wso.status.weaponLock.cueText || 'WSO needs a target designated (press E or Tab)' };

    // Internal bay Sea Eagle launch: automatically open the bomb bay doors, launch once open, and close them automatically afterward.
    if (store.station.kind === 'bay' && this.strike.bayDoor < 0.95) {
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
      // Active-radar AShM fallback: acquire nearest live hostile warship within 115 km (preferring forward hemisphere).
      const nose = normalize(qRotate(me.q, { x: 1, y: 0, z: 0 }));
      let best: GroundTarget | null = null;
      let bestScore = Infinity;
      for (const g of this.strike.ground) {
        if (g.destroyed || g.type.kind !== 'ship' || g.type.faction === 'nato') continue;
        const d = sub(g.pos, me.pos);
        const R = length(d);
        if (R > 115_000) continue;
        const cosOff = dot(nose, normalize(d));
        const score = R * (cosOff >= 0.2 ? 1.0 : 2.5);
        if (score < bestScore) { bestScore = score; best = g; }
      }
      return best ?? lockTgt ?? desigTgt;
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
    const id = `agm-${this.nextId++}`;
    const st = newMissileFlight(fs, pos, vel);
    this.b.add({ ...blankObject(id, null, pos), vel: { ...vel }, q: { ...me.q }, name: w.name, team: 'blue', kind: 'missile' });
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
      id, weapon: w, stationId: store.station.id, fs, st, seeker,
      guide: { u: null, omega: { x: 0, y: 0, z: 0 }, noise: { x: 0, y: 0, z: 0 } },
      prevPos: { ...pos }, done: false, outcome: null, closestM: Infinity, fuzeAtS: null, fooledBy: null,
      groundTargetUid: tgt.uid, groundTargetName: tgt.type.name, groundTargetPos: aimPos,
    });
    this.stores = this.stores.filter((c) => c !== store);
    this.storesChanged = true;
    this.events.push({ kind: 'launch', time: this.time, missileId: id, weapon: w.name, stationId: store.station.id, locked: true });
    this.wso.notifyWeaponRelease(w.class, w.name);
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

  // ---- Flares and chaff ----

  /** Flares and chaff an aircraft has left (zeros if it carries none). */
  countermeasuresLeft(id: string = PLAYER): Record<DecoyKind, number> {
    const c = this.cm.get(id);
    const out: Record<DecoyKind, number> = { flare: 0, chaff: 0 };
    if (!c) return out;
    c.fit.dispensers.forEach((d, i) => { out[d.kind] += c.left[i]!; });
    return out;
  }

  /** Does this aircraft carry dispensers of that kind at all? */
  carries(id: string, kind: DecoyKind): boolean {
    return this.cm.get(id)?.fit.dispensers.some((d) => d.kind === kind) ?? false;
  }

  /**
   * Throw one flare or one chaff cartridge out of `id`'s next dispenser of that kind (they take turns). Returns false if it has none left.
   */
  dispense(id: string, kind: DecoyKind): boolean {
    const c = this.cm.get(id);
    const e = this.b.entity(id);
    if (!c || !e) return false;
    const n = c.fit.dispensers.length;
    for (let k = 0; k < n; k++) {
      const i = (c.turn[kind] + k) % n;
      const d = c.fit.dispensers[i]!;
      if (d.kind !== kind || c.left[i]! <= 0) continue;
      c.left[i]!--;
      c.turn[kind] = (i + 1) % n;
      this.b.addDecoy(ejectDecoy(`${kind}:${this.nextDecoy++}`, id, d, e.pos, e.vel, (v) => qRotate(e.q, v)));
      this.events.push({ kind: 'dispense', time: this.time, ownerId: id, decoy: kind, left: this.countermeasuresLeft(id)[kind] });
      return true;
    }
    return false;
  }

  /** X and C: the player throws out a flare or chaff. Returns a short message for the HUD (empty when it worked). */
  drop(kind: DecoyKind): { ok: boolean; message: string } {
    const word = kind === 'flare' ? 'flare' : 'chaff';
    if (!this.carries(PLAYER, kind)) return { ok: false, message: `No ${word} dispensers on this aircraft` };
    if (!this.dispense(PLAYER, kind)) return { ok: false, message: kind === 'flare' ? 'Out of flares' : 'Out of chaff' };
    return { ok: true, message: '' };
  }

  /**
   * Targets' crews: throw out what is due, and look round for missiles. A crew notices a missile's smoke trail by chance, more likely the
   * closer it is and the better that part of the sky is watched (behind, for a bomber with a tail gunner), and not at all through cloud or
   * terrain. Then, after a moment to react, it fires off its program of flares and chaff.
   */
  private stepCrews(): void {
    for (const t of this.targets) {
      const c = this.cm.get(t.id);
      if (!c) continue;
      if (!this.alive(t)) {
        c.queue.length = 0;
        continue;
      }
      while (c.queue.length > 0 && c.queue[0]!.atS <= this.time + 1e-9) this.dispense(t.id, c.queue.shift()!.kind);
      const crew = c.fit.crew;
      if (!crew || this.time + 1e-9 < c.nextLookS) continue;
      c.nextLookS = this.time + CREW_LOOK_S;
      const e = t.entity;
      for (const m of this.missiles) {
        if (m.done || (m.team ?? 'blue') === t.team || c.seen.has(m.id) || m.st.t > crew.trailS) continue;
        const to = sub(m.st.pos, e.pos);
        const R = length(to);
        if (R > crew.seeRangeM) continue;
        const body = qRotateInv(e.q, scale(to, 1 / Math.max(R, 1e-6)));
        const fromTailDeg = Math.acos(Math.max(-1, Math.min(1, -body.x))) / DEG;
        const watched = fromTailDeg < 60 ? crew.aspect.rear : fromTailDeg < 120 ? crew.aspect.side : crew.aspect.front;
        if (watched <= 0) continue;
        if (this.b.env.los && !lineOfSight(this.b.env.los, e.pos, m.st.pos, { k: K_OPTICAL }).clear) continue;
        if (transmission(this.b.env.air, e.pos, m.st.pos, 'visible').t < crew.minVisibility) continue;
        const near = 1 - (R / crew.seeRangeM) ** 2;
        const skill = Math.max(0.35, this.enemySkill);
        const p = 1 - Math.exp(-crew.seeRatePerS * skill * watched * near * CREW_LOOK_S);
        if (this.b.rng.next() >= p) continue;
        c.seen.add(m.id);
        this.events.push({ kind: 'crewSaw', time: this.time, targetId: t.id, targetName: t.data.name, missileId: m.id });
        const start = Math.max(this.time + (crew.reactionS / skill) * (0.7 + 0.6 * this.b.rng.next()), c.queue[c.queue.length - 1]?.atS ?? 0);
        const pr = crew.program;
        for (let i = 0; i < pr.salvos; i++) {
          for (let f = 0; f < pr.flaresPerSalvo; f++) c.queue.push({ atS: start + i * pr.intervalS, kind: 'flare' });
          for (let f = 0; f < pr.chaffPerSalvo; f++) c.queue.push({ atS: start + i * pr.intervalS, kind: 'chaff' });
        }
      }
    }
  }

  /** Launch an AI air-to-air missile (Soviet R-60M/R-73/R-24R/R-27R/R-33 OR RAF Lightning F.6 Red Top/AIM-9L) using real seeker & decoy physics. */
  private launchAiMissile(shooter: CombatTarget, targetId: string, weaponId: string): void {
    const w = this.hostileWeapons.get(weaponId);
    if (!w || !w.motor || !w.seeker) return;
    const tgtEnt = this.b.entity(targetId);
    if (!tgtEnt) return;
    const e = shooter.entity;
    const team = shooter.team;
    const id = `${team}-msl-${this.nextId++}`;
    const fs = flightSpecOf(w);
    const pos = add(e.pos, qRotate(e.q, { x: 1.2, y: (this.nextId % 2 === 0 ? 1 : -1) * 2.4, z: 0.4 }));
    const st = newMissileFlight(fs, pos, e.vel);
    this.b.add({ ...blankObject(id, null, pos), vel: { ...e.vel }, q: { ...e.q }, name: w.name, team, kind: 'missile' });
    const seekerKind = w.seeker.kind === 'ir' ? 'heat' : 'radar';
    const seeker = this.b.addSensor({
      id: `${id}-seeker`, kind: seekerKind, spec: w.seeker, hostId: id, targetId, everyTicks: SEEKER_EVERY, caged: false, recage: false,
    });
    const toTgt = normalize(sub(tgtEnt.pos, pos));
    seeker.state = { ...seeker.state, mode: 'tracking', pointing: toTgt, aim: toTgt, trackedId: targetId, targetId, jitterDeg: w.seeker.noiseDeg };
    this.missiles.push({
      id, weapon: w, stationId: `pylon-${team}`, team, shooterId: shooter.id, shooterName: shooter.data.name, fs, st, seeker,
      guide: { u: toTgt, omega: { x: 0, y: 0, z: 0 }, noise: { x: 0, y: 0, z: 0 } },
      prevPos: { ...pos }, done: false, outcome: null, closestM: Infinity, fuzeAtS: null, fooledBy: null, illuminationLostS: 0,
    });
    if (team === 'red') {
      this.events.push({ kind: 'enemyMissileLaunch', time: this.time, missileId: id, shooterId: shooter.id, shooterName: shooter.data.name, weapon: w.name, pos: { ...pos } });
    }
  }

  /** Apply an external ballistic hit (e.g., naval AAA flak or AK-630 CIWS) to a player airframe component. */
  applyExternalHit(points: number, source: string, incendiary = false): void {
    if (!this.playerSpec || !this.playerDamage || this.playerDamage.destroyed) return;
    const parts = this.playerSpec.parts;
    const pick = parts[Math.floor(this.b.rng.next() * parts.length)];
    if (pick) this.hitPlayerParts([{ partId: pick.id, points }], source, { incendiary });
  }

  // ---- Stepping ----

  step(dt: number): void {
    this.stepPlayerDamage(dt);
    // Step Soviet shipborne air-search radars & Naval GCI track table BEFORE fighters choose vectors!
    const playerEnt = this.b.entity(PLAYER);
    if (playerEnt) {
      const natoAir: NavalTrackedAircraft[] = [{
        id: PLAYER,
        name: playerEnt.name,
        isPlayer: true,
        obj: playerEnt,
        alive: !this.player.crashed && !(this.playerDamage?.destroyed ?? false),
      }];
      for (const t of this.targets) {
        if (t.team === 'blue' && this.alive(t)) {
          natoAir.push({ id: t.id, name: t.data.name, isPlayer: false, obj: t.entity, alive: true });
        }
      }
      this.navalRadar.step(dt, this.time, this.strike.ground, natoAir, this.b.env, this.groundAt);
      // MiG-31 Foxhound APD-518 Airborne Mini-GCI Relay: any live Foxhound with a Zaslon track cues radar-silent MiGs below!
      for (const t of this.targets) {
        if (t.team !== 'red' || t.data.id !== 'mig-31' || !this.alive(t) || !t.fighterAi?.radarLocked || !t.fighterAi.targetId) continue;
        const trackedEnt = this.b.entity(t.fighterAi.targetId);
        if (!trackedEnt) continue;
        this.navalRadar.injectAirborneGciTrack({
          sourceId: t.id,
          sourceName: t.data.name,
          radarName: t.fighterAi.spec.radar?.name ?? 'RP-31 Zaslon PESA',
          sourcePos: t.entity.pos,
          targetId: t.fighterAi.targetId,
          targetName: trackedEnt.name,
          isPlayer: t.fighterAi.targetId === PLAYER,
          targetPos: trackedEnt.pos,
          targetVel: trackedEnt.vel,
          timeS: this.time,
        });
      }
    }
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
      // Every step in the last two seconds before it reaches the target.
      const tgt = this.b.entity(m.seeker.targetId);
      const ttg = tgt ? length(sub(tgt.pos, m.st.pos)) / Math.max(m.st.speedMs, 1) : Infinity;
      m.seeker.everyTicks = ttg < 2 ? 1 : SEEKER_EVERY;
    }
    this.b.step(dt);
    // Step live hostile Soviet SAM batteries & naval air-defence missiles (when enabled for campaign sorties).
    const me = this.b.entity(PLAYER)!;
    const samEvents = this.samDefense.step(dt, this.time, me, this.strike.ground, this.b.decoys, this.b.env, this.groundAt, this.b.rng);
    for (const se of samEvents) {
      this.events.push(se);
      if (se.kind === 'samHit' && this.playerSpec) {
        const parts = this.playerSpec.parts;
        const pick = parts[Math.floor(this.b.rng.next() * parts.length)];
        if (pick) this.hitPlayerParts([{ partId: pick.id, points: se.damage }], se.missileId, { incendiary: true });
      }
    }
    // Step Blue Vixen radar, Sky Guardian RWR & AI WSO backseat.
    const liveRedTargets = this.targets.filter((t) => t.team === 'red' && this.alive(t));
    const liveAir = liveRedTargets.map((t) => ({ id: t.id, name: t.data.name, obj: t.entity }));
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
        };
      }
      return { id: t.id, name: t.data.name, pos: t.entity.pos, symbol: null };
    });
    this.radar.step(dt, { pos: me.pos, vel: me.vel, q: me.q }, liveAir, this.strike.ground, this.b.env);
    this.rwr.step(
      dt, { pos: me.pos, q: me.q }, this.stores, this.strike.ground,
      rwrAir, this.b.env, false,
      this.samDefense.activeLaunchShooters(), this.samDefense.holdFire,
    );
    const sunElevDeg = Math.asin(Math.max(-1, Math.min(1, this.b.env.sunDir.z))) / DEG;
    const lgbInFlight = this.strike.bombs.some((b) => b.weapon.class === 'lgb' && !b.safe);
    const sarhInFlight = this.missiles.some((m) => !m.done && m.team !== 'red' && m.weapon.class === 'aam-sarh');
    const selectedAaWeapon = this.trigger === 'air' && this.selected
      ? this.stores.find((s) => s.weapon.id === this.selected)?.weapon ?? null
      : null;
    const incomingSams = [
      ...this.samDefense.missiles
        .filter((m) => !m.done)
        .map((m) => ({ id: m.id, name: m.spec.name, pos: m.st.pos, kind: 'sam' as const })),
      ...this.missiles
        .filter((m) => !m.done && m.team === 'red' && m.seeker.targetId === PLAYER)
        .map((m) => ({
          id: m.id,
          name: m.weapon.name,
          pos: m.st.pos,
          kind: (m.weapon.class === 'aam-sarh' ? 'aam-sarh' : 'aam-ir') as 'aam-sarh' | 'aam-ir',
        })),
    ];
    const airThreats = liveAir.map((a) => ({ id: a.id, name: a.name, pos: a.obj.pos, vel: a.obj.vel }));
    const capAlertedCount = this.targets.filter(
      (t) => t.team === 'red' && this.alive(t) && t.fighterAi && t.fighterAi.gciAlerted && (t.fighterAi.mode === 'intercept' || t.fighterAi.mode === 'dogfight'),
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
      },
    );
    // If RIO/WSO acquired an STT air lock for a BVR shot, sync player's air target designation cleanly.
    if (this.radar.mode === 'STT' && this.radar.lockedId && this.targets.some((t) => t.id === this.radar.lockedId && this.alive(t))) {
      this.designatedId = this.radar.lockedId;
    }
    this.strike.laserSpot = wsoSt.laserOn ? wsoSt.targetPos : null;

    this.stepAgBayLaunches();
    for (const m of this.missiles) if (!m.done) this.stepMissile(m, dt);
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
    if (this.trigger === 'ground') {
      return this.selectedAgMissile ? this.fireAgMissile() : this.strike.pickle(this.strikePlayer());
    }
    return this.fire();
  }

  /** Keep an in-flight A/G or anti-ship missile tracking its live moving target (and let Sea Eagle re-acquire another ship if its target sinks). */
  private updateAgTarget(m: MissileInFlight): GroundTarget | null {
    const live = m.groundTargetUid ? this.strike.ground.find((g) => g.uid === m.groundTargetUid && !g.destroyed) ?? null : null;
    if (live) {
      const aimZ = m.weapon.class === 'ashm' ? Math.max(1.5, Math.min(9, live.type.sizeM[2] * 0.25)) : Math.max(1.5, live.type.sizeM[2] * 0.45);
      m.groundTargetPos = { x: live.pos.x, y: live.pos.y, z: live.pos.z + aimZ };
      m.groundTargetName = live.type.name;
      m.seeker.state.mode = 'tracking';
      m.seeker.state.reason = m.weapon.class === 'ashm' ? 'active radar lock' : m.weapon.class === 'agm-arm' ? 'home-on-radar' : 'IR lock';
      return live;
    }
    // Sea Eagle active X-band terminal seeker: if the original ship was already sunk mid-flight, re-acquire the nearest live hostile warship ahead.
    if (m.weapon.class === 'ashm') {
      const vDir = normalize(m.st.vel);
      let best: GroundTarget | null = null;
      let bestR = 22_000;
      for (const g of this.strike.ground) {
        if (g.destroyed || g.type.kind !== 'ship' || g.type.faction === 'nato') continue;
        const d = sub(g.pos, m.st.pos);
        const R = length(d);
        if (R > bestR) continue;
        if (dot(vDir, normalize(d)) < 0.34) continue; // within ~70° forward seeker cone
        bestR = R;
        best = g;
      }
      if (best) {
        m.groundTargetUid = best.uid;
        m.groundTargetName = best.type.name;
        m.groundTargetPos = { x: best.pos.x, y: best.pos.y, z: best.pos.z + Math.max(1.5, Math.min(9, best.type.sizeM[2] * 0.25)) };
        m.guide.u = null;
        m.guide.omega = { x: 0, y: 0, z: 0 };
        m.ciwsChecked = false;
        m.seeker.state.mode = 'tracking';
        m.seeker.state.reason = 're-acquired ship';
        return best;
      }
    }
    m.seeker.state.mode = 'memory';
    m.seeker.state.reason = 'target lost';
    return null;
  }

  private guidanceCommand(m: MissileInFlight, dt: number): Vec3 {
    const s = m.seeker.state;
    const g = m.guide;
    const vel = m.st.vel;
    if (m.st.t < RAIL_CLEAR_S) return pnCommand(0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, vel);
    // Air-to-surface missile guidance (AGM-65D Maverick, BAe ALARM, BAe Sea Eagle sea-skimmer).
    if (m.groundTargetPos) {
      let aim = m.groundTargetPos;
      if (m.weapon.class === 'ashm') {
        const horiz = Math.hypot(aim.x - m.st.pos.x, aim.y - m.st.pos.y);
        if (horiz > 2500) {
          // Sea Eagle sea-skimming cruise: hold ~22 m above sea/terrain (popping gently over any intervening coastline/island).
          const ux = (aim.x - m.st.pos.x) / horiz;
          const uy = (aim.y - m.st.pos.y) / horiz;
          const gHere = this.groundAt(m.st.pos.x, m.st.pos.y);
          const gAhead1 = this.groundAt(m.st.pos.x + ux * 600, m.st.pos.y + uy * 600);
          const gAhead2 = this.groundAt(m.st.pos.x + ux * 1200, m.st.pos.y + uy * 1200);
          const skimZ = Math.max(gHere, gAhead1, gAhead2, 0) + 22;
          const stepAhead = Math.min(1100, horiz);
          aim = {
            x: m.st.pos.x + ux * stepAhead,
            y: m.st.pos.y + uy * stepAhead,
            z: skimZ,
          };
        }
      }
      const to = sub(aim, m.st.pos);
      const u = normalize(to);
      if (g.u) {
        const raw = scale(cross(g.u, u), 1 / Math.max(dt, 1e-6));
        const a = Math.min(1, dt / GUIDE_TAU_S);
        g.omega = add(scale(g.omega, 1 - a), scale(raw, a));
      }
      g.u = u;
      // Blend pursuit + PN so stationary and moving ground/ship targets pull onto the line-of-sight cleanly even from off-boresight launches.
      const pn = pnCommand(m.fs.navGain, u, g.omega, Math.max(m.st.speedMs, 220), vel);
      const vDir = normalize(vel);
      const err = sub(u, scale(vDir, dot(u, vDir)));
      const cmd = add(pn, scale(err, 110));
      if (m.weapon.class === 'ashm') {
        // Sea Eagle radar-altimeter hold priority: reserve vertical lift so hard lateral turns never dip into the sea.
        const horizToTgt = Math.hypot(m.groundTargetPos.x - m.st.pos.x, m.groundTargetPos.y - m.st.pos.y);
        const groundHere = Math.max(this.groundAt(m.st.pos.x, m.st.pos.y), 0);
        const floorZ = groundHere + (horizToTgt > 2500 ? 18 : 6.5);
        if (m.st.pos.z < floorZ + 4 || (m.st.pos.z < floorZ + 12 && m.st.vel.z < -2)) {
          const upNeed = Math.max(0, (floorZ - m.st.pos.z) * 4.5 - m.st.vel.z * 3.5) + 9.81;
          const horizMag = Math.hypot(cmd.x, cmd.y);
          const maxHoriz = Math.max(15, m.fs.maxG * 9.81 * 0.72);
          const hScale = horizMag > maxHoriz ? maxHoriz / horizMag : 1;
          return { x: cmd.x * hScale, y: cmd.y * hScale, z: Math.max(cmd.z, upNeed) };
        }
      }
      return cmd;
    }
    // SARH missiles (NATO Sky Flash or Soviet R-24R / R-27R / R-33) lose guidance if the launching radar breaks STT illumination!
    if (m.weapon.class === 'aam-sarh') {
      if (m.team === 'red') {
        const shooter = m.shooterId ? this.targets.find((t) => t.id === m.shooterId) : undefined;
        const illuminating = Boolean(
          shooter && this.alive(shooter) && shooter.fighterAi?.radarLocked && shooter.fighterAi.mode !== 'defensive' && shooter.fighterAi.mode !== 'extend',
        );
        if (!illuminating) {
          return pnCommand(0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, vel);
        }
      } else if (!this.radar.isIlluminating(m.seeker.targetId)) {
        return pnCommand(0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, vel);
      }
    }
    if (s.mode === 'tracking' || s.mode === 'decoyed') {
      // What the seeker measures: the bright-weighted middle of what it sees in its patch (the target, or a flare pulling it away), with its
      // own slowly wandering aiming error.
      const truth = s.aim;
      const sigma = s.jitterDeg * DEG;
      const k = dt / NOISE_TAU_S;
      const rng = this.b.rng;
      g.noise = add(scale(g.noise, 1 - k), { x: sigma * Math.sqrt(2 * k) * rng.normal(), y: sigma * Math.sqrt(2 * k) * rng.normal(), z: sigma * Math.sqrt(2 * k) * rng.normal() });
      const nPerp = sub(g.noise, scale(truth, dot(g.noise, truth)));
      const u = normalize(add(truth, nPerp));
      if (g.u) {
        const raw = scale(cross(g.u, u), 1 / Math.max(dt, 1e-6));
        const a = Math.min(1, dt / GUIDE_TAU_S);
        g.omega = add(scale(g.omega, 1 - a), scale(raw, a));
      }
      g.u = u;
      return pnCommand(m.fs.navGain, u, g.omega, Math.max(m.st.speedMs, 300), vel);
    }
    if (s.mode === 'memory' && g.u) {
      // Keep turning as the line was last seen turning.
      g.u = normalize(add(g.u, scale(cross(g.omega, g.u), dt)));
      return pnCommand(m.fs.navGain, g.u, g.omega, Math.max(m.st.speedMs, 300), vel);
    }
    return pnCommand(0, { x: 1, y: 0, z: 0 }, { x: 0, y: 0, z: 0 }, 0, vel);
  }

  private stepMissile(m: MissileInFlight, dt: number): void {
    const liveAgTgt = m.groundTargetPos ? this.updateAgTarget(m) : null;
    if (!m.fooledBy && m.seeker.state.mode === 'decoyed') m.fooledBy = m.seeker.state.reason;
    const cmd = this.guidanceCommand(m, dt);
    m.prevPos = { ...m.st.pos };
    stepMissileFlight(m.fs, m.st, cmd, this.windAt(m.st.pos, this.time), dt);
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
      //  - Rough weather/rain sea clutter, Sky Shadow ECM, and prior ship damage further degrade intercept probability.
      if (w.class === 'ashm' && !m.ciwsChecked && distToTgt <= 1_850 && this.samDefense.enabled && !this.samDefense.holdFire && m.groundTargetUid) {
        m.ciwsChecked = true;
        const ship = liveAgTgt ?? this.strike.ground.find((g) => g.uid === m.groundTargetUid && !g.destroyed);
        const vessel = ship ? SOVIET_VESSEL_SPECS[ship.type.id] : undefined;
        if (ship && vessel && vessel.aaArmament.seaSkimmerDefProb > 0) {
          const maxChannels = (ship.type.id === 'ship-kirov' || ship.type.id === 'ship-kiev' || ship.type.id === 'ship-slava') ? 2 : 1;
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
            const ecmScale = this.rwr.activeEcmDb(this.stores) > 0 ? 0.65 : 1.0;
            const dmgFrac = Math.max(0, Math.min(1, ship.damage));
            const dmgScale = (1 - 0.5 * dmgFrac) * (ship.burning || ship.withdrawing ? 0.30 : 1.0);
            const pDef = Math.min(
              0.35,
              vessel.aaArmament.seaSkimmerDefProb * salvoScale * weatherScale * ecmScale * dmgScale * Math.min(1.2, this.samDefense.lethalityScale),
            );
            if (this.b.rng.chance(pDef)) {
              m.fooledBy = vessel.aaArmament.chaffSystem ? 'chaff' : null;
              return this.end(m, `intercepted by ${ship.type.name} ${vessel.aaArmament.chaffSystem ?? 'AK-630'} defense`);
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
        if (w.warhead) this.strike.burstWarhead({ ...m.st.pos, z: Math.max(m.st.pos.z, ground + 0.5) }, w.name, w.warhead, sapBuried, this.strikePlayer());
        m.done = true;
        m.outcome = directHit ? 'hit' : 'impact';
        return;
      }
      if (m.st.pos.z <= ground) return this.end(m, 'hit the ground');
      if (m.st.t > m.fs.maxFlightS) return this.end(m, 'ran out of time and self-destructed');
      if (!m.st.motorOn && m.st.speedMs < m.fs.minSpeedMs) return this.end(m, 'ran out of speed and self-destructed');
      return;
    }
    // Soviet SARH missiles require continuous STT illumination from the launching fighter (whether targeting player or blue escort!)
    if (m.team === 'red' && m.weapon.class === 'aam-sarh') {
      const shooter = m.shooterId ? this.targets.find((t) => t.id === m.shooterId) : undefined;
      const shooterAlive = Boolean(shooter && this.alive(shooter));
      const illuminating = Boolean(
        shooterAlive && shooter!.fighterAi?.radarLocked && shooter!.fighterAi.mode !== 'defensive' && shooter!.fighterAi.mode !== 'extend',
      );
      if (illuminating) {
        m.illuminationLostS = 0;
      } else {
        m.illuminationLostS = (m.illuminationLostS ?? 0) + dt;
        const maxCoastS = shooterAlive ? Math.min(2.4, w.seeker?.memoryS ?? 2.4) : 0.6;
        if (m.illuminationLostS >= maxCoastS) {
          m.seeker.state.mode = 'lost';
          return this.end(m, shooterAlive ? 'lost illumination (defeated)' : 'shooter destroyed (lost illumination)');
        }
      }
    }
    // Hostile air-to-air missile targeting the player aircraft
    if (m.team === 'red' && m.seeker.targetId === PLAYER) {
      const me = this.b.entity(PLAYER)!;
      const mePrev = sub(me.pos, scale(me.vel, dt));
      const ca = closestApproach(sub(m.prevPos, mePrev), sub(m.st.vel, me.vel), dt);
      const distToMe = ca.distanceM;
      m.closestM = Math.min(m.closestM, distToMe);
      const prox = w.fuze?.proximityM ?? 5.5;
      if (armed && distToMe <= prox + 2.5 && !this.player.crashed && !(this.playerDamage?.destroyed ?? false)) {
        const burstWorld = add(m.prevPos, scale(m.st.vel, ca.t));
        const meAtCpa = add(mePrev, scale(me.vel, ca.t));
        const rho = atmosphere(burstWorld.z).density;
        const burstBody = qRotateInv(me.q, sub(burstWorld, meAtCpa));
        const rel = sub(m.st.vel, me.vel);
        const axisBody = qRotateInv(me.q, normalize(rel));
        if (this.playerSpec && this.playerDamage && w.warhead) {
          const r = applyBurst(this.playerSpec, this.playerDamage, w.warhead, burstBody, axisBody, rho, this.b.rng, distToMe <= 2.5 ? this.playerSpec.parts[0]?.id ?? null : null, length(rel));
          const sc = this.samDefense.lethalityScale;
          const scaled = sc === 1 ? r.hits : r.hits.map((h) => ({ ...h, points: h.points * sc }));
          if (scaled.length > 0) this.hitPlayerParts(scaled, m.weapon.name, { incendiary: true });
          else this.applyExternalHit(24 * sc, m.weapon.name, true);
        }
        this.events.push({
          kind: 'burst', time: this.time, missileId: m.id, pos: burstWorld, targetId: PLAYER,
          targetName: 'your aircraft', missM: distToMe, direct: distToMe <= 2.5, hits: [],
          killed: Boolean(this.playerDamage?.destroyed), cause: this.playerDamage?.cause ?? m.weapon.name,
        });
        m.done = true;
        m.outcome = 'hit';
        return;
      }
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
    // The fuze: a direct hit, or the closest pass inside its range, against any live opposite-team target near the line it flew this step.
    if (armed) {
      const mTeam = m.team ?? 'blue';
      for (const t of this.targets) {
        if (t.down || t.team === mTeam) continue;
        const res = this.fuzeCheck(m, t, dt);
        if (res) {
          this.burst(m, res.pos, t, res.direct, res.partId, res.distanceM);
          return;
        }
      }
    }
    const tgt = this.target(m.seeker.targetId);
    if (tgt) m.closestM = Math.min(m.closestM, closestApproach(sub(m.prevPos, tgt.entity.pos), sub(m.st.vel, tgt.entity.vel), dt).distanceM);
    // A seeker that has lost everything cannot find the target again from behind it: once it is flying away from the target, it has missed.
    // (It would fly on until its speed ran out; the game calls the miss here so the message and the weapon camera do not wait for that.)
    if (tgt && m.seeker.state.mode === 'lost' && m.st.t > 1) {
      const rel = sub(m.st.pos, tgt.entity.pos);
      if (dot(rel, sub(m.st.vel, tgt.entity.vel)) > 0 && length(rel) > 300) return this.end(m, 'lost its target');
    }
    const ground = Math.max(this.groundAt(m.st.pos.x, m.st.pos.y), 0);
    if (m.st.pos.z <= ground) return this.end(m, 'hit the ground');
    if (m.st.t > m.fs.maxFlightS) return this.end(m, 'ran out of time and self-destructed');
    if (!m.st.motorOn && m.st.speedMs < m.fs.minSpeedMs) return this.end(m, 'ran out of speed and self-destructed');
  }

  private fuzeCheck(m: MissileInFlight, t: CombatTarget, dt: number): { pos: Vec3; direct: boolean; partId: string | null; distanceM: number } | null {
    const e = t.entity;
    const spec = t.data.damage;
    const reach = (w: WeaponSpec) => (w.fuze?.proximityM ?? 5);
    const prox = reach(m.weapon);
    // Quick reject: far from the target's middle.
    const span = spec ? 30 : 10;
    if (length(sub(m.st.pos, e.pos)) > span + prox + m.st.speedMs * dt + length(e.vel) * dt) return null;
    // The missile's line this step, in the target's own axes (the target moved too; its attitude changes little in 10 ms).
    const p0 = qRotateInv(e.q, sub(m.prevPos, sub(e.pos, scale(e.vel, dt))));
    const p1 = qRotateInv(e.q, sub(m.st.pos, e.pos));
    const N = 10;
    let best = { d: Infinity, k: 0, part: null as string | null, p: p0 };
    let firstInside = -1;
    const dist = (p: Vec3) => (spec ? nearestPart(spec, t.damage, p) : { part: null, distanceM: Math.max(0, length(p) - 3) });
    const at = (k: number) => add(p0, scale(sub(p1, p0), k / N));
    const delay = m.weapon.fuze?.delayS ?? 0;
    for (let k = 0; k <= N; k++) {
      // Once the fuze has fired, the warhead goes off when its delay runs out (unless it strikes something first).
      if (m.fuzeAtS !== null && this.time - dt + (k / N) * dt >= m.fuzeAtS) {
        const r = dist(at(k));
        return { pos: add(e.pos, qRotate(e.q, at(k))), direct: false, partId: r.part?.id ?? null, distanceM: r.distanceM };
      }
      const p = at(k);
      const r = dist(p);
      if (r.distanceM <= 0) return { pos: add(e.pos, qRotate(e.q, p)), direct: true, partId: r.part?.id ?? null, distanceM: 0 };
      if (firstInside < 0 && r.distanceM <= prox) firstInside = k;
      if (r.distanceM < best.d) best = { d: r.distanceM, k, part: r.part?.id ?? null, p };
    }
    if (delay > 0) {
      // A delayed fuze: it fires the moment a target comes inside its range, and the warhead goes off a moment later, a few metres on.
      if (m.fuzeAtS === null && firstInside >= 0) {
        m.fuzeAtS = this.time - dt + (firstInside / N) * dt + delay;
        if (m.fuzeAtS <= this.time) {
          const f = Math.min(N, Math.max(0, ((m.fuzeAtS - (this.time - dt)) / dt) * N));
          const r = dist(at(f));
          return { pos: add(e.pos, qRotate(e.q, at(f))), direct: false, partId: r.part?.id ?? null, distanceM: r.distanceM };
        }
      }
      return null;
    }
    // Closest pass reached inside this step (not still closing at its end), within fuze range: go off there.
    if (best.d <= prox && best.k < N) return { pos: add(e.pos, qRotate(e.q, best.p)), direct: false, partId: best.part, distanceM: best.d };
    return null;
  }

  private burst(m: MissileInFlight, pos: Vec3, primary: CombatTarget, direct: boolean, partId: string | null, missM: number): void {
    const w = m.weapon;
    let hits: PartHit[] = [];
    let killed = false;
    let cause: string | null = null;
    if (w.warhead) {
      const rho = atmosphere(pos.z).density;
      for (const t of this.targets) {
        if (t.down || !t.damage || !t.data.damage) continue;
        if (length(sub(t.entity.pos, pos)) > BURST_REACH_M) continue;
        const burstBody = qRotateInv(t.entity.q, sub(pos, t.entity.pos));
        // The fragments fly out from a warhead that is itself moving fast past the target: in the target's frame the belt leans forwards.
        const rel = sub(m.st.vel, t.entity.vel);
        const axisBody = qRotateInv(t.entity.q, normalize(rel));
        const wasDestroyed = t.damage.destroyed;
        const r = applyBurst(t.data.damage, t.damage, w.warhead, burstBody, axisBody, rho, this.b.rng, t === primary && direct ? partId : null, length(rel));
        if (t === primary) hits = r.hits;
        if (t.damage.destroyed && !wasDestroyed) {
          if (t === primary) { killed = true; cause = t.damage.cause; }
          this.startFall(t);
        }
      }
    }
    this.events.push({ kind: 'burst', time: this.time, missileId: m.id, pos, targetId: primary.id, targetName: primary.data.name, missM, direct, hits, killed, cause });
    m.done = true;
    m.outcome = killed ? 'kill' : 'hit';
  }

  private end(m: MissileInFlight, reason: string): void {
    m.done = true;
    m.outcome = reason;
    this.events.push({ kind: 'miss', time: this.time, missileId: m.id, pos: { ...m.st.pos }, reason, closestM: m.closestM, fooledBy: m.fooledBy });
  }
}

function newCmState(fit: CountermeasureFit): CountermeasureState {
  return { fit, left: fit.dispensers.map((d) => d.count), turn: { flare: 0, chaff: 0 }, seen: new Set(), queue: [], nextLookS: 0 };
}

/** Attitude with the nose along a velocity (no roll). */
export function velocityAttitude(v: Vec3): Quat {
  const hs = Math.hypot(v.x, v.y);
  return attitudeFromEuler(Math.atan2(v.x, v.y), Math.atan2(v.z, Math.max(hs, 1e-9)), 0);
}
