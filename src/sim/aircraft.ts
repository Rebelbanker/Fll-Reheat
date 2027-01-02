import type { CountermeasureFitSpec } from './countermeasures';
import type { Signatures } from './signatures';
import type { DamageSpec } from './combat/damage';
import type { LoadoutSpec, StationSpec } from './weapons';
import type { Table } from './tables';

// The shape of content/aircraft/<name>/aircraft.json after it has passed schema validation.
// Units are SI (metres, kilograms, newtons, seconds, radians) unless a name says otherwise.
// Axis conventions (see vec.ts): body x forward, y right, z down.
// Control sign conventions: elevator positive = trailing edge down (nose-down moment),
// aileron positive = roll right, rudder positive = trailing edge left (nose-left moment).

export type Vec3Tuple = [number, number, number];

export interface FlapSetting {
  name: string;
  /** Lift coefficient added by this setting. For TSR-2 this includes the engine-air blowing. */
  dCl: number;
  /** Extra profile drag coefficient. */
  dCd: number;
  /** Induced drag factor applied to dCl squared (blown flaps are efficient, so this is small). */
  kInduced: number;
  /** Pitching moment coefficient added (negative is nose down). */
  dCm: number;
  /** Fraction of engine thrust lost to blowing air. */
  thrustLoss: number;
}

/** How a gear unit is drawn. The sim never reads this. */
export interface GearDrawing {
  /** Where the top of the leg is hinged inside the airframe, [forward, right, down] metres from the centre of gravity. */
  rootM: Vec3Tuple;
  wheelRadiusM: number;
  wheelWidthM: number;
  /** 1 = one axle; 2 = two axles in tandem on a bogie beam. */
  axles: number;
  axleSpacingM: number;
  /** 1 = one tyre per axle; 2 = a twin pair side by side. */
  wheelsPerAxle: number;
  legRadiusM: number;
  /** Which way the leg swings as it folds up. */
  retract: 'aft' | 'aft-inboard' | 'forward' | 'forward-inboard';
}

export interface GearSpec {
  name: string;
  kind: 'wheel' | 'skid';
  /** Where the strut meets the airframe, relative to the centre of gravity. */
  attachM: Vec3Tuple;
  /** Strut length from the attach point to the ground contact point when fully extended. */
  freeLengthM: number;
  strokeM: number;
  springNPerM: number;
  dampCompressNsPerM: number;
  dampReboundNsPerM: number;
  retractable: boolean;
  steer: boolean;
  brake: 'none' | 'left' | 'right';
  rollingResistance: number;
  lateralFriction: number;
  drawing?: GearDrawing;
}

export interface CrashPoint {
  name: string;
  posM: Vec3Tuple;
}

/** One part of an aircraft in the part-by-part flight model (aeroParts.ts). Coefficients are on the whole aircraft's wing area. */
export interface AeroPart {
  name: string;
  cl0: number;
  cl0Mach?: Table;
  /** Lift slope per radian, with an optional multiplier against Mach. */
  clAlpha: number;
  clAlphaMach?: Table;
  clMax?: number;
  alphaStallDeg?: number;
  alphaMaxDeg?: number;
  cd0: number;
  cd0Mach?: Table;
  /** Drag due to lift at 4 degrees of angle of attack, with optional multipliers against Mach and against angle of attack (degrees). */
  cdLift: number;
  cdLiftMach?: Table;
  cdLiftAlpha?: Table;
  cm0: number;
  /** Where the part's lift acts, metres ahead of the centre of gravity (negative = behind), and the same against Mach. */
  armM: number;
  armMach?: Table;
}

