import { MARCH_1986_SEASON, Rng } from '../sim';
import { difficultyById, type DifficultyId } from './theater';
import { createWesternNatoSamFormations, ensureWesternNatoSamDefenses } from './capZones';
import {
  EAST_COAST_X_M, ENVELOPE_200NM_X_M, LANDING_SHIP_IDS, NORTH_ROUTE, SOUTH_ROUTE, TERRITORIAL_12NM_M, routeLengthKm,
  type AirfieldStatus, type AirheadStage, type CampaignClockInfo, type CampaignState, type EmbarkedCargoUnit,
  type GroundFormation, type GroundFront, type NavalTaskForce, type OrdnanceDepot, type PersistentUnit,
  type PilotRecord, type SovietAirInventory, type SovietAirTypeId, type SovietAirWingEntry, type NatoAirInventory,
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
    mc1000: 64,
    skyflash: 24,
    aim9l: 36,
    redTop: 18,
  };
}

/** Convert continuous `elapsedHours` (from 14 MAR 1986 06:00Z) into date, Zulu clock, day, and Icelandic March lighting. */
export function formatCampaignClock(elapsedHours: number): CampaignClockInfo {
  const hTotal = Math.max(0, Math.round(elapsedHours));
  const startHour = 6; // 06:00Z on 14 Mar 1986
  const absHours = startHour + hTotal;
  const dayOffset = Math.floor(absHours / 24);
  const hourOfDay = absHours % 24;
  const day = dayOffset + 1;
  const calDay = MARCH_1986_SEASON.startDayOfMonth + dayOffset;
  const dateLabel = calDay <= 31
    ? `${calDay} ${MARCH_1986_SEASON.monthLabel} ${MARCH_1986_SEASON.year}`
    : `${calDay - 31} APR ${MARCH_1986_SEASON.year}`;
  const zuluTime = `${String(hourOfDay).padStart(2, '0')}:00Z`;
  // Authentic mid-March high-latitude Icelandic light (~11.3 h daylight)
  const timeOfDay: CampaignState['timeOfDay'] =
    hourOfDay >= 6 && hourOfDay < 8 ? 'dawn'
      : hourOfDay >= 8 && hourOfDay < 13 ? 'morning'
        : hourOfDay >= 13 && hourOfDay < 17 ? 'afternoon'
          : 'dusk';
  return {
    day,
    dateLabel,
    zuluTime,
    timeOfDay,
    full: `${dateLabel} · ${zuluTime} (T+${hTotal}h)`,
  };
}

const ICELAND_WEATHER_WEIGHTS: ReadonlyArray<{ id: string; weight: number }> = [
  { id: 'clear', weight: 12 },
  { id: 'fair', weight: 24 },
  { id: 'showers', weight: 24 },
  { id: 'overcast', weight: 18 },
  { id: 'rain', weight: 14 },
  { id: 'storm', weight: 8 },
];

/** Roll realistic random March North Atlantic / Icelandic weather from the campaign RNG. */
export function rollIcelandWeather(rng: Rng): string {
  const total = ICELAND_WEATHER_WEIGHTS.reduce((s, w) => s + w.weight, 0);
  let r = rng.next() * total;
  for (const w of ICELAND_WEATHER_WEIGHTS) {
    r -= w.weight;
    if (r <= 0) return w.id;
  }
  return 'showers';
}

