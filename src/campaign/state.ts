import { marchOffsets, roadPace, roadWords } from './roadMarch';
import { firstLight, sovietPace } from './daylight';
import { MARCH_1986_SEASON, Rng, routeAdvanceBearing } from '../sim';
import { zuluToLocalSolarHour } from '../sim/timeOfDay';
import { batteryUnits } from './samSites';
import { campaignTempoById, difficultyById, type CampaignTempoId, type DifficultyId } from './theater';
import { createOsloNatoSamFormations, createOsloShipManifests, OSLO_EAST_E6_ROUTE, OSLO_WEST_E18_ROUTE, buildCarryoverPilotRoster, createOsloAirfields, createOsloNatoAirInventory, createOsloSovietAirInventory, createOsloTaskForces } from './osloTheater';
import { createWesternNatoSamFormations, ensureWesternNatoSamDefenses } from './capZones';
import { heldCrossing, supplyRoadCut } from './bridges';
import { garrisonsAirfield } from './endings';
import { columnLoads, convoyEtaHour, convoyTransports, createNatoConvoys, createSupply, drawTrucks, isSupplyTruck, landStores, liveTrucks, loadLandingStores, reliefHour, supplyReport, TRUCKS_PER_CONVOY } from './supply';
import { theaterPackById } from './theaterPacks';
import { refreshCampaignWeather } from './campaignWeather';
import {
  EAST_COAST_X_M, ENVELOPE_200NM_X_M, LANDING_SHIP_IDS, NORTH_ROUTE, SOUTH_ROUTE, TERRITORIAL_12NM_M, routeLengthKm,
  type AirfieldStatus, type AirheadStage, type CampaignClockInfo, type CampaignState, type EmbarkedCargoUnit,
  type GroundFormation, type GroundFront, type NavalTaskForce, type OrdnanceDepot, type PersistentUnit,
  type PilotRecord, type SovietAirInventory, type SovietAirTypeId, type SovietAirWingEntry, type NatoAirInventory,
  type TheaterPackId,
} from './types';

// Campaign OOB initialization, accounting, clock/weather helpers, airhead staging, and amphibious offloads.


/** What NATO has: ten Lightnings, one E-3A on station from Greenland, and the airlift that supplies the island. */
export function createInitialNatoAirInventory(): NatoAirInventory {
  const entry = (name: string, n: number) => ({ name, initial: n, available: n, lost: 0 });
  return {
    'lightning-f6': entry('RAF Lightning F.6', 10),
    'e-3a': entry('E-3A Sentry', 1),
    'c-141b': entry('C-141B StarLifter', 4),
    'c-130h': entry('C-130H Hercules', 4),
    'vc10-c1': entry('VC10 C.1', 3),
  };
}

/** Flat map of NATO aircraft still on strength, by type id (passed to aiTraffic.ts). */
export function natoAirLiveCounts(c: CampaignState): Record<string, number> {
  const inv = c.natoAir ?? createInitialNatoAirInventory();
  return Object.fromEntries(Object.entries(inv).map(([id, e]) => [id, e.available]));
}

/** A wingman flies only if there is a second jet for him and a crew to put in it. */
export function squadronCanFlyWingman(c: CampaignState): boolean {
  return c.squadron.airframesAvailable >= 2 && (c.squadron.roster?.some((p) => !p.isPlayer && p.status === 'active') ?? true);
}

export function createInitialOrdnanceDepot(): OrdnanceDepot {
  return {
    seaEagle: 24,
    alarm: 24,
    paveway: 24,
    maverick: 48,
    bl755: 48,
    jp233: 12,
    mc1000: 64,
    skyflash: 24,
    aim9l: 36,
    redTop: 18,
  };
}

/** Everything the Iceland squadrons will have for the whole war: they were filled up before it began. */
export function createWarStock(): OrdnanceDepot {
  return { seaEagle: 72, alarm: 72, paveway: 96, maverick: 144, bl755: 144, jp233: 36, mc1000: 192, skyflash: 96, aim9l: 144, redTop: 40 };
}

/** Convert continuous `elapsedHours` (from 14 MAR 1986 06:00Z) into date, Zulu clock, day, and local solar lighting.
 * Pass `lonDeg` (degrees east, e.g. +56 for Hormuz or -58 for Falklands) to derive lighting from local solar time rather than raw Zulu. */
export function formatCampaignClock(
  elapsedHours: number,
  lonDeg = 0,
  opts?: { startDayOfMonth?: number; monthLabel?: string; year?: number },
): CampaignClockInfo {
  const minutes = Math.max(0, Math.round(elapsedHours * 60));
  const hTotal = Math.floor(minutes / 60);
  const startHour = 6; // 06:00Z on campaign start day
  const absHours = startHour + hTotal;
  const dayOffset = Math.floor(absHours / 24);
  const hourOfDay = absHours % 24;
  const day = dayOffset + 1;
  const startDom = opts?.startDayOfMonth ?? MARCH_1986_SEASON.startDayOfMonth;
  const monthLbl = opts?.monthLabel ?? MARCH_1986_SEASON.monthLabel;
  const yr = opts?.year ?? MARCH_1986_SEASON.year;
  const calDay = startDom + dayOffset;
  const dateLabel = calDay <= 31
    ? `${calDay} ${monthLbl} ${yr}`
    : `${calDay - 31} APR ${yr}`;
  const zuluTime = `${String(hourOfDay).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}Z`;
  const solarHour = lonDeg === 0 ? hourOfDay : zuluToLocalSolarHour(hourOfDay, lonDeg);
  // Classify daylight phase by local solar hour (at lonDeg = 0 preserves exact Iceland 1986 Zulu lighting)
  const timeOfDay: CampaignState['timeOfDay'] =
    solarHour >= 6 && solarHour < 8 ? 'dawn'
      : solarHour >= 8 && solarHour < 13 ? 'morning'
        : solarHour >= 13 && solarHour < 17 ? 'afternoon'
          : 'dusk';
  return {
    day,
    dateLabel,
    zuluTime,
    timeOfDay,
    full: `${dateLabel} · ${zuluTime} (T+${hTotal}h)`,
  };
}

/** Format campaign clock using the active theater pack's start day and local solar longitude. */
export function formatCampaignClockForState(c: Pick<CampaignState, 'elapsedHours' | 'packId'>): CampaignClockInfo {
  const pack = theaterPackById(c.packId);
  return formatCampaignClock(c.elapsedHours, pack.solarLonDeg, { startDayOfMonth: pack.startDayOfMonth });
}

function withWeather(c: CampaignState): CampaignState {
  refreshCampaignWeather(c);
  return c;
}

/** Interpolate (x, y) along a ground front's route by cumulative road arc-length for progressPct in 0..100. */
/** Load the ships and set up both sides' supply on a new campaign. */
function withSupply(c: CampaignState): CampaignState {
  c.supply = createSupply(c);
  c.natoConvoys = createNatoConvoys(c);
  loadLandingStores(c);
  c.intel = {};
  return withWeather(c);
}

export function frontPosition(f: Omit<GroundFront, 'route'> & { route: ReadonlyArray<{ name: string; x: number; y: number }> }): { x: number; y: number; sectorName: string } {
  const route = f.route;
  if (route.length === 0) return { x: 0, y: 0, sectorName: '' };
  if (route.length === 1) return { x: route[0]!.x, y: route[0]!.y, sectorName: route[0]!.name };
  const pct = Math.max(0, Math.min(100, f.progressPct));
  let total = 0;
  const segLens: number[] = [];
  for (let i = 1; i < route.length; i++) {
    const d = Math.hypot(route[i]!.x - route[i - 1]!.x, route[i]!.y - route[i - 1]!.y);
    segLens.push(d);
    total += d;
  }
  if (total <= 1e-3) {
    const p = route[0]!;
    return { x: p.x, y: p.y, sectorName: p.name };
  }
  const targetDist = (pct / 100) * total;
  let acc = 0;
  for (let i = 0; i < segLens.length; i++) {
    const len = segLens[i]!;
    if (acc + len >= targetDist || i === segLens.length - 1) {
      const a = route[i]!;
      const b = route[i + 1]!;
      const t = len > 1e-3 ? Math.max(0, Math.min(1, (targetDist - acc) / len)) : 0;
      return {
        x: Math.round(a.x + (b.x - a.x) * t),
        y: Math.round(a.y + (b.y - a.y) * t),
        sectorName: t < 0.5 ? a.name : b.name,
      };
    }
    acc += len;
  }
  const last = route[route.length - 1]!;
  return { x: last.x, y: last.y, sectorName: last.name };
}

/** Progress percentage (0..100) along a route corresponding to the point closest to `(x, y)`. */
export function routeProgressPctNear(route: ReadonlyArray<{ x: number; y: number }>, x: number, y: number): number {
  if (route.length < 2) return 0;
  let total = 0;
  const cum: number[] = [0];
  for (let i = 1; i < route.length; i++) {
    total += Math.hypot(route[i]!.x - route[i - 1]!.x, route[i]!.y - route[i - 1]!.y);
    cum.push(total);
  }
  if (total <= 1e-3) return 0;
  let bestIdx = 0;
  let bestD = Infinity;
  for (let i = 0; i < route.length; i++) {
    const d = Math.hypot(route[i]!.x - x, route[i]!.y - y);
    if (d < bestD) {
      bestD = d;
      bestIdx = i;
    }
  }
  return Math.round((cum[bestIdx]! / total) * 100);
}

/** Distance in km from a front's spearhead to Reykjavík City (BIRK). */
export function frontDistanceToReykjavikKm(f: GroundFront): number {
  const p = frontPosition(f);
  return Math.round(Math.hypot(p.x - 32_536, p.y - 16_257) / 1000);
}

/** Distance in km from a front's spearhead to the active theater pack's capital city. */
export function frontDistanceToCapitalKm(f: GroundFront, packId?: TheaterPackId): number {
  const pack = theaterPackById(packId);
  const p = frontPosition(f);
  return Math.round(Math.hypot(p.x - pack.capitalX, p.y - pack.capitalY) / 1000);
}

/** True if Soviet aviation cruiser Kiev is still combat-effective (afloat and NOT burning/withdrawing). */
export function isKievAlive(c: CampaignState): boolean {
  return c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-kiev' && !s.destroyed && !s.withdrawing && !s.burning));
}

/** Any operational Soviet-held airfield (supports VTA Il-76MD/An-22 supply flights when seized, plus tactical air at supplying/fighter-ops). */
export function activeSovietAirhead(c: CampaignState): AirfieldStatus | null {
  return c.airfields.find((a) => a.owner === 'soviet' && a.operational) ?? null;
}

/** Soviet airhead actively launching staged tactical fighters/CAS (only after supplying/fighter-ops clock milestones!). */
export function activeSovietFighterAirhead(c: CampaignState): AirfieldStatus | null {
  return (
    c.airfields.find((a) => a.owner === 'soviet' && a.operational && a.airheadStage === 'fighter-ops')
    ?? c.airfields.find((a) => a.owner === 'soviet' && a.operational && a.airheadStage === 'supplying')
    ?? null
  );
}

/** All currently NATO-controlled airfields safe for emergency diversion & recovery. */
export function friendlyNatoAirfields(c: CampaignState): AirfieldStatus[] {
  return c.airfields.filter((a) => a.owner === 'nato');
}

