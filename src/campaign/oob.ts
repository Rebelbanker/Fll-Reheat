import {
  EAST_COAST_X_M,
  ensureCampaignAccounting,
  frontDistanceToReykjavikKm,
  frontPosition,
  isKievAlive,
  LANDING_SHIP_IDS,
  type CampaignState,
  type SovietAirWingEntry,
} from './engine';

// Pure-TypeScript SACLANT Order of Battle (OOB) & Force Accounting Snapshot.
// Provides an exact, transparent breakdown of every Soviet ship, aircraft wing, ground formation,
// and its live theater location — plus how the player's actions have affected NATO's ability to fight back.

export interface NavalOobGroup {
  id: string;
  name: string;
  locationLabel: string;
  posture: string;
  aliveCount: number;
  totalCount: number;
  landingCraftAlive: number;
  embarkedUnitsTotal: number;
  ships: Array<{
    uid: string;
    name: string;
    typeId: string;
    destroyed: boolean;
    embarkedCount: number;
    embarkedSummary: string;
  }>;
  strategicNote: string;
}

export interface GroundOobEntry {
  id: string;
  name: string;
  kind: 'armour-column' | 'sam-battery' | 'airfield' | 'logistics';
  locationLabel: string;
  aliveCount: number;
  totalCount: number;
  statusNote: string;
}

export interface AirOobGroup {
  id: 'kiev' | 'kola' | 'vta' | 'airhead';
  title: string;
  statusLabel: string;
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
    embarkedUnitsAfloat: number;
    groundAlive: number;
    groundTotal: number;
    airAvailable: number;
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

function formatNavalLocation(x: number, y: number, anchored: boolean, hostilitiesOpen: boolean): string {
  if (!hostilitiesOpen) {
    const nmEast = Math.max(1, Math.round((x - EAST_COAST_X_M) / 1852));
    return `~${nmEast} NM E of Iceland (North Atlantic)`;
  }
  const nmHofn = Math.max(2, Math.round(Math.hypot(x - 356_404, y - 55_334) / 1852));
  return anchored
    ? `Anchored ~${nmHofn} NM off Hornafjörður (inside 12 NM)`
    : `Seaward ~${nmHofn} NM SE of Hornafjörður`;
}

/** Build an exact live accounting snapshot of all Soviet naval, ground, and air forces plus NATO impact metrics. */
export function buildOrderOfBattle(raw: CampaignState): OrderOfBattleSnapshot {
  const c = ensureCampaignAccounting({ ...raw, sovietAir: raw.sovietAir ? { ...raw.sovietAir } : raw.sovietAir });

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
      strategicNote = kievAlive
        ? `Carrier Kiev AFLOAT — ${c.sovietAir['yak-38'].available} Yak-38M & ${c.sovietAir['ka-27'].available} Ka-27 operational.`
        : 'CARRIER KIEV SUNK — all shipborne Yak-38M & Ka-27 air support permanently eliminated!';
    } else if (tf.role === 'kug') {
      strategicNote = kirovAlive
        ? 'Anchored S-300F / SA-N-6 air-cover umbrella active over East Iceland.'
        : 'Flagship Kirov SUNK — naval SAM umbrella degraded, NATO air superiority rising.';
    } else {
      const notes: string[] = [];
      notes.push(landingCraftAlive > 0 ? `${landingCraftAlive} landing craft afloat` : 'ALL landing craft sunk (offloads halted)');
      if (!murmanskAlive) notes.push('Murmansk sunk (no 152mm NGS)');
      if (!oilerAlive) notes.push('Oiler sunk (9h slow cycle)');
      if (!roroAlive) notes.push('Ro-Ro sunk (no T-72B wave)');
      strategicNote = notes.join(' · ');
    }

