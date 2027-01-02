import type { HeloState } from './heloFlight';
import type { Tanks } from './scriptedFuel';
import type { HomeTrip } from '../ai/fuelPlan';
import type { NavalGciVector } from './navalRadar';
import type { AircraftSpec } from '../aircraft';
import type { Signatures, StoresRcsProfile } from '../signatures';
import { attitudeFromEuler } from '../attitude';
import type { SimState } from '../sim';
import type { Quat, Vec3 } from '../vec';
import type { CarriedStore, WeaponSpec } from '../weapons';
import type { BattleEntity, BattleEnvironment, SensorUnit } from '../battle/battlespace';
import type { CountermeasureFit, DecoyKind } from '../countermeasures';
import type { DamageSpec, DamageState, PartHit } from './damage';
import type { AirframeFx } from './airframeFx';
import type { LimpState } from './limpFlight';
import type { GunSpec, GunState } from './gun';
import type { MissileFlightSpec, MissileFlightState } from './missileFlight';
import type { FallState, Racetrack } from './targetFlight';
import type { StrikeEvent } from './strike';
import type { FriendlySamEvent, SamEvent } from './samSite';
import type { FighterAiState } from './fighterAi';
import type { AiCasState } from './aiCas';
import type { AiSeadState } from './aiSead';
import type { AiBaseTrafficState, AiLandingState, AiRunwayRef, AiTakeoffState } from '../ai/runwayOps';
import type { NavalRadarSpec } from './navalRadar';

// Shared pure-sim types, constants, and stateless helpers for Engagement and its combat subsystems.

export const PLAYER = 'me';
/** The player's wingman in the list of aircraft (he is flown by `WingmanDirector`, not by the engagement). */
export const WINGMAN = 'wingman';
/** Kill credit for anything shot down by guns or missiles on the ground or on ships. */
export const DEFENCES = 'defences';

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
  /** Its flight model data. With it, a fighter flies on the same flight model as the player. */
  airframe?: AircraftSpec;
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

export interface FighterLook {
  /** Engagement time of the look, s. */
  atS: number;
  targetId: string | null;
  gciVector: NavalGciVector | null;
  sweepToward: Vec3 | null;
  pos: Vec3;
  vel: Vec3;
  reheat: boolean;
  irScale: number;
  rcsM2: number;
  ecmDb: number;
  visualAreaM2: number | undefined;
  radarEmitting: boolean;
  radarLockingMe: boolean;
  fwd: Vec3 | undefined;
  bvrArmed: boolean;
  dogfighter: boolean;
  acquired: { visual: boolean; radar: boolean; irst: boolean; memory: boolean };
  knownFighters: number;
  armedFighterNear: boolean;
  contrail: number | undefined;
  irSeekerReady: boolean;
}

export interface CombatTarget {
  id: string;
  team: 'blue' | 'red';
  /** What an AI fighter pilot saw and chose at his last look round. */
  look?: FighterLook;
  /** How clear the air was between him and his target, 0 to 1, for eyes and for infrared, a moment ago. */
  clear?: { atS: number; targetId: string; visible: number; ir: number };
  /** Fuel an AI fighter needs to get home, and when it is worked out again. */
  homeFuel?: HomeTrip & { dueS: number };
  /** Fuel of an aircraft that flies a script (fighters have theirs in `fighterAi`). */
  tanks?: Tanks;
  /** Rotor of a helicopter; bank of any other aircraft that flies a script (rad). */
  helo?: HeloState;
  rollRad?: number;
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
  /** The bandit he last called on the radio, and when. */
  tallied?: { id: string; atS: number };
  /** Live SAM evasion kinematics for non-fighter blue AI (e.g., BANSHEE SEAD / P-3C / E-3A). */
  samEvade?: { active: boolean; untilS: number; emitterPos: Vec3; emitterUid: string; breakSign: 1 | -1; nextChaffS: number; kind?: 'radar' | 'ir' } | null;
  /** Optional flight-lead target ID for welded-wing Soviet pairs (lead loss causes brief disorientation). */
  elementLeadId?: string;
  /** Flown by an outside pilot (the wingman): the engagement looks after its damage and its fall, but does not move it. */
  externalPilot?: boolean;
  /** A fighter in the enemy's eyes, whoever is flying it. */
  fighterRole?: boolean;
  /** For an outside pilot: the aircraft its radar is holding lit for a missile in flight. */
  illuminatingId?: string | null;
  /** For an outside pilot: the aircraft it is going after. */
  attackingId?: string | null;
  /** Who last damaged it: PLAYER, an aircraft id, or DEFENCES. */
  hurtBy?: string | null;
  /** Who it was last up against, when, and how strongly (a missile on its way outranks a chase). */
  engagedBy?: { id: string; atS: number; rank: number } | null;
  /** Once it is lost: who gets the credit (null = nobody). Undefined while it still flies. */
  creditedTo?: string | null;
  fall: FallState | null;
  /** In an exercise: shot down on paper, and on its way home. */
  calledDead?: { atS: number };
  /** The wreck has hit the ground or the sea. */
  down: boolean;
  /** Safely landed and parked at a friendly airfield (excluded from combat losses). */
  landed?: boolean;
  /** Active 6-DOF approach, flare & rollout state during RTB recovery. */
  landing?: AiLandingState | null;
  /** Active 6-DOF runway takeoff roll state (visual-range QRA or staggered AI departure). */
  takeoff?: AiTakeoffState | null;
  /** Visual-range kinematic runway arrival/departure state for transport/airlift aircraft. */
  baseTraffic?: AiBaseTrafficState | null;
  /** Active Close Air Support state machine (Su-25, Mi-24V, TSR-2). */
  cas?: AiCasState | null;
  /** Active physical AI SEAD controller (BAe ALARM package TSR-2). */
  sead?: AiSeadState | null;
  /** Preferred recovery airfield ID for RTB landing. */
  rtbAirfieldId?: string;
}

