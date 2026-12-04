import { atmosphere } from '../atmosphere';
import type { SimState } from '../sim';
import { DEG, add, dot, length, normalize, qRotate, qRotateInv, scale, sub, type Vec3 } from '../vec';
import type { CarriedStore, WeaponSpec } from '../weapons';
import { Battlespace, blankObject, type SensorUnit } from '../battle/battlespace';
import { engineHeat } from '../battle/sensorCheck';
import { K_OPTICAL, lineOfSight } from '../sensors/lineOfSight';
import { observeHeat, observeSun, sunInCone, type SensedObject } from '../sensors/observe';
import { angleBetween, rotateTowards } from '../sensors/seeker';
import { transmission } from '../sensors/transmission';
import type { DecoyKind } from '../countermeasures';
import { applyBurst, applyDirectHit, boxDistance, extinguishFires, nearestPart, newDamageState, recordBurstSurfaceMarks, recordSurfaceMark, stepFires, type DamageSpec, type DamageState, type PartHit, type SurfaceMarkKind, type WarheadSpec } from './damage';
import { computeAirframeFx, liftFraction, noFx, type AirframeFx } from './airframeFx';
import { needsLimp, startLimp, stepLimp } from './limpFlight';
import { newGunState, shellVsJet, type JetPose, type Shell } from './gun';
import { aiWeaponAvailability, evaluateWeaponDamage, isStationOperable } from './weaponDamage';
import { closestApproach, flightSpecOf, newMissileFlight, stepMissileFlight } from './missileFlight';
import { racetrackState, stepFall, tasFromKias, trackLength, type Racetrack } from './targetFlight';
import { Strike, type StrikePlayer } from './strike';
import { insideFootprint, type GroundTarget } from './groundTargets';
import { AirborneRadar } from '../avionics/radar';
import { RwrSystem } from '../avionics/rwr';
import { WsoDirector } from '../avionics/wso';
import { avoidSamThreatRings, SamDefenseDirector, type HostileSamMissile, type NatoSamIadsContext, type SamIadsContext } from './samSite';
import { createFighterAi, fighterAiSpecFor, selectFighterTarget, stepFighterAi, type FighterAiState, type FighterTargetCandidate } from './fighterAi';
import { NAVAL_RADAR_SPECS, NavalRadarNetwork, type NavalTrackedAircraft } from './navalRadar';
import { SovietIads, sovietBranchForFighterId } from './sovietIads';
import { NATO_RADAR_SPECS, NatoIads, type NatoAwacsUnit } from './natoIads';
import type { AaaSpotReport } from './navalGuns';
import { SOVIET_VESSEL_SPECS } from './navalSpecs';
import {
  PLAYER, anyHurt, hotSpots, newCmState, velocityAttitude,
  type CombatEvent, type CombatSetup, type CombatTarget, type CountermeasureState, type MissileInFlight, type TargetData,
} from './engagementTypes';
import { aircraftHasRwr, carriesDecoy, countermeasuresLeftOf, dispenseDecoy, stepAiCrews } from './aiCrewCm';
import { checkMissileFuze, checkMissileFuzeAgainstAirframe, computeGuidanceCommand, updateAgMissileTarget } from './combatGuidance';
import { stepCombatGuns, type PlayerGunRuntime } from './combatGuns';

export type MasterMode = 'nav' | 'aa' | 'ag';

export {
  PLAYER, velocityAttitude,
  type CombatEvent, type CombatSetup, type CombatTarget, type CountermeasureState, type MissileInFlight, type TargetData,
};

// The engagement coordinator: ties battlespace sensors, AI flight, guns (combatGuns.ts), countermeasures (aiCrewCm.ts),
// missile guidance/fuzing (combatGuidance.ts), strike, SAMs, naval radars, and WSO/RWR into one pure deterministic hub.

/** Steps between seeker looks: 50 times a second at the sim's 100 Hz, every step in the last two seconds. */
const SEEKER_EVERY = 2;
/** Fragments are checked against targets out to this distance. */
const BURST_REACH_M = 120;