export interface AircraftSpec {
  schemaVersion: 1;
  id: string;
  name: string;
  /** On the start screen for the player to fly. False or left out: only the computer flies it (a mod's aircraft are always on offer). */
  flyable?: boolean;
  /** Operational mission role, command branch, callsign, and airframe mission traits (SF2 [MissionData] equivalent). */
  role?: AircraftRoleSpec;
  /** Optional relative paths to modular sibling/shared files (avionics.json, loadouts.json, ai.json, cockpit.json), like SF2 <Name>.INI. */
  modules?: AircraftModulesSpec;
  mass: {
    emptyKg: number;
    crewKg: number;
    fuelCapacityKg: number;
    defaultFuelKg: number;
    /** Total mass at which the inertias below apply. Inertias are scaled with mass in flight. */
    referenceMassKg: number;
    inertiaKgM2: { ixx: number; iyy: number; izz: number; ixz: number };
  };
  geometry: {
    wingAreaM2: number;
    spanM: number;
    meanChordM: number;
    lengthM: number;
    heightM: number;
  };
  aero: {
    /** Part-by-part flight model, used for Strike Fighters 2 aircraft (aeroParts.ts). Missing = the whole-aircraft model below. */
    parts?: AeroPart[];
    alphaZeroDeg: number;
    clAlphaPerRad: Table;
    /** Vortex lift factor against Mach (slim deltas). Missing = none. */
    vortexLift?: Table;
    /** Blown flaps: the share of the flap lift (dCl) with the engines at idle and at full dry power. Missing = the same at any power. */
    flapBlow?: { idle: number; full: number };
    alphaStallDeg: number;
    stallBlendDeg: number;
    cd0: Table;
    inducedK: Table;
    /** Behaviour near and past the stall (departure.ts). Missing = the simple stall only. Angles of attack in degrees, clean of ice. */
    highAlpha?: {
      /** Shaking starts and reaches full strength. */
      buffetDeg: [number, number];
      /** The nose starts to lose its hold on the airflow, and has lost it. */
      departDeg: [number, number];
      /** Yaw rate a full spin settles at, degrees per second. */
      spinRateDegPerS: number;
      /** How strongly a spin holds the nose up, as a pitching moment coefficient. */
      spinPitchUp: number;
      /** Extra degrees of angle of attack the flight computer allows in full-envelope mode. */
      fullEnvelopeExtraDeg: number;
    };
    /** Extra drag in hard turns: k times the square of the wing lift coefficient above fromCl. Missing = none. */
    inducedHard?: { fromCl: number; k: number };
    cdGear: number;
    flaps: FlapSetting[];
    cyBetaPerRad: number;
    cyDeltaRPerRad: number;
    cm0: number;
    /** Optional Mach-dependent zero-lift pitching moment increment (transonic Mach tuck). Omitted on TSR-2 (virtually no Mach tuck). */
    cm0Mach?: Table;
    cmAlphaPerRad: Table;
    cmQ: number;
    cmDeltaEPerRad: Table;
    clBetaPerRad: number;
    clP: number;
    clR: number;
    clDeltaAPerRad: number;
    clDeltaRPerRad: number;
    cnBetaPerRad: Table;
    cnR: number;
    cnP: number;
    cnDeltaRPerRad: number;
  };
  propulsion: {
    /** Strike Fighters 2 engine: sea-level thrust times a table against height (metres) and one against Mach, in place of the intake model. */
    sf2Thrust?: { altitudeM: Table; dryMach: Table; wetMach: Table };
    engineCount: number;
    lateralOffsetM: number;
    dryThrustSeaLevelN: number;
    reheatThrustSeaLevelN: number;
    idleThrustFraction: number;
    /** Intake total-pressure recovery against Mach (1 = no loss). Total pressure at the engine face = static x (1 + 0.2 M^2)^3.5 x this. */
    intakeRecovery: Table;
    /** Net thrust divided by (total pressure ratio at the engine face x sea-level static thrust), against Mach, at a sea-level standard inlet temperature. */
    thrustPerPtDry: Table;
    thrustPerPtReheat: Table;
    /** Thrust per unit total pressure falls with compressor-inlet total temperature as (theta ^ -this), theta = Tt / 288.15 K. */
    inletTempExponent: number;
    /** Cold air cannot add thrust beyond this factor (the engine hits its speed limit). */
    inletTempLapseMax: number;
    /** Compressor-inlet total temperature (K): full thrust up to the start, falling to the floor fraction at the end. */
    inletTempFadeStartK: number;
    inletTempFadeEndK: number;
    inletTempFadeFloor: number;
    /** Optional compressor-face / case total-pressure ratio ceiling (P3 structural limit capping extreme sea-level overspeed thrust). */
    maxDeltaT2?: number;
    /** Fuel flow per unit thrust grows with Mach (the ram drag and nozzle losses): a multiplier on the sea-level sfc. */
    sfcMachFactor: Table;
    /** Kinetic-heating budget and temperature limit. See thermal.ts. */
    heatSoak: {
      soakStartK: number;
      refTempK: number;
      budgetMinutes: number;
      heatExponent: number;
      coolTimeConstantS: number;
      limiterDropK: number;
      warnFromHeat?: number;
      releaseHeat?: number;
    };
    spoolUpS: number;
    spoolDownS: number;
    reheatLightS: number;
    sfcDry: number;
    /** Optional minimum dry cruise TSFC (kg/N/s), reached around ~72% dry thrust (below Mil sfcDry). */
    sfcMinDry?: number;
    sfcReheat: number;
    /** Optional altitude-scheduled idle spool floor: [altitudeM, minN] pairs (e.g. R29/R35-300 high-alt flameout protection). */
    idleNByAltM?: Table;
    /** Optional high-Mach coast-down idle RPM interlock holding spool n >= minN above mach. */
    highMachIdle?: { mach: number; minN: number };
    /** Throttle lever position where dry power reaches its maximum. */
    militaryDetent: number;
    /** Lever position where reheat starts. */
    reheatDetent: number;
    /** The structural / skin-temperature dash Mach. Used for the OVERSPEED warning; the engine limiter works on temperature (inletTempFade*). */
    machLimiter: number;
  };
  gear: {
    retractTimeS: number;
    wheelBrakeFriction: number;
    maxSteerDeg: number;
    steerFadeSpeedMs: number;
    units: GearSpec[];
    crashPoints: CrashPoint[];
  };
  controls: {
    elevatorLimitDeg: number;
    aileronLimitDeg: number;
    rudderLimitDeg: number;
    elevatorRateDegPerS: number;
    aileronRateDegPerS: number;
    rudderRateDegPerS: number;
    flapRatePerS: number;
  };
  assist: {
    /** Most g with nothing carried, and (optional) with a heavy load; heavyStoresKg is the weight of stores that counts as heavy (gLoad.ts). */
    nzMax: number;
    nzMaxByMach?: Table;
    nzMaxHeavy?: number;
    heavyStoresKg?: number;
    nzMin: number;
    alphaLimitDeg: number;
    rollRateMaxDegPerS: number;
    fullAuthorityMs: number;
    blendStartMs: number;
    gainAlpha: number;
    gainPitchRate: number;
    gainNzIntegral: number;
    gainRollRate: number;
    gainYawRate: number;
    gainSideslip: number;
    directElevatorFraction: number;
    directAileronFraction: number;
    directRudderFraction: number;
    directPitchDamper: number;
    directRollDamper: number;
    directYawDamper: number;
    /** With assist on, nose-up attitude is held below this while on the runway (tail-strike protection). */
    groundPitchLimitDeg: number;
    /** With assist on, the throttle is pulled back to keep under the indicated-airspeed limit, closing from full to idle over this many knots below it (0 = off). */
    overspeedBandKt: number;
    /** The throttle limiter looks this many seconds ahead along the present acceleration. */
    overspeedLeadS: number;
  };
  limits: {
    machMax: number;
    /** Speed limit, knots indicated (calibrated), the same at every height. Past it the OVERSPEED warning comes on; nothing breaks (structure.ts). */
    vmoKias: number;
    maxTouchdownSinkMs: number;
    maxGearSpeedMs: number;
  };
  /** Places stores can hang (bomb bay, pylons, wingtip rails). Their weight, drag and position count in the flight model (W0). */
  stations?: StationSpec[];
  /** Named sets of stores for the quick-start screen. The first one is the default. */
  loadouts?: LoadoutSpec[];
  /** How it looks to radar, heat-seekers and eyes (claude/WEAPONS-PLAN.md section 4c). */
  signatures?: Signatures;
  /** Where it can be hurt, and what each part does for the flight (build D1). */
  damage?: DamageSpec;
  /** Flare and chaff dispensers (build CM1). */
  countermeasures?: CountermeasureFitSpec;
  /** Unified data-driven sensors, EW, RWR, radar, IRST, crew/backseat, and integral gun metadata (avionics.json). */
  avionics?: AircraftAvionicsSpec;
  /** Modular AI fighter envelope, cockpit sight geometry, tactical doctrine style, and QRA mapping (ai.json). */
  ai?: AircraftAiModuleSpec;
  /** Modular cockpit layout, eye point, seat travel, and lamp overrides (cockpit.json). */
  cockpit?: AircraftCockpitSpec;
  /** How to draw it. Only the renderer reads this; the flight model ignores it. */
  visual?: VisualSpec;
  provenance: ProvenanceEntry[];
}