/** Construct initial Day 1 1986 Soviet Air & Naval Aviation inventory (carrier, Kola, VTA, plus 0 forward-staged until airheads stage). */
export function createInitialSovietAirInventory(): SovietAirInventory {
  const mk = (
    id: SovietAirTypeId,
    label: string,
    group: SovietAirWingEntry['group'],
    base: string,
    initial: number,
  ): SovietAirWingEntry => ({
    id, label, group, base, committed: initial, available: initial, lost: 0,
  });
  return {
    'yak-38': mk('yak-38', 'Yak-38M Forger-A', 'kiev', 'TAKR Kiev (279th OKShAP)', 12),
    'ka-27': mk('ka-27', 'Ka-27PL/RLD Helix', 'kiev', 'TAKR Kiev (830th OKPLVP)', 14),
    'tu-95': mk('tu-95', 'Tu-95RTs Bear-D', 'kola', 'Fedotovo / Kola AV-MF', 4),
    'tu-22m3': mk('tu-22m3', 'Tu-22M3 Backfire-C', 'kola', '57th MRAD, Baltic Fleet detachment', 8),
    'tu-16k': mk('tu-16k', 'Tu-16K/P Badger-H', 'kola', 'Severomorsk-1 / 987th MRAP', 4),
    'a-50': mk('a-50', 'A-50 Mainstay AEW', 'kola', 'Monchegorsk / 144th ODRLO', 2),
    'il-76md': mk('il-76md', 'Il-76MD Candid', 'vta', 'Pskov / 334th VTAP', 6),
    'an-22': mk('an-22', 'An-22 Antei', 'vta', 'Migalovo / 8th VTAP', 3),
    'an-12': mk('an-12', 'An-12BP Cub', 'vta', 'Kola Tactical VTA', 6),
    'su-25': mk('su-25', 'Su-25 Frogfoot', 'airhead', 'Forward Iceland Airhead', 0),
    'mi-24v': mk('mi-24v', 'Mi-24V Hind-E', 'airhead', 'Forward Iceland Airhead', 0),
    'mig-23mld': mk('mig-23mld', 'MiG-23MLD Flogger-K', 'airhead', 'Forward Iceland Airhead', 0),
    'mig-29': mk('mig-29', 'MiG-29 Fulcrum-A', 'airhead', 'Forward Iceland Airhead', 0),
    'su-27s': mk('su-27s', 'Su-27S Flanker-B', 'airhead', 'Forward Iceland Airhead', 0),
    'mig-31': mk('mig-31', 'MiG-31 Foxhound', 'airhead', 'Akureyri (BIAR) Airhead', 0),
  };
}

/** Human-readable readiness band for player crew fatigue percentage. */
export function fatigueLabel(pct: number): 'FRESH' | 'ALERT' | 'TIRED' | 'EXHAUSTED' {
  if (pct >= 85) return 'EXHAUSTED';
  if (pct >= 60) return 'TIRED';
  if (pct >= 35) return 'ALERT';
  return 'FRESH';
}

/** What each ship of the Iceland landing carries: the 61st Naval Infantry Brigade, then part of the 131st Motor Rifle Division. */
export function createDefaultShipManifests(): Record<string, EmbarkedCargoUnit[]> {
  return {
    'deso-tortsev': [
      { uid: 'amp-inf-1', typeId: 'naval-infantry', label: '61st Naval Inf. Platoon', wave: 1 },
      { uid: 'amp-pt76-1', typeId: 'pt-76', label: 'PT-76B Amphibious Tank', wave: 1 },
      { uid: 'amp-btr-1', typeId: 'btr-60pb', label: 'BTR-60PB APC', wave: 1 },
      { uid: 'amp-fuel-1', typeId: 'kamaz-fuel', label: 'KamAZ-4310 POL Bowzer', wave: 1 },
      { uid: 'amp-w2-1', typeId: 'naval-infantry', label: '2nd Echelon Naval Inf.', wave: 2 },
    ],
    'deso-ilyichev': [
      { uid: 'amp-pt76-2', typeId: 'pt-76', label: 'PT-76B Amphibious Tank', wave: 1 },
      { uid: 'amp-mtlb-1', typeId: 'mt-lb', label: 'MT-LB Command Tractor', wave: 1 },
      { uid: 'amp-bm21-1', typeId: 'bm-21', label: 'BM-21 Grad MRL', wave: 1 },
      { uid: 'amp-zsu-1', typeId: 'zsu-23-4', label: 'ZSU-23-4 Shilka SPAAG', wave: 1 },
      { uid: 'amp-w2-2', typeId: 'btr-60pb', label: 'BTR-60PB APC', wave: 2 },
    ],
    'deso-gornyak': [
      { uid: 'amp-t55-1', typeId: 't-55a', label: 'T-55A Tank', wave: 1 },
      { uid: 'amp-btr-2', typeId: 'btr-60pb', label: 'BTR-60PB APC', wave: 1 },
      { uid: 'amp-sa13-2', typeId: 'sa-13-telar', label: 'SA-13 Gopher IR-SAM', wave: 1 },
      { uid: 'amp-w3-1', typeId: 'btr-60pb', label: 'BTR-60PB APC', wave: 3 },
    ],
    'deso-pobedonosets': [
      { uid: 'amp-spg-1', typeId: 'spg-2s1', label: '2S1 Gvozdika 122mm SPG', wave: 1 },
      { uid: 'amp-btr-3', typeId: 'btr-60pb', label: 'BTR-60PB APC', wave: 1 },
      { uid: 'amp-w2-3', typeId: 'pt-76', label: 'PT-76B Recon Tank', wave: 2 },
    ],
    'deso-otrakovskiy': [
      { uid: 'amp-t55-2', typeId: 't-55a', label: 'T-55A Tank', wave: 1 },
      { uid: 'amp-sa13-1', typeId: 'sa-13-telar', label: 'SA-13 Gopher IR-SAM', wave: 1 },
      { uid: 'amp-w3-2', typeId: 'naval-infantry', label: '3rd Echelon Naval Inf.', wave: 3 },
    ],
    'deso-kondopoga': [
      { uid: 'amp-inf-2', typeId: 'naval-infantry', label: 'Air-Landing Battalion Platoon', wave: 1 },
      { uid: 'amp-pt76-3', typeId: 'pt-76', label: 'PT-76B Assault Tank', wave: 1 },
    ],
    'deso-kotlas': [
      { uid: 'amp-btr-4', typeId: 'btr-60pb', label: 'BTR-60PB APC', wave: 1 },
    ],
    'deso-ondatra-1': [
      { uid: 'amp-w2-4', typeId: 'ural-4320', label: 'Ural-4320 Munitions Truck', wave: 2 },
    ],
    'deso-ondatra-2': [
      { uid: 'amp-w3-3', typeId: 'kamaz-fuel', label: 'KamAZ-4310 Reserve Fuel', wave: 3 },
    ],
    // Follow-on from the 131st Motor Rifle Division (Pechenga), which had T-55s, MT-LBs and an SA-8 regiment, and no newer tanks.
    'deso-roro': [
      { uid: 'amp-mrd-t55-1', typeId: 't-55a', label: 'T-55A Tank (131st MRD)', wave: 2 },
      { uid: 'amp-mrd-t55-2', typeId: 't-55a', label: 'T-55A Tank (131st MRD)', wave: 2 },
      { uid: 'amp-mrd-sa8-1', typeId: 'sa-8-telar', label: 'SA-8B Gecko TELAR (131st MRD)', wave: 2 },
      { uid: 'amp-mrd-sa8-2', typeId: 'sa-8-telar', label: 'SA-8B Gecko TELAR (131st MRD)', wave: 2 },
      { uid: 'amp-mrd-t55-3', typeId: 't-55a', label: 'T-55A Tank (131st MRD)', wave: 3 },
      { uid: 'amp-mrd-t55-4', typeId: 't-55a', label: 'T-55A Tank (131st MRD)', wave: 3 },
      { uid: 'amp-mrd-sa8-3', typeId: 'sa-8-telar', label: 'SA-8B Gecko TELAR (131st MRD)', wave: 3 },
    ],
  };
}

/**
 * Shallow copy for writing to storage, without the front route points. They are map data, about three
 * quarters of a save's size, and `ensureCampaignAccounting` puts them back on load.
 */
export function withoutRoutePoints(c: CampaignState): CampaignState {
  return { ...c, fronts: c.fronts.map((f) => ({ ...f, route: [] })) };
}