/** What happened to something an outside pilot (the wingman) fired or dropped, for its radio calls. */
export interface PilotReport {
  ownerId: string;
  kind: 'airKill' | 'groundKill' | 'groundHit' | 'intercepted';
  name: string;
  weapon?: string;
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
  guide: {
    u: Vec3 | null;
    uTruth?: Vec3 | null;
    uMeas?: Vec3 | null;
    omega: Vec3;
    noise: Vec3;
    lastMode?: string;
    lastLookCount?: number;
    aimAgeS?: number;
    prevTgtVel?: Vec3 | null;
    tgtAccel?: Vec3;
  };
  prevPos: Vec3;
  done: boolean;
  outcome: string | null;
  /** Closest it has come to its target, metres (for the miss message). */
  closestM: number;
  /** Target ID and closest distance recorded when a missile enters proximity radius at step end, catching recession on the next step. */
  proxTargetId?: string | null;
  proxBestDistM?: number;
  /** Something that failed on this shot: the motor never lit, the guidance went wild, or the proximity fuze is dead. */
  defect?: 'motor' | 'guidance' | 'fuze';
  /** The target's load factor as it last was, and whether this missile has had its one chance to be out-turned. */
  tgtPrevVel?: Vec3 | null;
  tgtG?: number;
  breakJudged?: boolean;
  outTurned?: boolean;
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
  | { kind: 'enemyMissileLaunch'; time: number; missileId: string; shooterId: string; shooterName: string; targetId?: string; weapon: string; pos: Vec3 }
  /** The player's crew has just become aware of a missile coming at them (how soon depends on the difficulty). */
  | { kind: 'crewWarned'; time: number; missileId: string; source: 'aam' | 'sam'; guidance: 'ir' | 'radar'; weapon: string; shooterName: string | null; pos: Vec3 }
  /** `casualty`: `shooterId` is hit or lost; `shooterName` is whoever says so. */
  | { kind: 'escortCallout'; time: number; shooterId: string; shooterName: string; text: string; casualty?: boolean }
  | { kind: 'burst'; time: number; missileId: string; pos: Vec3; targetId: string | null; targetName: string | null; missM: number; direct: boolean; hits: PartHit[]; killed: boolean; cause: string | null; byPlayer?: boolean }
  | { kind: 'miss'; time: number; missileId: string; pos: Vec3; reason: string; closestM: number; fooledBy: string | null; byPlayer?: boolean }
  | { kind: 'dispense'; time: number; ownerId: string; decoy: DecoyKind; left: number }
  /** `shooterId` is left out for a surface-to-air missile. */
  | { kind: 'crewSaw'; time: number; targetId: string; targetName: string; missileId: string; shooterId?: string }
  /** `byId` is who gets the credit: PLAYER, an aircraft id, DEFENCES, or null for nobody. `byPlayer` is `byId === PLAYER`. */
  | { kind: 'kill'; time: number; targetId: string; targetName: string; cause: string; byPlayer?: boolean; byId?: string | null; /** In an exercise: it flies home. */ onPaper?: boolean }
  /** In an exercise: the player would have been shot down. */
  | { kind: 'calledDead'; time: number; targetId: string; targetName: string; by: string }
  | { kind: 'crash'; time: number; targetId: string; targetName: string; pos: Vec3 }
  /** Mortally damaged but still flying: it will be lost within a few minutes. */
  | { kind: 'crippled'; time: number; targetId: string; targetName: string; cause: string; byPlayer?: boolean }
  | { kind: 'gunBurst'; time: number; shooterId: string; shooterName: string; targetId?: string; isTailGun?: boolean; durS: number; pos: Vec3 }
  | { kind: 'hit'; time: number; targetId: string; targetName: string; partId: string; partName: string; points: number; destroyedNow: boolean; fireNow: boolean; pos: Vec3; byId: string }
  | { kind: 'qraScramble'; time: number; team: 'blue' | 'red'; airfieldId: string; airfieldName: string; aircraftId: string; callsign: string; count: number }
  | { kind: 'aiTakeoff'; time: number; targetId: string; name: string; team: 'blue' | 'red'; airfieldId: string; airfieldName: string; runwayId: string; isQra?: boolean }
  | { kind: 'aiApproach'; time: number; targetId: string; name: string; team: 'blue' | 'red'; airfieldId: string; airfieldName: string; runwayId: string; phase: 'final' | 'go-around' | 'hold-short' }
  | { kind: 'aiLanded'; time: number; targetId: string; name: string; team: 'blue' | 'red'; airfieldId: string; airfieldName: string }
  | {
      kind: 'aiCasAttack';
      time: number;
      attackerId: string;
      attackerName: string;
      team: 'blue' | 'red';
      targetUid: string;
      targetName: string;
      weaponLabel: string;
      originPos: Vec3;
      impactPos: Vec3;
      damageAdded: number;
      destroyedNow: boolean;
      physicalOrdnance?: boolean;
    }
  | SamEvent
  | FriendlySamEvent
  | StrikeEvent;

export interface CombatSetup {
  env: BattleEnvironment;
  player: SimState;
  playerSignatures: Signatures | null;
  playerStoresRcsM2: number;
  playerStoresRcs?: StoresRcsProfile;
  stores: CarriedStore[];
  groundAt: (x: number, y: number) => number;
  windAt?: (p: Vec3, t: number) => Vec3;
  /** Optional ISA temperature offset in kelvin (0 = standard). */
  deltaT?: number;
  /** The player's jet's flares and chaff. */
  playerCountermeasures?: CountermeasureFit;
  /** Where the player's jet can be hurt (build D1). None: it cannot be hit. */
  playerDamage?: DamageSpec;
  playerEngineCount?: number;
  /** Aircraft spec id (e.g. 'tsr2', 'f-14a') to configure authentic WSO / RIO backseat profile. */
  playerAircraftId?: string;
  /** Optional full AircraftSpec for data-driven gun/radar/avionics overrides. */
  playerAircraftSpec?: AircraftSpec;
  /** Optional pilot identifier for multiplayer sessions (defaults to `PLAYER` `'me'`). */
  localPilotId?: string;
  /** Internal fuel capacity (kg) for WSO/RIO Bingo fuel warnings. */
  playerFuelCapacityKg?: number;
  /** Weapon specs available to hostile AI fighters (e.g. 'r-60m' for Yak-38M Forger). */
  hostileWeapons?: ReadonlyMap<string, WeaponSpec>;
  /** Whether hostilities are open (false in Turn 1 peacetime overflight -> Soviet fighters hold fire). */
  hostilitiesOpen?: boolean;
  seed?: number;
  /** Operational runways available for AI 6-DOF RTB approach, landing, and ATC deconfliction. */
  runways?: ReadonlyArray<AiRunwayRef>;
  /** Home operating base for blue escort RTB coordinates & radio callouts (defaults to Keflavik at origin). */
  homeBase?: { name: string; x: number; y: number; elevationM?: number };
  /** Optional theater-specific blue ground radar specs for NatoIads (defaults to 1986 Iceland NADGE / I-HAWK). */
  blueRadarSpecs?: Readonly<Record<string, NavalRadarSpec>>;
  /** Hits are only counted: nobody is hurt by the other side's weapons (sim/exercise.ts). Bombs on the ground are real. */
  exercise?: boolean;
  /** Every air-to-air missile works and none is blind to flares (for tests of guidance and decoy geometry). */
  perfectShots?: boolean;
}

/** Has anything been hurt, burnt or put out of action? (Cheap: lets undamaged targets skip the flight-effects work.) */
export function anyHurt(st: DamageState): boolean {
  if (st.destroyed || st.enginesOut.length > 0) return true;
  for (const k in st.parts) {
    const p = st.parts[k]!;
    if (p.destroyed || p.burning || p.hp < p.maxHp) return true;
  }
  return false;
}

/** The running engines' exhausts, where a heat-seeker steers (the middle of the airframe if it has no engine positions). */
export function hotSpots(data: TargetData, enginesOut: number[]): Vec3[] | undefined {
  if (!data.enginesM || data.enginesM.length === 0) return undefined;
  const on = data.enginesM.filter((_, i) => !enginesOut.includes(i)).map(([x, y, z]) => ({ x, y, z }));
  return on.length > 0 ? on : undefined;
}

export function newCmState(fit: CountermeasureFit): CountermeasureState {
  return { fit, left: fit.dispensers.map((d) => d.count), turn: { flare: 0, chaff: 0 }, seen: new Set(), queue: [], nextLookS: 0 };
}

/** Attitude with the nose along a velocity (no roll). */
export function velocityAttitude(v: Vec3): Quat {
  const hs = Math.hypot(v.x, v.y);
  return attitudeFromEuler(Math.atan2(v.x, v.y), Math.atan2(v.z, Math.max(hs, 1e-9)), 0);
}