export type AircraftCategory =
  | 'fighter'
  | 'strike'
  | 'bomber'
  | 'supersonic-bomber'
  | 'transport'
  | 'turboprop-transport'
  | 'awacs'
  | 'patrol'
  | 'ew'
  | 'attack-helo'
  | 'utility-helo';

export interface AircraftRoleSpec {
  category: AircraftCategory;
  commandBranch?: 'pvo' | 'vvs' | 'vmf' | 'army' | 'raf' | 'usaf' | 'usn' | 'usmc' | 'nato';
  natoReportingName?: string;
  defaultCallsign?: string;
  blurb?: string;
  notInCampaign?: boolean;
  carrierBased?: boolean;
  lowLevelStrike?: boolean;
  bayAuxFuelKg?: number;
  jettisonOnBounce?: boolean;
  highValue?: boolean;
  heavyNoJink?: boolean;
  hvaRetrogradeM?: number;
  gearLiftM?: number;
  parkedGearHeightM?: number;
}

export interface AircraftModulesSpec {
  avionics?: string;
  loadouts?: string;
  ai?: string;
  cockpit?: string;
}

export interface AircraftGunSpec {
  name: string;
  caliberMm: number;
  maxRounds: number;
  muzzleMs: number;
  stepS: number;
  roundsPerBurst: number;
  damage: number;
  /** Full width of the scatter, radians, and how far either side of the middle the muzzles are, metres. */
  dispersionRad?: number;
  muzzleSideM?: number;
  /** The gun in content/guns/ that the figures come from (avionics.json may name just this and the rounds carried). */
  type?: string;
}