/** Ensure any loaded/legacy CampaignState has valid persistent Soviet air accounting and NATO readiness fields. */
export function ensureCampaignAccounting(c: CampaignState): CampaignState {
  const pack = theaterPackById(c.packId);
  if (!c.sovietAir) {
    c.sovietAir = pack.id === 'oslo-1986' ? createOsloSovietAirInventory() : createInitialSovietAirInventory();
    if (!isKievAlive(c) && pack.isIceland) {
      c.sovietAir['yak-38'].lost += c.sovietAir['yak-38'].available;
      c.sovietAir['yak-38'].available = 0;
      c.sovietAir['yak-38'].base = 'TAKR Kiev (SUNK)';
      c.sovietAir['ka-27'].lost += c.sovietAir['ka-27'].available;
      c.sovietAir['ka-27'].available = 0;
      c.sovietAir['ka-27'].base = 'TAKR Kiev (SUNK)';
    }
    for (const af of c.airfields) {
      if (af.owner === 'soviet' && af.operational) {
        if (af.airheadStage === 'supplying') stageAirheadAircraft(c, af.id, 'supplying');
        else if (af.airheadStage === 'fighter-ops') {
          stageAirheadAircraft(c, af.id, 'supplying');
          stageAirheadAircraft(c, af.id, 'fighter-ops');
        }
      }
    }
  }
  if (!c.sovietAir['a-50']) {
    c.sovietAir['a-50'] = createInitialSovietAirInventory()['a-50'];
  }
  if (!c.natoAir) {
    c.natoAir = pack.id === 'oslo-1986' ? createOsloNatoAirInventory() : createInitialNatoAirInventory();
  }
  if (!c.ordnanceDepot) {
    c.ordnanceDepot = createInitialOrdnanceDepot();
  }
  if (!c.squadron.roster || c.squadron.roster.length === 0) {
    c.squadron.roster = createInitialPilotRoster();
  }
  if (!Array.isArray(c.squadron.maintenanceQueue)) {
    c.squadron.maintenanceQueue = [];
  }
  if (typeof c.squadron.fatiguePct !== 'number' || !Number.isFinite(c.squadron.fatiguePct)) {
    c.squadron.fatiguePct = 0;
  }
  if (typeof c.squadron.consecutiveSorties !== 'number' || !Number.isFinite(c.squadron.consecutiveSorties)) {
    c.squadron.consecutiveSorties = 0;
  }
  if (typeof c.natoReliefEtaHour !== 'number' || !Number.isFinite(c.natoReliefEtaHour)) {
    c.natoReliefEtaHour = 48;
  }
  if (!c.campaignTempo) {
    c.campaignTempo = 'standard';
  }

  // Iceland fronts always follow the game's current Route 1 polylines: saves leave the points out
  // (see withoutRoutePoints), and older saves carry an earlier, coarser version of the road.
  if (pack.isIceland) {
    for (const f of c.fronts) f.route = f.id === 'north' ? NORTH_ROUTE : SOUTH_ROUTE;
  } else {
    for (const f of c.fronts) {
      if (f.route.length === 0) {
        f.route = f.id === 'north' ? OSLO_EAST_E6_ROUTE : OSLO_WEST_E18_ROUTE;
      }
    }
  }

  // Migrate legacy water/cliff Iceland airfield & SAM/formation coordinates cleanly
  if (pack.isIceland) {
    const biis = c.airfields.find((a) => a.id === 'BIIS');
    if (biis && biis.x === -24_000 && biis.y === 230_000) {
      biis.x = -23_999;
      biis.y = 231_235;
    }
  }
  for (const af of c.airfields) {
    if (af.siegeHoursLeft === undefined) af.siegeHoursLeft = null;
    if (af.siegeAttackerFront === undefined) af.siegeAttackerFront = null;
    if (af.siegeAttackerFaction === undefined) af.siegeAttackerFaction = af.owner === 'contested' ? 'soviet' : null;
  }
  if (pack.isIceland) {
    const migCoords: Record<string, { oldX: number; oldY: number; x: number; y: number }> = {
      'nato-sam-bikf': { oldX: 5_800, oldY: 2_600, x: 4_500, y: -5_500 },
      'nato-sam-birk': { oldX: 38_400, oldY: 18_200, x: 38_900, y: 20_700 },
      'nato-sam-biar': { oldX: 213_200, oldY: 191_800, x: 209_964, y: 189_814 },
      'nato-sam-bihn': { oldX: 368_000, oldY: 42_000, x: 368_500, y: 50_500 },
      'amp-east-sa6': { oldX: 362_000, oldY: 58_000, x: 358_404, y: 52_334 },
    };
    for (const fm of c.formations) {
      const m = migCoords[fm.id];
      if (m && fm.x === m.oldX && fm.y === m.oldY) {
        fm.x = m.x;
        fm.y = m.y;
      }
    }
  }

  // Backfill ship speeds & per-ship embarked manifests on legacy saves
  const manifests = c.packId === 'oslo-1986' ? createOsloShipManifests() : createDefaultShipManifests();
  for (const tf of c.taskForces) {
    if (tf.speedKt === undefined) {
      tf.speedKt = tf.role === 'amphibious' ? 16 : 18;
    }
    if (tf.id === 'tf-deso') {
      for (const s of tf.ships) {
        if (!s.destroyed && s.embarkedUnits === undefined) {
          const base = manifests[s.uid] ?? [];
          s.embarkedUnits = base
            .filter((u) => u.wave > tf.offloadWaves)
            .map((u) => ({ ...u }));
          s.offloadedUnitsCount = base.filter((u) => u.wave <= tf.offloadWaves).length;
        }
      }
    }
  }

  // Saves from before supplies were counted.
  if (!c.supply) {
    c.supply = createSupply(c);
    if (c.fronts.some((f) => f.id === 'south' && f.active)) { c.supply.ashoreLoads = 14; c.supply.truckPool = 8; }
    loadLandingStores(c);
    if (!pack.timedDeliveries) {
      const full = createWarStock();
      for (const k of Object.keys(full) as Array<keyof OrdnanceDepot>) c.ordnanceDepot[k] = Math.max(c.ordnanceDepot[k] ?? 0, full[k] ?? 0);
    }
  }
  if (!c.natoConvoys) {
    c.natoConvoys = createNatoConvoys(c);
    for (const v of c.natoConvoys) v.landed = c.natoReliefArrived && c.elapsedHours >= convoyEtaHour(c, v);
  }

  ensureWesternNatoSamDefenses(c);
  if (c.natoReliefArrived && !c.formations.some((f) => f.id.startsWith('nato-relief-'))) {
    spawnNatoReliefFormations(c);
  }
  for (const fm of c.formations) {
    if (fm.kind !== 'armour-column') continue;
    const front = c.fronts.find((fr) => fr.id === fm.frontId);
    if (!front) continue;
    if (fm.routeProgressPct === undefined) {
      fm.routeProgressPct = fm.faction === 'nato'
        ? (fm.x !== 0 || fm.y !== 0 ? routeProgressPctNear(front.route, fm.x, fm.y) : Math.min(99.5, Math.max(98.5, front.progressPct + 0.6)))
        : front.progressPct;
    }
  }
  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
  return c;
}

/**
 * Align a ground column's units strictly along a Route 1 polyline at `anchorPct`, spacing live units
 * `spacingM` apart trailing behind the lead in `direction` (+1 = west toward Reykjavík, -1 = east from Reykjavík).
 */
export function alignColumnAlongRoute(
  fm: GroundFormation,
  route: ReadonlyArray<{ name: string; x: number; y: number }>,
  anchorPct: number,
  direction: 1 | -1,
  spacingM = 46,
): void {
  const clampedPct = Math.max(0, Math.min(100, anchorPct));
  fm.routeProgressPct = clampedPct;
  const anchor = frontPosition({ id: fm.frontId, name: '', progressPct: clampedPct, route, natoStrength: 0, active: true });
  fm.x = anchor.x;
  fm.y = anchor.y;
  const totalM = Math.max(1000, routeLengthKm(route) * 1000);
  let liveIdx = 0;
  // A Soviet column is strung out in groups. Near its start it is still forming up.
  const march = direction === 1 ? marchOffsets(fm.units) : null;
  const longestM = march ? Math.max(1, ...march.values()) : 1;
  const squeeze = Math.min(1, ((clampedPct / 100) * totalM) / longestM);
  for (const u of fm.units) {
    if (u.destroyed) continue;
    const behindM = march ? (march.get(u.uid) ?? 0) * squeeze : liveIdx * spacingM;
    const unitPct = u.brokenDown?.atPct ?? Math.max(0, Math.min(100, clampedPct - direction * (behindM / totalM) * 100));
    const p = frontPosition({ id: fm.frontId, name: '', progressPct: unitPct, route, natoStrength: 0, active: true });
    u.dx = Math.round(p.x - anchor.x);
    u.dy = Math.round(p.y - anchor.y);
    const dir = routeAdvanceBearing(p.x, p.y, route, direction === -1);
    u.headingDeg = Math.round(((dir.headingRad * 180) / Math.PI + 360) % 360);
    liveIdx++;
  }
}

const QUEUE_SPACING_M = 24;
/** The most a column covers in three hours of daylight on a gravel road: 18 km/h. */
const DAY_MARCH_KM = 54;

/** Put the vehicles that wait at a dropped bridge at its bank instead of with the column that `alignColumnAlongRoute` strung out behind the front. */
export function placeUnitsHeldAtBridges(c: CampaignState): void {
  for (const front of c.fronts) {
    const queued = new Map<string, number>();
    for (const fm of c.formations) {
      if (fm.faction !== 'soviet' || fm.kind !== 'armour-column' || fm.frontId !== front.id) continue;
      for (const u of fm.units) {
        const x = u.destroyed ? null : heldCrossing(c, front.id, u);
        if (!x) continue;
        const n = queued.get(x.site.id) ?? 0;
        queued.set(x.site.id, n + 1);
        const totalM = Math.max(1000, routeLengthKm(front.route) * 1000);
        // Nose to tail and two abreast.
        const p = frontPosition({ ...front, progressPct: x.eastBankPct - ((Math.floor(n / 2) * QUEUE_SPACING_M) / totalM) * 100 });
        u.dx = Math.round(p.x - fm.x);
        u.dy = Math.round(p.y - fm.y);
        u.headingDeg = Math.round(((routeAdvanceBearing(p.x, p.y, front.route).headingRad * 180) / Math.PI + 360) % 360);
      }
    }
  }
}

/**
 * Check whether live NATO ground columns have physically closed to contact distance (<= 18 km)
 * with the Soviet spearhead along a Route 1 axis.
 */
export function isNatoInContactWithFront(
  c: CampaignState,
  front: GroundFront,
): { inContact: boolean; gapKm: number; natoPct: number | null; hasExplicitColumn: boolean } {
  const liveNatoCols = c.formations.filter(
    (f) => f.faction === 'nato' && f.kind === 'armour-column' && f.frontId === front.id && liveCount(f.units) > 0,
  );
  if (liveNatoCols.length === 0) {
    return {
      inContact: c.natoReliefArrived && front.natoStrength > 0,
      gapKm: 0,
      natoPct: null,
      hasExplicitColumn: false,
    };
  }
  let eastmostPct = 100;
  for (const fm of liveNatoCols) {
    const p = fm.routeProgressPct ?? routeProgressPctNear(front.route, fm.x, fm.y);
    if (p < eastmostPct) eastmostPct = p;
  }
  const totalKm = Math.max(120, routeLengthKm(front.route));
  const gapKm = (Math.abs(eastmostPct - front.progressPct) / 100) * totalKm;
  return {
    inContact: gapKm <= 18,
    gapKm,
    natoPct: eastmostPct,
    hasExplicitColumn: true,
  };
}

/** What came ashore of a brigade's vehicles, with their place in the list: each transport carries two of every column's. */
function landedCargo(c: CampaignState, convoy: 1 | 2, specs: Array<[string, string]>): Array<[string, string, number]> {
  const all = specs.map(([typeId, name], i): [string, string, number] => [typeId, name, i]);
  const ships = c.natoConvoys?.find((v) => v.id === `nato-convoy-${convoy}`)?.ships.filter((s) => s.typeId === 'ship-nato-transport');
  return ships ? all.filter(([, , i]) => !ships[Math.floor(i / 2)]?.destroyed) : all;
}

/**
 * Spawn or align persistent Royal Marine / USMC relief columns departing Reykjavík Port east along Route 1
 * once NATO relief arrives (T+48h+). Strictly gated by `c.natoReliefArrived` (ADR-011).
 */