/** Interpolate (x, y) along a ground front's route by cumulative road arc-length for progressPct in 0..100. */
export function frontPosition(f: GroundFront): { x: number; y: number; sectorName: string } {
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
    'tu-22m3': mk('tu-22m3', 'Tu-22M3 Backfire-C', 'kola', 'Olenya / 57th MRAD', 8),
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

/** Authentic 37th Landing Ship Division (DESO) & MMP Ro-Ro per-ship embarked unit manifests. */
export function createDefaultShipManifests(): Record<string, EmbarkedCargoUnit[]> {
  return {
    'deso-tortsev': [
      { uid: 'amp-inf-1', typeId: 'naval-infantry', label: '61st Naval Inf. Platoon', wave: 1 },
      { uid: 'amp-pt76-1', typeId: 'pt-76', label: 'PT-76B Amphibious Tank', wave: 1 },
      { uid: 'amp-btr-1', typeId: 'btr-80', label: 'BTR-80 APC', wave: 1 },
      { uid: 'amp-fuel-1', typeId: 'kamaz-fuel', label: 'KamAZ-4310 POL Bowzer', wave: 1 },
      { uid: 'amp-w2-1', typeId: 'naval-infantry', label: '2nd Echelon Naval Inf.', wave: 2 },
    ],
    'deso-ilyichev': [
      { uid: 'amp-pt76-2', typeId: 'pt-76', label: 'PT-76B Amphibious Tank', wave: 1 },
      { uid: 'amp-mtlb-1', typeId: 'mt-lb', label: 'MT-LB Command Tractor', wave: 1 },
      { uid: 'amp-bm21-1', typeId: 'bm-21', label: 'BM-21 Grad MRL', wave: 1 },
      { uid: 'amp-zsu-1', typeId: 'zsu-23-4', label: 'ZSU-23-4 Shilka SPAAG', wave: 1 },
      { uid: 'amp-w2-2', typeId: 'bmp-2', label: 'BMP-2 IFV', wave: 2 },
    ],
    'deso-gornyak': [
      { uid: 'amp-t80-1', typeId: 't-80bv', label: 'T-80BV MBT', wave: 1 },
      { uid: 'amp-btr-2', typeId: 'btr-80', label: 'BTR-80 APC', wave: 1 },
      { uid: 'amp-sa8-1', typeId: 'sa-8-telar', label: 'SA-8B Gecko TELAR', wave: 1 },
      { uid: 'amp-w3-1', typeId: 'bmp-2', label: 'BMP-2 IFV', wave: 3 },
    ],
    'deso-pobedonosets': [
      { uid: 'amp-spg-1', typeId: 'spg-2s3', label: '2S3 Akatsiya 152mm SPG', wave: 1 },
      { uid: 'amp-bmp-1', typeId: 'bmp-2', label: 'BMP-2 IFV', wave: 1 },
      { uid: 'amp-w2-3', typeId: 'pt-76', label: 'PT-76B Recon Tank', wave: 2 },
    ],
    'deso-bdk45': [
      { uid: 'amp-t80-2', typeId: 't-80bv', label: 'T-80BV MBT', wave: 1 },
      { uid: 'amp-sa13-1', typeId: 'sa-13-telar', label: 'SA-13 Gopher IR-SAM', wave: 1 },
      { uid: 'amp-w3-2', typeId: 'naval-infantry', label: '3rd Echelon Naval Inf.', wave: 3 },
    ],
    'deso-aist-1': [
      { uid: 'amp-inf-2', typeId: 'naval-infantry', label: 'Air-Cushion Assault Squad', wave: 1 },
      { uid: 'amp-pt76-3', typeId: 'pt-76', label: 'PT-76B Assault Tank', wave: 1 },
    ],
    'deso-aist-2': [
      { uid: 'amp-bmd-1', typeId: 'bmd-2', label: 'BMD-2 Airborne IFV', wave: 1 },
    ],
    'deso-ondatra-1': [
      { uid: 'amp-w2-4', typeId: 'ural-4320', label: 'Ural-4320 Munitions Truck', wave: 2 },
    ],
    'deso-ondatra-2': [
      { uid: 'amp-w3-3', typeId: 'kamaz-fuel', label: 'KamAZ-4310 Reserve Fuel', wave: 3 },
    ],
    'deso-roro': [
      { uid: 'amp-t72-1', typeId: 't-72b', label: 'T-72B Heavy Tank', wave: 2 },
      { uid: 'amp-t72-2', typeId: 't-72b', label: 'T-72B Heavy Tank', wave: 2 },
      { uid: 'amp-t72-3', typeId: 't-72b', label: 'T-72B Heavy Tank', wave: 3 },
      { uid: 'amp-t72-4', typeId: 't-72b', label: 'T-72B Heavy Tank', wave: 3 },
    ],
  };
}

/** Ensure any loaded/legacy CampaignState has valid persistent Soviet air accounting and NATO readiness fields. */
export function ensureCampaignAccounting(c: CampaignState): CampaignState {
  if (!c.sovietAir) {
    c.sovietAir = createInitialSovietAirInventory();
    if (!isKievAlive(c)) {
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
    c.natoAir = createInitialNatoAirInventory();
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

  // Upgrade legacy coarse fronts to real Icelandic Route 1 road polylines
  for (const f of c.fronts) {
    if (f.route.length < 20) {
      f.route = f.id === 'north' ? NORTH_ROUTE : SOUTH_ROUTE;
    }
  }

  // Migrate legacy water/cliff airfield & SAM/formation coordinates cleanly
  const biis = c.airfields.find((a) => a.id === 'BIIS');
  if (biis && biis.x === -24_000 && biis.y === 230_000) {
    biis.x = -23_999;
    biis.y = 231_235;
  }
  for (const af of c.airfields) {
    if (af.siegeHoursLeft === undefined) af.siegeHoursLeft = null;
    if (af.siegeAttackerFront === undefined) af.siegeAttackerFront = null;
  }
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

  // Backfill ship speeds & per-ship embarked manifests on legacy saves
  const manifests = createDefaultShipManifests();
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

  ensureWesternNatoSamDefenses(c);
  if (c.natoReliefArrived && !c.formations.some((f) => f.id.startsWith('nato-relief-'))) {
    spawnNatoReliefFormations(c);
  }
  c.natoAirSuperiorityPct = computeNatoAirSuperiorityPct(c);
  return c;
}

/**
 * Spawn or advance persistent Royal Marine / USMC blocking companies along Route 1 once NATO relief arrives (T+48h+).
 * Strictly gated by `c.natoReliefArrived` (zero NATO ground brigades pre-relief per ADR-011).
 */
export function spawnNatoReliefFormations(c: CampaignState, reinforceWave = false): void {
  if (!c.natoReliefArrived) return;
  for (const front of c.fronts) {
    if (!front.active) continue;
    const id = `nato-relief-${front.id}`;
    const blockPct = Math.min(96, front.progressPct + (front.id === 'north' ? 1.2 : 1.5));
    const anchor = frontPosition({ ...front, progressPct: blockPct });
    const existing = c.formations.find((f) => f.id === id);

    const placeAlongRoute = (idx: number, uid: string, typeId: string, hullName: string): PersistentUnit => {
      const p = frontPosition({ ...front, progressPct: Math.min(97.5, blockPct + idx * 0.12) });
      return {
        uid,
        typeId,
        hullName,
        dx: Math.round(p.x - anchor.x),
        dy: Math.round(p.y - anchor.y),
        headingDeg: 90,
        destroyed: false,
      };
    };

    if (!existing) {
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
      c.formations.push({
        id,
        name: front.id === 'north'
          ? 'Royal Marines 45 Commando Blocking Group (Route 1 North)'
          : '2nd Marine / RM Hellisheiði Blocking Force (Route 1 South)',
        faction: 'nato',
        kind: 'armour-column',
        frontId: front.id,
        x: anchor.x,
        y: anchor.y,
        units: specs.map(([typeId, label], i) => placeAlongRoute(i, `${id}-${i + 1}`, typeId, label)),
      });
    } else {
      if (front.progressPct < 98) {
        existing.x = anchor.x;
        existing.y = anchor.y;
        let liveIdx = 0;
        for (const u of existing.units) {
          if (u.destroyed) continue;
          const p = frontPosition({ ...front, progressPct: Math.min(97.5, blockPct + liveIdx * 0.12) });
          u.dx = Math.round(p.x - anchor.x);
          u.dy = Math.round(p.y - anchor.y);
          liveIdx++;
        }
      }
      if (reinforceWave) {
        const baseIdx = existing.units.filter((u) => !u.destroyed).length;
        const extras: Array<[string, string]> = [
          ['lav-25', 'NATO 2nd Brigade LAV-25'],
          ['scorpion', 'NATO 2nd Brigade Scorpion'],
          ['m109', 'NATO 2nd Brigade M109 Howitzer'],
        ];
        extras.forEach(([typeId, label], k) => {
          existing.units.push(placeAlongRoute(baseIdx + k, `${id}-w2-${k + 1}`, typeId, label));
        });
      }
    }
  }
}

/**
 * Spawn, advance, or reconstitute (after +6h delay) Soviet Route 1 rear-area supply shuttles
 * running between eastern airheads/beachheads and advancing spearhead columns.
 */
export function ensureSovietSupplyConvoys(c: CampaignState): void {
  for (const front of c.fronts) {
    if (!front.active || front.progressPct < 8) continue;
    const id = `sov-supply-${front.id}`;
    const liveSpearhead = c.formations
      .filter((f) => f.faction === 'soviet' && f.kind === 'armour-column' && f.frontId === front.id)
      .reduce((acc, f) => acc + liveCount(f.units), 0);
    const existing = c.formations.find((f) => f.id === id);

    if (liveSpearhead <= 0) continue;

    const supPct = Math.max(3, Math.round(front.progressPct * 0.45));
    const anchor = frontPosition({ ...front, progressPct: supPct });
    const buildUnits = (tag: string): PersistentUnit[] => {
      const specs: Array<[string, string]> = [
        ['ural-4320', `Supply Truck (${front.id.toUpperCase()} Log-1)`],
        ['kamaz-fuel', `KamAZ Fuel Tanker (${front.id.toUpperCase()} POL-1)`],
        ['ural-4320', `Ammunition Truck (${front.id.toUpperCase()} Log-2)`],
        ['kamaz-fuel', `KamAZ Fuel Tanker (${front.id.toUpperCase()} POL-2)`],
        ['btr-80', `Convoy Escort BTR-80 (${front.id.toUpperCase()})`],
      ];
      return specs.map(([typeId, hullName], idx) => {
        const p = frontPosition({ ...front, progressPct: Math.max(1.5, supPct - idx * 0.14) });
        return {
          uid: `${id}${tag}-${idx + 1}`,
          typeId,
          hullName,
          dx: Math.round(p.x - anchor.x),
          dy: Math.round(p.y - anchor.y),
          headingDeg: 270,
          destroyed: false,
        };
      });
    };

    if (!existing) {
      c.formations.push({
        id,
        name: front.id === 'north'
          ? 'Soviet Route 1 Northern Logistics Shuttle (BIEG → Front)'
          : 'Soviet Route 1 Southern Logistics Shuttle (BIHN → Front)',
        faction: 'soviet',
        kind: 'logistics',
        frontId: front.id,
        x: anchor.x,
        y: anchor.y,
        reconstituteAtHour: null,
        units: buildUnits(''),
      });
    } else if (liveCount(existing.units) > 0) {
      existing.x = anchor.x;
      existing.y = anchor.y;
      existing.reconstituteAtHour = null;
      let liveIdx = 0;
      for (const u of existing.units) {
        if (u.destroyed) continue;
        const p = frontPosition({ ...front, progressPct: Math.max(1.5, supPct - liveIdx * 0.14) });
        u.dx = Math.round(p.x - anchor.x);
        u.dy = Math.round(p.y - anchor.y);
        liveIdx++;
      }
    } else {
      if (existing.reconstituteAtHour == null) {
        existing.reconstituteAtHour = c.elapsedHours + 6;
      } else if (c.elapsedHours >= existing.reconstituteAtHour) {
        existing.x = anchor.x;
        existing.y = anchor.y;
        existing.reconstituteAtHour = null;
        existing.units = buildUnits(`-t${c.turn}`);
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
  const vtaLive = c.sovietAir['il-76md'].available + c.sovietAir['an-22'].available + c.sovietAir['an-12'].available;
  const vtaScale = vtaLive >= 8 ? 1 : vtaLive >= 4 ? 0.75 : 0.5;
  const add = (id: SovietAirTypeId, n: number) => {
    const qty = Math.max(1, Math.round(n * vtaScale));
    const e = c.sovietAir[id];
    e.committed += qty;
    e.available += qty;
    e.base = `${airfieldId} Soviet Airhead`;
  };
  if (tier === 'supplying') {
    add('su-25', 4);
    add('mi-24v', 4);
    add('mig-23mld', 4);
  } else {
    add('mig-29', 6);
    add('su-27s', 4);
    if (airfieldId === 'BIAR') add('mig-31', 4);
  }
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
  const out: string[] = [];
  if (!c.hostilitiesOpen) {
    out.push('Soviet Northern Fleet steaming west at 200 NM — approaching 12 NM territorial waters limit in ~12h.');
    return out;
  }
  for (const af of c.airfields) {
    if (af.owner === 'contested' && af.siegeHoursLeft !== undefined && af.siegeHoursLeft !== null) {
      out.push(`${af.id} UNDER SIEGE — NATO garrison delaying Soviet advance (~${Math.max(1, af.siegeHoursLeft)}h).`);
      continue;
    }
    if (af.owner !== 'soviet') continue;
    if (af.airheadStage === 'cratered' && af.repairCompleteHour !== null) {
      const rem = Math.max(1, af.repairCompleteHour - c.elapsedHours);
      out.push(`${af.id} runway cratered — Soviet engineer repair est. in ~${rem}h.`);
    } else if (af.airheadStage === 'seized' && af.stageNextHour !== null) {
      const rem = Math.max(1, af.stageNextHour - c.elapsedHours);
      out.push(`${af.id} VTA supply staging — Su-25 / MiG-23MLD arrival est. in ~${rem}h (crater strip to block!).`);
    } else if (af.airheadStage === 'supplying' && af.stageNextHour !== null) {
      const rem = Math.max(1, af.stageNextHour - c.elapsedHours);
      out.push(`${af.id} fighter ferry staging — Su-27S / MiG-29 full CAP est. in ~${rem}h!`);
    }
  }
  const deso = c.taskForces.find((t) => t.id === 'tf-deso');
  if (deso && deso.nextOffloadHour !== null) {
    const lstLeft = deso.ships.filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length;
    if (lstLeft > 0) {
      const rem = Math.max(1, deso.nextOffloadHour - c.elapsedHours);
      out.push(`Soviet 37th LSD (${lstLeft} landing vessels) — next beach offload wave in ~${rem}h.`);
    }
  }
  if (!c.natoReliefArrived && c.status === 'active') {
    const rem = Math.max(3, Math.round(c.natoReliefEtaHour - c.elapsedHours));
    const delta = c.natoReliefEtaHour - 48;
    const deltaNote = delta < 0 ? ` (${Math.abs(delta)}h AHEAD of schedule thanks to your strikes!)` : delta > 0 ? ` (+${delta}h DELAYED by enemy air/SAM threat)` : '';
    out.push(`NATO Ground Forces: NONE (Air Power Only) — Marine airlift ETA ~${rem}h (T+${c.natoReliefEtaHour}h)${deltaNote}.`);
  }
  if (c.squadron.airframesAvailable < c.squadron.airframesMax) {
    const rem = Math.max(1, c.squadron.nextReplacementHour - c.elapsedHours);
    out.push(`RAF UK Ferry Replacement (+1 TSR-2) ETA ~${rem}h.`);
  }
  return out;
}

/** Create a fresh Day 1 Turn 1 Operation Northern Watch campaign (200 NM offshore peacetime shadowing). */
export function newCampaign(difficulty: DifficultyId = 'normal', seed = 1986): CampaignState {
  const startRng = new Rng(((seed ^ 0x517cc1b7) >>> 0) || 1);
  const clk = formatCampaignClock(0);
  return {
    version: 4,
    seed,
    difficulty,
    turn: 1,
    day: clk.day,
    elapsedHours: 0,
    phase: 1,
    hostilitiesOpen: false,
    territorialWatersBreached: false,
    timeOfDay: clk.timeOfDay,
    weather: rollIcelandWeather(startRng),
    status: 'active',
    evacuationFlown: false,
    consecutiveFailures: 0,
    lastLuckNote: null,
    natoReliefArrived: false,
    natoReliefEtaHour: 48,
    natoAirSuperiorityPct: 42,
    sovietAir: createInitialSovietAirInventory(),
    natoAir: createInitialNatoAirInventory(),
    ordnanceDepot: createInitialOrdnanceDepot(),
    squadron: {
      name: 'RAF No. 617 Sqn Detachment (NAS Keflavík)',
      homeBase: 'BIKF',
      airframesAvailable: 14,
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
          withCargo({ uid: 'deso-tortsev', typeId: 'ship-alligator', hullName: 'Aleksandr Tortsev', dx: 0, dy: 0, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-ilyichev', typeId: 'ship-alligator', hullName: 'Petr Ilyichev', dx: 700, dy: 620, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-gornyak', typeId: 'ship-ropucha', hullName: 'Olenegorskiy Gornyak', dx: 700, dy: -620, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-pobedonosets', typeId: 'ship-ropucha', hullName: 'Georgiy Pobedonosets', dx: 1550, dy: 420, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-bdk45', typeId: 'ship-ropucha', hullName: 'BDK-45', dx: 1550, dy: -420, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-aist-1', typeId: 'ship-aist', hullName: 'MDK-88 (Aist LCAC)', dx: -520, dy: 480, headingDeg: 270, destroyed: false }),
          withCargo({ uid: 'deso-aist-2', typeId: 'ship-aist', hullName: 'MDK-113 (Aist LCAC)', dx: -520, dy: -480, headingDeg: 270, destroyed: false }),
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
      `${clk.dateLabel} ${clk.zuluTime} — SOSUS & maritime patrol plot a major Soviet Northern Fleet deployment ~200 NM east of Iceland. Intentions unconfirmed (SUMMEREX-86 exercise or invasion?). NATO has ZERO ground forces on Iceland; TSR-2 tasked for long-range Weapons Hold shadowing overflight.`,
    ],
    lastDebrief: null,
  };
}

export function liveCount(units: ReadonlyArray<PersistentUnit>): number {
  return units.filter((u) => !u.destroyed).length;
}

export interface FrontAdvanceRate {
  spearheadUnits: number;
  pushPct: number;
  marchKmPerTurn: number;
  hasFuelTruck: boolean;
  artilleryCount: number;
  hasForwardCas: boolean;
  hasCarrierCas: boolean;
  factors: string[];
  modifiers: string[];
}

/**
 * Compute how fast a Soviet ground front advances per 3-hour surge turn using live spearhead units,
 * real road length, air cover, fuel logistics, naval gunfire support, airfield sieges, and NATO blocking strength.
 * Shared single source of truth between turnResolver.ts and forecast.ts.
 */
export function computeFrontAdvanceRate(
  c: CampaignState,
  front: GroundFront,
  frontKillsThisTurn = 0,
): FrontAdvanceRate {
  const diff = difficultyById(c.difficulty);
  const fighterAirhead = activeSovietFighterAirhead(c);
  const operationalAirhead = activeSovietAirhead(c);
  const kievAlive = isKievAlive(c);
  const murmanskAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-sverdlov' && !s.destroyed && !s.burning && !s.withdrawing));
  const oilerAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-chilikin' && !s.destroyed && !s.burning && !s.withdrawing));
  const hasForwardCas = Boolean(fighterAirhead) && ((c.sovietAir?.['su-25']?.available ?? 0) + (c.sovietAir?.['mi-24v']?.available ?? 0) > 0);
  const hasCarrierCas = kievAlive && (c.sovietAir?.['yak-38']?.available ?? 0) > 0;

  const columns = c.formations.filter((f) => f.faction === 'soviet' && f.frontId === front.id && f.kind === 'armour-column');
  const spearheadUnits = columns.reduce((acc, f) => acc + liveCount(f.units), 0);
  if (!front.active || spearheadUnits === 0) {
    return {
      spearheadUnits,
      pushPct: 0,
      marchKmPerTurn: 0,
      hasFuelTruck: false,
      artilleryCount: 0,
      hasForwardCas,
      hasCarrierCas,
      factors: [],
      modifiers: spearheadUnits === 0 && front.active ? ['Spearhead shattered'] : [],
    };
  }

  const besieged = c.airfields.find(
    (af) => af.owner === 'contested' && af.siegeAttackerFront === front.id && (af.siegeHoursLeft ?? 0) > 0,
  );
  const hasFuelTruck = columns.some((f) => f.units.some((u) => !u.destroyed && u.typeId === 'kamaz-fuel'));
  const artilleryCount = columns.reduce((acc, f) => acc + f.units.filter((u) => !u.destroyed && (u.typeId === 'bm-21' || u.typeId === 'spg-2s3')).length, 0);
  const supplyConvoy = c.formations.find((f) => f.faction === 'soviet' && f.kind === 'logistics' && f.frontId === front.id);
  const supplyInterdicted = Boolean(
    supplyConvoy
    && front.progressPct >= 8
    && !supplyConvoy.units.some((u) => !u.destroyed && (u.typeId === 'ural-4320' || u.typeId === 'kamaz-fuel')),
  );
  if (besieged) {
    return {
      spearheadUnits,
      pushPct: 0,
      marchKmPerTurn: 0,
      hasFuelTruck,
      artilleryCount,
      hasForwardCas,
      hasCarrierCas,
      factors: ['airfield-siege'],
      modifiers: [`Pinned fighting at ${besieged.id} (${besieged.siegeHoursLeft}h siege)`],
    };
  }

  const airMod = hasForwardCas ? 1.22 : hasCarrierCas ? 1.05 : operationalAirhead ? 0.88 : 0.74;
  const fuelMod = hasFuelTruck ? 1.0 : 0.75;
  const supplyMod = supplyInterdicted ? 0.80 : 1.0;
  const navalMod = front.id === 'south'
    ? (murmanskAlive ? 1.08 : 0.90) * (oilerAlive ? 1.0 : 0.85)
    : 1.0;
  const shockMod = frontKillsThisTurn >= 2 ? 0.72 : frontKillsThisTurn === 1 ? 0.88 : 1.0;
  const totalKm = Math.max(120, routeLengthKm(front.route));
  const rawKm = Math.min(
    44,
    (spearheadUnits * 2.2 * diff.lethalityScale * airMod * fuelMod * supplyMod * navalMod * shockMod) - front.natoStrength * 0.35,
  );
  const marchKmPerTurn = Math.max(0, Math.round(rawKm));
  const pushPct = Math.max(
    front.natoStrength >= 35 && rawKm <= 2 ? 0 : 1,
    Math.round((Math.max(0, rawKm) / totalKm) * 100),
  );

  const factors: string[] = [];
  if (!hasFuelTruck) factors.push('fuel-starved');
  if (supplyInterdicted) factors.push('supply-interdicted');
  if (!hasForwardCas && !hasCarrierCas) factors.push('no air cover');
  if (frontKillsThisTurn >= 2) factors.push('interdiction-disrupted');

  const modifiers: string[] = [];
  if (hasForwardCas) modifiers.push('Forward CAS (+22%)');
  else if (hasCarrierCas) modifiers.push('Kiev Yak-38 CAS (+5%)');
  else modifiers.push(operationalAirhead ? 'No CAS (-12%)' : 'Airheads cratered (-26%)');
  if (!hasFuelTruck) modifiers.push('Fuel-starved (-25%)');
  if (supplyInterdicted) modifiers.push('Supply convoy interdicted (-20%)');
  if (front.id === 'south') {
    if (murmanskAlive) modifiers.push('Murmansk NGS (+8%)');
    else modifiers.push('No NGS (-10%)');
    if (!oilerAlive) modifiers.push('Oiler sunk (-15%)');
  }
  if (front.natoStrength > 0) modifiers.push(`NATO Marines ${front.natoStrength}%`);

  return {
    spearheadUnits,
    pushPct,
    marchKmPerTurn,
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
  af.owner = 'soviet';
  af.operational = true;
  af.airheadStage = stage;
  af.repairCompleteHour = null;
  af.stageNextHour = stage === 'seized' ? c.elapsedHours + 3 : stage === 'supplying' ? c.elapsedHours + 6 : null;

  const existing = c.formations.find((f) => f.id === fmId);
  const freshUnits: PersistentUnit[] = [
    { uid: `${fmId}-rwy`, typeId: 'runway', hullName: `${af.id} Main Runway`, dx: 0, dy: 0, headingDeg: 35, destroyed: false },
    { uid: `${fmId}-pol`, typeId: 'fuel-tank', hullName: `${af.id} Jet Fuel Depot`, dx: 240, dy: 140, headingDeg: 0, destroyed: false },
    { uid: `${fmId}-farp`, typeId: 'farp-pad', hullName: `${af.id} Fighter Revetment & Arming Pad`, dx: -180, dy: 120, headingDeg: 0, destroyed: false },
    { uid: `${fmId}-ammo`, typeId: 'ammo-dump', hullName: `${af.id} Airhead Munitions Revetment`, dx: 310, dy: -160, headingDeg: 0, destroyed: false },
    { uid: `${fmId}-zsu`, typeId: 'zsu-23-4', hullName: `${af.id} Runway AAA`, dx: -140, dy: -190, headingDeg: 270, destroyed: false },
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

/** Spawn Soviet 76th Guards VDV airhead & vanguard on Egilsstaðir (BIEG) — triggers the scenario turning HOT! */
export function spawnVdvAirhead(c: CampaignState, stage: AirheadStage = 'seized'): void {
  if (c.formations.some((f) => f.id === 'vdv-bieg-sam')) return;
  const bieg = c.airfields.find((a) => a.id === 'BIEG')!;
  spawnCapturedAirfieldFacilities(c, bieg, 'north', stage);
  const north = c.fronts.find((f) => f.id === 'north')!;
  north.active = true;
  north.progressPct = Math.max(north.progressPct, 4);
  const startPos = frontPosition(north);
  c.formations.push(
    {
      id: 'vdv-bieg-sam',
      name: 'VDV Air-Mobile SA-11 / SA-8 Battery (Egilsstaðir)',
      faction: 'soviet',
      kind: 'sam-battery',
      frontId: 'north',
      x: 380_399,
      y: 166_465,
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
      name: '76th Guards VDV Air-Assault Spearhead',
      faction: 'soviet',
      kind: 'armour-column',
      frontId: 'north',
      x: startPos.x,
      y: startPos.y,
      units: [
        { uid: 'vdv-arm-1', typeId: 'bmd-2', dx: 0, dy: 0, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-2', typeId: 'bmd-2', dx: 65, dy: 25, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-3', typeId: 'bmd-2', dx: 130, dy: -20, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-4', typeId: 'mt-lb', dx: 195, dy: 10, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-5', typeId: 'sa-13-telar', dx: 90, dy: -65, headingDeg: 270, destroyed: false },
        { uid: 'vdv-arm-6', typeId: 'zsu-23-4', dx: 150, dy: 70, headingDeg: 270, destroyed: false },
        { uid: 'vdv-arm-7', typeId: 'naval-infantry', dx: 245, dy: 30, headingDeg: 275, destroyed: false },
        { uid: 'vdv-arm-8', typeId: 'kamaz-fuel', dx: 315, dy: -15, headingDeg: 275, destroyed: false },
      ],
    },
  );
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
  tf.nextOffloadHour = anyRemainingCargo && targetWave < 3 ? c.elapsedHours + (oilerAlive ? 6 : 9) : null;

  const south = c.fronts.find((f) => f.id === 'south')!;
  south.active = true;

  if (targetWave === 1) {
    south.progressPct = Math.max(south.progressPct, 2);
    const bihn = c.airfields.find((a) => a.id === 'BIHN')!;
    spawnCapturedAirfieldFacilities(c, bihn, 'south', 'seized');
    const beachPos = frontPosition(south);

    c.formations.push(
      {
        id: 'amp-south-armour',
        name: roroSurvived ? '61st Naval Infantry & Motorized Rifle Spearhead' : '61st Naval Infantry Beachhead Column',
        faction: 'soviet',
        kind: 'armour-column',
        frontId: 'south',
        x: beachPos.x,
        y: beachPos.y,
        units: offloadedUnits,
      },
      {
        id: 'amp-east-sa6',
        name: 'Soviet Beachhead SA-6 Gainful / SA-11 SAM Umbrella',
        faction: 'soviet',
        kind: 'sam-battery',
        frontId: 'south',
        x: 358_404,
        y: 52_334,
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
    return { landingCraftLeft, roroSurvived, murmanskSurvived, unitsAdded: offloadedUnits.length, offloadedLabels };
  }

  const col = c.formations.find((f) => f.id === 'amp-south-armour');
  if (col) {
    const baseLen = col.units.length;
    offloadedUnits.forEach((u, i) => {
      u.dx = -60 - (baseLen + i) * 18;
      col.units.push(u);
    });
  }
  return { landingCraftLeft, roroSurvived, murmanskSurvived, unitsAdded: offloadedUnits.length, offloadedLabels };
}
