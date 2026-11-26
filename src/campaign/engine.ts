import type { GroundTarget, GroundTargetType } from '../sim';
import { Rng } from '../sim';
import { difficultyById, type DifficultyId } from './theater';

// Operation Northern Watch (May 1986) — SF2-style Dynamic Mission-Turn Campaign Engine (pure TypeScript).
// Strictly authentic 1986 Soviet Red Banner Northern Fleet order of battle, Cold War maskirovka opening,
// and airfield-gated Soviet tactical aviation over East Iceland.
//
// Geography (metres east/north of Keflavik BIKF):
//   BIKF Keflavik: (-886, 1)      BIRK Reykjavik: (32536, 16257)   BIAR Akureyri: (208464, 193814)
//   BIEG Egilsstadir: (381899, 169465)   BIHN Hornafjordur: (356404, 55334)
//   East Coast of Iceland: x = +435.2 km   200 NM East Engagement Line: x = +805.6 km

export const CAMPAIGN_STORAGE_KEY = 'sf2.campaign.v3';
export const EAST_COAST_X_M = 435_200;
export const ENVELOPE_200NM_X_M = EAST_COAST_X_M + 200 * 1852; // 805,600 m

export type MissionKind = 'RECON' | 'ANTI-SHIP' | 'AIRFIELD-STRIKE' | 'SEAD' | 'GROUND-ATTACK';
export type FactionOwner = 'nato' | 'contested' | 'soviet';

export interface PersistentUnit {
  uid: string;
  typeId: string;
  /** Real 1986 hull or unit name (e.g. "Kirov", "Marshal Ustinov", "Murmansk"). */
  hullName?: string;
  dx: number;
  dy: number;
  headingDeg: number;
  destroyed: boolean;
}

export interface NavalTaskForce {
  id: string;
  name: string;
  role: 'amphibious' | 'kug' | 'carrier';
  x: number;
  y: number;
  destX: number;
  destY: number;
  spotted: boolean;
  landed: boolean;
  ships: PersistentUnit[];
}

export interface GroundFront {
  id: 'north' | 'south';
  name: string;
  /** 0 = East Coast landing zone (BIEG / BIHN), 100 = Keflavik (BIKF). */
  progressPct: number;
  route: Array<{ name: string; x: number; y: number }>;
  natoStrength: number;
  active: boolean;
}

export interface GroundFormation {
  id: string;
  name: string;
  faction: 'soviet' | 'nato';
  kind: 'sam-battery' | 'armour-column' | 'airfield' | 'logistics';
  frontId: 'north' | 'south';
  airfieldId?: string;
  x: number;
  y: number;
  units: PersistentUnit[];
}

export interface AirfieldStatus {
  id: string;
  name: string;
  x: number;
  y: number;
  owner: FactionOwner;
  /** True when the runway & fuel facilities can launch/recover Soviet tactical aircraft (MiG-29/Su-27/Su-25). */
  operational: boolean;
}

export interface GeneratedMission {
  id: string;
  turn: number;
  kind: MissionKind;
  title: string;
  summary: string;
  briefing: string;
  aircraft: 'tsr2';
  recommendedLoadout: string;
  homeAirfield: string;
  weather: string;
  timeOfDay: string;
  targetX: number;
  targetY: number;
  targetName: string;
  ipX: number;
  ipY: number;
  transitAltFt: number;
  focusId: string;
}

export interface SortieReport {
  missionId: string;
  kind: MissionKind;
  destroyedUids: string[];
  reconConfirmed: boolean;
  playerCrashed: boolean;
  landedAtAirfield: string | null;
  airKills: number;
}

export interface TurnDebrief {
  turnCompleted: number;
  day: number;
  missionTitle: string;
  outcome: 'SUCCESS' | 'PARTIAL' | 'FAILED';
  playerSummary: string;
  /** Dynamic narrative dispatch summarizing what this turn means for Iceland's fate. */
  narrativeDispatch: string;
  /** Optional wartime luck / friction event that occurred during the turn. */
  luckEvent: string | null;
  destroyedCount: number;
  theaterEvents: string[];
}

export interface CampaignState {
  version: 3;
  seed: number;
  difficulty: DifficultyId;
  turn: number;
  day: number;
  phase: 1 | 2 | 3 | 4;
  /** False on Turn 1 Cold War shadowing overflight (fleet holds fire to mimic an exercise). True from Turn 2 onward! */
  hostilitiesOpen: boolean;
  timeOfDay: 'dawn' | 'morning' | 'afternoon' | 'dusk';
  weather: string;
  status: 'active' | 'victory' | 'defeat';
  statusReason?: string;
  /** Number of unsuccessful sorties in a row (shapes briefing narrative & urgency). */
  consecutiveFailures: number;
  /** Most recent wartime luck / friction event. */
  lastLuckNote: string | null;
  airfields: AirfieldStatus[];
  taskForces: NavalTaskForce[];
  fronts: GroundFront[];
  formations: GroundFormation[];
  score: {
    sortiesFlown: number;
    shipsSunk: number;
    samsDestroyed: number;
    airfieldsDisabled: number;
    vehiclesDestroyed: number;
    reconMissions: number;
  };
  history: string[];
  lastDebrief: TurnDebrief | null;
}

const TOD_CYCLE: Array<'dawn' | 'morning' | 'afternoon' | 'dusk'> = ['dawn', 'morning', 'afternoon', 'dusk'];
const ICELAND_WEATHER_WEIGHTS: ReadonlyArray<{ id: string; weight: number }> = [
  { id: 'clear', weight: 12 },
  { id: 'fair', weight: 24 },
  { id: 'showers', weight: 24 },
  { id: 'overcast', weight: 18 },
  { id: 'rain', weight: 14 },
  { id: 'storm', weight: 8 },
];

/** Roll realistic random May North Atlantic / Icelandic weather from the campaign RNG. */
export function rollIcelandWeather(rng: Rng): string {
  const total = ICELAND_WEATHER_WEIGHTS.reduce((s, w) => s + w.weight, 0);
  let r = rng.next() * total;
  for (const w of ICELAND_WEATHER_WEIGHTS) {
    r -= w.weight;
    if (r <= 0) return w.id;
  }
  return 'showers';
}

const LANDING_SHIP_IDS = new Set(['ship-alligator', 'ship-ropucha']);

export const NORTH_ROUTE: Array<{ name: string; x: number; y: number }> = [
  { name: 'Reyðarfjörður Beachhead', x: 422_000, y: 155_000 },
  { name: 'Egilsstaðir (BIEG)', x: 381_899, y: 169_465 },
  { name: 'Mývatn Highlands', x: 285_000, y: 192_000 },
  { name: 'Akureyri (BIAR)', x: 208_464, y: 193_814 },
  { name: 'Blönduós Pass', x: 118_000, y: 170_000 },
  { name: 'Borgarnes', x: 52_000, y: 68_000 },
  { name: 'Reykjavík (BIRK)', x: 32_536, y: 16_257 },
  { name: 'Keflavík (BIKF)', x: 0, y: 0 },
];