export function spawnNatoReliefFormations(c: CampaignState, reinforceWave = false): void {
  if (!c.natoReliefArrived) return;
  for (const front of c.fronts) {
    if (!front.active) continue;
    const id = `nato-relief-${front.id}`;
    const existing = c.formations.find((f) => f.id === id);

    const extras = landedCargo(c, 2, [
      ['lav-25', 'NATO 2nd Brigade LAV-25'],
      ['scorpion', 'NATO 2nd Brigade Scorpion'],
      ['m109', 'NATO 2nd Brigade M109 Howitzer'],
      ['m35-truck', 'NATO 2nd Brigade Ammo Truck'],
    ]);

    if (!existing) {
      const startPct = Math.min(99.5, Math.max(98.5, front.progressPct + 0.6));
      const specs: Array<[string, string]> = front.id === 'north'
        ? [
            ['scorpion', 'RM CVR(T) Scorpion #1'],
            ['scorpion', 'RM CVR(T) Scorpion #2'],
            ['lav-25', 'USMC LAV-25 Recon #1'],
            ['lav-25', 'USMC LAV-25 Recon #2'],
            ['m113', 'USMC M901 TOW ATGM Carrier'],
            ['m109', 'NATO M109A2 155mm SP Howitzer'],
            ['m163-vads', 'NATO M163 VADS 20mm SPAAG'],
            ['m35-truck', 'Marine Resupply Truck'],
          ]
        : [
            ['lav-25', 'USMC LAV-25 Assault #1'],
            ['lav-25', 'USMC LAV-25 Assault #2'],
            ['scorpion', 'RM CVR(T) Scorpion #1'],
            ['scorpion', 'RM CVR(T) Scorpion #2'],
            ['m113', 'USMC M901 TOW ATGM Carrier'],
            ['m109', 'NATO M109A2 155mm SP Howitzer'],
            ['m163-vads', 'NATO M163 VADS 20mm SPAAG'],
            ['m35-truck', 'Marine Resupply Truck'],
          ];
      const units = landedCargo(c, 1, specs).map(([typeId, hullName, i]) => ({ uid: `${id}-${i + 1}`, typeId, hullName, dx: 0, dy: 0, headingDeg: 90, destroyed: false }));
      // Vehicles of the second convoy that is already in, or the only ones to come if the first was lost.
      if (c.natoConvoys?.some((v) => v.id === 'nato-convoy-2' && v.landed)) {
        units.push(...extras.map(([typeId, hullName, k]) => ({ uid: `${id}-w2-${k + 1}`, typeId, hullName, dx: 0, dy: 0, headingDeg: 90, destroyed: false })));
      }
      if (units.length === 0) continue;
      const fm: GroundFormation = {
        id,
        name: front.id === 'north'
          ? 'Royal Marines 45 Commando Relief Group (Route 1 North)'
          : '2nd Marine / RM Relief Column (Route 1 South)',
        faction: 'nato',
        kind: 'armour-column',
        frontId: front.id,
        x: 0,
        y: 0,
        routeProgressPct: startPct,
        units,
      };
      alignColumnAlongRoute(fm, front.route, startPct, -1, 46);
      c.formations.push(fm);
    } else {
      const curPct = Math.max(
        front.progressPct + 0.3,
        Math.min(99.5, existing.routeProgressPct ?? routeProgressPctNear(front.route, existing.x, existing.y)),
      );
      if (reinforceWave && extras.length > 0) {
        if (curPct >= 93) {
          for (const [typeId, hullName, k] of extras) {
            const uid = `${id}-w2-${k + 1}`;
            if (!existing.units.some((u) => u.uid === uid)) {
              existing.units.push({ uid, typeId, hullName, dx: 0, dy: 0, headingDeg: 90, destroyed: false });
            }
          }
        } else {
          const w2Id = `nato-relief-w2-${front.id}`;
          const existingW2 = c.formations.find((f) => f.id === w2Id);
          if (!existingW2) {
            const w2Start = Math.min(99.5, Math.max(98.5, front.progressPct + 0.8));
            const w2Fm: GroundFormation = {
              id: w2Id,
              name: front.id === 'north'
                ? 'NATO 2nd Brigade Port Echelon (Route 1 North)'
                : 'NATO 2nd Brigade Port Echelon (Route 1 South)',
              faction: 'nato',
              kind: 'armour-column',
              frontId: front.id,
              x: 0,
              y: 0,
              routeProgressPct: w2Start,
              units: extras.map(([typeId, hullName, k]) => ({
                uid: `${id}-w2-${k + 1}`,
                typeId,
                hullName,
                dx: 0,
                dy: 0,
                headingDeg: 90,
                destroyed: false,
              })),
            };
            alignColumnAlongRoute(w2Fm, front.route, w2Start, -1, 46);
            c.formations.push(w2Fm);
          }
        }
      }
      alignColumnAlongRoute(existing, front.route, curPct, -1, 46);
    }

    const w2 = c.formations.find((f) => f.id === `nato-relief-w2-${front.id}`);
    if (w2 && liveCount(w2.units) > 0) {
      const w2Pct = Math.max(front.progressPct + 0.4, Math.min(99.5, w2.routeProgressPct ?? 98.5));
      alignColumnAlongRoute(w2, front.route, w2Pct, -1, 46);
    }
  }
}

/**
 * Keep a truck convoy on the road between the beachhead and each advancing column. Trucks come out of those that ships have landed:
 * a convoy short of trucks gets one more each turn, a convoy wiped out is replaced after 6 hours, and with none left there is no convoy.
 */
export function ensureSovietSupplyConvoys(c: CampaignState): void {
  for (const front of c.fronts) {
    if (!front.active || front.progressPct < 8) continue;
    const id = `sov-supply-${front.id}`;
    const liveSpearhead = c.formations
      .filter((f) => f.faction === 'soviet' && f.kind === 'armour-column' && f.frontId === front.id)
      .reduce((acc, f) => acc + liveCount(f.units), 0);
    const existing = c.formations.find((f) => f.id === id);

    if (liveSpearhead <= 0) {
      // Nobody left to supply: the trucks turn back and leave the road.
      if (existing) c.formations.splice(c.formations.indexOf(existing), 1);
      continue;
    }

    const supPct = Math.max(3, Math.round(front.progressPct * 0.45));
    const anchor = frontPosition({ ...front, progressPct: supPct });
    const buildUnits = (tag: string, trucks: number): PersistentUnit[] => {
      if (trucks === 0) return [];
      const specs: Array<[string, string]> = [
        ['ural-4320', `Supply Truck (${front.id.toUpperCase()} Log-1)`],
        ['kamaz-fuel', `KamAZ Fuel Tanker (${front.id.toUpperCase()} POL-1)`],
        ['ural-4320', `Ammunition Truck (${front.id.toUpperCase()} Log-2)`],
        ['kamaz-fuel', `KamAZ Fuel Tanker (${front.id.toUpperCase()} POL-2)`],
        c.packId === 'oslo-1986'
          ? ['btr-80', `Convoy Escort BTR-80 (${front.id.toUpperCase()})`]
          : ['btr-60pb', `Convoy Escort BTR-60PB (${front.id.toUpperCase()})`],
      ];
      return specs.filter((_, i) => i >= TRUCKS_PER_CONVOY || i < trucks).map(([typeId, hullName], idx) => {
        const p = frontPosition({ ...front, progressPct: Math.max(1.5, supPct - idx * 0.14) });
        const dir = routeAdvanceBearing(p.x, p.y, front.route);
        return {
          uid: `${id}${tag}-${idx + 1}`,
          typeId,
          hullName,
          dx: Math.round(p.x - anchor.x),
          dy: Math.round(p.y - anchor.y),
          headingDeg: Math.round(((dir.headingRad * 180) / Math.PI + 360) % 360),
          destroyed: false,
        };
      });
    };

    if (!existing) {
      const trucks = drawTrucks(c, TRUCKS_PER_CONVOY);
      if (trucks === 0) continue;
      const pack = theaterPackById(c.packId);
      const axisLabel = pack.isIceland ? 'Route 1' : (front.id === 'north' ? 'E6' : 'E18');
      const fromBase = front.id === 'north' ? pack.airheadBase : pack.beachheadBase;
      c.formations.push({
        id,
        name: front.id === 'north'
          ? `Soviet ${axisLabel} Northern Logistics Shuttle (${fromBase} → Front)`
          : `Soviet ${axisLabel} Southern Logistics Shuttle (${fromBase} → Front)`,
        faction: 'soviet',
        kind: 'logistics',
        frontId: front.id,
        x: anchor.x,
        y: anchor.y,
        reconstituteAtHour: null,
        units: buildUnits('', trucks),
      });
    } else if (liveCount(existing.units) > 0) {
      existing.x = anchor.x;
      existing.y = anchor.y;
      existing.reconstituteAtHour = null;
      const lost = existing.units.findIndex((u) => u.destroyed && isSupplyTruck(u));
      if (lost >= 0 && liveTrucks(c, front.id) < TRUCKS_PER_CONVOY && drawTrucks(c, 1) === 1) {
        const old = existing.units[lost]!;
        existing.units[lost] = { ...old, uid: `${id}-r${c.turn}`, destroyed: false, damage: 0 };
      }
      let liveIdx = 0;
      for (const u of existing.units) {
        if (u.destroyed) continue;
        const p = frontPosition({ ...front, progressPct: Math.max(1.5, supPct - liveIdx * 0.14) });
        u.dx = Math.round(p.x - anchor.x);
        u.dy = Math.round(p.y - anchor.y);
        const dir = routeAdvanceBearing(p.x, p.y, front.route);
        u.headingDeg = Math.round(((dir.headingRad * 180) / Math.PI + 360) % 360);
        liveIdx++;
      }
    } else {
      if (existing.reconstituteAtHour == null) {
        existing.reconstituteAtHour = c.elapsedHours + 6;
      } else if (c.elapsedHours >= existing.reconstituteAtHour) {
        const trucks = drawTrucks(c, TRUCKS_PER_CONVOY);
        if (trucks === 0) continue;
        existing.x = anchor.x;
        existing.y = anchor.y;
        existing.reconstituteAtHour = null;
        existing.units = buildUnits(`-t${c.turn}`, trucks);
      }
    }
  }
}

/** Named 1986 RAF 617 / XV Squadron aircrew roster persisted across the Iceland campaign. */
export function createInitialPilotRoster(): PilotRecord[] {
  return [
    { id: 'p-1', callsign: 'VULCAN 1', rank: 'Sqn Ldr', name: 'A. Vance (YOU)', isPlayer: true, status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] },
    { id: 'p-2', callsign: 'VULCAN 2', rank: 'Flt Lt', name: 'G. Alistair (Wingman)', status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] },
    { id: 'p-3', callsign: 'VULCAN 3', rank: 'Flt Lt', name: 'R. Callaghan', status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] },
    { id: 'p-4', callsign: 'VULCAN 4', rank: 'Fg Off', name: 'M. Hargreaves', status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] },
    { id: 'p-5', callsign: 'VULCAN 5', rank: 'Sqn Ldr', name: 'D. MacLeod', status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] },
    { id: 'p-6', callsign: 'VULCAN 6', rank: 'Flt Lt', name: 'C. Pemberton', status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [] },
  ];
}

/** Flat map of live Soviet airframe counts by aircraft type id (passed to aiTraffic.ts). */
export function sovietAirLiveCounts(c: CampaignState): Record<string, number> {
  ensureCampaignAccounting(c);
  const out: Record<string, number> = {};
  for (const [id, entry] of Object.entries(c.sovietAir)) {
    out[id] = entry.available;
  }
  return out;
}

/** Compute live NATO Air Superiority (0..100%) from surviving Soviet air/SAM threats across sea & land. */
export function computeNatoAirSuperiorityPct(c: CampaignState): number {
  let threat = 0;
  // Carrier Kiev embarked air threat
  if (isKievAlive(c) && (c.sovietAir?.['yak-38']?.available ?? 1) > 0) threat += 18;
  // Anchored KUG naval SAM umbrella (Kirov S-300F, Marshal Ustinov SA-N-6, Sovremenny/Kashin escorts)
  const kug = c.taskForces.find((tf) => tf.id === 'tf-kug');
  if (kug) {
    for (const s of kug.ships) {
      if (s.destroyed || s.burning || s.withdrawing) continue;
      if (s.typeId === 'ship-kirov') threat += 14;
      else if (s.typeId === 'ship-slava') threat += 10;
      else threat += 2;
    }
  }
  // Land SAM batteries (scaled per surviving radar/TELAR)
  for (const fm of c.formations) {
    if (fm.faction === 'soviet' && fm.kind === 'sam-battery') {
      const liveSams = liveCount(fm.units);
      threat += Math.min(7, liveSams * 1.2);
    }
  }
  // Operational Soviet airheads staging tactical fighters
  for (const af of c.airfields) {
    if (af.owner !== 'soviet' || !af.operational) continue;
    if (af.airheadStage === 'fighter-ops') threat += af.id === 'BIAR' ? 20 : 16;
    else if (af.airheadStage === 'supplying') threat += 8;
    else if (af.airheadStage === 'seized') threat += 3;
  }
  // Surviving Kola Backfires & A-50 Mainstay AEW radar planes
  const backfires = c.sovietAir?.['tu-22m3']?.available ?? 4;
  threat += Math.min(5, Math.ceil(backfires * 0.6));
  const a50KilledBonus = c.sovietAir?.['a-50'] ? Math.max(0, 2 - c.sovietAir['a-50'].available) * 4 : 0;
  // Friendly Keflavík squadron readiness factor
  const sqRatio = c.squadron ? c.squadron.airframesAvailable / Math.max(1, c.squadron.airframesMax) : 1;
  const sqPenalty = Math.round((1 - sqRatio) * 14);
  return Math.max(10, Math.min(98, Math.round(96 - threat - sqPenalty + a50KilledBonus)));
}

