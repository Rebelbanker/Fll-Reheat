import {
  ensureCampaignAccounting,
  frontDistanceToCapitalKm,
  frontPosition,
  isKievAlive,
  LANDING_SHIP_IDS,
  type CampaignState,
  type GroundFormation,
  type SovietAirWingEntry,
} from './engine';
import { aboutCount, fuelReport, isLocated, knownCount } from './intel';
import { frontDef, nmOffshore, theaterPackById, type TheaterPackDescriptor } from './theaterPacks';
import { fill } from './words';

// Pure-TypeScript SACLANT Order of Battle (OOB) & Force Accounting Snapshot.
// What NATO's staff can say about the Soviet forces (ADR-053): ships are counted on radar and kills are known, but vehicles, cargo and aircraft
// left are rough figures. Plus how the player's actions have affected NATO's ability to fight back.

export interface NavalOobGroup {
  id: string;
  name: string;
  locationLabel: string;
  posture: string;
  aliveCount: number;
  totalCount: number;
  landingCraftAlive: number;
  /** Some of its ships still have troops or vehicles aboard. */
  loaded: boolean;
  ships: Array<{
    uid: string;
    name: string;
    typeId: string;
    destroyed: boolean;
    loaded: boolean;
  }>;
  strategicNote: string;
}

export interface GroundOobEntry {
  id: string;
  name: string;
  kind: GroundFormation['kind'];
  locationLabel: string;
  /** "about 20", "12" after a flight has counted them, "none left". */
  countLabel: string;
  shattered: boolean;
  statusNote: string;
}

export interface AirOobGroup {
  id: 'kiev' | 'kola' | 'vta' | 'airhead';
  title: string;
  statusLabel: string;
  /** What is thought to be left. */
  strengthLabel: string;
  availableTotal: number;
  committedTotal: number;
  lostTotal: number;
  wings: SovietAirWingEntry[];
}

export interface OrderOfBattleSnapshot {
  naval: NavalOobGroup[];
  ground: GroundOobEntry[];
  air: AirOobGroup[];
  totals: {
    shipsAlive: number;
    shipsTotal: number;
    landingCraftAlive: number;
    landingCraftTotal: number;
    loadedShips: number;
    groundLabel: string;
    groundLost: number;
    airLabel: string;
    airLost: number;
  };
  natoImpact: {
    airSuperiorityPct: number;
    alliedStrikesActive: boolean;
    reliefEtaHour: number;
    reliefDeltaHours: number;
    reliefArrived: boolean;
    summaryLine: string;
  };
}

function formatNavalLocation(x: number, y: number, anchored: boolean, c: CampaignState, pack: TheaterPackDescriptor): string {
  if (!c.hostilitiesOpen) return fill(pack.words.fleetOffshore, { nm: nmOffshore(pack, x, y) });
  const beach = pack.forces.airfields[pack.beachheadBase] ?? pack.forces.airfields[pack.homeBase]!;
  const nm = Math.max(2, Math.round(Math.hypot(x - beach.x, y - beach.y) / 1852));
  return fill(anchored ? pack.words.fleetAnchored : pack.words.fleetSeaward, { nm });
}