/** How it attacks troops and vehicles (ai.json "cas"). It fires rockets and its gun, or drops bombs if it has a "bombs" block. */
export interface AircraftCasSpec {
  passes: number;
  attackSpeedMs: number;
  ingressAltM: number;
  runInDistM: number;
  releaseMinM: number;
  releaseMaxM: number;
  maxTurnDegS: number;
  burstDurS?: number;
  fireIntervalS?: number;
  dispersionMrad?: number;
  bombs?: { weapon: string; count: number; stick: number; gapS: number; runAglM: number };
  rockets?: { weapon: string; count: number; speedMs: number };
  gun?: { type: string; rounds: number; roundsPerPulse: number; muzzleMs: number };
  /** Aircraft of this kind that have no "cas" block of their own attack as this one does. */
  defaultFor?: 'fixed-wing' | 'gunship';
}

export interface UnifiedRadarSpec {
  name: string;
  rwrSymbol: string;
  refRangeM: number;
  maxRangeM: number;
  fovDeg: number;
  elFovDeg?: number;
  lookDownClutterDb: number;
  lookDownLossDb?: number;
  trackSnrDb: number;
  tailAspectLossDb?: number;
  tailTrackSnrDb?: number;
  tailLossLookDownOnly?: boolean;
  lowAltMultipathDb?: number;
  notchMs: number;
  ecmVulnScale: number;
  emconSnapRangeM?: number;
  minAltM?: number;
  player?: {
    supportedModes?: Array<'RWS' | 'TWS' | 'STT' | 'SEA' | 'GMTI' | 'OFF'>;
    maxRangeIndex?: number;
    elGimbalDeg?: number;
    beamDeg?: number;
    trackRateDegS?: number;
    acquireSnr?: number;
    loseSnr?: number;
    clutterLossDb?: number;
    dopplerGateMs?: number;
    multipathAltM?: number;
    seekerRefRangeM?: number;
  };
}

export interface UnifiedIrstSpec {
  name: string;
  rearRangeM: number;
  frontRangeM: number;
  reheatMult: number;
  fovDeg: number;
  minElDeg?: number;
  lookDownClutterScale?: number;
}

export interface AircraftBackseatSpec {
  callsign: 'WSO' | 'RIO' | 'GCI';
  accent: 'en-GB' | 'en-US';
  menuTitle: string;
  radarName: string;
  ecmName: string;
  hasBombBay: boolean;
  primaryRole: 'strike' | 'intercept';
  rearVisualCapM?: number;
}

export interface AircraftAvionicsSpec {
  hasRwr?: boolean;
  hasTfr?: boolean;
  /** Strength of the self-protection radar jammer it always has aboard, dB (see sim/sensors/jamming.ts). */
  jammerDb?: number;
  /** Standoff barrage EW jammer power (dB) radiated onto opposing radars/AWACS (e.g. Tu-16K Badger-H: 7 dB). */
  standoffJammerDb?: number;
  /** Maximum simultaneous airborne radar contacts relayed into friendly IADS/GCI channels (e.g. MiG-31 APD-518: 10). */
  gciRelayTracks?: number;
  crewCount?: 1 | 2;
  radarProfileId?: string;
  cockpitId?: string;
  gun?: AircraftGunSpec | null;
  radar?: UnifiedRadarSpec | null;
  irst?: UnifiedIrstSpec | null;
  /** Non-fighter airborne search/navigation radar RWR emitter signature (e.g. A-50, Tu-95, Tu-22M3, Ka-27). */
  searchEmitter?: { symbol: string; maxRangeM: number; fovDeg?: number } | null;
  backseat?: AircraftBackseatSpec;
}