export const SOUTH_ROUTE: Array<{ name: string; x: number; y: number }> = [
  { name: 'Hornafjörður (BIHN)', x: 356_404, y: 55_334 },
  { name: 'Kirkjubæjarklaustur', x: 255_000, y: 6_000 },
  { name: 'Vík Coast Road', x: 178_000, y: -28_000 },
  { name: 'Selfoss Bridge', x: 92_000, y: -4_000 },
  { name: 'Reykjavík (BIRK)', x: 32_536, y: 16_257 },
  { name: 'Keflavík (BIKF)', x: 0, y: 0 },
];

/** Interpolate (x, y) along a ground front's route for progressPct in 0..100. */
export function frontPosition(f: GroundFront): { x: number; y: number; sectorName: string } {
  const n = f.route.length - 1;
  const scaled = (Math.max(0, Math.min(100, f.progressPct)) / 100) * n;
  const i = Math.min(n - 1, Math.floor(scaled));
  const t = scaled - i;
  const a = f.route[i]!;
  const b = f.route[i + 1]!;
  return {
    x: Math.round(a.x + (b.x - a.x) * t),
    y: Math.round(a.y + (b.y - a.y) * t),
    sectorName: t < 0.5 ? a.name : b.name,
  };
}

/** True if the Soviet aviation cruiser Kiev is still afloat (controls shipborne Yak-38M Forger & Ka-27 air wing). */
export function isKievAlive(c: CampaignState): boolean {
  return c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-kiev' && !s.destroyed));
}

/** Position of an active, undamaged Soviet-held East Iceland airfield (gates Soviet MiG-29/Su-27/Su-25 over Iceland!). */
export function activeSovietAirhead(c: CampaignState): AirfieldStatus | null {
  return c.airfields.find((a) => a.owner === 'soviet' && a.operational) ?? null;
}

/** Create a fresh strictly-1986 Northern Fleet Operation Northern Watch campaign (Day 1 Turn 1 peacetime shadowing). */
export function newCampaign(difficulty: DifficultyId = 'normal', seed = 1986): CampaignState {
  const startRng = new Rng(((seed ^ 0x517cc1b7) >>> 0) || 1);
  return {
    version: 3,
    seed,
    difficulty,
    turn: 1,
    day: 1,
    phase: 1,
    hostilitiesOpen: false,
    timeOfDay: 'dawn',
    weather: rollIcelandWeather(startRng),
    status: 'active',
    consecutiveFailures: 0,
    lastLuckNote: null,
    airfields: [
      { id: 'BIKF', name: 'Keflavik (Main NATO Base)', x: -886, y: 1, owner: 'nato', operational: true },
      { id: 'BIRK', name: 'Reykjavik', x: 32_536, y: 16_257, owner: 'nato', operational: true },
      { id: 'BIAR', name: 'Akureyri (North Forward Base)', x: 208_464, y: 193_814, owner: 'nato', operational: true },
      { id: 'BIEG', name: 'Egilsstaðir (East Iceland)', x: 381_899, y: 169_465, owner: 'nato', operational: true },
      { id: 'BIHN', name: 'Hornafjörður (SE Coast)', x: 356_404, y: 55_334, owner: 'nato', operational: true },
    ],
    taskForces: [
      {
        id: 'tf-deso',
        name: '37th Landing Ship Div. (DESO) & OKP Fire Support',
        role: 'amphibious',
        x: 788_000, // ~190 NM east of East Coast
        y: 154_000,
        destX: 446_000,
        destY: 155_000,
        spotted: false,
        landed: false,
        ships: [
          { uid: 'deso-tortsev', typeId: 'ship-alligator', hullName: 'Aleksandr Tortsev', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'deso-ilyichev', typeId: 'ship-alligator', hullName: 'Petr Ilyichev', dx: 700, dy: 620, headingDeg: 270, destroyed: false },
          { uid: 'deso-gornyak', typeId: 'ship-ropucha', hullName: 'Olenegorskiy Gornyak', dx: 700, dy: -620, headingDeg: 270, destroyed: false },
          { uid: 'deso-pobedonosets', typeId: 'ship-ropucha', hullName: 'Georgiy Pobedonosets', dx: 1550, dy: 420, headingDeg: 270, destroyed: false },
          { uid: 'deso-bdk45', typeId: 'ship-ropucha', hullName: 'BDK-45', dx: 1550, dy: -420, headingDeg: 270, destroyed: false },
          { uid: 'deso-roro', typeId: 'ship-roro', hullName: 'Inzhener Machulskiy (MMP Ro-Ro)', dx: 2350, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'deso-chilikin', typeId: 'ship-chilikin', hullName: 'Genrikh Gasanov (Fleet Oiler)', dx: 2900, dy: -750, headingDeg: 270, destroyed: false },
          { uid: 'okp-murmansk', typeId: 'ship-sverdlov', hullName: 'Murmansk (OKP Gun Cruiser)', dx: -1350, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'deso-krivak-1', typeId: 'ship-krivak', hullName: 'Bditelny', dx: -1100, dy: 1050, headingDeg: 270, destroyed: false },
          { uid: 'deso-krivak-2', typeId: 'ship-krivak', hullName: 'Doblestny', dx: -1100, dy: -1050, headingDeg: 270, destroyed: false },
        ],
      },
      {
        id: 'tf-kug',
        name: '43rd Missile Ship Div. (KUG Heavy SAM Shield)',
        role: 'kug',
        x: 774_000, // ~183 NM east — vanguard SAM fortress screening the DESO
        y: 112_000,
        destX: 465_000,
        destY: 115_000,
        spotted: false,
        landed: false,
        ships: [
          { uid: 'kug-kirov', typeId: 'ship-kirov', hullName: 'Kirov', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'kug-ustinov', typeId: 'ship-slava', hullName: 'Marshal Ustinov', dx: 1200, dy: -950, headingDeg: 270, destroyed: false },
          { uid: 'kug-sovremenny', typeId: 'ship-sovremenny', hullName: 'Sovremenny', dx: -1400, dy: 800, headingDeg: 270, destroyed: false },
          { uid: 'kug-otchayanny', typeId: 'ship-sovremenny', hullName: 'Otchayanny', dx: -1400, dy: -800, headingDeg: 270, destroyed: false },
          { uid: 'kug-kashin', typeId: 'ship-kashin', hullName: 'Soobrazitelny (Radar Picket)', dx: -3600, dy: 0, headingDeg: 270, destroyed: false },
        ],
      },
      {
        id: 'tf-kpug',
        name: 'Northern Fleet Aviation/ASW Group (KPUG — Kiev)',
        role: 'carrier',
        x: 804_000, // ~199 NM east
        y: 66_000,
        destX: 485_000,
        destY: 62_000,
        spotted: false,
        landed: false,
        ships: [
          { uid: 'kpug-kiev', typeId: 'ship-kiev', hullName: 'Kiev', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'kpug-isakov', typeId: 'ship-kresta2', hullName: 'Admiral Isakov', dx: -1400, dy: 900, headingDeg: 270, destroyed: false },
          { uid: 'kpug-makarov', typeId: 'ship-kresta2', hullName: 'Admiral Makarov', dx: -1400, dy: -900, headingDeg: 270, destroyed: false },
          { uid: 'kpug-udaloy', typeId: 'ship-udaloy', hullName: 'Udaloy', dx: 1350, dy: 1050, headingDeg: 270, destroyed: false },
          { uid: 'kpug-kulakov', typeId: 'ship-udaloy', hullName: 'Vice-Admiral Kulakov', dx: 1350, dy: -1050, headingDeg: 270, destroyed: false },
          { uid: 'kpug-lira', typeId: 'ship-balzam', hullName: 'Lira (Balzam SIGINT AGI)', dx: -2600, dy: -1600, headingDeg: 270, destroyed: false },
        ],
      },
    ],
    fronts: [
      { id: 'north', name: 'Northern Ring Road Front (BIEG → BIAR → BIRK)', progressPct: 0, route: NORTH_ROUTE, natoStrength: 100, active: false },
      { id: 'south', name: 'Southern Coast Front (BIHN → Vík → BIRK)', progressPct: 0, route: SOUTH_ROUTE, natoStrength: 100, active: false },
    ],
    formations: [],
    score: { sortiesFlown: 0, shipsSunk: 0, samsDestroyed: 0, airfieldsDisabled: 0, vehiclesDestroyed: 0, reconMissions: 0 },
    history: [
      'Day 1 06:00 — SOSUS and GIUK Gap patrol report a major Soviet Northern Fleet surface & amphibious deployment ~195 NM east of Iceland. NATO assesses this may be SUMMEREX-86. TSR-2 GR.2 tasked for routine non-hostile Cold War shadowing overflight.',
    ],
    lastDebrief: null,
  };
}