    const embarkedUnitsTotal = alive.reduce((acc, s) => acc + (s.embarkedUnits?.length ?? 0), 0);
    return {
      id: tf.id,
      name: tf.name,
      locationLabel: formatNavalLocation(tf.x, tf.y, tf.anchored, c.hostilitiesOpen),
      posture: alive.length === 0 ? 'ELIMINATED' : tf.anchored ? 'ANCHORED' : 'UNDERWAY',
      aliveCount: alive.length,
      totalCount: tf.ships.length,
      landingCraftAlive,
      embarkedUnitsTotal,
      ships: tf.ships.map((s) => {
        const cargo = s.destroyed ? [] : (s.embarkedUnits ?? []);
        const counts = new Map<string, number>();
        for (const u of cargo) counts.set(u.typeId.toUpperCase(), (counts.get(u.typeId.toUpperCase()) ?? 0) + 1);
        const embarkedSummary = [...counts.entries()].map(([k, n]) => (n > 1 ? `${k}×${n}` : k)).join(', ');
        return {
          uid: s.uid,
          name: s.hullName ?? s.typeId,
          typeId: s.typeId,
          destroyed: s.destroyed,
          embarkedCount: cargo.length,
          embarkedSummary,
        };
      }),
      strategicNote: embarkedUnitsTotal > 0 ? `${strategicNote} · ${embarkedUnitsTotal} units still embarked` : strategicNote,
    };
  });

  // 2. Ground Formations & Locations
  const ground: GroundOobEntry[] = [];
  for (const fm of c.formations) {
    if (fm.faction !== 'soviet' || fm.kind === 'airfield') continue;
    const alive = fm.units.filter((u) => !u.destroyed);
    const front = c.fronts.find((f) => f.id === fm.frontId);
    let locationLabel = fm.frontId === 'north' ? 'Egilsstaðir / North Axis' : 'Hornafjörður / South Axis';
    let statusNote = `${alive.length}/${fm.units.length} units operational`;

    if (fm.kind === 'armour-column' && front) {
      const p = frontPosition(front);
      const km = frontDistanceToReykjavikKm(front);
      locationLabel = `${p.sectorName} (${front.progressPct}% · ${km} km to Reykjavík)`;
      const hasFuel = alive.some((u) => u.typeId === 'kamaz-fuel');
      const arty = alive.filter((u) => u.typeId === 'bm-21' || u.typeId === 'spg-2s3').length;
      if (alive.length === 0) {
        statusNote = 'SHATTERED — advance halted!';
      } else {
        const flags = [`${alive.length}/${fm.units.length} vehicles/troops`];
        if (!hasFuel) flags.push('FUEL STARVED (-25% speed)');
        if (arty === 0) flags.push('no artillery');
        statusNote = flags.join(' · ');
      }
    } else if (fm.kind === 'sam-battery') {
      locationLabel = fm.id.includes('bieg') ? 'Egilsstaðir Sector (BIEG)' : 'Hornafjörður Beachhead (BIHN)';
      statusNote = alive.length === 0
        ? 'SILENCED — NATO air corridor open'
        : `${alive.length}/${fm.units.length} radars/launchers active`;
    }

    ground.push({
      id: fm.id,
      name: fm.name,
      kind: fm.kind,
      locationLabel,
      aliveCount: alive.length,
      totalCount: fm.units.length,
      statusNote,
    });
  }

  // 3. Soviet Air Forces (Permanent Losses Tracked)
  const kievAlive = isKievAlive(c);
  const opAirheads = c.airfields.filter((a) => a.owner === 'soviet' && a.operational);
  const crateredAirheads = c.airfields.filter((a) => a.owner === 'soviet' && a.airheadStage === 'cratered');
  const allWings = Object.values(c.sovietAir);

  const makeAirGroup = (id: AirOobGroup['id'], title: string, statusLabel: string): AirOobGroup => {
    const wings = allWings.filter((w) => w.group === id);
    return {
      id,
      title,
      statusLabel,
      availableTotal: wings.reduce((s, w) => s + w.available, 0),
      committedTotal: wings.reduce((s, w) => s + w.committed, 0),
      lostTotal: wings.reduce((s, w) => s + w.lost, 0),
      wings,
    };
  };

  const airheadStatus = opAirheads.length > 0
    ? `Active from ${opAirheads.map((a) => `${a.id} (${a.airheadStage})`).join(', ')}`
    : crateredAirheads.length > 0
      ? `GROUNDED — ${crateredAirheads.map((a) => a.id).join(', ')} CRATERED`
      : 'None deployed to Iceland yet';

  const air: AirOobGroup[] = [
    makeAirGroup('kiev', 'TAKR Kiev Carrier Air Group', kievAlive ? 'Operating offshore' : 'ELIMINATED — CARRIER SUNK'),
    makeAirGroup('airhead', 'Forward Iceland Airhead Tactical Air', airheadStatus),
    makeAirGroup('vta', 'VTA Military Transport Aviation', opAirheads.length > 0 ? `Supplying ${opAirheads.map((a) => a.id).join(', ')}` : 'Standing by (Kola)'),
    makeAirGroup('kola', 'Kola Long-Range Maritime Aviation (AV-MF)', 'Operating from Kola Peninsula (~1,100 NM)'),
  ];

  // 4. Totals & NATO Impact Summary
  const shipsAlive = naval.reduce((s, g) => s + g.aliveCount, 0);
  const shipsTotal = naval.reduce((s, g) => s + g.totalCount, 0);
  const landingCraftAlive = naval.reduce((s, g) => s + g.landingCraftAlive, 0);
  const landingCraftTotal = c.taskForces.reduce((s, tf) => s + tf.ships.filter((x) => LANDING_SHIP_IDS.has(x.typeId)).length, 0);
  const embarkedUnitsAfloat = naval.reduce((s, g) => s + g.embarkedUnitsTotal, 0);
  const groundAlive = ground.reduce((s, g) => s + g.aliveCount, 0);
  const groundTotal = ground.reduce((s, g) => s + g.totalCount, 0);
  const airAvailable = allWings.reduce((s, w) => s + w.available, 0);
  const airLost = allWings.reduce((s, w) => s + w.lost, 0);

  const alliedStrikesActive = c.hostilitiesOpen && c.natoReliefArrived && c.natoAirSuperiorityPct >= 55;
  const reliefDeltaHours = c.natoReliefEtaHour - 48;
  const summaryParts = [
    `NATO Air Superiority: ${c.natoAirSuperiorityPct}%`,
    alliedStrikesActive ? 'Allied counter-strikes ACTIVE' : !c.natoReliefArrived ? 'No allied strikes until NATO relief' : 'Allied strikes suppressed (<55% Air Sup.)',
    c.natoReliefArrived
      ? 'NATO Marine Relief ON ISLAND'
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
      embarkedUnitsAfloat,
      groundAlive,
      groundTotal,
      airAvailable,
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