export interface AircraftAiFighterConfig {
  maxG: number;
  maxMach: number;
  startFuelKg: number;
  bingoFuelKg: number;
  gciAlertRadiusM?: number;
  maxLeashM: number;
  visualRangeM: number;
  doctrine?: 'carrier-cap' | 'slash-intercept' | 'point-defense' | 'sweep-intercept' | 'bvr-barrier' | 'escort-bnz';
  patrolAltM?: number;
  patrolMach?: number;
  interceptMach?: [number, number];
  cockpit?: {
    rearBlindHalfAngleDeg: number;
    sideLookFactor: number;
    visualReactionDelayS: number;
    bellyBlindDeg?: number;
    lookDownCamoFactor?: number;
    crewVisualDwellScale?: number;
  };
  mixedSalvoDoctrine?: boolean;
  preferSternConversion?: boolean;
  missiles: number;
  missileWeaponId?: string;
  /** Carried instead in the campaign. */
  campaignMissileWeaponId?: string;
  bvrMissiles: number;
  bvrWeaponId?: string;
  bvrMinRangeM?: number;
  bvrMaxRangeM?: number;
  gunRounds: number;
  gunMuzzleMs: number;
  gunDamagePoints: number;
}

export interface AircraftAiStyleConfig {
  closeFight?: 'turn' | 'slash' | 'standoff';
  breakAwayM?: number;
  breakAwayS?: number;
  passes?: number;
  fuelMargin?: number;
  prefers?: { fighter: number; highValue: number; other: number };
  oddsLimit?: number;
  bvrRangeFrac?: number;
  controlled?: boolean;
  shelters?: boolean;
  dashBurnKgS?: number;
  sweeps?: boolean;
  snapUp?: boolean;
}

export interface AircraftAiModuleSpec {
  fighter?: AircraftAiFighterConfig;
  style?: AircraftAiStyleConfig;
  /** How it attacks troops and vehicles, and with what. */
  cas?: AircraftCasSpec;
  qraGroundTypeId?: string;
  alternatingPairBreak?: boolean;
  friendlyInterceptWarning?: boolean;
}

export interface AircraftCockpitSpec {
  layoutId?: 'gr4' | 'standard';
  cockpitEyeM?: Vec3Tuple;
  seatRisesWithGearM?: number;
  hideExteriorInCockpit?: boolean;
  fireLampLabel?: string;
  showPackageTotOnHud?: boolean;
  presets?: Partial<Record<'front' | 'wide' | 'narrow' | 'tilted', { pitch: number; fov: number }>>;
}

export type ProceduralMeshArchetype =
  | 'stacked-delta'
  | 'twin-fin-fighter'
  | 'single-fin-fighter'
  | 'swing-wing'
  | 'subsonic-jet'
  | 'transport-awacs'
  | 'helicopter';

export interface ProceduralMeshConfig {
  archetype: ProceduralMeshArchetype;
  scheme?:
    | 'raf-grey'
    | 'raf-camo'
    | 'raf-silver'
    | 'usaf-grey'
    | 'usaf-white'
    | 'navy-grey'
    | 'soviet-blue-grey'
    | 'soviet-light-grey'
    | 'soviet-white'
    | 'soviet-camo'
    | 'soviet-navy-blue';
  badge?: 'red' | 'blue' | 'yellow';
  wideFuselage?: boolean;
  longCanopy?: boolean;
  nacelleOffsetM?: number;
  largeNozzle?: boolean;
  sweptWing?: boolean;
  cantedFins?: boolean;
  canards?: boolean;
  chinIntake?: boolean;
  noseShockCone?: boolean;
  ventralFin?: boolean;
  heavyBomber?: boolean;
  sideEnginePods?: boolean;
  wingRootPods?: boolean;
  vtolHarrier?: boolean;
  vtolForger?: boolean;
  fuselageRadiusM?: number;
  turboprop?: boolean;
  contraProp?: boolean;
  highWing?: boolean;
  tTail?: boolean;
  rearEngines?: boolean;
  twinTailFins?: boolean;
  madBoom?: boolean;
  awacsDome?: boolean;
  gunship?: boolean;
  coaxialRotor?: boolean;
}