/** Sample maximum terrain height (m MSL) ahead along an aircraft's horizontal velocity vector. */
function sampleAheadTerrain(groundAt: (x: number, y: number) => number, pos: Vec3, vel: Vec3, lookS: ReadonlyArray<number> = [0, 2, 5, 9]): number {
  let peak = 0;
  for (const s of lookS) {
    const g = Math.max(0, groundAt(pos.x + vel.x * s, pos.y + vel.y * s));
    if (g > peak) peak = g;
  }
  return peak;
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
  /** Per-aircraft airborne radar (TSR-2 Blue Vixen, F-4J AN/AWG-10, Lightning F.6 AI.23B Airpass). */
  readonly radar: AirborneRadar;
  /** Sky Guardian 200 RWR and Sky Shadow ECM jammer (Phase B). */
  readonly rwr = new RwrSystem();
  /** AI-only WSO / RIO backseat director (aircraft-specific: TSR-2 GR.2/GR.3A WSO or F-4J RIO). */
  readonly wso: WsoDirector;
  /** Live hostile Soviet ground SAM & naval air-defence director (active during campaign sorties). */
  readonly samDefense = new SamDefenseDirector();
  /** Live Soviet Northern Fleet shipborne air-search radar & naval GCI fighter-control network. */
  readonly navalRadar = new NavalRadarNetwork();
  /** Siloed 1986 3-branch Soviet IADS C2 relay director (VMF / PVO / Army latency & cueing). */
  readonly iads = new SovietIads();
  /** 1986 NATO Iceland IADS + E-3A AWACS + I-HAWK + M163 VADS sensor network. */
  readonly natoIads = new NatoIads();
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
  /** Air targets that have taken direct damage from the player (so AI escort/SAM kills are never falsely credited to the player). */
  private readonly playerDamagedIds = new Set<string>();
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
  private readonly hostileWeapons: ReadonlyMap<string, WeaponSpec>;
  private readonly playerAircraftId: string;
  /** Whether Soviet AI fighters may engage and fire missiles/guns (false during peacetime Turn 1). */
  hostilitiesOpen: boolean;
  /** Live radar-guided AAA UIDs currently tracking the player (from NavalGunSystem). */
  private activeGunLocks?: ReadonlySet<string>;

  /** Update active Gun Dish / SPAAG radar locks against the player for truthful RWR warnings. */
  setActiveGunLocks(locks: ReadonlySet<string>): void {
    this.activeGunLocks = locks;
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
    this.stores = [...o.stores];
    this.groundAt = o.groundAt;
    this.windAt = o.windAt ?? (() => ({ x: 0, y: 0, z: 0 }));
    this.hostileWeapons = o.hostileWeapons ?? new Map();
    this.hostilitiesOpen = o.hostilitiesOpen ?? true;
    this.b.env = { ...this.b.env, windAt: this.windAt };
    this.player = o.player;
    this.playerSpec = o.playerDamage ?? null;
    this.playerDamage = this.playerSpec ? newDamageState(this.playerSpec) : null;
    this.playerAircraftId = o.playerAircraftId ?? 'tsr2';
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
    this.radar = new AirborneRadar(o.playerAircraftId);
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
      isStationOperable: (stationId) => isStationOperable(this.playerDamage, stationId),
      isBayJammed: () => Boolean(this.playerDamage?.bayJammed),
      onWarheadBurst: (pos, weaponName, w, buried) => { this.applyWarheadBurstToAircraft(pos, weaponName, w, buried); },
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
  hitTargetPart(index: number, partId: string, points: number, incendiary = false, byPlayer = true): PartHit | null {
    const t = this.targets[index];
    const spec = t?.data.damage;
    if (!t || !spec || !t.damage) return null;
    const h = applyDirectHit(spec, t.damage, partId, points, this.b.rng, incendiary);
    if (h) {
      evaluateWeaponDamage({ spec, state: t.damage, hitPoints: h.points, struckParts: [h], rng: this.b.rng });
      this.syncAiWeaponDamage(t);
      const nEng = Math.max(1, t.data.enginesM?.length ?? 1);
      t.fx = anyHurt(t.damage) ? computeAirframeFx(spec, t.damage, nEng) : null;
      if (byPlayer) this.playerDamagedIds.add(t.id);
      this.events.push({ kind: 'hit', time: this.time, targetId: t.id, targetName: t.data.name, partId, partName: h.name, points: h.points, destroyedNow: h.destroyedNow, fireNow: h.fireNow, pos: { ...t.entity.pos }, byId: byPlayer ? PLAYER : 'ally' });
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
    const redJammers = this.targets
      .filter((o) => o.team === 'red' && o.data.id === 'tu-16k' && this.alive(o))
      .map((o) => ({ id: o.id, pos: o.entity.pos, powerDb: 7 }));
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
      // Build D1: what its damage does to the flight. Severe control/wing/total-engine loss puts non-fighter targets into limp flight.
      const spec = t.data.damage;
      const nEng = Math.max(1, t.data.enginesM?.length ?? 1);
      if (t.damage && spec) {
        t.fx = anyHurt(t.damage) ? computeAirframeFx(spec, t.damage, nEng) : null;
        if (!t.limp && t.fx && !t.fighterAi && needsLimp(t.fx)) t.limp = startLimp(e.pos, e.vel, e.q);
        if (t.fighterAi && !t.limp && t.fx && (liftFraction(t.fx) < 0.35 || t.fx.pitch < 0.15 || t.fx.roll < 0.15)) {
          t.limp = startLimp(e.pos, e.vel, e.q);
        }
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
          this.events.push({ kind: 'kill', time: this.time, targetId: t.id, targetName: t.data.name, cause: 'it lost control and hit the ground', byPlayer: this.playerDamagedIds.has(t.id) });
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

        // Find closest incoming enemy A/A missile (radar CW warning <= 22 km, silent IR <= 6.5 km) OR hostile SAM targeting this fighter
        let threatMsl: MissileInFlight | null = null;
        let threatMslDist = Infinity;
        for (const m of this.missiles) {
          if (m.done || (m.team ?? 'blue') === t.team || m.seeker.targetId !== t.id) continue;
          const d = length(sub(m.st.pos, e.pos));
          const maxDetect = m.weapon.class === 'aam-sarh' ? 22_000 : 6_500;
          if (d < maxDetect && d < threatMslDist) {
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
          if (d < threatSamDist) {
            threatSamDist = d;
            threatSam = sm;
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
        let tgtVisualAreaM2 = playerEnt?.signatures?.visual?.presentedAreaM2?.side;
        const playerFwd = qRotate(this.player.q, { x: 1, y: 0, z: 0 });
        const playerRadarEmitting = this.radar.transmitting;
        let tgtRadarEmitting = false;
        let tgtRadarLockingMe = false;
        let tgtFwd: Vec3 | undefined = undefined;
        let gciVector: ReturnType<NavalRadarNetwork['vectorForFighter']> | undefined = undefined;

        if (isBlue) {
          // Blue NATO fighter / escort: acquire Soviet aircraft through real NADGE/E-3A GCI (when present),
          // per-aircraft onboard radar (AN/APG-63, AI.24, AN/AWG-10, Blue Fox, AI.23B), and Mark-1 visual ID!
          const anchor = t.fighterAi.escortPlayer ? this.player.pos : t.fighterAi.homePos;
          const hasNatoGci = this.strike.ground.some((g) => g.type.faction === 'nato' && Boolean(NATO_RADAR_SPECS[g.type.id]))
            || this.targets.some((o) => o.team === 'blue' && o.data.id === 'e-3a');
          gciVector = hasNatoGci
            ? this.natoIads.vectorForFighter(t.fighterAi.pos, anchor, {
                timeS: this.time,
                maxAlertRadiusM: t.fighterAi.spec.gciAlertRadiusM ?? 185_000,
                maxLeashM: t.fighterAi.spec.maxLeashM,
                fighterSpeedMs: t.fighterAi.speedMs,
              })
            : undefined;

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
            const isHighVal = o.data.id === 'tu-22m3' || o.data.id === 'tu-95' || o.data.id === 'tu-16k' || o.data.id === 'a-50';
            const chasingAlly = Boolean(
              o.fighterAi?.targetId && allyIds.has(o.fighterAi.targetId) && (o.fighterAi.mode === 'intercept' || o.fighterAi.mode === 'dogfight'),
            );
            const oCosP = Math.cos(o.fighterAi?.pitchRad ?? 0);
            const oFwd: Vec3 | undefined = o.fighterAi
              ? {
                  x: Math.sin(o.fighterAi.headingRad) * oCosP,
                  y: Math.cos(o.fighterAi.headingRad) * oCosP,
                  z: Math.sin(o.fighterAi.pitchRad),
                }
              : undefined;
            blueCandidates.push({
              id: o.id,
              name: o.data.name,
              pos: o.entity.pos,
              vel: o.entity.vel,
              inReheat: o.entity.engine.reheat > 0.15,
              rcsM2: o.entity.signatures?.radar?.tables?.[0]?.m2?.[1]?.[0] ?? 8.0,
              ecmDb: o.entity.ecmDb ?? 0,
              isFighter: Boolean(o.fighterAi),
              isPlayer: false,
              isHighValue: isHighVal,
              visualAreaM2: o.entity.signatures?.visual?.presentedAreaM2?.side,
              threateningAlly: chasingAlly,
              targetRadarEmitting: Boolean(o.fighterAi?.spec.radar && o.fighterAi.radarEmitting),
              targetRadarLockingMe: Boolean(o.fighterAi?.radarLocked && o.fighterAi.targetId === t.id),
              targetFwd: oFwd,
            });
          }
          const picked = selectFighterTarget(t.fighterAi, blueCandidates, {
            hostilitiesOpen: this.hostilitiesOpen,
            gciVector,
            alliedTargetIds,
            jammers: redJammers,
            visibilityFrac: 1.0,
            sunDir: this.b.env.sunDir,
            los: this.b.env.los,
            groundAt: this.groundAt,
          });
          if (picked) {
            const c = picked.candidate;
            chosenId = c.id;
            tgtPos = c.pos;
            tgtVel = c.vel;
            tgtReheat = c.inReheat;
            tgtAlive = true;
            tgtRcsM2 = c.rcsM2;
            tgtEcmDb = c.ecmDb;
            tgtVisualAreaM2 = c.visualAreaM2;
            tgtRadarEmitting = Boolean(c.targetRadarEmitting);
            tgtRadarLockingMe = Boolean(c.targetRadarLockingMe);
            tgtFwd = c.targetFwd;
          }
        } else {
          // Red Soviet interceptor: acquire and select across ALL live NATO aircraft (player + AI escorts/SEAD/transports)
          // strictly using real GCI tracks, onboard radar, passive IRST, and Mark-1 cockpit visibility!
          const anchorPos = t.fighterAi.carrierTethered && kiev ? kiev.pos : t.fighterAi.homePos;
          const fighterBranch = sovietBranchForFighterId(t.data.id);
          const hasSovietGci = this.strike.ground.some((g) => g.type.faction !== 'nato' && Boolean(NAVAL_RADAR_SPECS[g.type.id]?.canVectorFighters))
            || this.targets.some((o) => o.team === 'red' && o.data.id === 'a-50' && this.alive(o))
            || this.targets.some((o) => o.team === 'red' && o.data.id === 'mig-31' && this.alive(o) && o.fighterAi?.radarLocked);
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
            : undefined;

          const nearbyRedAllies = this.targets.filter(
            (other) => other.id !== t.id && other.team === 'red' && this.alive(other) && other.fighterAi && length(sub(other.entity.pos, e.pos)) < 25_000,
          );
          const alliedTargetIds = new Set<string>();
          const redAllyIds = new Set<string>();
          for (const ally of nearbyRedAllies) {
            redAllyIds.add(ally.id);
            if (ally.fighterAi?.targetId) alliedTargetIds.add(ally.fighterAi.targetId);
          }

          const redCandidates: FighterTargetCandidate[] = [];
          if (playerAlive) {
            const playerBaseRcs = playerEnt?.signatures?.radar?.tables?.[0]?.m2?.[1]?.[0] ?? 5.5;
            redCandidates.push({
              id: PLAYER,
              name: playerEnt?.name ?? 'TSR-2',
              pos: this.player.pos,
              vel: this.player.vel,
              inReheat: playerReheat,
              rcsM2: playerBaseRcs + (playerEnt?.storesRcsM2 ?? 0),
              ecmDb: playerEnt?.ecmDb ?? 0,
              isFighter: false,
              isPlayer: true,
              isHighValue: true,
              visualAreaM2: playerEnt?.signatures?.visual?.presentedAreaM2?.side,
              targetRadarEmitting: playerRadarEmitting,
              targetRadarLockingMe: this.radar.mode === 'STT' && this.radar.lockedId === t.id,
              targetFwd: playerFwd,
            });
          }
          for (const o of this.targets) {
            if (o.team !== 'blue' || !this.alive(o)) continue;
            const isHighVal = o.data.id === 'tsr2' || o.data.id === 'e-3a' || o.data.id === 'p-3c';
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
              id: o.id,
              name: o.data.name,
              pos: o.entity.pos,
              vel: o.entity.vel,
              inReheat: o.entity.engine.reheat > 0.15,
              rcsM2: o.entity.signatures?.radar?.tables?.[0]?.m2?.[1]?.[0] ?? 5.5,
              ecmDb: o.entity.ecmDb ?? 0,
              isFighter: Boolean(o.fighterAi),
              isPlayer: false,
              isHighValue: isHighVal,
              visualAreaM2: o.entity.signatures?.visual?.presentedAreaM2?.side,
              threateningAlly: chasingAlly,
              targetRadarEmitting: Boolean(o.fighterAi?.spec.radar && o.fighterAi.radarEmitting),
              targetRadarLockingMe: Boolean(o.fighterAi?.radarLocked && o.fighterAi.targetId === t.id),
              targetFwd: oFwd,
            });
          }

          const picked = selectFighterTarget(t.fighterAi, redCandidates, {
            hostilitiesOpen: this.hostilitiesOpen,
            gciVector,
            alliedTargetIds,
            visibilityFrac: 1.0,
            sunDir: this.b.env.sunDir,
            los: this.b.env.los,
            groundAt: this.groundAt,
          });
          if (picked) {
            const c = picked.candidate;
            chosenId = c.id;
            tgtPos = c.pos;
            tgtVel = c.vel;
            tgtReheat = c.inReheat;
            tgtAlive = true;
            tgtRcsM2 = c.rcsM2;
            tgtEcmDb = c.ecmDb;
            tgtVisualAreaM2 = c.visualAreaM2;
            tgtRadarEmitting = Boolean(c.targetRadarEmitting);
            tgtRadarLockingMe = Boolean(c.targetRadarLockingMe);
            tgtFwd = c.targetFwd;
          }
        }

        if (chosenId !== t.fighterAi.targetId) {
          t.fighterAi.shotAcquireS = 0;
          t.fighterAi.estTargetVel = null;
        }
        t.fighterAi.targetId = chosenId;
        const visibilityFrac = (airRef && chosenId)
          ? Math.max(0.25, Math.min(1.0, Math.sqrt(transmission(airRef, e.pos, tgtPos, 'ir').t)))
          : 1.0;
        const sarhMissileInFlight = this.missiles.some(
          (m) => !m.done && m.team === t.team && m.shooterId === t.id && m.weapon.class === 'aam-sarh',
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
            const heatDet = observeHeat(irSpec, e.pos, tgtEnt, this.b.env, fFwd);
            const offGimbal = angleBetween(fFwd, heatDet.obs.dir) / DEG > irSpec.gimbalDeg;
            const sunSpoof = Boolean(
              irSpec.ir && irSpec.ir.sunSnr > 0 && sunInCone(irSpec, heatDet.obs.dir, this.b.env.sunDir)
              && observeSun(irSpec, e.pos, this.b.env).snr > heatDet.obs.snr * (irSpec.ir.decoyRejection ?? 1),
            );
            irSeekerReady = heatDet.obs.blocked === null && heatDet.obs.snr >= irSpec.acquireSnr * 0.85 && !offGimbal && !sunSpoof;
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
          if (!isBlue && playerAlive && t.team === 'blue') {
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
        const isRadarMissileThreat = useSamThreat || Boolean(threatMsl && threatMsl.weapon.class === 'aam-sarh');
        const samShooterPos = useSamThreat && threatSam
          ? (this.strike.ground.find((g) => g.uid === threatSam!.shooterUid)?.pos ?? null)
          : threatMsl?.weapon.class === 'aam-sarh'
            ? ((threatMsl.shooterId ? this.targets.find((o) => o.id === threatMsl!.shooterId)?.entity.pos : undefined)
              ?? (threatMsl.shooterId === PLAYER ? this.player.pos : threatMsl.st.pos))
            : null;
        const samThreatZones = isBlue
          ? this.samDefense.liveThreatZones(this.strike.ground, this.time)
          : this.samDefense.liveFriendlyThreatZones(this.strike.ground, this.time);
        const weaponAvail = aiWeaponAvailability(spec, t.damage);
        const hasFlares = carriesDecoy(this.cm, t.id, 'flare') && countermeasuresLeftOf(this.cm, t.id).flare > 0;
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
          missileThreatClosing: Boolean(threatMsl || threatSam),
          missileThreatPos: useSamThreat ? threatSam!.st.pos : threatMsl ? threatMsl.st.pos : null,
          missileThreatIsIr: !useSamThreat && threatMsl ? threatMsl.weapon.class === 'aam-ir' : false,
          missileThreatIsSam: isRadarMissileThreat,
          samEmitterPos: samShooterPos,
          samThreatZones,
          visibilityFrac,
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
          hasFlares,
          jammers: isBlue ? redJammers : undefined,
          los: this.b.env.los,
          groundAt: this.groundAt,
          skill: isBlue ? 1.0 : this.enemySkill,
        });
        // Rate-limited defensive countermeasures for fighters carrying dispensers (never adds unhistorical dispensers to Yak-38M/MiG-31)
        if (t.fighterAi.mode === 'defensive' && (threatMsl || threatSam)) {
          const nextCm = t.samEvade?.nextChaffS ?? 0;
          if (this.time >= nextCm) {
            const kind: DecoyKind = isRadarMissileThreat ? 'chaff' : 'flare';
            this.dispense(t.id, kind);
            t.samEvade = {
              active: true,
              untilS: this.time + 2.0,
              emitterPos: samShooterPos ?? (threatSam?.st.pos ?? threatMsl!.st.pos),
              emitterUid: threatSam?.shooterUid ?? (threatMsl?.shooterId ?? 'radar'),
              breakSign: t.fighterAi.breakSign,
              nextChaffS: this.time + 1.8,
            };
          }
        }
        e.pos = { ...t.fighterAi.pos };
        e.vel = { ...t.fighterAi.vel };
        e.q = { ...t.fighterAi.q };
        e.mach = t.fighterAi.speedMs / atmosphere(Math.max(0, e.pos.z)).soundSpeed;
        const hotCombat = t.fighterAi.mode === 'dogfight' || t.fighterAi.mode === 'intercept' || t.fighterAi.mode === 'defensive' || t.fighterAi.mode === 'extend';
        const irFlareChop = t.fighterAi.mode === 'defensive' && !isRadarMissileThreat && Boolean(threatMsl) && hasFlares;
        const aiReheat = !irFlareChop && t.fighterAi.spec.maxMach > 1.05 && hotCombat ? 0.85 : 0;
        const aiThrustMean = t.fx && t.fx.thrust.length > 0 ? t.fx.thrust.reduce((a, b) => a + b, 0) / t.fx.thrust.length : 1;
        const aiBurnOk = aiThrustMean >= 0.7 && !(t.fx?.engineFire.some(Boolean));
        const powerTarget = irFlareChop ? 0.35 : (hotCombat ? 1.0 : 0.78);
        e.engine = { power: aiThrustMean <= 0 ? 0 : powerTarget * aiThrustMean, reheat: aiBurnOk ? aiReheat : 0 };
        const aiOutCount = t.damage?.enginesOut.length ?? 0;
        if (aiOutCount !== (e.hotSpotsBody ? nEng - e.hotSpotsBody.length : 0)) {
          e.hotSpotsBody = hotSpots(t.data, t.damage?.enginesOut ?? []);
        }
        if (e.pos.z <= Math.max(this.groundAt(e.pos.x, e.pos.y), 0) && t.fx && (aiThrustMean <= 0 || needsLimp(t.fx))) {
          this.events.push({ kind: 'kill', time: this.time, targetId: t.id, targetName: t.data.name, cause: 'it lost control and hit the ground', byPlayer: this.playerDamagedIds.has(t.id) });
          this.crashTarget(t);
          continue;
        }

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
        if (t.damage && t.data.damage && stepFires(t.data.damage, t.damage, dt, this.b.rng)) this.startFall(t);
        continue;
      }
      // Active SAM & CW BVR A/A missile threat check against non-fighter NATO/Soviet AI (BANSHEE SEAD / Backfire / Badger / Bear)
      let activeSamHitThreat: HostileSamMissile | null = null;
      const enemySamPool = t.team === 'blue' ? this.samDefense.missiles : this.samDefense.friendlyMissiles;
      for (const sm of enemySamPool) {
        if (sm.done || sm.targetId !== t.id) continue;
        if (length(sub(sm.st.pos, e.pos)) < 28_000) {
          activeSamHitThreat = sm;
          break;
        }
      }
      let activeRadarAaThreat: MissileInFlight | null = null;
      if (!activeSamHitThreat && this.hostilitiesOpen) {
        for (const m of this.missiles) {
          if (m.done || (m.team ?? 'blue') === t.team || m.seeker.targetId !== t.id) continue;
          const d = length(sub(m.st.pos, e.pos));
          const triggerSarh = m.weapon.class === 'aam-sarh' && d < 24_000;
          const triggerSu25Ir = t.data.id === 'su-25' && m.weapon.class === 'aam-ir' && d < 8_000 && Boolean(this.cm.get(t.id)?.seen.has(m.id));
          if (triggerSarh || triggerSu25Ir) {
            activeRadarAaThreat = m;
            break;
          }
        }
      }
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
      const trackDisplacement = length(sub(st.pos, e.pos));

      if (t.samEvade?.active && this.time <= t.samEvade.untilS) {
        // Defensive SAM/SARH maneuver: beam 90 deg perpendicular to emitter, descend, light historical ECM, dispense chaff
        const id = t.data.id;
        const selfEcmDb = id === 'tsr2' ? 12 : (id === 'tu-22m3' || id === 'tu-16k' || id === 'tu-95') ? 7 : 0;
        if (selfEcmDb > 0) e.ecmDb = Math.max(e.ecmDb ?? 0, selfEcmDb);
        if (this.time >= t.samEvade.nextChaffS) {
          t.samEvade.nextChaffS = this.time + 1.8;
          this.dispense(t.id, 'chaff');
        }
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
        const hdgDiff = Math.atan2(Math.sin(beamHdg - curHdg), Math.cos(beamHdg - curHdg));
        const maxTurn = maxTurnDegS * DEG * dt;
        const newHdg = curHdg + Math.max(-maxTurn, Math.min(maxTurn, hdgDiff));
        const dz = Math.max(-maxSinkMs, Math.min(35, (targetAlt - e.pos.z) / Math.max(dt, 1e-3)));
        const evadeTas = tas * evadeMult;
        const horizSpd = Math.sqrt(Math.max(400, evadeTas * evadeTas - dz * dz));
        e.vel = { x: Math.sin(newHdg) * horizSpd, y: Math.cos(newHdg) * horizSpd, z: dz };
        e.pos = add(e.pos, scale(e.vel, dt));
        const nextEvGnd = Math.max(this.groundAt(e.pos.x, e.pos.y), 0);
        if (meanThrust > 0) e.pos.z = Math.max(nextEvGnd + 65, e.pos.z);
        e.q = velocityAttitude(e.vel);
        e.mach = evadeTas / atmosphere(Math.max(0, e.pos.z)).soundSpeed;
        const evReheat = id === 'tsr2' ? 0.85 : id === 'tu-22m3' ? 0.6 : 0;
        e.engine = { power: Math.min(1, t.data.power.power * 1.2 * meanThrust), reheat: evReheat };
      } else {
        if (t.samEvade?.active) {
          t.samEvade.active = false;
          e.ecmDb = 0;
        }
        // 1) High-value AWACS / Maritime Patrol retrograde: NATO E-3A (<68 km) & P-3C (<45 km) pull west;
        //    Soviet A-50 Mainstay (<72 km from opposing fighters) pulls east toward Kola!
        const isAwacs = t.data.id === 'e-3a';
        const isPatrol = t.data.id === 'p-3c';
        const isRedAwacs = t.data.id === 'a-50';
        let forceAbortDir: number | null = null;
        if (isAwacs || isPatrol || isRedAwacs) {
          const triggerR = isRedAwacs ? 72_000 : isAwacs ? 68_000 : 45_000;
          const releaseR = triggerR + 17_000;
          const wasRetro = t.samEvade?.emitterUid === 'hva-retro';
          const checkR = wasRetro ? releaseR : triggerR;
          const fighterNear = isRedAwacs
            ? (this.targets.some((bf) => bf.team === 'blue' && this.alive(bf) && bf.fighterAi && length(sub(bf.entity.pos, e.pos)) < checkR)
              || (!this.player.crashed && !(this.playerDamage?.destroyed ?? false) && length(sub(this.player.pos, e.pos)) < checkR))
            : this.targets.some((rf) => rf.team === 'red' && this.alive(rf) && rf.fighterAi && length(sub(rf.entity.pos, e.pos)) < checkR);
          if (fighterNear) {
            forceAbortDir = isRedAwacs ? Math.PI * 0.5 : -Math.PI * 0.5;
            t.samEvade = { active: false, untilS: this.time + 2, emitterPos: e.pos, emitterUid: 'hva-retro', breakSign: 1, nextChaffS: this.time + 10 };
          } else if (wasRetro && t.samEvade) {
            t.samEvade.emitterUid = '';
          }
        }
        // 2) Crippled non-fighter abort & RTB when >= 50% engines are knocked out (keeps 1-out-of-4 Tu-95 test intact while aborting crippled jets!)
        if (forceAbortDir === null && out >= Math.max(1, Math.ceil(engines * 0.5))) {
          forceAbortDir = t.team === 'red' ? Math.PI * 0.5 : -Math.PI * 0.5;
        }

        if (forceAbortDir !== null) {
          const curHdg = Math.atan2(e.vel.x, e.vel.y);
          const hdgDiff = Math.atan2(Math.sin(forceAbortDir - curHdg), Math.cos(forceAbortDir - curHdg));
          const maxTurn = 10 * DEG * dt;
          const newHdg = curHdg + Math.max(-maxTurn, Math.min(maxTurn, hdgDiff));
          const spd = tas * (isAwacs ? 1.08 : 0.96);
          const peakGnd = sampleAheadTerrain(this.groundAt, e.pos, e.vel);
          const wantAbortZ = Math.max(e.pos.z, peakGnd + 240);
          const dz = meanThrust > 0 ? Math.max(-12, Math.min(28, (wantAbortZ - e.pos.z) * 0.45)) : -10;
          const hSpd = Math.sqrt(Math.max(400, spd * spd - dz * dz));
          e.vel = { x: Math.sin(newHdg) * hSpd, y: Math.cos(newHdg) * hSpd, z: dz };
          e.pos = add(e.pos, scale(e.vel, dt));
          if (meanThrust > 0) e.pos.z = Math.max(Math.max(0, this.groundAt(e.pos.x, e.pos.y)) + 65, e.pos.z);
          e.q = velocityAttitude(e.vel);
          e.mach = spd / atmosphere(Math.max(0, e.pos.z)).soundSpeed;
          e.engine = { power: Math.min(1, t.data.power.power * meanThrust * 1.1), reheat: 0 };
        } else {
          const zones = t.team === 'blue'
            ? this.samDefense.liveThreatZones(this.strike.ground, this.time)
            : this.samDefense.liveFriendlyThreatZones(this.strike.ground, this.time);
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
          if (deflected || trackDisplacement > 200) {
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
              const hdgDiff = Math.atan2(Math.sin(wantHdg - curHdg), Math.cos(wantHdg - curHdg));
              const maxTurn = 12 * DEG * dt;
              const newHdg = curHdg + Math.max(-maxTurn, Math.min(maxTurn, hdgDiff));
              const dz = Math.max(-28, Math.min(34, (goal.z - e.pos.z) * 0.55));
              const horizSpd = Math.sqrt(Math.max(400, tas * tas - dz * dz));
              e.vel = { x: Math.sin(newHdg) * horizSpd, y: Math.cos(newHdg) * horizSpd, z: dz };
              e.pos = add(e.pos, scale(e.vel, dt));
              if (meanThrust > 0) e.pos.z = Math.max(Math.max(0, this.groundAt(e.pos.x, e.pos.y)) + 65, e.pos.z);
              e.q = velocityAttitude(e.vel);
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
    const byPlayer = this.playerDamagedIds.has(t.id);
    this.events.push({ kind: 'kill', time: this.time, targetId: t.id, targetName: t.data.name, cause: t.damage?.cause ?? 'destroyed', byPlayer });
    if (t.team === 'red' && byPlayer) this.wso.notifyAirKill(t.data.name);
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
      gunInop: Boolean(this.playerDamage?.gunInop),
    };
    stepCombatGuns({
      dt,
      time: this.time,
      player: this.player,
      playerPrev: this.playerPrev,
      playerSpec: this.playerSpec,
      playerDamage: this.playerDamage,
      playerGun: gunRuntime,
      targets: this.targets,
      shells: this.shells,
      strike: this.strike,
      b: this.b,
      events: this.events,
      lethalityScale: this.samDefense.lethalityScale,
      groundAt: this.groundAt,
      hitTargetPart: (idx, partId, pts, inc, byPlayer = true) => { this.hitTargetPart(idx, partId, pts, inc, byPlayer); },
      hitPlayerParts: (parts, byId, opts) => { this.hitPlayerParts(parts, byId, opts); },
    });
    this.playerGunRounds = gunRuntime.rounds;
    this.playerGunFiring = gunRuntime.firing;
    this.playerGunAcc = gunRuntime.acc;
  }

  // ---- Choosing a weapon and a target ----

  /** Air-to-air missiles still on the jet (IR Sidewinders and SARH Sky Flash), excluding damaged stations. */
  airToAir(): Array<{ id: string; name: string; count: number }> {
    const out = new Map<string, { id: string; name: string; count: number }>();
    for (const c of this.stores) {
      if ((c.weapon.class !== 'aam-ir' && c.weapon.class !== 'aam-sarh') || !c.weapon.motor) continue;
      if (!isStationOperable(this.playerDamage, c.station.id)) continue;
      const e = out.get(c.weapon.id) ?? { id: c.weapon.id, name: c.weapon.name, count: 0 };
      e.count++;
      out.set(c.weapon.id, e);
    }
    return [...out.values()];
  }

  /** Standoff air-to-surface missiles still on the jet (AGM-65D Maverick, BAe ALARM, BAe Sea Eagle), excluding damaged stations. */
  agMissilesOnBoard(): Array<{ id: string; name: string; count: number; inBay: number; weapon: WeaponSpec }> {
    const out = new Map<string, { id: string; name: string; count: number; inBay: number; weapon: WeaponSpec }>();
    for (const c of this.stores) {
      if (c.weapon.class !== 'agm-tv' && c.weapon.class !== 'agm-arm' && c.weapon.class !== 'ashm') continue;
      if (!isStationOperable(this.playerDamage, c.station.id)) continue;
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
   * 2. Internal bomb-bay stations last (port bay -> starboard bay), skipping any bay station already queued for release or inoperable.
   */
  private pickAgMissileStore(weaponId: string): CarriedStore | null {
    const queuedStations = new Set(this.pendingAgLaunches.map((p) => p.stationId));
    const candidates = this.stores.filter(
      (c) => c.weapon.id === weaponId && !queuedStations.has(c.station.id) && isStationOperable(this.playerDamage, c.station.id),
    );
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
        const hasShips = this.strike.ground.some((g) => !g.destroyed && g.type.kind === 'ship');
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
      if (offDeg <= 24) {
        const score = offDeg + rangeM / 12_000;
        if (!bestInCone || score < bestInCone.score) bestInCone = { g, score };
      }
      if (!bestAny || rangeM < bestAny.rangeM) bestAny = { g, rangeM };
    }
    const chosen = bestInCone?.g ?? bestAny?.g ?? null;
    if (!chosen) {
      return { ok: false, targetName: null, message: 'WSO: No hostile ground or naval contacts in sensor reach' };
    }
    this.strike.designatedUid = chosen.uid;
    const rngNm = (length(sub(chosen.pos, me.pos)) / 1852).toFixed(1);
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
    if (this.playerDamage?.fireControlInop) return { ok: false, message: 'Avionics/weapon bus damaged — standoff missiles inoperable' };
    const anyOfSelected = this.stores.some((c) => c.weapon.id === this.selectedAgMissile);
    const store = this.pickAgMissileStore(this.selectedAgMissile);
    if (!store || !store.weapon.motor || !store.weapon.seeker) {
      if (anyOfSelected) return { ok: false, message: 'Weapon pylon damaged — missile inoperable' };
      return { ok: false, message: 'No missiles of that type left' };
    }

    const tgt = this.resolveAgMissileTarget(store.weapon);
    if (!tgt) return { ok: false, message: this.wso.status.weaponLock.cueText || 'WSO needs a target designated (press E or Tab)' };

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
    if (w.class === 'agm-arm') {
      const cand = byUid(lock.targetUid) ?? byUid(this.strike.designatedUid);
      if (!cand || cand.type.id === 'sa-13-telar' || (cand.type.kind !== 'radar' && cand.type.kind !== 'sam' && cand.type.kind !== 'ship')) {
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
        .map((m) => ({ id: m.id, team: 'red' as const, targetId: m.targetId, pos: m.st.pos, ageS: m.st.t })),
      ...this.samDefense.friendlyMissiles
        .filter((m) => !m.done)
        .map((m) => ({ id: m.id, team: 'blue' as const, targetId: m.targetId, pos: m.st.pos, ageS: m.st.t })),
    ];
    stepAiCrews({
      targets: this.targets, missiles: this.missiles, samMissiles, cm: this.cm, b: this.b, events: this.events,
      time: this.time, enemySkill: this.enemySkill, isAlive: (t) => this.alive(t),
      dispense: (id, kind) => this.dispense(id, kind),
    });
  }

  private applySamBurstToAiTarget(
    idx: number,
    pos: Vec3,
    vel: Vec3 | undefined,
    damage: number,
    damageMult: number,
  ): void {
    const victim = this.targets[idx];
    if (!victim) return;
    if (victim.damage && victim.data.damage) {
      const burstBody = qRotateInv(victim.entity.q, sub(pos, victim.entity.pos));
      const lenB = length(burstBody);
      const relVel = vel ? sub(vel, victim.entity.vel) : null;
      const ortho = lenB > 1e-4
        ? normalize(Math.abs(burstBody.x) < 0.85 * lenB ? { x: -burstBody.z, y: 0, z: burstBody.x } : { x: 0, y: -burstBody.z, z: burstBody.y })
        : { x: 1, y: 0, z: 0 };
      const axisBody = relVel && length(relVel) > 1e-4 ? qRotateInv(victim.entity.q, normalize(relVel)) : ortho;
      const rho = atmosphere(Math.max(0, pos.z)).density;
      const wh = Engagement.samWarheadForDamage(damage * damageMult);
      const r = applyBurst(victim.data.damage, victim.damage, wh, burstBody, axisBody, rho, this.b.rng, null, relVel ? length(relVel) : 650);
      if (r.hits.length > 0) {
        evaluateWeaponDamage({ spec: victim.data.damage, state: victim.damage, struckParts: r.hits, rng: this.b.rng });
        this.syncAiWeaponDamage(victim);
        const nEng = Math.max(1, victim.data.enginesM?.length ?? 1);
        victim.fx = anyHurt(victim.damage) ? computeAirframeFx(victim.data.damage, victim.damage, nEng) : null;
        if (victim.damage.destroyed) this.startFall(victim);
      } else {
        const near = nearestPart(victim.data.damage, victim.damage, burstBody).part ?? victim.data.damage.parts[0];
        if (near) {
          this.hitTargetPart(idx, near.id, Math.max(damage * 2, (near.hp ?? 60) * 2), true, false);
          if (victim.damage.destroyed) this.startFall(victim);
        }
      }
    } else {
      victim.down = true;
      this.b.remove(victim.id);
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
    // Only warn the player about hostile missile launches actually aimed at the player (never distant AI-vs-AI shots!)
    if (team === 'red' && targetId === PLAYER) {
      this.events.push({ kind: 'enemyMissileLaunch', time: this.time, missileId: id, shooterId: shooter.id, shooterName: shooter.data.name, targetId, weapon: w.name, pos: { ...pos } });
    }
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

  private static flakWarheadForCaliber(caliberMm: number): WarheadSpec {
    if (caliberMm >= 120) {
      return { totalMassKg: 33.4, explosiveKgTnt: 3.5, fragments: { count: 900, massG: 14, speedMs: 1400 }, sprayHalfAngleDeg: 55 };
    }
    if (caliberMm >= 95) {
      return { totalMassKg: 15.6, explosiveKgTnt: 1.7, fragments: { count: 550, massG: 11, speedMs: 1350 }, sprayHalfAngleDeg: 55 };
    }
    if (caliberMm >= 70) {
      return { totalMassKg: 5.9, explosiveKgTnt: 0.75, fragments: { count: 320, massG: 8, speedMs: 1250 }, sprayHalfAngleDeg: 55 };
    }
    return { totalMassKg: 2.8, explosiveKgTnt: 0.35, fragments: { count: 180, massG: 6, speedMs: 1200 }, sprayHalfAngleDeg: 55 };
  }

  private static samWarheadForDamage(dmgPoints: number): WarheadSpec {
    const s = Math.max(0.45, dmgPoints / 75);
    return {
      totalMassKg: 70 * s,
      explosiveKgTnt: 24 * s,
      fragments: { count: Math.max(600, Math.round(2400 * s)), massG: 14, speedMs: 1750 },
      sprayHalfAngleDeg: 50,
    };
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
    },
    targetId: string = PLAYER,
  ): void {
    const isPlayer = targetId === PLAYER;
    const tIdx = isPlayer ? -1 : this.targets.findIndex((x) => x.id === targetId && this.alive(x));
    const target = tIdx >= 0 ? this.targets[tIdx] : undefined;
    const spec = isPlayer ? this.playerSpec : target?.data.damage ?? null;
    const st = isPlayer ? this.playerDamage : target?.damage ?? null;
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
        this.hitPlayerParts(partList, hit.weapon, {
          incendiary: hit.caliberMm <= 57,
          localPos,
          localDir,
          caliberMm: hit.caliberMm,
          markKind: hit.caliberMm >= 25 ? 'autocannon' : 'bullet',
        });
      } else if (tIdx >= 0) {
        for (const p of partList) this.hitTargetPart(tIdx, p.partId, p.points, hit.caliberMm <= 57, false);
        if (st.destroyed) this.startFall(target!);
      }
      return;
    }

    // Proximity flak burst: true 3D burst physics in target body frame
    const burstBody = qRotateInv(tgtQ, sub(hit.pos, tgtPos));
    const relVel = sub(hit.vel, tgtVel);
    const axisBody = length(relVel) > 1e-4 ? qRotateInv(tgtQ, normalize(relVel)) : { x: -1, y: 0, z: 0 };
    const rho = atmosphere(Math.max(0, hit.pos.z)).density;
    const wh = Engagement.flakWarheadForCaliber(hit.caliberMm);
    const r = applyBurst(spec, st, wh, burstBody, axisBody, rho, this.b.rng, null, length(relVel));
    if (r.hits.length === 0) {
      const near = nearestPart(spec, st, burstBody).part ?? spec.parts[0];
      if (near) {
        if (isPlayer) {
          this.hitPlayerParts([{ partId: near.id, points: hit.damagePoints }], hit.weapon, {
            incendiary: true,
            localPos: burstBody,
            localDir: axisBody,
            caliberMm: hit.caliberMm,
            markKind: 'shrapnel',
          });
        } else if (tIdx >= 0) {
          this.hitTargetPart(tIdx, near.id, hit.damagePoints, true, false);
          if (st.destroyed) this.startFall(target!);
        }
      }
      return;
    }

    if (isPlayer) {
      this.finishPlayerBurst(burstBody, r.hits, hit.weapon, 'flak', hit.caliberMm);
    } else if (target) {
      evaluateWeaponDamage({ spec, state: st, struckParts: r.hits, rng: this.b.rng });
      this.syncAiWeaponDamage(target);
      const nEng = Math.max(1, target.data.enginesM?.length ?? 1);
      target.fx = anyHurt(st) ? computeAirframeFx(spec, st, nEng) : null;
      if (st.destroyed) this.startFall(target);
    }
  }

  /** Apply bomb/AShM/ARM warhead burst physics to nearby low-flying player and AI aircraft. */
  private applyWarheadBurstToAircraft(pos: Vec3, weaponName: string, w: WarheadSpec, buried: boolean): void {
    const rho = atmosphere(Math.max(0, pos.z)).density;
    const effW: WarheadSpec = buried
      ? { ...w, explosiveKgTnt: w.explosiveKgTnt * 0.65, fragments: { ...w.fragments, count: Math.round(w.fragments.count * 0.15) } }
      : w;

    if (this.playerSpec && this.playerDamage && !this.playerDamage.destroyed && length(sub(this.player.pos, pos)) <= 180) {
      const burstBody = qRotateInv(this.player.q, sub(pos, this.player.pos));
      const axisBody = qRotateInv(this.player.q, { x: 0, y: 0, z: -1 });
      const r = applyBurst(this.playerSpec, this.playerDamage, effW, burstBody, axisBody, rho, this.b.rng);
      if (r.hits.length > 0) this.finishPlayerBurst(burstBody, r.hits, weaponName, 'bomb', 120);
    }

    for (const t of this.targets) {
      if (t.down || t.fall || !t.damage || !t.data.damage) continue;
      if (length(sub(t.entity.pos, pos)) > 180) continue;
      const burstBody = qRotateInv(t.entity.q, sub(pos, t.entity.pos));
      const axisBody = qRotateInv(t.entity.q, { x: 0, y: 0, z: -1 });
      const r = applyBurst(t.data.damage, t.damage, effW, burstBody, axisBody, rho, this.b.rng);
      if (r.hits.length > 0) {
        this.playerDamagedIds.add(t.id);
        evaluateWeaponDamage({ spec: t.data.damage, state: t.damage, struckParts: r.hits, rng: this.b.rng });
        this.syncAiWeaponDamage(t);
        const nEng = Math.max(1, t.data.enginesM?.length ?? 1);
        t.fx = anyHurt(t.damage) ? computeAirframeFx(t.data.damage, t.damage, nEng) : null;
        if (t.damage.destroyed) this.startFall(t);
      }
    }
  }

  /** Apply an external ballistic hit (legacy fallback) to a player airframe component. */
  applyExternalHit(points: number, source: string, incendiary = false): void {
    if (!this.playerSpec || !this.playerDamage || this.playerDamage.destroyed) return;
    const parts = this.playerSpec.parts;
    const pick = parts[Math.floor(this.b.rng.next() * parts.length)];
    if (!pick) return;
    const c = {
      x: (pick.box[0][0] + pick.box[1][0]) / 2,
      y: (pick.box[0][1] + pick.box[1][1]) / 2,
      z: (pick.box[0][2] + pick.box[1][2]) / 2,
    };
    this.hitPlayerParts([{ partId: pick.id, points }], source, { incendiary, localPos: c, caliberMm: incendiary ? 30 : 57 });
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
      const liveNodeUids = new Set<string>();
      for (const g of this.strike.ground) {
        if (!g.destroyed && !g.burning && !g.withdrawing) liveNodeUids.add(g.uid);
      }
      for (const t of this.targets) {
        if (t.team === 'red' && this.alive(t)) liveNodeUids.add(t.id);
      }
      this.iads.pruneDeadNodes(liveNodeUids, this.time);
      this.iads.ingestReports(this.navalRadar.lastConfirmedReports, this.time);

      const redAir: NavalTrackedAircraft[] = [];
      const natoAwacs: NatoAwacsUnit[] = [];
      const redJammers: Array<{ id: string; pos: Vec3; powerDb: number }> = [];
      const redAwacs: Array<{ id: string; name: string; obj: SensedObject; alive: boolean }> = [];
      for (const t of this.targets) {
        if (!this.alive(t)) continue;
        if (t.team === 'red') {
          redAir.push({ id: t.id, name: t.data.name, isPlayer: false, obj: t.entity, alive: true });
          if (t.data.id === 'tu-16k') {
            redJammers.push({ id: t.id, pos: t.entity.pos, powerDb: 7 });
          } else if (t.data.id === 'a-50') {
            redAwacs.push({ id: t.id, name: t.data.name, obj: t.entity, alive: true });
          }
        } else if (t.team === 'blue' && t.data.id === 'e-3a') {
          natoAwacs.push({ id: t.id, name: t.data.name, obj: t.entity, alive: true });
        }
      }
      const liveNatoUids = new Set<string>(liveNodeUids);
      for (const aw of natoAwacs) liveNatoUids.add(aw.id);
      this.natoIads.pruneDeadNodes(liveNatoUids, this.time);
      this.natoIads.step(dt, this.time, this.strike.ground, redAir, this.b.env, this.groundAt, natoAwacs, false, redJammers);
      this.iads.stepAwacs(dt, this.time, redAwacs, natoAir, this.b.env, this.groundAt);
      // MiG-31 Foxhound APD-518 Airborne Mini-GCI Relay: feeds PVO/VVS channel directly (slow HQ voice across branches!)
      for (const t of this.targets) {
        if (t.team !== 'red' || t.data.id !== 'mig-31' || !this.alive(t) || !t.fighterAi?.radarLocked || !t.fighterAi.targetId) continue;
        const trackedEnt = this.b.entity(t.fighterAi.targetId);
        if (!trackedEnt) continue;
        this.iads.ingestAirborneTrack({
          sourceId: t.id,
          sourceName: t.data.name,
          radarName: `${t.fighterAi.spec.radar?.name ?? 'RP-31 Zaslon PESA'} (APD-518)`,
          sourcePos: t.entity.pos,
          sourceBranch: 'pvo',
          targetId: t.fighterAi.targetId,
          targetName: trackedEnt.name,
          isPlayer: t.fighterAi.targetId === PLAYER,
          targetPos: trackedEnt.pos,
          targetVel: trackedEnt.vel,
          timeS: this.time,
        });
        this.navalRadar.injectAirborneGciTrack({
          sourceId: t.id,
          sourceName: t.data.name,
          radarName: t.fighterAi.spec.radar?.name ?? 'RP-31 Zaslon PESA',
          sourcePos: t.entity.pos,
          sourceBranch: 'pvo',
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
    this.samDefense.stepArmBlink(armMissiles, this.time, dt, this.strike.ground, this.b.rng);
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
      if (se.kind !== 'samHit') continue;
      if (!se.targetId || se.targetId === PLAYER) {
        if (this.playerSpec && this.playerDamage && !this.playerDamage.destroyed) {
          const burstBody = qRotateInv(me.q, sub(se.pos, me.pos));
          const lenB = length(burstBody);
          const relVel = se.vel ? sub(se.vel, me.vel) : null;
          // Missile warhead fragments fly square to missile axis; without explicit velocity, use vector orthogonal to burstBody
          const ortho = lenB > 1e-4
            ? normalize(Math.abs(burstBody.x) < 0.85 * lenB ? { x: -burstBody.z, y: 0, z: burstBody.x } : { x: 0, y: -burstBody.z, z: burstBody.y })
            : { x: 1, y: 0, z: 0 };
          const axisBody = relVel && length(relVel) > 1e-4 ? qRotateInv(me.q, normalize(relVel)) : ortho;
          const rho = atmosphere(Math.max(0, se.pos.z)).density;
          const wh = Engagement.samWarheadForDamage(se.damage);
          const r = applyBurst(this.playerSpec, this.playerDamage, wh, burstBody, axisBody, rho, this.b.rng, null, relVel ? length(relVel) : 600);
          if (r.hits.length > 0) {
            this.finishPlayerBurst(burstBody, r.hits, se.missileId, 'missile', 130);
          } else {
            const near = nearestPart(this.playerSpec, this.playerDamage, burstBody).part ?? this.playerSpec.parts[0];
            if (near) {
              this.hitPlayerParts([{ partId: near.id, points: se.damage * 0.65 }], se.missileId, {
                incendiary: true,
                localPos: burstBody,
                localDir: axisBody,
                caliberMm: 57,
                markKind: 'shrapnel',
              });
            }
          }
        }
      } else {
        const idx = this.targets.findIndex((t) => t.id === se.targetId && this.alive(t));
        if (idx >= 0) this.applySamBurstToAiTarget(idx, se.pos, se.vel, se.damage, 1.25);
      }
    }
    // Step Blue Vixen radar, Sky Guardian RWR & AI WSO backseat.
    const liveRedTargets = this.targets.filter((t) => t.team === 'red' && this.alive(t));
    // Step live NATO Western airfield SAMs (MIM-23B I-HAWK & BAe Rapier) defending against Soviet raiders!
    const playerLiveForSams = !this.player.crashed && !(this.playerDamage?.destroyed ?? false);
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
      if (idx >= 0) this.applySamBurstToAiTarget(idx, nse.pos, nse.vel, nse.damage, 1.4);
    }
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
      if (t.data.id === 'a-50') return { id: t.id, name: t.data.name, pos: t.entity.pos, symbol: 'A50', locking: false, launching: false, maxRangeM: 280_000 };
      if (t.data.id === 'tu-22m3') return { id: t.id, name: t.data.name, pos: t.entity.pos, symbol: '22', locking: false, launching: false, maxRangeM: 120_000 };
      if (t.data.id === 'tu-95') return { id: t.id, name: t.data.name, pos: t.entity.pos, symbol: '95', locking: false, launching: false, maxRangeM: 140_000 };
      if (t.data.id === 'ka-27') return { id: t.id, name: t.data.name, pos: t.entity.pos, symbol: 'HD', locking: false, launching: false, maxRangeM: 65_000 };
      return { id: t.id, name: t.data.name, pos: t.entity.pos, symbol: null };
    });
    const radarJammers = this.targets
      .filter((t) => t.team === 'red' && t.data.id === 'tu-16k' && this.alive(t))
      .map((t) => ({ id: t.id, pos: t.entity.pos, powerDb: 7 }));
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
    const sarhInFlight = this.missiles.some((m) => !m.done && m.team !== 'red' && m.weapon.class === 'aam-sarh');
    const selectedAaWeapon = this.trigger === 'air' && this.selected
      ? this.stores.find((s) => s.weapon.id === this.selected)?.weapon ?? null
      : null;
    const incomingSams = [
      ...this.samDefense.missiles
        .filter((m) => !m.done && (!m.targetId || m.targetId === PLAYER) && (hasPlayerRwr || (!this.b.env.los || lineOfSight(this.b.env.los, me.pos, m.st.pos, { k: K_OPTICAL }).clear) && length(sub(m.st.pos, me.pos)) <= 12_000))
        .map((m) => ({
          id: m.id,
          name: m.spec.name,
          pos: m.st.pos,
          kind: (m.spec.guidanceMode === 'ir' ? 'aam-ir' : 'sam') as 'aam-ir' | 'sam',
        })),
      ...this.missiles
        .filter((m) => {
          if (m.done || m.team !== 'red' || m.seeker.targetId !== PLAYER) return false;
          // SARH missiles trigger immediate RWR launch warnings when RWR is fitted; RWR-less airframes (Lightning F.6) rely on visual plume pickup <= 12 km
          if (m.weapon.class === 'aam-sarh' && hasPlayerRwr) return true;
          const d = length(sub(m.st.pos, me.pos));
          if (d > 12_000) return false;
          return !this.b.env.los || lineOfSight(this.b.env.los, me.pos, m.st.pos, { k: K_OPTICAL }).clear;
        })
        .map((m) => ({
          id: m.id,
          name: m.weapon.name,
          pos: m.st.pos,
          kind: (m.weapon.class === 'aam-sarh' ? 'aam-sarh' : 'aam-ir') as 'aam-sarh' | 'aam-ir',
        })),
    ];
    const airThreats = liveAir.map((a) => ({
      id: a.id,
      name: a.name,
      pos: a.obj.pos,
      vel: a.obj.vel,
      inReheat: (a.obj.engine?.reheat ?? 0) > 0.15,
      visualAreaM2: a.obj.signatures?.visual?.presentedAreaM2?.side,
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

  private updateAgTarget(m: MissileInFlight): GroundTarget | null {
    return updateAgMissileTarget(m, this.strike.ground, (uid) => this.samDefense.isSuppressed(uid, this.time));
  }

  private guidanceCommand(m: MissileInFlight, dt: number): Vec3 {
    const targetEnt = m.seeker.targetId ? this.b.entity(m.seeker.targetId) : undefined;
    return computeGuidanceCommand({
      m, dt, groundAt: this.groundAt, targets: this.targets,
      isAlive: (t) => this.alive(t),
      isPlayerRadarIlluminating: (targetId) => Boolean(targetId && this.radar.isIlluminating(targetId)),
      targetVel: targetEnt ? targetEnt.vel : null,
      rng: this.b.rng,
    });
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
      const midPos = scale(add(m.prevPos, m.st.pos), 0.5);
      const midGnd = Math.max(this.groundAt(midPos.x, midPos.y), 0);
      if (m.st.pos.z <= ground || midPos.z <= midGnd) return this.end(m, 'hit the ground');
      // BAe ALARM parachute-retarded loiter: when emitter blinks dark after motor burnout, hang aloft on chute (up to 95 s) waiting for radar restart
      const alarmLoitering = w.class === 'agm-arm' && m.seeker.state.mode === 'memory' && !m.st.motorOn;
      if (alarmLoitering) {
        const hSpd = Math.hypot(m.st.vel.x, m.st.vel.y);
        if (hSpd > 35) {
          const scH = 35 / hSpd;
          m.st.vel.x *= scH;
          m.st.vel.y *= scH;
        }
        m.st.vel.z = Math.max(m.st.vel.z, -22);
        m.st.speedMs = length(m.st.vel);
      }
      const maxAgFlightLimit = alarmLoitering ? Math.max(m.fs.maxFlightS, 95) : m.fs.maxFlightS;
      if (m.st.t > maxAgFlightLimit) return this.end(m, 'ran out of time and self-destructed');
      if (!alarmLoitering && !m.st.motorOn && m.st.speedMs < m.fs.minSpeedMs) return this.end(m, 'ran out of speed and self-destructed');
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
    // Check physical contact (even unarmed kinetic impact!) & armed proximity/direct fuze against the player's airframe boxes
    const me = this.b.entity(PLAYER);
    const playerAlive = Boolean(me && !this.player.crashed && !(this.playerDamage?.destroyed ?? false));
    if (m.team === 'red' && me && playerAlive) {
      const mePrev = this.playerPrev?.pos ?? sub(me.pos, scale(me.vel, dt));
      const ca = closestApproach(sub(m.prevPos, mePrev), sub(m.st.vel, me.vel), dt);
      if (m.seeker.targetId === PLAYER) m.closestM = Math.min(m.closestM, ca.distanceM);
      const res = checkMissileFuzeAgainstAirframe(
        m, PLAYER, me.pos, mePrev, me.vel, me.q, this.playerSpec, this.playerDamage, dt, this.time, armed,
      );
      if (res) {
        if (!armed) {
          const sc = this.samDefense.lethalityScale;
          const partId = res.partId ?? this.playerSpec?.parts[0]?.id;
          const burstBody = qRotateInv(me.q, sub(res.pos, me.pos));
          const axisBody = qRotateInv(me.q, normalize(sub(m.st.vel, me.vel)));
          if (partId && this.playerSpec && this.playerDamage) {
            this.hitPlayerParts([{ partId, points: 18 * sc }], m.weapon.name, {
              incendiary: false,
              localPos: burstBody,
              localDir: axisBody,
              caliberMm: 57,
              markKind: 'autocannon',
            });
          } else {
            this.applyExternalHit(18 * sc, m.weapon.name, false);
          }
          return this.end(m, 'kinetic impact (unarmed)');
        }
        const burstWorld = res.pos;
        const rho = atmosphere(burstWorld.z).density;
        const burstBody = qRotateInv(me.q, sub(burstWorld, me.pos));
        const rel = sub(m.st.vel, me.vel);
        const axisBody = qRotateInv(me.q, normalize(rel));
        if (this.playerSpec && this.playerDamage && w.warhead) {
          const sc = this.samDefense.lethalityScale;
          const scaledWh: WarheadSpec = sc === 1
            ? w.warhead
            : { ...w.warhead, explosiveKgTnt: w.warhead.explosiveKgTnt * sc, fragments: { ...w.warhead.fragments, count: Math.round(w.warhead.fragments.count * sc) } };
          const r = applyBurst(
            this.playerSpec,
            this.playerDamage,
            scaledWh,
            burstBody,
            axisBody,
            rho,
            this.b.rng,
            res.direct ? (res.partId ?? this.playerSpec.parts[0]?.id ?? null) : null,
            length(rel),
          );
          if (r.hits.length > 0) this.finishPlayerBurst(burstBody, r.hits, m.weapon.name, 'missile', 90);
          else this.applyExternalHit(24 * sc, m.weapon.name, true);
        }
        this.events.push({
          kind: 'burst', time: this.time, missileId: m.id, pos: burstWorld, targetId: PLAYER,
          targetName: 'your aircraft', missM: res.distanceM, direct: res.direct, hits: [],
          killed: Boolean(this.playerDamage?.destroyed), cause: this.playerDamage?.cause ?? m.weapon.name,
        });
        m.done = true;
        m.outcome = 'hit';
        return;
      }
    }

    // The fuze: physical contact (even unarmed) or armed proximity/delayed burst against any live opposite-team air target
    const mTeam = m.team ?? 'blue';
    for (const t of this.targets) {
      if (t.down || t.team === mTeam) continue;
      const e = t.entity;
      const tgtPrevPos = sub(e.pos, scale(e.vel, dt));
      const res = checkMissileFuzeAgainstAirframe(
        m, t.id, e.pos, tgtPrevPos, e.vel, e.q, t.data.damage ?? null, t.damage, dt, this.time, armed,
      );
      if (res) {
        if (!armed) {
          const partId = res.partId ?? t.data.damage?.parts[0]?.id;
          if (partId && t.damage && t.data.damage) {
            this.hitTargetPart(this.targets.indexOf(t), partId, 18, false, !m.shooterId || m.shooterId === PLAYER);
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
    // BAe ALARM parachute-retarded loiter: when emitter blinks dark after motor burnout, hang aloft on chute (up to 95 s) waiting for radar restart
    const alarmLoitering = m.weapon.class === 'agm-arm' && m.seeker.state.mode === 'memory' && !m.st.motorOn;
    if (alarmLoitering) {
      const hSpd = Math.hypot(m.st.vel.x, m.st.vel.y);
      if (hSpd > 35) {
        const scH = 35 / hSpd;
        m.st.vel.x *= scH;
        m.st.vel.y *= scH;
      }
      m.st.vel.z = Math.max(m.st.vel.z, -22);
      m.st.speedMs = length(m.st.vel);
    }
    const maxFlightLimit = alarmLoitering ? Math.max(m.fs.maxFlightS, 95) : m.fs.maxFlightS;
    if (m.st.t > maxFlightLimit) return this.end(m, 'ran out of time and self-destructed');
    if (!alarmLoitering && !m.st.motorOn && m.st.speedMs < m.fs.minSpeedMs) return this.end(m, 'ran out of speed and self-destructed');
  }

  private fuzeCheck(m: MissileInFlight, t: CombatTarget, dt: number): { pos: Vec3; direct: boolean; partId: string | null; distanceM: number } | null {
    return checkMissileFuze(m, t, dt, this.time);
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
        if (t.down || !t.damage || !t.data.damage) continue;
        if (length(sub(t.entity.pos, pos)) > BURST_REACH_M) continue;
        const burstBody = qRotateInv(t.entity.q, sub(pos, t.entity.pos));
        // The fragments fly out from a warhead that is itself moving fast past the target: in the target's frame the belt leans forwards.
        const rel = sub(m.st.vel, t.entity.vel);
        const axisBody = qRotateInv(t.entity.q, normalize(rel));
        const wasDestroyed = t.damage.destroyed;
        const r = applyBurst(t.data.damage, t.damage, w.warhead, burstBody, axisBody, rho, this.b.rng, t === primary && direct ? partId : null, length(rel));
        if (r.hits.length > 0) {
          if (byPlayer) this.playerDamagedIds.add(t.id);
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
    m.done = true;
    m.outcome = killed ? 'kill' : 'hit';
  }

  private end(m: MissileInFlight, reason: string): void {
    m.done = true;
    m.outcome = reason;
    const byPlayer = !m.shooterId || m.shooterId === PLAYER;
    this.events.push({ kind: 'miss', time: this.time, missileId: m.id, pos: { ...m.st.pos }, reason, closestM: m.closestM, fooledBy: m.fooledBy, byPlayer });
  }
}