/** Add forward-ferried Soviet tactical aircraft to the persistent inventory when an airhead stages up. */
export function stageAirheadAircraft(c: CampaignState, airfieldId: string, tier: 'supplying' | 'fighter-ops'): void {
  if (!c.sovietAir) return;
  const pack = theaterPackById(c.packId);
  const vtaLive = c.sovietAir['il-76md'].available + c.sovietAir['an-22'].available + c.sovietAir['an-12'].available;
  const vtaScale = vtaLive >= 8 ? 1 : vtaLive >= 4 ? 0.75 : 0.5;
  const tempoScale = campaignTempoById(c.campaignTempo).sovietAirheadCountScale;
  const { supplying, fighterOps, siege, limits } = pack.airheadAir;
  const add = (id: SovietAirTypeId, n: number) => {
    const e = c.sovietAir[id];
    const qty = Math.min(Math.max(1, Math.round(n * vtaScale * tempoScale)), (limits[id] ?? Infinity) - e.committed);
    if (qty <= 0) return;
    e.committed += qty;
    e.available += qty;
    e.base = `${airfieldId} Soviet Airhead`;
  };
  for (const [id, n] of tier === 'supplying' ? supplying : fighterOps) add(id, n);
  if (tier === 'fighter-ops' && airfieldId === pack.siegeBase) for (const [id, n] of siege) add(id, n);
}

/** Campaign hour at which an airfield that starts its supply stage now can take fighters. */
export function fighterStageHour(c: CampaignState, af: AirfieldStatus): number {
  return Math.max(c.elapsedHours + Math.max(3, Math.round(6 * campaignTempoById(c.campaignTempo).sovietClockScale)), af.fightersDueHour ?? 0);
}

/** Permanently deduct shot-down or ground-destroyed Soviet aircraft from the campaign OOB. */
export function deductSovietAircraft(c: CampaignState, id: string, count = 1): number {
  if (!c.sovietAir) return 0;
  const entry = c.sovietAir[id as SovietAirTypeId];
  if (!entry || entry.available <= 0) return 0;
  const actual = Math.min(entry.available, count);
  entry.available -= actual;
  entry.lost += actual;
  return actual;
}

/** Summarize upcoming clock-driven theater milestones for the Command Screen and Briefing Room. */
export function upcomingMilestones(c: CampaignState): string[] {
  ensureCampaignAccounting(c);
  const pack = theaterPackById(c.packId);
  const out: string[] = [];
  if (!c.hostilitiesOpen) {
    out.push(pack.isIceland
      ? 'Soviet Northern Fleet steaming west at 200 NM — approaching 12 NM territorial waters limit in ~12h.'
      : 'Soviet Baltic Fleet steaming north across Skagerrak — approaching Oslofjord narrows in ~12h.');
    return out;
  }
  for (const af of c.airfields) {
    if (af.owner === 'contested' && af.siegeHoursLeft !== undefined && af.siegeHoursLeft !== null) {
      if (af.siegeAttackerFaction === 'nato') {
        out.push(`NATO LIBERATION SIEGE AT ${af.id} — Marines assaulting Soviet garrison (~${Math.max(1, af.siegeHoursLeft)}h).`);
      } else {
        out.push(`${af.id} UNDER SIEGE — NATO garrison delaying Soviet advance (~${Math.max(1, af.siegeHoursLeft)}h).`);
      }
      continue;
    }
    if (af.owner !== 'soviet') continue;
    if (af.airheadStage === 'cratered' && af.repairCompleteHour !== null) {
      const rem = Math.max(1, af.repairCompleteHour - c.elapsedHours);
      out.push(`${af.id} runway cratered — Soviet engineer repair est. in ~${rem}h.`);
    } else if (af.airheadStage === 'seized' && af.stageNextHour !== null) {
      const rem = Math.max(1, af.stageNextHour - c.elapsedHours);
      out.push(`${af.id} VTA supply staging — ${pack.airheadAir.supplyingText} arrival est. in ~${rem}h (crater strip to block!).`);
    } else if (af.airheadStage === 'supplying' && af.stageNextHour !== null) {
      const rem = Math.max(1, af.stageNextHour - c.elapsedHours);
      out.push(`${af.id} fighter ferry staging — ${pack.airheadAir.fighterText} full CAP est. in ~${rem}h!`);
    }
  }
  const deso = c.taskForces.find((t) => t.id === 'tf-deso');
  if (deso && deso.nextOffloadHour !== null) {
    const lstLeft = deso.ships.filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length;
    if (lstLeft > 0) {
      const rem = Math.max(1, deso.nextOffloadHour - c.elapsedHours);
      const unitLbl = pack.isIceland ? 'Soviet 37th LSD' : 'Soviet 76th Baltic Bde';
      out.push(`${unitLbl} (${lstLeft} landing vessels) — next beach offload wave in ~${rem}h.`);
    }
  }
  const relief = reliefHour(c);
  if (relief === null) {
    out.push('NATO Ground Forces: NONE — every relief transport has been sunk. Only air power is left.');
  } else if (!c.natoReliefArrived && c.status === 'active') {
    const rem = Math.max(3, Math.round(relief - c.elapsedHours));
    const delta = relief - 48;
    const deltaNote = delta < 0 ? ` (${Math.abs(delta)}h AHEAD of schedule thanks to your strikes!)` : delta > 0 ? ` (+${delta}h DELAYED by enemy air/SAM threat)` : '';
    out.push(`NATO Ground Forces: NONE (Air Power Only) — Relief ETA ~${rem}h (T+${relief}h)${deltaNote}.`);
  }
  out.push(...supplyReport(c).map((l) => `${l.text}.`));
  if (pack.timedDeliveries && c.squadron.airframesAvailable < c.squadron.airframesMax) {
    const rem = Math.max(1, c.squadron.nextReplacementHour - c.elapsedHours);
    out.push(`RAF UK Ferry Replacement (+1 TSR-2) ETA ~${rem}h.`);
  }
  return out;
}

/**
 * Create a Day 1 Turn 1 campaign for any theater pack (`iceland-1986` or sequel `oslo-1986`).
 * Passing a victorious Iceland `prevCampaign` into `oslo-1986` carries over surviving 617 Sqn crews & medals!
 */
export function newCampaignForPack(
  packId: TheaterPackId,
  opts?: {
    difficulty?: DifficultyId;
    seed?: number;
    tempo?: CampaignTempoId;
    prevCampaign?: CampaignState | null;
  },
): CampaignState {
  const difficulty = opts?.difficulty ?? 'normal';
  const seed = opts?.seed ?? 1986;
  const tempo = opts?.tempo ?? 'standard';
  if (packId === 'iceland-1986') {
    return newCampaign(difficulty, seed, tempo);
  }
  const pack = theaterPackById('oslo-1986');
  const clk = formatCampaignClock(0, pack.solarLonDeg, { startDayOfMonth: pack.startDayOfMonth });
  const tp = campaignTempoById(tempo);
  const depot = createInitialOrdnanceDepot();
  if (tp.depotScale !== 1) {
    for (const k of Object.keys(depot) as Array<keyof OrdnanceDepot>) {
      depot[k] = Math.max(4, Math.round((depot[k] ?? 0) * tp.depotScale));
    }
  }
  const manifests = createOsloShipManifests();
  const withCargo = (s: PersistentUnit): PersistentUnit => ({
    ...s,
    embarkedUnits: (manifests[s.uid] ?? []).map((u) => ({ ...u })),
    offloadedUnitsCount: 0,
  });
  return withSupply({
    version: 4,
    packId: 'oslo-1986',
    seed,
    difficulty,
    campaignTempo: tp.id,
    turn: 1,
    day: clk.day,
    elapsedHours: 0,
    phase: 1,
    hostilitiesOpen: false,
    territorialWatersBreached: false,
    timeOfDay: clk.timeOfDay,
    weather: 'fair',
    status: 'active',
    evacuationFlown: false,
    consecutiveFailures: 0,
    lastLuckNote: null,
    natoReliefArrived: false,
    natoReliefEtaHour: tp.natoReliefBaseHour,
    natoAirSuperiorityPct: 45,
    sovietAir: createOsloSovietAirInventory(),
    natoAir: createOsloNatoAirInventory(),
    ordnanceDepot: depot,
    squadron: {
      name: pack.squadronName,
      homeBase: pack.homeBase,
      airframesAvailable: tp.startingAirframes,
      airframesMax: 16,
      airframesLost: 0,
      nextReplacementHour: 12,
      sortieTempo: 'routine',
      roster: buildCarryoverPilotRoster(opts?.prevCampaign),
      maintenanceQueue: [],
      fatiguePct: 0,
      consecutiveSorties: 0,
    },
    airfields: createOsloAirfields(),
    taskForces: createOsloTaskForces(withCargo),
    fronts: [
      { id: 'north', name: pack.frontNorthTitle, progressPct: 0, route: OSLO_EAST_E6_ROUTE, natoStrength: 0, active: false },
      { id: 'south', name: pack.frontSouthTitle, progressPct: 0, route: OSLO_WEST_E18_ROUTE, natoStrength: 0, active: false },
    ],
    formations: createOsloNatoSamFormations(),
    score: { sortiesFlown: 0, shipsSunk: 0, samsDestroyed: 0, airfieldsDisabled: 0, vehiclesDestroyed: 0, reconMissions: 0, airKills: 0 },
    history: [
      `${clk.dateLabel} ${clk.zuluTime} — Operation Skagerrak Shield opened! Following the defense of Iceland, RAF No. 617 Sqn redeployed to Oslo Gardermoen (ENGM) as Soviet Baltic Fleet amphibious groups mass south of Oslofjord.`,
    ],
    lastDebrief: null,
  });
}