export interface VisualSpec {
  /** 3D model file (.glb) next to aircraft.json, or "<id>.procedural". */
  model: string;
  /** Turn about the vertical axis so the nose points forward. */
  yawDeg: number;
  /** Nose tip to centre of gravity, metres. */
  noseToCgM: number;
  /** Fin tip height above the centre of gravity, metres. */
  topAboveCgM: number;
  /** Where each engine's flame starts, the middle of its nozzle exit: [forward, right, down] metres from the centre of gravity. */
  exhaustM: Vec3Tuple[];
  /** Radius of the nozzle exit, metres: how wide the flame is where it leaves the pipe. Optional (0.68 if missing). */
  exhaustRadiusM?: number;
  /** The pilot's design eye point for the cockpit view: [forward, right, down] metres from the centre of gravity. */
  cockpitEyeM?: Vec3Tuple;
  /** Where the wing tips are, for the vapour that streams from them in a hard turn: [forward, right, down] metres from the centre of gravity. Optional. */
  wingtipM?: Vec3Tuple[];
  /** The cone of cloud that forms round the rear of the aircraft near Mach 1. Optional. */
  vaporConeM?: { fromM: Vec3Tuple; toM: Vec3Tuple; radiusFromM: number; radiusToM: number };
  /** The dark smoke its engines leave (sim/engineSmoke.ts). Optional: without it they burn clean. */
  engineSmoke?: {
    /** Grams of soot per kilogram of fuel at full dry power: 0.8 a faint haze, 2.5 plainly smoky, 6 notorious. */
    gPerKg: number;
    /** Share of the smoke left in full reheat, 0 to 1. Optional (0.35). */
    reheatShare?: number;
  };
  /** Older switch, still read for mods: true is the same as `engineSmoke` of 2.5. */
  smokyExhaust?: boolean;
  /** Optional dorsal anti-collision beacon height above CG (m, model +Y). */
  beaconDorsalM?: number;
  /** Optional ventral anti-collision beacon height relative to CG (m, model Y, negative below CG). */
  beaconVentralM?: number;
  /** Data-driven procedural PBR mesh parameters when no .glb hull is bundled. */
  procedural?: ProceduralMeshConfig;
}

/** One store to draw on the airframe (from the loadout's stations). Only the renderer reads this. */
export interface StoreSpec {
  name: string;
  /** Optional weapon id from content/weapons/ so the renderer can attach a bundled 3D .glb weapon model. */
  weaponId?: string;
  /** The station it hangs on, so that the aircraft's own pylon for it is drawn. */
  station?: string;
  /** What to draw. "sidewinder" is a Sidewinder on a wingtip rail; "bomb" is a bomb, pod or missile on a pylon or bay. */
  type: 'sidewinder' | 'bomb';
  /** Middle of the missile's length: [forward, right, down] metres from the centre of gravity. The sign of "right" says which wing it is on. */
  mountM: Vec3Tuple;
  /** Bombs: hangs in the bomb bay (only seen while the doors are open). */
  inBay?: boolean;
  /** Bombs: size (m) and whether it has the retarding tail. */
  lengthM?: number;
  diameterM?: number;
  retarded?: boolean;
  /** One of the game's own drawings (src/render/weaponModels.ts), for a weapon without a model file. */
  shape?: string;
  /** On the first store of a rack: where its beam and pylon are, from that store (m). */
  rack?: { sideM: number; forwardM: number; rowGapM: number; beamLengthM: number };
  /** Its place on a rack: which rack, where from the station [forward, right, down], and how far forward the middle of the rack is (m). */
  slot?: { rackId: string; atM: readonly [number, number, number]; midM: number };
  /** The rail of a wingtip missile: a model in content/launchers/. */
  rail?: string;
  /** True on secondary MER/TER slots so the renderer draws the weapon without duplicating the wing pylon mesh. */
  suppressPylon?: boolean;
}

export interface ProvenanceEntry {
  /** Dotted field paths. A trailing ".*" covers everything below that path. */
  fields: string[];
  status: 'cited' | 'estimated';
  /** For cited values, where the number comes from. For estimates, how it was reasoned. */
  note: string;
  url?: string;
}