function liveCount(units: ReadonlyArray<PersistentUnit>): number {
  return units.filter((u) => !u.destroyed).length;
}

/** Spawn destructible Soviet forward airhead infrastructure on a captured East Iceland airfield (BIEG or BIHN). */
function spawnCapturedAirfieldFacilities(c: CampaignState, af: AirfieldStatus, frontId: 'north' | 'south'): void {
  const fmId = `airhead-${af.id.toLowerCase()}`;
  if (c.formations.some((f) => f.id === fmId)) return;
  af.owner = 'soviet';
  af.operational = true;
  c.formations.push({
    id: fmId,
    name: `Soviet Forward Airhead — ${af.name} (${af.id})`,
    faction: 'soviet',
    kind: 'airfield',
    frontId,
    airfieldId: af.id,
    x: af.x,
    y: af.y,
    units: [
      { uid: `${fmId}-rwy`, typeId: 'runway', hullName: `${af.id} Main Runway`, dx: 0, dy: 0, headingDeg: 35, destroyed: false },
      { uid: `${fmId}-pol`, typeId: 'fuel-tank', hullName: `${af.id} Jet Fuel Depot`, dx: 240, dy: 140, headingDeg: 0, destroyed: false },
      { uid: `${fmId}-farp`, typeId: 'farp-pad', hullName: `${af.id} Fighter Revetment & Arming Pad`, dx: -180, dy: 120, headingDeg: 0, destroyed: false },
      { uid: `${fmId}-ammo`, typeId: 'ammo-dump', hullName: `${af.id} Airhead Munitions Revetment`, dx: 310, dy: -160, headingDeg: 0, destroyed: false },
      { uid: `${fmId}-zsu`, typeId: 'zsu-23-4', hullName: `${af.id} Runway AAA`, dx: -140, dy: -190, headingDeg: 270, destroyed: false },
    ],
  });
}