/** Build an exact live accounting snapshot of all Soviet naval, ground, and air forces plus NATO impact metrics. */
export function buildOrderOfBattle(raw: CampaignState): OrderOfBattleSnapshot {
  const c = ensureCampaignAccounting({ ...raw, sovietAir: raw.sovietAir ? { ...raw.sovietAir } : raw.sovietAir });
  const pack = theaterPackById(c.packId);

  // 1. Naval Task Forces
  const naval: NavalOobGroup[] = c.taskForces.map((tf) => {
    const alive = tf.ships.filter((s) => !s.destroyed);
    const landingCraftAlive = alive.filter((s) => LANDING_SHIP_IDS.has(s.typeId)).length;
    const kievAlive = alive.some((s) => s.typeId === 'ship-kiev');
    const murmanskAlive = alive.some((s) => s.typeId === 'ship-sverdlov');
    const oilerAlive = alive.some((s) => s.typeId === 'ship-chilikin');
    const roroAlive = alive.some((s) => s.typeId === 'ship-roro');
    const kirovAlive = alive.some((s) => s.typeId === 'ship-kirov');

    let strategicNote = '';
    if (alive.length === 0) {
      strategicNote = 'TASK FORCE DESTROYED — eliminated from theater.';
    } else if (tf.role === 'carrier') {
      strategicNote = pack.hasCarrier
        ? (kievAlive
          ? 'Carrier Kiev AFLOAT, flying Yak-38M jets and Ka-27 helicopters.'
          : 'CARRIER KIEV SUNK — all shipborne Yak-38M & Ka-27 air support permanently eliminated!')
        : pack.words.screenNote;
    } else if (tf.role === 'supply') {
      const loads = alive.reduce((n, s) => n + (s.supplyLoads ?? 0), 0);
      strategicNote = loads > 0 ? 'Low in the water: loaded with supplies for a column' : 'Riding high: empty, on the way home for another load';
    } else if (tf.role === 'kug') {
      strategicNote = kirovAlive
        ? `Anchored S-300F / SA-N-6 air-cover umbrella active over ${pack.words.coverArea}.`
        : 'Flagship Kirov SUNK — naval SAM umbrella degraded, NATO air superiority rising.';
    } else {
      const notes: string[] = [];
      notes.push(tf.goneHome ? 'Landing ships unloaded and gone home' : landingCraftAlive > 0 ? `${landingCraftAlive} landing craft afloat` : 'ALL landing craft sunk (offloads halted)');
      if (!murmanskAlive) notes.push('Gun cruiser sunk (no 152mm NGS)');
      if (!oilerAlive && !tf.goneHome) notes.push('Oiler sunk (9h slow cycle)');
      if (!roroAlive && !tf.goneHome) notes.push('Ro-Ro sunk (no second tank wave)');
      strategicNote = notes.join(' · ');
    }

    const loaded = alive.some((s) => (s.embarkedUnits?.length ?? 0) > 0);
    return {
      id: tf.id,
      name: tf.name,
      locationLabel: formatNavalLocation(tf.x, tf.y, tf.anchored, c, pack),
      posture: alive.length === 0 ? 'ELIMINATED' : tf.anchored ? 'ANCHORED' : 'UNDERWAY',
      aliveCount: alive.length,
      totalCount: tf.ships.length,
      landingCraftAlive,
      loaded,
      ships: tf.ships.map((s) => {
        return {
          uid: s.uid,
          name: s.hullName ?? s.typeId,
          typeId: s.typeId,
          destroyed: s.destroyed,
          loaded: !s.destroyed && (s.embarkedUnits?.length ?? 0) > 0,
        };
      }),
      strategicNote: loaded ? `${strategicNote} · troops and vehicles still aboard` : strategicNote,
    };
  });

  // 2. Ground Formations & Locations
  const ground: GroundOobEntry[] = [];
  for (const fm of c.formations) {
    if (fm.faction !== 'soviet' || fm.kind === 'airfield') continue;
    const alive = fm.units.filter((u) => !u.destroyed);
    const front = c.fronts.find((f) => f.id === fm.frontId);
    let locationLabel = frontDef(c, fm.frontId).place;
    let statusNote = alive.length === 0 ? 'Destroyed' : 'Seen by locals';

    if (fm.kind === 'armour-column' && front) {
      const p = frontPosition(front);
      const km = frontDistanceToCapitalKm(front, pack.id);
      locationLabel = `${p.sectorName} (${Math.round(front.progressPct)}% · ${km} km to ${pack.capitalName})`;
      if (alive.length === 0) {
        statusNote = 'SHATTERED — advance halted!';
      } else {
        const loads = c.supply?.atFront[front.id];
        statusNote = loads === undefined ? 'On the road' : fuelReport(loads);
        statusNote = statusNote[0]!.toUpperCase() + statusNote.slice(1);
      }
    } else if (fm.kind === 'site') {
      locationLabel = fm.airfieldId ?? pack.words.area;
      statusNote = alive.length === 0 ? 'Destroyed' : 'Position known';
    } else if (fm.kind === 'sam-battery') {
      const front = c.fronts.find((f) => f.id === fm.frontId);
      const near = fm.siteRoutePct !== undefined && front
        ? frontPosition({ ...front, progressPct: fm.siteRoutePct }).sectorName
        : fm.airfieldId ?? frontDef(c, fm.frontId).base;
      locationLabel = fm.siteRoutePct !== undefined ? `${near}, behind the column` : near === pack.beachheadBase ? `${near} Beachhead` : `${near} Sector`;
      statusNote = alive.length === 0
        ? 'SILENCED — NATO air corridor open'
        : isLocated(c, fm) ? 'Position known' : `Reported by locals near ${near}. Exact position not known until its radar comes on.`;
    }

    ground.push({
      id: fm.id,
      name: fm.name,
      kind: fm.kind,
      locationLabel,
      countLabel: alive.length === 0 ? 'none left' : isLocated(c, fm) ? knownCount(c, fm) : 'not located',
      shattered: alive.length === 0,
      statusNote,
    });
  }

  // 3. Soviet Air Forces (Permanent Losses Tracked)
  const kievAlive = isKievAlive(c);
  const opAirheads = c.airfields.filter((a) => a.owner === 'soviet' && a.operational);
  const crateredAirheads = c.airfields.filter((a) => a.owner === 'soviet' && a.airheadStage === 'cratered');
  const allWings = Object.values(c.sovietAir).filter((w) => w !== undefined);

  const makeAirGroup = (id: AirOobGroup['id'], title: string, statusLabel: string): AirOobGroup => {
    const { supplying, fighterOps, siege } = pack.airheadAir;
    const comes = new Set<string>([...supplying, ...fighterOps, ...siege].map(([t]) => t));
    const wings = allWings.filter((w) => w.group === id && (w.committed > 0 || comes.has(w.id)));
    const availableTotal = wings.reduce((s, w) => s + w.available, 0);
    return {
      id,
      title,
      statusLabel,
      strengthLabel: availableTotal === 0 ? 'none left' : aboutCount(availableTotal),
      availableTotal,
      committedTotal: wings.reduce((s, w) => s + w.committed, 0),
      lostTotal: wings.reduce((s, w) => s + w.lost, 0),
      wings,
    };
  };

  const airheadStatus = opAirheads.length > 0
    ? `Active from ${opAirheads.map((a) => `${a.id} (${a.airheadStage})`).join(', ')}`
    : crateredAirheads.length > 0
      ? `GROUNDED — ${crateredAirheads.map((a) => a.id).join(', ')} CRATERED`
      : `None deployed to ${pack.words.country} yet`;

  const air: AirOobGroup[] = [
    makeAirGroup('kiev', pack.words.carrierAirTitle, pack.hasCarrier ? (kievAlive ? 'Operating offshore' : 'ELIMINATED — CARRIER SUNK') : pack.words.carrierAirStatus),
    makeAirGroup('airhead', `Forward ${pack.words.area} Airhead Tactical Air`, airheadStatus),
    makeAirGroup('vta', 'VTA Military Transport Aviation', opAirheads.length > 0 ? `Supplying ${opAirheads.map((a) => a.id).join(', ')}` : 'Standing by (Pskov / Baltic)'),
    makeAirGroup('kola', pack.words.longRangeTitle, pack.words.longRangeStatus),
  ];

  // 4. Totals & NATO Impact Summary
  const shipsAlive = naval.reduce((s, g) => s + g.aliveCount, 0);
  const shipsTotal = naval.reduce((s, g) => s + g.totalCount, 0);
  const landingCraftAlive = naval.reduce((s, g) => s + g.landingCraftAlive, 0);
  const landingCraftTotal = c.taskForces.reduce((s, tf) => s + tf.ships.filter((x) => LANDING_SHIP_IDS.has(x.typeId)).length, 0);
  const loadedShips = naval.reduce((s, g) => s + g.ships.filter((x) => x.loaded).length, 0);
  const sovietGround = c.formations.filter((f) => f.faction === 'soviet' && f.kind !== 'airfield');
  const groundAlive = sovietGround.reduce((s, f) => s + f.units.filter((u) => !u.destroyed).length, 0);
  const groundLost = sovietGround.reduce((s, f) => s + f.units.filter((u) => u.destroyed).length, 0);
  const airAvailable = allWings.reduce((s, w) => s + w.available, 0);
  const airLost = allWings.reduce((s, w) => s + w.lost, 0);

  const alliedStrikesActive = c.hostilitiesOpen && c.natoReliefArrived && c.natoAirSuperiorityPct >= 55;
  const reliefDeltaHours = c.natoReliefEtaHour - 48;
  const summaryParts = [
    `NATO Air Superiority: ${c.natoAirSuperiorityPct}%`,
    alliedStrikesActive ? 'Allied counter-strikes ACTIVE' : !c.natoReliefArrived ? 'No allied strikes until NATO relief' : 'Allied strikes suppressed (<55% Air Sup.)',
    !pack.war.relief
      ? (c.natoReliefArrived ? 'Allied aircraft fly with you' : 'You are on your own')
      : c.natoReliefArrived
      ? `NATO Marine Relief ${pack.words.reliefHere}`
      : `Marine Relief ETA T+${c.natoReliefEtaHour}h (${reliefDeltaHours < 0 ? `${Math.abs(reliefDeltaHours)}h ahead` : reliefDeltaHours > 0 ? `+${reliefDeltaHours}h delayed` : 'baseline'})`,
  ];

  return {
    naval,
    ground,
    air,
    totals: {
      shipsAlive,
      shipsTotal,
      landingCraftAlive,
      landingCraftTotal,
      loadedShips,
      groundLabel: aboutCount(groundAlive),
      groundLost,
      airLabel: aboutCount(airAvailable),
      airLost,
    },
    natoImpact: {
      airSuperiorityPct: c.natoAirSuperiorityPct,
      alliedStrikesActive,
      reliefEtaHour: c.natoReliefEtaHour,
      reliefDeltaHours,
      reliefArrived: c.natoReliefArrived,
      summaryLine: summaryParts.join(' · '),
    },
  };
}