/** Create a fresh Day 1 Turn 1 Operation Northern Watch campaign (200 NM offshore peacetime shadowing). */
export function newCampaign(
  difficulty: DifficultyId = 'normal',
  seed = 1986,
  tempo: CampaignTempoId = 'standard',
): CampaignState {
  const clk = formatCampaignClock(0);
  const tp = campaignTempoById(tempo);
  return withSupply({
    version: 4,
    seed,
    difficulty,
    campaignTempo: tp.id,
    turn: 1,
    day: clk.day,
    elapsedHours: 0,
    phase: 1,
    hostilitiesOpen: false,
    sovietsKnowTsr2: false,
    territorialWatersBreached: false,
    timeOfDay: clk.timeOfDay,
    weather: 'fair',
    status: 'active',
    evacuationFlown: false,
    consecutiveFailures: 0,
    lastLuckNote: null,
    natoReliefArrived: false,
    natoReliefEtaHour: tp.natoReliefBaseHour,
    natoAirSuperiorityPct: 42,
    sovietAir: createInitialSovietAirInventory(),
    natoAir: createInitialNatoAirInventory(),
    ordnanceDepot: createWarStock(),
    squadron: {
      name: 'RAF No. 617 Sqn Detachment (NAS Keflavík)',
      homeBase: 'BIKF',
      airframesAvailable: 16,
      airframesMax: 16,
      airframesLost: 0,
      nextReplacementHour: 12,
      sortieTempo: 'routine',
      roster: createInitialPilotRoster(),
      maintenanceQueue: [],
      fatiguePct: 0,
      consecutiveSorties: 0,
    },
    airfields: [
      { id: 'BIKF', name: 'Keflavík (Main NATO Base)', x: -886, y: 1, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
      { id: 'BIRK', name: 'Reykjavík (Capital)', x: 32_536, y: 16_257, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
      { id: 'BIAR', name: 'Akureyri (North Iceland)', x: 208_464, y: 193_814, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
      { id: 'BIIS', name: 'Ísafjörður (Westfjords)', x: -23_999, y: 231_235, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
      { id: 'BIEG', name: 'Egilsstaðir (East Iceland)', x: 381_899, y: 169_465, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
      { id: 'BIHN', name: 'Hornafjörður / Höfn (SE Coast)', x: 356_404, y: 55_334, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null },
    ],
    taskForces: (() => {
      const manifests = createDefaultShipManifests();
      const withCargo = (s: PersistentUnit): PersistentUnit => ({
        ...s,
        embarkedUnits: (manifests[s.uid] ?? []).map((u) => ({ ...u })),
        offloadedUnitsCount: 0,
      });
      return [
      {
        id: 'tf-deso',
        name: '37th Landing Ship Div. (DESO) & OKP Fire Support',
        role: 'amphibious' as const,
        x: 788_000, // ~190 NM east of Iceland's East Coast (~434 NM from Keflavík!)
        y: 154_000,
        destX: 366_000, // 6-9 NM off Hornafjörður / Höfn landing beach (0.0 m sea)
        destY: 42_000,
        speedKt: 16,
        spotted: false,
        anchored: false,
        landed: false,
        offloadWaves: 0,
        nextOffloadHour: null,
        ships: [
          withCargo({ uid: 'deso-tortsev', typeId: 'ship-alligator', hullName: 'BDK-62', dx: 0, dy: 0, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-ilyichev', typeId: 'ship-alligator', hullName: 'Petr Ilyichev', dx: 700, dy: 620, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-gornyak', typeId: 'ship-ropucha', hullName: 'Olenegorskiy Gornyak', dx: 700, dy: -620, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-pobedonosets', typeId: 'ship-ropucha', hullName: 'Georgiy Pobedonosets', dx: 1550, dy: 420, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-otrakovskiy', typeId: 'ship-ropucha', hullName: 'Aleksandr Otrakovskiy', dx: 1550, dy: -420, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-kondopoga', typeId: 'ship-ropucha', hullName: 'Kondopoga', dx: 2350, dy: 980, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-kotlas', typeId: 'ship-ropucha', hullName: 'Kotlas', dx: 2350, dy: -1250, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-ondatra-1', typeId: 'ship-ondatra', hullName: 'D-464 (Ondatra LCM)', dx: 350, dy: 960, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-ondatra-2', typeId: 'ship-ondatra', hullName: 'D-465 (Ondatra LCM)', dx: 350, dy: -960, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-roro', typeId: 'ship-roro', hullName: 'Inzhener Machulskiy (MMP Ro-Ro)', dx: 2350, dy: 0, headingDeg: 270, destroyed: false }),
          { uid: 'deso-chilikin', typeId: 'ship-chilikin', hullName: 'Genrikh Gasanov (Fleet Oiler)', dx: 2900, dy: -750, headingDeg: 270, destroyed: false },
          { uid: 'okp-murmansk', typeId: 'ship-sverdlov', hullName: 'Murmansk (OKP Gun Cruiser)', dx: -1350, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'deso-krivak-1', typeId: 'ship-krivak', hullName: 'Bditelny', dx: -1100, dy: 1050, headingDeg: 270, destroyed: false },
          { uid: 'deso-krivak-2', typeId: 'ship-krivak', hullName: 'Doblestny', dx: -1100, dy: -1050, headingDeg: 270, destroyed: false },
        ],
      },
      {
        id: 'tf-kug',
        name: '43rd Missile Ship Div. (KUG Air-Cover Screen)',
        role: 'kug' as const,
        x: 774_000, // ~183 NM east
        y: 112_000,
        destX: 374_000, // Anchored ~10 NM off Höfn inside 12 NM territorial waters providing SAM air cover!
        destY: 32_000,
        speedKt: 18,
        spotted: false,
        anchored: false,
        landed: false,
        offloadWaves: 0,
        nextOffloadHour: null,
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
        name: 'Northern Fleet Carrier Group (KPUG — Kiev)',
        role: 'carrier' as const,
        x: 804_000, // ~199 NM east
        y: 66_000,
        destX: 404_000, // Offshore carrier operating box (~26 NM seaward, launching Yak-38M air support)
        destY: 16_000,
        speedKt: 18,
        spotted: false,
        anchored: false,
        landed: false,
        offloadWaves: 0,
        nextOffloadHour: null,
        ships: [
          { uid: 'kpug-kiev', typeId: 'ship-kiev', hullName: 'Kiev', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
          { uid: 'kpug-isakov', typeId: 'ship-kresta2', hullName: 'Admiral Isakov', dx: -1400, dy: 900, headingDeg: 270, destroyed: false },
          { uid: 'kpug-makarov', typeId: 'ship-kresta2', hullName: 'Admiral Makarov', dx: -1400, dy: -900, headingDeg: 270, destroyed: false },
          { uid: 'kpug-udaloy', typeId: 'ship-udaloy', hullName: 'Udaloy', dx: 1350, dy: 1050, headingDeg: 270, destroyed: false },
          { uid: 'kpug-kulakov', typeId: 'ship-udaloy', hullName: 'Vice-Admiral Kulakov', dx: 1350, dy: -1050, headingDeg: 270, destroyed: false },
          { uid: 'kpug-lira', typeId: 'ship-balzam', hullName: 'Lira (Balzam SIGINT AGI)', dx: -2600, dy: -1600, headingDeg: 270, destroyed: false },
        ],
      },
      ];
    })(),
    fronts: [
      { id: 'north', name: 'Northern Ring Road Axis (Egilsstaðir → Akureyri → Reykjavík)', progressPct: 0, route: NORTH_ROUTE, natoStrength: 0, active: false },
      { id: 'south', name: 'Southern Coast Axis (Hornafjörður → Vík → Selfoss → Reykjavík)', progressPct: 0, route: SOUTH_ROUTE, natoStrength: 0, active: false },
    ],
    formations: createWesternNatoSamFormations(),
    score: { sortiesFlown: 0, shipsSunk: 0, samsDestroyed: 0, airfieldsDisabled: 0, vehiclesDestroyed: 0, reconMissions: 0, airKills: 0 },
    history: [
      `${clk.dateLabel} ${clk.zuluTime} — SOSUS & maritime patrol plot a major Soviet Northern Fleet deployment ~200 NM east of Iceland. Intentions unconfirmed (SPRINGEX-86 exercise or invasion?). NATO has ZERO ground forces on Iceland; TSR-2 tasked for long-range Weapons Hold shadowing overflight.`,
    ],
    lastDebrief: null,
  });
}

export function liveCount(units: ReadonlyArray<PersistentUnit>): number {
  return units.filter((u) => !u.destroyed).length;
}

export interface FrontAdvanceRate {
  spearheadUnits: number;
  pushPct: number;
  /** The same, not rounded to whole percents: a five-minute step is a small part of it. */
  pushExactPct: number;
  marchKmPerTurn: number;
  /** NATO eastbound counter-offensive advance rate (% of Route 1 per 3h turn) once relief dominates contact. */
  counterPushPct: number;
  counterPushExactPct: number;
  /** NATO eastbound counter-offensive km per 3h turn. */
  counterMarchKmPerTurn: number;
  hasFuelTruck: boolean;
  artilleryCount: number;
  hasForwardCas: boolean;
  hasCarrierCas: boolean;
  factors: string[];
  modifiers: string[];
}

/**
 * Compute how fast a Soviet ground front advances (or gets pushed back east by NATO relief) per 3-hour surge turn
 * using live spearhead units, real road length, air cover, fuel logistics, naval gunfire support, airfield sieges,
 * CampaignTempo multipliers, and NATO blocking strength.
 * Shared single source of truth between turnResolver.ts and forecast.ts.
 */
export function computeFrontAdvanceRate(
  c: CampaignState,
  front: GroundFront,
  frontKillsThisTurn = 0,
  /** Part of the daytime pace the light allows; by default that of the coming three hours. */
  pace = sovietPace(c, c.elapsedHours),
): FrontAdvanceRate {
  const diff = difficultyById(c.difficulty);
  const tp = campaignTempoById(c.campaignTempo);
  const fighterAirhead = activeSovietFighterAirhead(c);
  const operationalAirhead = activeSovietAirhead(c);
  const kievAlive = isKievAlive(c);
  const murmanskAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-sverdlov' && !s.destroyed && !s.burning && !s.withdrawing));
  const hasForwardCas = Boolean(fighterAirhead) && ((c.sovietAir?.['su-25']?.available ?? 0) + (c.sovietAir?.['mi-24v']?.available ?? 0) > 0);
  const hasCarrierCas = kievAlive && (c.sovietAir?.['yak-38']?.available ?? 0) > 0;

  const columns = c.formations.filter((f) => f.faction === 'soviet' && f.frontId === front.id && f.kind === 'armour-column');
  const allUnits = columns.reduce((acc, f) => acc + f.units.filter((u) => !u.destroyed && !u.brokenDown).length, 0);
  const brokenDown = columns.reduce((acc, f) => acc + f.units.filter((u) => !u.destroyed && u.brokenDown).length, 0);
  // What waits at a dropped bridge neither fights nor drives on. If that is everything, the whole spearhead stands there.
  const waitingAt = columns.flatMap((f) => f.units.filter((u) => !u.destroyed && !u.brokenDown).map((u) => heldCrossing(c, front.id, u)).filter((x) => x !== null));
  const bridgeStopsAll = waitingAt.length > 0 && waitingAt.length === allUnits;
  const spearheadUnits = bridgeStopsAll ? allUnits : allUnits - waitingAt.length;
  const natoCols = c.formations.filter((f) => f.faction === 'nato' && f.frontId === front.id && f.kind === 'armour-column');
  const natoLiveUnits = natoCols.reduce((acc, f) => acc + liveCount(f.units), 0);
  const natoTrucks = natoCols.flatMap((f) => f.units.filter((u) => u.typeId === 'm35-truck'));
  const natoTrucksLost = natoTrucks.length > 0 && natoTrucks.every((u) => u.destroyed);
  const totalKm = Math.max(120, routeLengthKm(front.route));
  const natoBesieged = c.airfields.find(
    (af) => af.owner === 'contested' && af.siegeAttackerFront === front.id && af.siegeAttackerFaction === 'nato' && (af.siegeHoursLeft ?? 0) > 0,
  );

  if (!front.active || spearheadUnits === 0) {
    const canAdvanceEast = front.active && c.natoReliefArrived && front.natoStrength > 0 && natoLiveUnits > 0 && !natoBesieged && !natoTrucksLost && front.progressPct > 0;
    const counterKm = canAdvanceEast ? 42 : 0;
    const counterPct = canAdvanceEast ? Math.max(1, Math.round((42 / totalKm) * 100)) : 0;
    const mods: string[] = [];
    if (natoBesieged) mods.push(`NATO assaulting ${natoBesieged.id} (${natoBesieged.siegeHoursLeft}h siege)`);
    else if (canAdvanceEast) mods.push(`NATO Counter-Offensive (+${counterKm} km E)`);
    else if (spearheadUnits === 0 && front.active) mods.push(natoTrucksLost ? 'NATO column has lost its trucks' : 'Spearhead shattered');
    return {
      spearheadUnits,
      pushPct: 0,
      pushExactPct: 0,
      marchKmPerTurn: 0,
      counterPushPct: counterPct,
      counterPushExactPct: canAdvanceEast ? (42 / totalKm) * 100 : 0,
      counterMarchKmPerTurn: counterKm,
      hasFuelTruck: false,
      artilleryCount: 0,
      hasForwardCas,
      hasCarrierCas,
      factors: natoBesieged ? ['nato-liberation-siege'] : [],
      modifiers: mods,
    };
  }

  const atFront = (u: PersistentUnit): boolean => !u.destroyed && !u.brokenDown && (bridgeStopsAll || !heldCrossing(c, front.id, u));
  const besieged = c.airfields.find(
    (af) => af.owner === 'contested' && af.siegeAttackerFront === front.id && (af.siegeAttackerFaction ?? 'soviet') === 'soviet' && (af.siegeHoursLeft ?? 0) > 0,
  );
  const hasFuelTruck = columns.some((f) => f.units.some((u) => atFront(u) && u.typeId === 'kamaz-fuel'));
  const artilleryCount = columns.reduce((acc, f) => acc + f.units.filter((u) => atFront(u) && (u.typeId === 'bm-21' || u.typeId === 'spg-2s3' || u.typeId === 'spg-2s1')).length, 0);
  const supplyConvoy = c.formations.find((f) => f.faction === 'soviet' && f.kind === 'logistics' && f.frontId === front.id);
  const supplyInterdicted = Boolean(
    supplyConvoy
    && front.progressPct >= 8
    && (supplyRoadCut(c, front) || !supplyConvoy.units.some((u) => !u.destroyed && isSupplyTruck(u))),
  );
  const loads = columnLoads(c, front.id);
  if (besieged) {
    return {
      spearheadUnits,
      pushPct: 0,
      pushExactPct: 0,
      marchKmPerTurn: 0,
      counterPushPct: 0,
      counterPushExactPct: 0,
      counterMarchKmPerTurn: 0,
      hasFuelTruck,
      artilleryCount,
      hasForwardCas,
      hasCarrierCas,
      factors: ['airfield-siege'],
      modifiers: [`Pinned fighting at ${besieged.id} (${besieged.siegeHoursLeft}h siege)`],
    };
  }

  if (bridgeStopsAll) {
    const x = waitingAt[0]!;
    return {
      spearheadUnits,
      pushPct: 0,
      pushExactPct: 0,
      marchKmPerTurn: 0,
      counterPushPct: 0,
      counterPushExactPct: 0,
      counterMarchKmPerTurn: 0,
      hasFuelTruck,
      artilleryCount,
      hasForwardCas,
      hasCarrierCas,
      factors: ['bridge-down'],
      modifiers: [`Held at the ${x.site.river} bridge (${Math.ceil(c.bridges![x.site.id]!.workLeftH)}h of engineer work)`],
    };
  }

  const airMod = hasForwardCas ? 1.22 : hasCarrierCas ? 1.05 : operationalAirhead ? 0.88 : 0.74;
  const fuelMod = hasFuelTruck ? 1.0 : 0.75;
  // A column down to its last stores drives slowly; an empty one stands still (below).
  const supplyMod = loads < 1 ? 0.6 : 1.0;
  const navalMod = front.id === 'south'
    ? (murmanskAlive ? 1.08 : 0.90)
    : 1.0;
  const shockMod = frontKillsThisTurn >= 2 ? 0.72 : frontKillsThisTurn === 1 ? 0.88 : 1.0;
  const contact = isNatoInContactWithFront(c, front);
  const effectiveNatoBlock = contact.inContact ? front.natoStrength : 0;
  const sovCombatScore = spearheadUnits * 2.2 * diff.lethalityScale * tp.sovietAdvanceScale * airMod * fuelMod * supplyMod * navalMod * shockMod;
  const road = roadPace(c, front.id, front.progressPct);
  // The column does not wait for what has broken down.
  const marchScore = sovCombatScore * ((spearheadUnits + brokenDown) / spearheadUnits);
  const rawKm = Math.min(DAY_MARCH_KM, marchScore - effectiveNatoBlock * 0.35) * pace * road;

  let counterPushPct = 0;
  let counterMarchKmPerTurn = 0;
  let pushPct = Math.max(
    effectiveNatoBlock >= 35 && rawKm <= 2 ? 0 : 1,
    Math.round((Math.max(0, rawKm) / totalKm) * 100),
  );
  let pushExactPct = Math.max(effectiveNatoBlock >= 35 && rawKm <= 2 ? 0 : 1, (Math.max(0, rawKm) / totalKm) * 100);
  let counterPushExactPct = 0;
  let marchKmPerTurn = Math.max(0, Math.round(rawKm));
  if (loads <= 0) { pushPct = 0; pushExactPct = 0; marchKmPerTurn = 0; }

  // Without its own trucks the NATO column holds, but cannot follow up.
  if (contact.inContact && c.natoReliefArrived && front.natoStrength >= 20 && natoLiveUnits > 0 && !natoBesieged && !natoTrucksLost) {
    const airSupFactor = c.natoAirSuperiorityPct >= 55 ? 1.20 : 0.95;
    const natoScore = natoLiveUnits * 2.2 * diff.alliedSkill * airSupFactor + front.natoStrength * 0.35;
    if (natoScore >= sovCombatScore * 1.35 && (spearheadUnits <= 5 || natoLiveUnits > spearheadUnits)) {
      const rawCounterKm = Math.min(34, (natoScore - sovCombatScore) * 1.15);
      counterMarchKmPerTurn = Math.max(6, Math.round(rawCounterKm));
      counterPushPct = Math.max(2, Math.min(8, Math.round((rawCounterKm / totalKm) * 100)));
      counterPushExactPct = Math.max(2, Math.min(8, (rawCounterKm / totalKm) * 100));
      pushPct = 0;
      pushExactPct = 0;
      marchKmPerTurn = 0;
    }
  }

  const factors: string[] = [];
  if (!hasFuelTruck) factors.push('fuel-starved');
  if (loads <= 0) factors.push('out-of-fuel');
  if (supplyInterdicted) factors.push('supply-interdicted');
  if (!hasForwardCas && !hasCarrierCas) factors.push('no air cover');
  if (frontKillsThisTurn >= 2) factors.push('interdiction-disrupted');
  if (counterPushPct > 0) factors.push('nato-counter-offensive');

  const modifiers: string[] = [];
  if (waitingAt.length > 0) modifiers.push(`${waitingAt.length} units held at the ${waitingAt[0]!.site.river} bridge`);
  if (counterPushPct > 0) modifiers.push(`NATO Counter-Offensive (+${counterMarchKmPerTurn} km E)`);
  if (hasForwardCas) modifiers.push('Forward CAS (+22%)');
  else if (hasCarrierCas) modifiers.push('Kiev Yak-38 CAS (+5%)');
  else modifiers.push(operationalAirhead ? 'No CAS (-12%)' : 'Airheads cratered (-26%)');
  const roadNote = roadWords(road);
  if (roadNote) modifiers.push(roadNote);
  if (brokenDown > 0) modifiers.push(`${brokenDown} broken down by the road`);
  if (pace < 0.99) modifiers.push(`Dark: crawling with lights on (-${Math.round((1 - pace) * 100)}%)`);
  if (!hasFuelTruck) modifiers.push('Fuel-starved (-25%)');
  if (loads <= 0) modifiers.push('Out of fuel: stopped');
  else if (loads < 1) modifiers.push('Short of fuel (-40%)');
  if (supplyInterdicted) modifiers.push('No trucks getting through');
  if (natoTrucksLost) modifiers.push('NATO column has lost its trucks');
  if (front.id === 'south') {
    if (murmanskAlive) modifiers.push('Murmansk NGS (+8%)');
    else modifiers.push('No NGS (-10%)');
  }
  if (contact.inContact && front.natoStrength > 0) modifiers.push(`NATO Marines ${front.natoStrength}%`);
  else if (c.natoReliefArrived && contact.natoPct !== null && front.natoStrength > 0) {
    modifiers.push(`NATO Marines marching east (~${Math.round(contact.gapKm)} km W)`);
  }

  return {
    spearheadUnits,
    pushPct,
    pushExactPct,
    marchKmPerTurn,
    counterPushPct,
    counterPushExactPct,
    counterMarchKmPerTurn,
    hasFuelTruck,
    artilleryCount,
    hasForwardCas,
    hasCarrierCas,
    factors,
    modifiers,
  };
}

/** Spawn or repair destructible Soviet forward airhead infrastructure on a captured Icelandic airfield. */
export function spawnCapturedAirfieldFacilities(
  c: CampaignState,
  af: AirfieldStatus,
  frontId: 'north' | 'south',
  stage: AirheadStage = 'seized',
): void {
  const fmId = `airhead-${af.id.toLowerCase()}`;
  const tp = campaignTempoById(c.campaignTempo);
  af.owner = 'soviet';
  af.operational = true;
  af.airheadStage = stage;
  af.repairCompleteHour = null;
  af.siegeHoursLeft = null;
  af.siegeAttackerFront = null;
  af.siegeAttackerFaction = null;
  const pack = theaterPackById(c.packId);
  const { fightersAfterH } = pack.airheadAir;
  if (fightersAfterH > 0) af.fightersDueHour ??= c.elapsedHours + Math.round(fightersAfterH * tp.sovietClockScale);
  af.stageNextHour = stage === 'seized'
    ? c.elapsedHours + Math.max(2, Math.round(3 * tp.sovietClockScale))
    : stage === 'supplying' ? fighterStageHour(c, af) : null;

  const existing = c.formations.find((f) => f.id === fmId);
  const aaa = pack.isIceland && af.id === pack.airheadBase ? 'btr-zd' : 'zsu-23-4'; // a Shilka cannot be dropped with the paratroops
  const freshUnits: PersistentUnit[] = [
    { uid: `${fmId}-rwy`, typeId: 'runway', hullName: `${af.id} Main Runway`, dx: 0, dy: 0, headingDeg: 35, destroyed: false },
    { uid: `${fmId}-pol`, typeId: 'fuel-tank', hullName: `${af.id} Jet Fuel Depot`, dx: 240, dy: 140, headingDeg: 0, destroyed: false },
    { uid: `${fmId}-farp`, typeId: 'farp-pad', hullName: `${af.id} Fighter Revetment & Arming Pad`, dx: -180, dy: 120, headingDeg: 0, destroyed: false },
    { uid: `${fmId}-ammo`, typeId: 'ammo-dump', hullName: `${af.id} Airhead Munitions Revetment`, dx: 310, dy: -160, headingDeg: 0, destroyed: false },
    { uid: `${fmId}-zsu`, typeId: aaa, hullName: `${af.id} Runway AAA`, dx: -140, dy: -190, headingDeg: 270, destroyed: false },
  ];
  if (existing) {
    // Repaired airfield: patch runway & restore fuel/FARP infrastructure
    for (const u of existing.units) {
      if (u.typeId === 'runway' || u.typeId === 'fuel-tank' || u.typeId === 'farp-pad') u.destroyed = false;
    }
    return;
  }
  c.formations.push({
    id: fmId,
    name: `Soviet Forward Airhead — ${af.name} (${af.id})`,
    faction: 'soviet',
    kind: 'airfield',
    frontId,
    airfieldId: af.id,
    x: af.x,
    y: af.y,
    units: freshUnits,
  });
}

/** Spawn Soviet 76th Guards VDV airhead & vanguard on airhead base (BIEG / ENRY) — triggers scenario HOT! */
export function spawnVdvAirhead(c: CampaignState, stage: AirheadStage = 'seized'): void {
  const pack = theaterPackById(c.packId);
  if (c.formations.some((f) => f.id === 'vdv-bieg-sam')) return;
  const ah = c.airfields.find((a) => a.id === pack.airheadBase)!;
  spawnCapturedAirfieldFacilities(c, ah, 'north', stage);
  const north = c.fronts.find((f) => f.id === 'north')!;
  north.active = true;
  north.progressPct = Math.max(north.progressPct, 4);
  const startPos = frontPosition(north);
  const vdvCol: GroundFormation = {
    id: 'vdv-bieg-armour',
    name: '76th Guards VDV Air-Assault Spearhead',
    faction: 'soviet',
    kind: 'armour-column',
    frontId: 'north',
    x: startPos.x,
    y: startPos.y,
    routeProgressPct: north.progressPct,
    units: pack.isIceland ? [
      { uid: 'vdv-arm-1', typeId: 'bmd-1', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
      { uid: 'vdv-arm-2', typeId: 'bmd-1', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
      { uid: 'vdv-arm-3', typeId: 'bmd-1', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
      { uid: 'vdv-arm-4', typeId: 'bmd-1', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
      { uid: 'vdv-arm-5', typeId: 'btr-zd', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
      { uid: 'vdv-arm-6', typeId: 'btr-zd', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
      { uid: 'vdv-arm-7', typeId: 'naval-infantry', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
      { uid: 'vdv-arm-8', typeId: 'kamaz-fuel', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
    ] : [
      { uid: 'vdv-arm-1', typeId: 'bmd-2', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
      { uid: 'vdv-arm-2', typeId: 'bmd-2', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
      { uid: 'vdv-arm-3', typeId: 'bmd-2', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
      { uid: 'vdv-arm-4', typeId: 'mt-lb', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
      { uid: 'vdv-arm-5', typeId: 'sa-13-telar', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
      { uid: 'vdv-arm-6', typeId: 'zsu-23-4', dx: 0, dy: 0, headingDeg: 270, destroyed: false },
      { uid: 'vdv-arm-7', typeId: 'naval-infantry', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
      { uid: 'vdv-arm-8', typeId: 'kamaz-fuel', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
    ],
  };
  alignColumnAlongRoute(vdvCol, north.route, north.progressPct, 1, 46);
  c.formations.push(
    {
      id: 'vdv-bieg-sam',
      name: `Airhead Air Defence (${ah.id})`,
      faction: 'soviet',
      kind: 'sam-battery',
      frontId: 'north',
      airfieldId: ah.id,
      x: ah.x - 1_500,
      y: ah.y - 3_000,
      units: batteryUnits('vdv-aaa', pack.sams.dropped), // radar missiles follow by air: samSites.ts
    },
    vdvCol,
  );
}

/**
 * Liberate a Soviet-held/contested airfield when an eastbound NATO Marine relief column clears its perimeter.
 * Reopens the friendly diversion runway, destroys remaining Soviet airhead facilities, restores a light Rapier/VADS
 * garrison, and deducts/evacuates staged Soviet forward tactical aircraft.
 */
export function liberateSovietAirfield(
  c: CampaignState,
  af: AirfieldStatus,
  frontId: 'north' | 'south',
): { jetsEvacuated: number } {
  af.owner = 'nato';
  af.operational = true;
  af.airheadStage = 'none';
  af.stageNextHour = null;
  af.repairCompleteHour = null;
  af.siegeHoursLeft = null;
  af.siegeAttackerFront = null;
  af.siegeAttackerFaction = null;
  af.fightersDueHour = null;

  // The field's SAM battery goes with it.
  const airheadBase = theaterPackById(c.packId).airheadBase;
  for (const fm of c.formations) {
    if (garrisonsAirfield(fm, af.id, airheadBase)) for (const u of fm.units) u.destroyed = true;
  }

  let jetsEvacuated = 0;
  const pack = theaterPackById(c.packId);
  if (af.id === pack.beachheadBase && c.supply) { c.supply.ashoreLoads = 0; c.supply.truckPool = 0; }
  if (c.sovietAir) {
    const { supplying, fighterOps, siege } = pack.airheadAir;
    const types = [...supplying, ...fighterOps, ...(af.id === pack.siegeBase ? siege : [])].map(([id]) => id);
    const stillHasRedAirhead = c.airfields.some((a) => a.id !== af.id && a.owner === 'soviet');
    for (const tid of types) {
      const e = c.sovietAir[tid];
      if (!e || e.available <= 0) continue;
      const loss = stillHasRedAirhead ? Math.min(e.available, 2) : e.available;
      e.available -= loss;
      e.lost += loss;
      jetsEvacuated += loss;
      if (!stillHasRedAirhead) e.base = 'Liberated by NATO';
    }
  }

  const samId = `nato-sam-${af.id.toLowerCase()}`;
  const natoSam = c.formations.find((f) => f.id === samId);
  if (natoSam) {
    for (const u of natoSam.units) u.destroyed = false;
  } else {
    c.formations.push({
      id: samId,
      name: `NATO ${af.id} Airfield Defence Garrison (Rapier / VADS)`,
      faction: 'nato',
      kind: 'sam-battery',
      frontId,
      airfieldId: af.id,
      x: af.x + 1_200,
      y: af.y - 1_200,
      units: [
        { uid: `${samId}-rapier`, typeId: 'rapier-launcher', hullName: `${af.id} Rapier FS.B2`, dx: 0, dy: 0, headingDeg: 90, destroyed: false },
        { uid: `${samId}-vads`, typeId: 'm163-vads', hullName: `${af.id} M163 VADS`, dx: 80, dy: 60, headingDeg: 90, destroyed: false },
      ],
    });
  }
  c.storyFlags = { ...(c.storyFlags ?? {}), airfieldLiberated: true };
  return { jetsEvacuated };
}

/** Offload one wave of manifested 61st Naval Infantry troops & vehicles from surviving landing/Ro-Ro vessels at BIHN. */
export function offloadAmphibiousWave(
  c: CampaignState,
  tf: NavalTaskForce,
): { landingCraftLeft: number; roroSurvived: boolean; murmanskSurvived: boolean; unitsAdded: number; offloadedLabels: string[] } {
  const landingCraftLeft = tf.ships.filter(
    (s) => !s.destroyed && !s.withdrawing && !s.burning && LANDING_SHIP_IDS.has(s.typeId),
  ).length;
  const roroSurvived = tf.ships.some(
    (s) => !s.destroyed && !s.withdrawing && !s.burning && s.typeId === 'ship-roro',
  );
  const murmanskSurvived = tf.ships.some((s) => !s.destroyed && s.typeId === 'ship-sverdlov');
  const oilerAlive = c.taskForces.some((t) => t.ships.some((s) => s.typeId === 'ship-chilikin' && !s.destroyed));

  if (landingCraftLeft === 0) {
    tf.nextOffloadHour = null;
    return { landingCraftLeft: 0, roroSurvived, murmanskSurvived, unitsAdded: 0, offloadedLabels: [] };
  }

  const targetWave = tf.offloadWaves + 1;
  const offloadedUnits: PersistentUnit[] = [];
  const offloadedLabels: string[] = [];

  // Physically transfer manifested cargo off surviving non-burning vessels
  for (const s of tf.ships) {
    if (s.destroyed || s.burning || s.withdrawing) continue;
    if (!s.embarkedUnits || s.embarkedUnits.length === 0) continue;
    // Ro-Ro needs surviving amphibious landing craft to shuttle heavy armour ashore unless port already taken in Wave 1+
    if (s.typeId === 'ship-roro' && landingCraftLeft === 0) continue;
    const due = s.embarkedUnits.filter((u) => u.wave <= targetWave);
    if (due.length === 0) continue;
    s.embarkedUnits = s.embarkedUnits.filter((u) => u.wave > targetWave);
    s.offloadedUnitsCount = (s.offloadedUnitsCount ?? 0) + due.length;
    for (const u of due) {
      const idx = offloadedUnits.length;
      offloadedUnits.push({
        uid: u.uid,
        typeId: u.typeId,
        hullName: u.label,
        dx: (idx % 2 === 0 ? 1 : -1) * 28 + Math.floor(idx / 2) * 42,
        dy: (idx % 2 === 0 ? 1 : -1) * 18,
        headingDeg: 265,
        destroyed: false,
      });
      if (u.label) offloadedLabels.push(u.label);
    }
  }

  tf.landed = true;
  tf.offloadWaves = targetWave;
  const anyRemainingCargo = tf.ships.some(
    (s) => !s.destroyed && !s.burning && !s.withdrawing && (s.embarkedUnits?.length ?? 0) > 0,
  );
  const waveGap = Math.max(3, Math.round((oilerAlive ? 6 : 9) * campaignTempoById(c.campaignTempo).sovietClockScale));
  tf.nextOffloadHour = anyRemainingCargo && targetWave < 3 ? firstLight(c, c.elapsedHours + waveGap) : null;
  landStores(c, tf, tf.nextOffloadHour === null);

  const south = c.fronts.find((f) => f.id === 'south')!;
  south.active = true;

  // The first SA-8s of the follow-on division set up at the beach; everything else joins the column.
  const isBeachSam = (u: PersistentUnit): boolean => targetWave === 2 && u.uid.startsWith('amp-mrd-sa8');
  const beachSams = offloadedUnits.filter(isBeachSam).map((u, i) => ({ ...u, dx: i * 95 - 85, dy: i % 2 === 0 ? 65 : -65 }));
  if (targetWave === 2) beachSams.push(...batteryUnits('amp-sam2', theaterPackById(c.packId).sams.beachSecond));
  const columnUnits = offloadedUnits.filter((u) => !isBeachSam(u));

  if (targetWave === 1) {
    const pack = theaterPackById(c.packId);
    south.progressPct = Math.max(south.progressPct, 2);
    const bihn = c.airfields.find((a) => a.id === pack.beachheadBase)!;
    spawnCapturedAirfieldFacilities(c, bihn, 'south', 'seized');
    const beachPos = frontPosition(south);
    const ampCol: GroundFormation = {
      id: 'amp-south-armour',
      name: roroSurvived
        ? `${pack.isIceland ? '61st' : '336th Guards'} Naval Infantry & Motorized Rifle Spearhead`
        : `${pack.isIceland ? '61st' : '336th Guards'} Naval Infantry Beachhead Column`,
      faction: 'soviet',
      kind: 'armour-column',
      frontId: 'south',
      x: beachPos.x,
      y: beachPos.y,
      routeProgressPct: south.progressPct,
      units: columnUnits,
    };
    alignColumnAlongRoute(ampCol, south.route, south.progressPct, 1, 46);

    c.formations.push(
      ampCol,
      {
        id: 'amp-east-sa6',
        name: 'Soviet Beachhead Air Defence',
        faction: 'soviet',
        kind: 'sam-battery',
        frontId: 'south',
        airfieldId: bihn.id,
        x: bihn.x + 2_000,
        y: bihn.y - 3_000,
        units: batteryUnits('amp-sam', pack.sams.beach),
      },
    );
    return { landingCraftLeft, roroSurvived, murmanskSurvived, unitsAdded: offloadedUnits.length, offloadedLabels };
  }

  const col = c.formations.find((f) => f.id === 'amp-south-armour');
  if (col) {
    for (const u of columnUnits) col.units.push(u);
    alignColumnAlongRoute(col, south.route, south.progressPct, 1, 46);
  }
  c.formations.find((f) => f.id === 'amp-east-sa6')?.units.push(...beachSams);
  return { landingCraftLeft, roroSurvived, murmanskSurvived, unitsAdded: offloadedUnits.length, offloadedLabels };
}