/** Spawn Soviet 76th Guards VDV airhead & SAM umbrella on East Iceland (BIEG Egilsstaðir). */
function spawnVdvAirhead(c: CampaignState): void {
  if (c.formations.some((f) => f.id === 'vdv-bieg-sam')) return;
  const bieg = c.airfields.find((a) => a.id === 'BIEG')!;
  spawnCapturedAirfieldFacilities(c, bieg, 'north');
  c.formations.push(
    {
      id: 'vdv-bieg-sam',
      name: 'VDV Air-Mobile SA-11 / SA-8 Battery (Egilsstaðir)',
      faction: 'soviet',
      kind: 'sam-battery',
      frontId: 'north',
      x: bieg.x + 2800,
      y: bieg.y - 1800,
      units: [
        { uid: 'vdv-sam-1', typeId: 'sa-11-radar', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
        { uid: 'vdv-sam-2', typeId: 'sa-11-telar', dx: -110, dy: 80, headingDeg: 270, destroyed: false },
        { uid: 'vdv-sam-3', typeId: 'sa-11-telar', dx: -110, dy: -80, headingDeg: 270, destroyed: false },
        { uid: 'vdv-sam-4', typeId: 'sa-8-telar', dx: 95, dy: 120, headingDeg: 260, destroyed: false },
        { uid: 'vdv-sam-5', typeId: 'ewr-bar-lock', dx: 210, dy: -90, headingDeg: 270, destroyed: false },
        { uid: 'vdv-sam-6', typeId: 'zsu-23-4', dx: -40, dy: 160, headingDeg: 270, destroyed: false },
      ],
    },
    {
      id: 'vdv-bieg-armour',
      name: '76th Guards VDV BMD-2 Vanguard',
      faction: 'soviet',
      kind: 'armour-column',
      frontId: 'north',
      x: bieg.x - 4500,
      y: bieg.y + 1500,
      units: [
        { uid: 'vdv-arm-1', typeId: 'bmd-2', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-2', typeId: 'bmd-2', dx: 65, dy: 25, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-3', typeId: 'bmd-2', dx: 130, dy: -20, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-4', typeId: 'btr-80', dx: 195, dy: 10, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-5', typeId: 'sa-13-telar', dx: 90, dy: -65, headingDeg: 270, destroyed: false },
        { uid: 'vdv-arm-6', typeId: 'zsu-23-4', dx: 150, dy: 70, headingDeg: 270, destroyed: false },
        { uid: 'vdv-arm-7', typeId: 'ural-4320', dx: 260, dy: 0, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-8', typeId: 'kamaz-fuel', dx: 315, dy: -15, headingDeg: 275, destroyed: false },
      ],
    },
  );
  const north = c.fronts.find((f) => f.id === 'north')!;
  north.active = true;
  north.progressPct = Math.max(north.progressPct, 14);
}

/** Land 61st Separate Kirkenes Naval Infantry Brigade & follow-on Ro-Ro echelon scaled by surviving Alligator/Ropucha/Ro-Ro ships! */
function landAmphibiousForces(c: CampaignState, tf: NavalTaskForce): { lstCount: number; roroSurvived: boolean; murmanskSurvived: boolean } {
  const lstCount = tf.ships.filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length;
  const roroSurvived = tf.ships.some((s) => !s.destroyed && s.typeId === 'ship-roro');
  const murmanskSurvived = tf.ships.some((s) => !s.destroyed && s.typeId === 'ship-sverdlov');
  tf.landed = true;
  if (lstCount === 0) return { lstCount: 0, roroSurvived, murmanskSurvived };

  const south = c.fronts.find((f) => f.id === 'south')!;
  south.active = true;
  south.progressPct = Math.max(south.progressPct, 6);
  // If Sverdlov gun cruiser Murmansk survived to shell the beachhead, NATO coastal defenders take heavy casualties!
  if (murmanskSurvived) south.natoStrength = Math.max(40, south.natoStrength - 25);

  const bihn = c.airfields.find((a) => a.id === 'BIHN')!;
  spawnCapturedAirfieldFacilities(c, bihn, 'south');

  const heavyUnits: PersistentUnit[] = [];
  const vehicleCount = Math.min(7, lstCount + (roroSurvived ? 3 : 0));
  for (let i = 0; i < vehicleCount; i++) {
    heavyUnits.push({
      uid: `amp-veh-${i + 1}`,
      typeId: i % 2 === 0 ? (roroSurvived ? 't-72b' : 't-80bv') : 'btr-80',
      dx: i * 55,
      dy: (i % 2 === 0 ? 1 : -1) * 28,
      headingDeg: 265,
      destroyed: false,
    });
  }
  heavyUnits.push(
    { uid: 'amp-spg-1', typeId: 'spg-2s3', dx: vehicleCount * 55 + 40, dy: 20, headingDeg: 265, destroyed: false },
    { uid: 'amp-zsu-1', typeId: 'zsu-23-4', dx: 110, dy: -75, headingDeg: 265, destroyed: false },
    { uid: 'amp-sa8-1', typeId: 'sa-8-telar', dx: 190, dy: 75, headingDeg: 265, destroyed: false },
    { uid: 'amp-fuel-1', typeId: 'kamaz-fuel', dx: vehicleCount * 55 + 110, dy: -15, headingDeg: 265, destroyed: false },
  );

  c.formations.push(
    {
      id: 'amp-south-armour',
      name: roroSurvived ? '61st Naval Infantry & 2nd-Echelon Motorized Rifle Spearhead' : '61st Naval Infantry Beachhead Column',
      faction: 'soviet',
      kind: 'armour-column',
      frontId: 'south',
      x: 350_000,
      y: 52_000,
      units: heavyUnits,
    },
    {
      id: 'amp-east-sa6',
      name: 'Soviet Coastal SA-6 Gainful / SA-11 SAM Umbrella',
      faction: 'soviet',
      kind: 'sam-battery',
      frontId: 'south',
      x: 368_000,
      y: 62_000,
      units: [
        { uid: 'amp-sam-1', typeId: 'sa-6-radar', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
        { uid: 'amp-sam-2', typeId: 'sa-6-tel', dx: -85, dy: 65, headingDeg: 270, destroyed: false },
        { uid: 'amp-sam-3', typeId: 'sa-6-tel', dx: -85, dy: -65, headingDeg: 270, destroyed: false },
        { uid: 'amp-sam-4', typeId: 'sa-11-radar', dx: 190, dy: 110, headingDeg: 270, destroyed: false },
        { uid: 'amp-sam-5', typeId: 'sa-11-telar', dx: 240, dy: 60, headingDeg: 270, destroyed: false },
        { uid: 'amp-sam-6', typeId: 'zsu-23-4', dx: 55, dy: -110, headingDeg: 270, destroyed: false },
      ],
    },
  );
  return { lstCount, roroSurvived, murmanskSurvived };
}

/** Generate the available TSR-2 GR.2 missions for the current campaign turn (primary mission first). */
export function generateMissions(c: CampaignState): GeneratedMission[] {
  const out: GeneratedMission[] = [];
  const home = 'BIKF';
  const ipOffsetM = 52_000; // ~28 NM west of target for Shift+N skip

  const deso = c.taskForces.find((t) => t.id === 'tf-deso');
  const kug = c.taskForces.find((t) => t.id === 'tf-kug');
  const kpug = c.taskForces.find((t) => t.id === 'tf-kpug');

  // 1. TURN 1 COLD WAR SHADOWING OVERFLIGHT (before hostilities open!)
  if (!c.hostilitiesOpen && deso) {
    const nmEast = Math.round((deso.x - EAST_COAST_X_M) / 1852);
    out.push({
      id: `t${c.turn}-recon-shadow`,
      turn: c.turn,
      kind: 'RECON',
      title: `Cold War Shadowing Overflight — Northern Fleet (${nmEast} NM East)`,
      summary: `Routine non-hostile TSR-2 reconnaissance pass over the approaching Soviet Northern Fleet to verify if this is an exercise or an invasion.`,
      briefing: `PEACETIME ROE — WEAPONS HOLD. Soviet Northern Fleet combatants (Kiev, Kirov, Marshal Ustinov, Murmansk) and 37th Landing Ship Division LSTs are steaming west ${nmEast} NM east of Iceland. NATO cannot yet tell if this is SUMMEREX-86 or a real assault. The Soviet ships are NOT firing — fly a Hi-Lo-Hi TSR-2 photo/radar overflight pass (Shift+N skips transit to the IP), visually inspect their decks and Blue Vixen SEA returns within 24 NM, then RTB!`,
      aircraft: 'tsr2',
      recommendedLoadout: 'bvr-skyflash',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: deso.x,
      targetY: deso.y,
      targetName: deso.name,
      ipX: deso.x - ipOffsetM,
      ipY: deso.y,
      transitAltFt: 30_000,
      focusId: deso.id,
    });
    return out;
  }

  // 2. TOP PRIORITY OCA: Destroy Operational Soviet-Captured Eastern Airfields (BIEG / BIHN) to Ground MiG-29/Su-27/Su-25!
  for (const fm of c.formations) {
    if (fm.faction !== 'soviet' || fm.kind !== 'airfield' || !fm.airfieldId) continue;
    const af = c.airfields.find((a) => a.id === fm.airfieldId);
    if (!af || af.owner !== 'soviet' || !af.operational) continue;
    out.push({
      id: `t${c.turn}-oca-${af.id.toLowerCase()}`,
      turn: c.turn,
      kind: 'AIRFIELD-STRIKE',
      title: `Airfield Strike (OCA) — Destroy ${af.name} (${af.id})`,
      summary: `Crater the runway & destroy jet fuel depots at ${af.id} to shut down Soviet MiG-29 / Su-27S / Su-25 forward air cover!`,
      briefing: `Because Kola is 1,100 NM away, Soviet tactical fighters (MiG-29, Su-27S, Su-25, Mi-24V) can ONLY operate over Iceland while ${af.name} (${af.id}) remains operational! Fly low-level TFR into East Iceland (Shift+N skips transit to the IP), destroy the main runway (delay fuze, Paveway II or MC 1000 lb) and POL fuel farm / revetments to ground Soviet tactical air power.`,
      aircraft: 'tsr2',
      recommendedLoadout: 'strike-lgb',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: fm.x,
      targetY: fm.y,
      targetName: fm.name,
      ipX: fm.x - 36_000,
      ipY: fm.y,
      transitAltFt: 15_000,
      focusId: fm.id,
    });
  }

  // 3. Anti-Ship Strikes against the 3 Northern Fleet detachments (DESO+OKP, KUG, KPUG)
  for (const tf of [deso, kug, kpug]) {
    if (!tf || liveCount(tf.ships) === 0) continue;
    const nmEast = Math.max(5, Math.round((tf.x - EAST_COAST_X_M) / 1852));
    const lstLeft = tf.ships.filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length;
    const summary = tf.role === 'amphibious'
      ? `Sink Alligator/Ropucha LSTs (${lstLeft} left), MMP Ro-Ro, Boris Chilikin oiler & gun cruiser Murmansk before beach assault!`
      : tf.role === 'kug'
        ? `Hit Kirov, Marshal Ustinov (Slava) & Sovremenny SAM escorts (${liveCount(tf.ships)} ships) — watch S-300F Fort & AK-630 CIWS!`
        : `Strike Kiev aviation cruiser, Kresta II & Udaloy escorts (${liveCount(tf.ships)} ships) — under-fly SA-N-3 below 100 m!`;
    out.push({
      id: `t${c.turn}-ashm-${tf.id}`,
      turn: c.turn,
      kind: 'ANTI-SHIP',
      title: `Anti-Ship Strike — ${tf.name} (${nmEast} NM East)`,
      summary,
      briefing: `${tf.name} is steaming west ${nmEast} NM off East Iceland (${liveCount(tf.ships)} warships afloat). Use Shift+N to skip transit to the IP, drop below 200 ft TFR to under-fly Kiev/Kresta II SA-N-3 (100 m floor) and mask against Kirov/Slava S-300F Fort, switch on Sky Shadow ECM (Z), and fire coordinated Sea Eagle salvos (2+ missiles) to saturate shipboard AK-630 CIWS and PK-2 chaff!`,
      aircraft: 'tsr2',
      recommendedLoadout: 'maritime-strike',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: tf.x,
      targetY: tf.y,
      targetName: tf.name,
      ipX: tf.x - ipOffsetM,
      ipY: tf.y,
      transitAltFt: nmEast > 90 ? 30_000 : 15_000,
      focusId: tf.id,
    });
  }

  // 4. SEAD Missions against active Soviet SAM batteries in East Iceland
  for (const fm of c.formations) {
    if (fm.faction !== 'soviet' || fm.kind !== 'sam-battery' || liveCount(fm.units) === 0) continue;
    out.push({
      id: `t${c.turn}-sead-${fm.id}`,
      turn: c.turn,
      kind: 'SEAD',
      title: `SEAD Iron Hand — ${fm.name}`,
      summary: `Suppress Soviet SA-11 / SA-6 / SA-8 air-defence radars (${liveCount(fm.units)} units live) guarding East Iceland.`,
      briefing: `${fm.name} is shielding Soviet airheads and armour in East Iceland. Fly low behind volcanic ridges on 200 ft TFR (Shift+N skips transit to the IP), engage Sky Shadow ECM (Z), let your AI WSO lock active radars with BAe ALARM (Tab → 1), and blind the battery.`,
      aircraft: 'tsr2',
      recommendedLoadout: 'sead-alarm',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: fm.x,
      targetY: fm.y,
      targetName: fm.name,
      ipX: fm.x - 38_000,
      ipY: fm.y,
      transitAltFt: 15_000,
      focusId: fm.id,
    });
  }

  // 5. Ground Attack / Interdiction against advancing Soviet Ring Road armour columns
  for (const fm of c.formations) {
    if (fm.faction !== 'soviet' || fm.kind !== 'armour-column' || liveCount(fm.units) === 0) continue;
    const front = c.fronts.find((f) => f.id === fm.frontId)!;
    const pos = frontPosition(front);
    out.push({
      id: `t${c.turn}-cas-${fm.id}`,
      turn: c.turn,
      kind: 'GROUND-ATTACK',
      title: `Ground Attack — ${fm.name} (${pos.sectorName})`,
      summary: `Halt advancing Soviet armour (${liveCount(fm.units)} vehicles) pushing west along the ${front.id === 'north' ? 'Northern' : 'Southern'} Ring Road.`,
      briefing: `${fm.name} is pushing toward ${pos.sectorName} (${Math.round(front.progressPct)}% to Keflavik). Fly low-level interdiction (Shift+N skips transit to the IP), use TIALD and GMTI radar with your AI WSO to snipe mobile SAMs with AGM-65D Mavericks or Paveway II, and break the column with BL755 clusters.`,
      aircraft: 'tsr2',
      recommendedLoadout: c.timeOfDay === 'dusk' ? 'strike-lgb' : 'cas-maverick',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: fm.x,
      targetY: fm.y,
      targetName: fm.name,
      ipX: fm.x - 32_000,
      ipY: fm.y,
      transitAltFt: 5000,
      focusId: fm.id,
    });
  }

  // Fallback epilogue / combat air patrol when campaign has ended (Victory or Evacuation) or all targets are gone
  if (out.length === 0) {
    out.push({
      id: `t${c.turn}-patrol-${c.status}`,
      turn: c.turn,
      kind: 'RECON',
      title: c.status === 'victory'
        ? 'Victory Patrol — GIUK Gap Maritime Sweep'
        : c.status === 'defeat'
          ? 'Rearguard Patrol — Final Keflavík Evacuation Cover'
          : 'Maritime Patrol — East Iceland Sea Lanes',
      summary: c.status === 'victory'
        ? 'The Soviet Northern Fleet has withdrawn. Fly a victory patrol or start a new campaign.'
        : 'Keflavík evacuation underway. Review the final dispatch or start a new campaign.',
      briefing: c.statusReason ?? 'Patrol the East Iceland sea lanes and verify remaining Soviet movement.',
      aircraft: 'tsr2',
      recommendedLoadout: 'bvr-skyflash',
      homeAirfield: home,
      weather: c.weather,
      timeOfDay: c.timeOfDay,
      targetX: EAST_COAST_X_M + 40_000,
      targetY: 120_000,
      targetName: 'East Iceland Sea Approaches',
      ipX: EAST_COAST_X_M - 15_000,
      ipY: 120_000,
      transitAltFt: 20_000,
      focusId: 'epilogue',
    });
  }

  return out;
}

/** Instantiate all live campaign ships and ground units into the 3D world for a sortie. */
export function spawnCampaignWorldTargets(
  c: CampaignState,
  groundAt: (x: number, y: number) => number,
  types: ReadonlyArray<GroundTargetType>,
): GroundTarget[] {
  const byId = new Map(types.map((t) => [t.id, t]));
  const out: GroundTarget[] = [];

  for (const tf of c.taskForces) {
    for (const s of tf.ships) {
      if (s.destroyed) continue;
      const baseType = byId.get(s.typeId);
      if (!baseType) continue;
      const type = s.hullName ? { ...baseType, name: `${s.hullName} — ${baseType.name}` } : baseType;
      out.push({
        uid: s.uid,
        type,
        pos: { x: tf.x + s.dx, y: tf.y + s.dy, z: 0 },
        headingRad: (s.headingDeg * Math.PI) / 180,
        destroyed: false,
        damage: 0,
      });
    }
  }

  for (const fm of c.formations) {
    for (const u of fm.units) {
      if (u.destroyed) continue;
      const baseType = byId.get(u.typeId);
      if (!baseType) continue;
      const type = u.hullName ? { ...baseType, name: u.hullName } : baseType;
      const x = fm.x + u.dx;
      const y = fm.y + u.dy;
      const z = Math.max(0, groundAt(x, y));
      out.push({
        uid: u.uid,
        type,
        pos: { x, y, z },
        headingRad: (u.headingDeg * Math.PI) / 180,
        destroyed: false,
        damage: 0,
      });
    }
  }

  return out;
}

/**
 * Resolve one completed campaign sortie and advance the theater by 1 turn (6 hours).
 */
export function resolveCampaignTurn(prev: CampaignState, report: SortieReport): CampaignState {
  const c: CampaignState = JSON.parse(JSON.stringify(prev));
  const diff = difficultyById(c.difficulty);
  const rng = new Rng(c.seed + c.turn * 97);
  const killedSet = new Set(report.destroyedUids);
  const events: string[] = [];

  // 1. Apply permanent player kills across ships and ground/airfield units
  let shipsKilled = 0;
  let samsKilled = 0;
  let vehiclesKilled = 0;
  let airfieldsDisabledNow = 0;

  for (const tf of c.taskForces) {
    for (const s of tf.ships) {
      if (!s.destroyed && killedSet.has(s.uid)) {
        s.destroyed = true;
        shipsKilled++;
        if (s.typeId === 'ship-chilikin') events.push('Fleet oiler Genrikh Gasanov SUNK! Northern Fleet task forces must throttle back to conserve fuel (-35% speed).');
        if (s.typeId === 'ship-sverdlov') events.push('Gun cruiser Murmansk SUNK! East Iceland defenders spared 152mm naval gunfire bombardment.');
        if (s.typeId === 'ship-kiev') events.push('Aviation cruiser Kiev SUNK! 279th OKShAP Yak-38M Forger & Ka-27 fleet air wing eliminated.');
        if (s.typeId === 'ship-roro') events.push('Mobilized MMP Arctic Ro-Ro Inzhener Machulskiy SUNK! Heavy 2nd-echelon Motorized Rifle reinforcements lost at sea.');
      }
    }
    if (report.reconConfirmed) tf.spotted = true;
  }

  for (const fm of c.formations) {
    for (const u of fm.units) {
      if (!u.destroyed && killedSet.has(u.uid)) {
        u.destroyed = true;
        if (u.typeId.startsWith('sa-') || u.typeId.startsWith('ewr-') || u.typeId === 'zsu-23-4') samsKilled++;
        else vehiclesKilled++;
      }
    }
    // Check if player knocked out a Soviet-held East Iceland airfield!
    if (fm.kind === 'airfield' && fm.airfieldId) {
      const af = c.airfields.find((a) => a.id === fm.airfieldId);
      if (af && af.owner === 'soviet' && af.operational) {
        const runwayDead = fm.units.some((u) => u.typeId === 'runway' && u.destroyed);
        const infraDead = fm.units.filter((u) => u.typeId !== 'zsu-23-4' && u.destroyed).length;
        if (runwayDead || infraDead >= 2) {
          af.operational = false;
          airfieldsDisabledNow++;
          c.score.airfieldsDisabled++;
          events.push(`AIRFIELD NEUTRALIZED: ${af.name} (${af.id}) cratered & burning! Soviet MiG-29 / Su-27S / Su-25 forward operations shut down!`);
        }
      }
    }
  }

  const totalDestroyed = shipsKilled + samsKilled + vehiclesKilled;
  c.score.sortiesFlown++;
  c.score.shipsSunk += shipsKilled;
  c.score.samsDestroyed += samsKilled;
  c.score.vehiclesDestroyed += vehiclesKilled;
  if (report.kind === 'RECON' && report.reconConfirmed) c.score.reconMissions++;

  if (shipsKilled > 0) events.push(`TSR-2 anti-ship strike sank ${shipsKilled} Soviet vessel${shipsKilled > 1 ? 's' : ''}.`);
  if (samsKilled > 0) events.push(`TSR-2 SEAD strike destroyed ${samsKilled} Soviet SAM / radar unit${samsKilled > 1 ? 's' : ''}.`);
  if (vehiclesKilled > 0 && airfieldsDisabledNow === 0) events.push(`TSR-2 strike destroyed ${vehiclesKilled} Soviet ground / airhead target${vehiclesKilled > 1 ? 's' : ''}.`);

  // 2. TURN 1 → TURN 2 SURPRISE INVASION TWIST! The Soviet fleet DOES NOT TURN AROUND!
  let luckEvent: string | null = null;
  if (!c.hostilitiesOpen) {
    c.hostilitiesOpen = true;
    for (const tf of c.taskForces) tf.spotted = true;
    spawnVdvAirhead(c);
    if (report.reconConfirmed && !report.playerCrashed) {
      // Early photographic proof gives NATO defenders precious hours to prepare!
      for (const f of c.fronts) f.natoStrength = Math.min(115, f.natoStrength + 12);
      luckEvent = 'Your Turn 1 photo-recon imagery reached SACLANT two hours before the drop — NATO ground garrisons scrambled into defensive positions (+12 NATO readiness).';
    } else {
      // Unconfirmed recon or lost jet gives the Soviets total tactical surprise!
      for (const f of c.fronts) f.natoStrength = Math.max(55, f.natoStrength - 14);
      luckEvent = 'Without confirmed overflight imagery, Whitehall hesitated until VDV parachutes opened over Egilsstaðir — Soviet assault troops achieved complete tactical surprise (-14 NATO readiness).';
    }
    events.unshift(
      report.reconConfirmed
        ? 'SURPRISE INVASION! Your overflight confirmed loaded Soviet decks — and the fleet DID NOT TURN AROUND! At 12:00Z the Northern Fleet went WEAPONS FREE and Il-76MD transports dropped the 76th Guards VDV onto Egilsstaðir (BIEG)!'
        : 'SURPRISE INVASION! The Northern Fleet did NOT turn north — it broke EMCON, went WEAPONS FREE, and Il-76MD transports dropped the 76th Guards VDV onto Egilsstaðir (BIEG)! NATO declares War Warning!',
    );
  } else {
    // 2b. Wartime Luck & Friction Roll (seeded deterministic — real Cold War uncertainty!)
    const liraAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-balzam' && !s.destroyed));
    const north = c.fronts.find((f) => f.id === 'north')!;
    const south = c.fronts.find((f) => f.id === 'south')!;
    const roll = rng.next();
    if (liraAlive && roll < 0.22 * diff.lethalityScale) {
      north.natoStrength = Math.max(25, north.natoStrength - 7);
      luckEvent = 'BAD LUCK / SIGINT LEAK: Soviet Balzam AGI Lira intercepted NATO tactical radio nets, allowing Soviet artillery to bracket East Iceland defenders (-7 NATO strength).';
      events.push(luckEvent);
    } else if (roll < 0.44) {
      // Good NATO fortune: RN submarine ambush, weather break, or transatlantic surge
      const escortTarget = c.taskForces
        .flatMap((tf) => tf.ships)
        .find((s) => !s.destroyed && (s.typeId === 'ship-krivak' || s.typeId === 'ship-kashin' || s.typeId === 'ship-ropucha'));
      if (escortTarget && rng.chance(0.45 * diff.alliedSkill)) {
        escortTarget.destroyed = true;
        luckEvent = `FORTUNE OF WAR: Royal Navy submarine HMS Trafalgar penetrated the outer screen and torpedoed ${escortTarget.hullName ?? escortTarget.typeId}!`;
      } else {
        north.natoStrength = Math.min(110, north.natoStrength + 8);
        south.natoStrength = Math.min(110, south.natoStrength + 8);
        luckEvent = 'FORTUNE OF WAR: A North Atlantic gale disrupted Soviet replenishment while MAC C-141B Starlifters landed fresh anti-tank teams at Keflavík (+8 NATO strength).';
      }
      events.push(luckEvent);
    } else if (roll > 0.76) {
      // Unlucky Soviet break: fog masks movement or Backfire raid hits NATO supply lines
      if (north.active) north.progressPct = Math.min(96, north.progressPct + 4);
      north.natoStrength = Math.max(25, north.natoStrength - 6);
      luckEvent = 'BAD LUCK: Heavy coastal fog masked Soviet engineer movements while a Tu-22M3 Backfire raid forced NATO supply convoys off the Ring Road.';
      events.push(luckEvent);
    }
  }
  c.lastLuckNote = luckEvent;

  // 3. Advance Soviet Northern Fleet detachments westward toward East Iceland (slowed if fleet oiler sunk!)
  const oilerAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-chilikin' && !s.destroyed));
  const fuelSpeedScale = oilerAlive ? 1.0 : 0.65;
  for (const tf of c.taskForces) {
    if (liveCount(tf.ships) === 0) continue;
    if (tf.x > tf.destX) {
      const baseStepM = tf.role === 'amphibious' ? 76_000 : tf.role === 'kug' ? 74_000 : 66_000;
      tf.x = Math.max(tf.destX, tf.x - Math.round(baseStepM * fuelSpeedScale));
      tf.y += Math.round((tf.destY - tf.y) * 0.25);
    }
    // Amphibious landing when 37th Landing Ship Division (DESO) reaches East Iceland!
    if (tf.role === 'amphibious' && !tf.landed && tf.x <= tf.destX + 15_000) {
      const res = landAmphibiousForces(c, tf);
      if (res.lstCount > 0) {
        events.push(
          `AMPHIBIOUS LANDING: ${res.lstCount} Alligator/Ropucha LSTs put the 61st Naval Infantry Brigade ashore at Hornafjörður (BIHN)!` +
          `${res.murmanskSurvived ? ' Cruiser Murmansk pounded coastal defenders with 152mm fire.' : ''}` +
          `${res.roroSurvived ? ' MMP Ro-Ro Inzhener Machulskiy unloaded heavy T-72B reinforcements!' : ''}`,
        );
      } else {
        events.push('Soviet amphibious landing ABORTED — all 37th Division Alligator and Ropucha LSTs were sunk offshore!');
      }
    }
  }

  // 4. Advance ground battles along Northern & Southern Ring Roads (airhead air support boosts Soviet push!)
  const sovietAirCover = activeSovietAirhead(c) !== null;
  for (const front of c.fronts) {
    if (!front.active) continue;
    const sovietUnits = c.formations
      .filter((f) => f.faction === 'soviet' && f.frontId === front.id && f.kind !== 'airfield')
      .reduce((acc, f) => acc + liveCount(f.units), 0);
    if (sovietUnits > 0) {
      const airBonus = sovietAirCover ? 1.35 : 0.75;
      const push = Math.max(2, Math.round((sovietUnits * 0.52 * diff.lethalityScale * airBonus) - front.natoStrength * 0.03));
      front.progressPct = Math.min(100, front.progressPct + push);
      front.natoStrength = Math.max(20, front.natoStrength - Math.round(sovietUnits * (sovietAirCover ? 0.55 : 0.35)));
      const pos = frontPosition(front);
      for (const fm of c.formations) {
        if (fm.frontId === front.id && fm.kind === 'armour-column') {
          fm.x = pos.x;
          fm.y = pos.y;
        }
      }
      if (front.id === 'north' && front.progressPct >= 52) {
        const biar = c.airfields.find((a) => a.id === 'BIAR');
        if (biar && biar.owner !== 'soviet') { biar.owner = 'contested'; events.push('Heavy fighting on the approaches to Akureyri (BIAR)! TSR-2 CAS urgently requested.'); }
      }
      events.push(`${front.id === 'north' ? 'Northern' : 'Southern'} Front: Soviet armour pushing near ${pos.sectorName} (${front.progressPct}% to Keflavik${sovietAirCover ? ' — supported by East Iceland MiG-29/Su-25 airhead' : ' — NO tactical air cover!'}).`);
    } else {
      front.progressPct = Math.max(0, front.progressPct - 6);
      events.push(`${front.id === 'north' ? 'Northern' : 'Southern'} Front: Soviet armour shattered — NATO defenders counter-attacking east!`);
    }
  }

  // 5. Parallel Dynamic AI Air Operations (BAC Lightnings vs Bears, Atlantic Cargo, Airfield-gated Soviet Fighters)
  const bearKills = c.hostilitiesOpen && rng.chance(0.55 * diff.alliedSkill) ? (rng.chance(0.4) ? 2 : 1) : 0;
  if (bearKills > 0) {
    events.push(`RAF BAC Lightning F.6 QRA & USAF 57th FIS F-15Cs intercepted and downed ${bearKills} Soviet Tu-95RTs Bear${bearKills > 1 ? 's' : ''} off the coast.`);
  } else {
    events.push('RAF BAC Lightning F.6 QRA shadowed probing Soviet Tu-95RTs Bear-D maritime patrol flights over the GIUK Gap.');
  }
  const ah = activeSovietAirhead(c);
  if (ah) {
    events.push(`WARNING: Soviet ${ah.id} airhead is OPERATIONAL — forward-deployed MiG-29, Su-27S & Su-25 sorties are contesting Iceland airspace! Destroy ${ah.id} runway & fuel!`);
  } else if (c.hostilitiesOpen) {
    events.push('All Soviet East Iceland airheads are neutralized — Kola fighters (1,100 NM away) cannot reach Iceland airspace!');
  }
  events.push('MAC C-141B Starlifters and RAF VC10 transports arrived at Keflavik from the West with fresh Sea Eagle, ALARM, and Paveway II stocks.');

  // 6. Advance turn, 6-hour clock, weather, phase & win/loss checks
  const completedTurn = c.turn;
  const completedDay = c.day;
  c.turn++;
  c.day = Math.floor((c.turn - 1) / 4) + 1;
  c.timeOfDay = TOD_CYCLE[(c.turn - 1) % 4]!;
  c.weather = rollIcelandWeather(rng);
  c.phase = c.turn <= 2 ? 1 : c.turn <= 6 ? 2 : c.turn <= 11 ? 3 : 4;

  const sovietShipsLeft = c.taskForces.reduce((a, tf) => a + liveCount(tf.ships), 0);
  const sovietCombatGroundLeft = c.formations
    .filter((f) => f.faction === 'soviet' && f.kind !== 'airfield')
    .reduce((a, f) => a + liveCount(f.units), 0);
  const lstLeft = c.taskForces.find((t) => t.id === 'tf-deso')?.ships
    .filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length ?? 0;

  if (c.fronts.some((f) => f.progressPct >= 100)) {
    c.status = 'defeat';
    c.statusReason = 'Soviet ground forces overran Keflavik (BIKF). NATO has evacuated Iceland.';
  } else if ((c.turn >= 4 && lstLeft === 0 && sovietCombatGroundLeft === 0) || (sovietShipsLeft === 0 && sovietCombatGroundLeft === 0)) {
    c.status = 'victory';
    c.statusReason = 'The Soviet invasion of Iceland has been defeated! With East Iceland airheads neutralized and landing forces destroyed, the Northern Fleet withdrew east across the Norwegian Sea.';
  }

  const outcome: TurnDebrief['outcome'] = report.playerCrashed
    ? 'FAILED'
    : (report.kind === 'RECON' && report.reconConfirmed) || airfieldsDisabledNow > 0 || totalDestroyed >= 2
      ? 'SUCCESS'
      : totalDestroyed >= 1 || report.reconConfirmed
        ? 'PARTIAL'
        : 'FAILED';

  c.consecutiveFailures = outcome === 'FAILED' ? (c.consecutiveFailures ?? 0) + 1 : 0;

  const maxFront = Math.max(...c.fronts.map((f) => f.progressPct));
  const narrativeDispatch = c.status === 'victory'
    ? 'THE GIUK LINE HELD. With their East Iceland airheads cratered and amphibious lift broken, the Soviet Northern Fleet turned back into the Norwegian Sea. The Atlantic bridge to Europe remains open.'
    : c.status === 'defeat'
      ? 'EVACUATION OF ICELAND. Soviet armour has reached the outskirts of Keflavík. The last C-141B and VC10 transports lifted off through low cloud as RAF crews scuttled remaining hangars and withdrew toward Scotland.'
      : completedTurn === 1
        ? 'WAR IN THE NORTH ATLANTIC. The Northern Fleet did not turn north — this was never an exercise. VDV paratroopers now hold Egilsstaðir (BIEG), and the full weight of the 1986 Northern Fleet is bearing down on East Iceland.'
        : maxFront >= 75
          ? 'EVACUATION CONTINGENCY ACTIVE. Soviet spearheads are closing on Reykjavík and Keflavík. SACLANT has placed MAC transport wings on evacuation standby — every TSR-2 strike now stands between Iceland and collapse.'
          : outcome === 'FAILED'
            ? 'THE INITIATIVE SLIPS EAST. With our last sortie coming up short against fierce Soviet defenses, Red Army columns and warships pressed forward unchecked. Keflavík command is counting on your next strike to stem the tide.'
            : airfieldsDisabledNow > 0
              ? 'SKIES CLEARED OVER EAST ICELAND. Cratering the Soviet forward airhead has cut off MiG-29 and Su-27 operations — Kola is 1,100 NM away, leaving Soviet ground forces exposed to low-level TSR-2 interdiction.'
              : 'THE BATTLE CONTINUES. Every sunken hull and shattered column buys precious hours for NATO defenders along Iceland\'s Ring Road and keeps the Atlantic lifeline open.';

  const debrief: TurnDebrief = {
    turnCompleted: completedTurn,
    day: completedDay,
    missionTitle: report.missionId,
    outcome,
    playerSummary: report.playerCrashed
      ? 'Your TSR-2 GR.2 was lost on sortie. Reserve airframe assigned for next turn.'
      : report.kind === 'RECON' && report.reconConfirmed
        ? `Cold War shadowing overflight complete${report.landedAtAirfield ? ` (recovered at ${report.landedAtAirfield})` : ''}! Your imagery proved the Northern Fleet is carrying loaded invasion units — and they DID NOT turn around!`
        : `Sortie complete${report.landedAtAirfield ? ` (landed at ${report.landedAtAirfield})` : ''}: ${shipsKilled} ships, ${samsKilled} SAM/radars, ${vehiclesKilled} ground/airfield targets destroyed.`,
    narrativeDispatch,
    luckEvent,
    destroyedCount: totalDestroyed,
    theaterEvents: events,
  };
  c.lastDebrief = debrief;
  c.history = [`Day ${completedDay} T${completedTurn}: ${events[0] ?? debrief.playerSummary}`, ...c.history].slice(0, 14);
  return c;
}

export function loadSavedCampaign(): CampaignState | null {
  try {
    const raw = localStorage.getItem(CAMPAIGN_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as CampaignState;
    return parsed && parsed.version === 3 ? parsed : null;
  } catch {
    return null;
  }
}

export function saveCampaign(c: CampaignState): void {
  try {
    localStorage.setItem(CAMPAIGN_STORAGE_KEY, JSON.stringify(c));
  } catch {
    /* ignore storage errors in private windows */
  }
}

export function clearSavedCampaign(): void {
  try {
    localStorage.removeItem(CAMPAIGN_STORAGE_KEY);
  } catch {
    /* ignore */
  }
}
