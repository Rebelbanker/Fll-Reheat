import { roadPace } from './roadMarch';
import { sovietPace } from './daylight';
import { knownTotal, sovietColumns } from './intel';
import { reliefHour, supplyReport } from './supply';
import { CEASEFIRE_HOUR, victoryChecklist } from './endings';
import {
  computeFrontAdvanceRate, ensureCampaignAccounting, fatigueLabel, frontDistanceToCapitalKm, frontPosition,
  isKievAlive, liveCount,
} from './state';
import { theaterPackById } from './theaterPacks';
import { HOT_HOUR } from './warClock';
import { LANDING_SHIP_IDS, type CampaignState, type MissionKind, type OrdnanceDepot, type PilotRecord } from './types';

// Pure TypeScript Strategic Situation Forecast & Squadron Readiness analyzer (zero DOM / Three.js).
// Computes front-advance ETAs toward Reykjavík vs. NATO Marine Relief ETA, chronological theater clocks,
// tactical priorities, squadron maintenance readiness, and low-ordnance depot warnings.

export interface FrontForecast {
  id: 'north' | 'south';
  name: string;
  active: boolean;
  progressPct: number;
  sectorName: string;
  distanceToReykjavikKm: number;
  spearheadUnits: number;
  /** The same as NATO would put it: exact only after a flight has counted them. */
  spearheadLabel: string;
  estimatedPushPctPerTurn: number;
  counterPushPctPerTurn?: number;
  counterMarchKmPerTurn?: number;
  estimatedTurnsToReykjavik: number | null;
  estimatedHoursToReykjavik: number | null;
  threatLevel: 'critical' | 'high' | 'moderate' | 'halted' | 'inactive';
  modifiers: string[];
}

export interface ReliefRaceForecast {
  reliefArrived: boolean;
  reliefEtaHour: number;
  hoursUntilRelief: number;
  fastestFrontId: 'north' | 'south' | null;
  fastestFrontHours: number | null;
  marginHours: number | null;
  verdict: 'peacetime' | 'arrived' | 'safe' | 'race' | 'losing';
  summary: string;
}

export interface ForecastClockEvent {
  id: string;
  label: string;
  hoursRemaining: number;
  severity: 'critical' | 'warn' | 'info';
}

export interface StrategicPriority {
  rank: number;
  label: string;
  rationale: string;
  missionKind?: MissionKind;
}

export interface SquadronReadinessForecast {
  name: string;
  airframesReady: number;
  airframesInMaintenance: number;
  airframesMax: number;
  airframesLost: number;
  /** Hours to the next delivery, or null where nothing is delivered during the war. */
  nextResupplyHours: number | null;
  maintenanceQueue: Array<{ callsign: string; readyAtHour: number; hoursRemaining: number; reason: string }>;
  lowOrdnanceAlerts: string[];
  fatiguePct: number;
  fatigueStatus: 'FRESH' | 'ALERT' | 'TIRED' | 'EXHAUSTED';
  consecutiveSorties: number;
  roster: PilotRecord[];
}

export interface StrategicForecastSnapshot {
  theaterPosture: 'PEACETIME' | 'CRITICAL' | 'CONTESTED' | 'ADVANTAGE' | 'VICTORY'
    | 'CEASEFIRE' | 'DEFEAT';
  headline: string;
  fronts: FrontForecast[];
  reliefRace: ReliefRaceForecast;
  /** The jobs that win the war. */
  toWin: Array<{ done: boolean; text: string }>;
  /** What both sides have left, and what is on its way. */
  supplies: ReturnType<typeof supplyReport>;
  upcomingClocks: ForecastClockEvent[];
  recommendedPriorities: StrategicPriority[];
  squadron: SquadronReadinessForecast;
}

const LOW_ORDNANCE_LABELS: Array<{ key: keyof OrdnanceDepot; label: string }> = [
  { key: 'seaEagle', label: 'Sea Eagle' },
  { key: 'alarm', label: 'BAe ALARM' },
  { key: 'paveway', label: 'Paveway II' },
  { key: 'maverick', label: 'AGM-65D' },
  { key: 'bl755', label: 'BL755' },
  { key: 'jp233', label: 'JP233' },
  { key: 'mc1000', label: 'MC 1000' },
  { key: 'skyflash', label: 'Skyflash' },
  { key: 'aim9l', label: 'AIM-9L' },
  { key: 'redTop', label: 'Red Top' },
];

/** Build a pure strategic situation forecast and squadron readiness snapshot without mutating `raw`. */
export function buildStrategicForecast(raw: CampaignState): StrategicForecastSnapshot {
  const c: CampaignState = ensureCampaignAccounting({
    ...raw,
    sovietAir: raw.sovietAir ? { ...raw.sovietAir } : raw.sovietAir,
    squadron: {
      ...raw.squadron,
      roster: raw.squadron.roster ? raw.squadron.roster.map((p) => ({ ...p, medals: [...p.medals] })) : undefined,
      maintenanceQueue: raw.squadron.maintenanceQueue ? raw.squadron.maintenanceQueue.map((m) => ({ ...m })) : [],
    },
    formations: [...raw.formations],
  });

  const pack = theaterPackById(c.packId);
  const turnHours = c.hostilitiesOpen ? 3 : 12;

  // 1. Frontline Forecasts
  const fronts: FrontForecast[] = c.fronts.map((f) => {
    const pos = frontPosition(f);
    const distKm = frontDistanceToCapitalKm(f, pack.id);
    const rate = computeFrontAdvanceRate(c, f, 0);
    let estTurns: number | null = null;
    let estHours: number | null = null;
    if (f.active && rate.spearheadUnits > 0 && rate.pushPct > 0 && f.progressPct < 100) {
      // Turn by turn, because the column all but stops at night and the road changes.
      const byDay = computeFrontAdvanceRate(c, f, 0, 1).pushPct;
      estTurns = 0;
      for (let left = 100 - f.progressPct; left > 0; estTurns++) {
        const road = roadPace(c, f.id, 100 - left) / roadPace(c, f.id, f.progressPct);
        left -= Math.max(1, byDay * road * sovietPace(c, c.elapsedHours + estTurns * turnHours, turnHours));
      }
      estHours = estTurns * turnHours;
    }
    const threatLevel: FrontForecast['threatLevel'] = !f.active
      ? 'inactive'
      : rate.spearheadUnits === 0 || rate.pushPct === 0
        ? 'halted'
        : f.progressPct >= 70 || (estHours !== null && estHours <= 12)
          ? 'critical'
          : f.progressPct >= 35 || (estHours !== null && estHours <= 24)
            ? 'high'
            : 'moderate';

    return {
      id: f.id,
      name: pack.isIceland
        ? (f.id === 'north' ? 'Northern Ring Road Axis' : 'Southern Coast Axis')
        : (f.id === 'north' ? 'Eastern E6 Axis (Rygge → Kjeller → Oslo)' : 'Western E18 Axis (Torp → Drammen → Oslo)'),
      active: f.active,
      progressPct: Math.round(f.progressPct),
      sectorName: pos.sectorName,
      distanceToReykjavikKm: distKm,
      spearheadUnits: rate.spearheadUnits,
      spearheadLabel: knownTotal(c, sovietColumns(c, f.id), rate.spearheadUnits),
      estimatedPushPctPerTurn: rate.pushPct,
      counterPushPctPerTurn: rate.counterPushPct,
      counterMarchKmPerTurn: rate.counterMarchKmPerTurn,
      estimatedTurnsToReykjavik: estTurns,
      estimatedHoursToReykjavik: estHours,
      threatLevel,
      modifiers: rate.modifiers,
    };
  });

  // 2. Frontline vs. NATO Marine Relief Race
  const relief = reliefHour(c);
  const reliefAt = relief ?? CEASEFIRE_HOUR;
  const hoursUntilRelief = c.natoReliefArrived ? 0 : Math.max(0, Math.round(reliefAt - c.elapsedHours));
  const advancingFronts = fronts
    .filter((f) => f.active && f.estimatedHoursToReykjavik !== null)
    .sort((a, b) => (a.estimatedHoursToReykjavik ?? Infinity) - (b.estimatedHoursToReykjavik ?? Infinity));
  const fastest = advancingFronts[0] ?? null;
  const fastestFrontHours = fastest?.estimatedHoursToReykjavik ?? null;

  let reliefRace: ReliefRaceForecast;
  if (!c.hostilitiesOpen) {
    reliefRace = {
      reliefArrived: false,
      reliefEtaHour: reliefAt,
      hoursUntilRelief,
      fastestFrontId: null,
      fastestFrontHours: null,
      marginHours: null,
      verdict: 'peacetime',
      summary: 'Peacetime shadowing: Soviet fleet 200 NM offshore; NATO has zero standing ground forces on Iceland.',
    };
  } else if (c.natoReliefArrived) {
    const maxGround = Math.max(0, ...c.fronts.map((f) => f.natoStrength));
    const pushingEast = fronts.some((f) => (f.counterPushPctPerTurn ?? 0) > 0);
    reliefRace = {
      reliefArrived: true,
      reliefEtaHour: reliefAt,
      hoursUntilRelief: 0,
      fastestFrontId: fastest?.id ?? null,
      fastestFrontHours,
      marginHours: null,
      verdict: 'arrived',
      summary: pushingEast
        ? `NATO COUNTER-OFFENSIVE ACTIVE (${maxGround}% strength) — Marines pushing east toward occupied airfields; fly CAS/OCA to accelerate liberation.`
        : `NATO Marines ON ISLAND (${maxGround}% blocking strength) — close air interdiction breaks remaining Soviet columns.`,
    };
  } else if (relief === null) {
    const marginHours = fastestFrontHours === null ? null : fastestFrontHours - hoursUntilRelief;
    reliefRace = {
      reliefArrived: false, reliefEtaHour: reliefAt, hoursUntilRelief, fastestFrontId: fastest?.id ?? null, fastestFrontHours, marginHours,
      verdict: marginHours !== null && marginHours < 0 ? 'losing' : 'race',
      summary: `NO RELIEF: the convoys were sunk. Hold ${pack.capitalName} from the air for ${hoursUntilRelief}h, until the ceasefire.`,
    };
  } else if (fastest && fastestFrontHours !== null) {
    const marginHours = fastestFrontHours - hoursUntilRelief;
    const verdict: ReliefRaceForecast['verdict'] = marginHours < 0 ? 'losing' : marginHours <= 9 ? 'race' : 'safe';
    const frontTag = fastest.id === 'north' ? 'North Axis' : 'South Axis';
    const summary = verdict === 'losing'
      ? `LOSING RACE: ${frontTag} projected to reach ${pack.capitalName} in ~${fastestFrontHours}h (${Math.abs(marginHours)}h BEFORE NATO Marine Relief in ${hoursUntilRelief}h)!`
      : verdict === 'race'
        ? `RAZOR-THIN RACE: ${frontTag} ~${fastestFrontHours}h to ${pack.capitalName} vs. NATO Marine Relief in ~${hoursUntilRelief}h (+${marginHours}h margin).`
        : `HOLDING MARGIN: ${frontTag} ~${fastestFrontHours}h to ${pack.capitalName} vs. NATO Marine Relief in ~${hoursUntilRelief}h (+${marginHours}h buffer).`;
    reliefRace = {
      reliefArrived: false,
      reliefEtaHour: reliefAt,
      hoursUntilRelief,
      fastestFrontId: fastest.id,
      fastestFrontHours,
      marginHours,
      verdict,
      summary,
    };
  } else {
    reliefRace = {
      reliefArrived: false,
      reliefEtaHour: reliefAt,
      hoursUntilRelief,
      fastestFrontId: null,
      fastestFrontHours: null,
      marginHours: null,
      verdict: 'safe',
      summary: `Soviet ground advance halted — NATO Marine Relief arrives in ~${hoursUntilRelief}h (T+${reliefAt}h).`,
    };
  }

  // 3. Chronologically Sorted Upcoming Theater Clocks
  const upcomingClocks: ForecastClockEvent[] = [];
  if (!c.hostilitiesOpen) {
    upcomingClocks.push({
      id: 'clock-12nm',
      label: 'Northern Fleet reaches 12 NM territorial limit',
      hoursRemaining: Math.max(1, Math.round(HOT_HOUR - c.elapsedHours)),
      severity: 'warn',
    });
  } else {
    const toCeasefire = CEASEFIRE_HOUR - c.elapsedHours;
    if (c.status === 'active' && toCeasefire <= 48) {
      upcomingClocks.push({
        id: 'clock-ceasefire',
        label: 'Ceasefire: the war ends as a draw',
        hoursRemaining: Math.max(1, Math.round(toCeasefire)),
        severity: toCeasefire <= 12 ? 'critical' : 'warn',
      });
    }
    for (const af of c.airfields) {
      if (af.owner === 'contested' && af.siegeHoursLeft !== null && af.siegeHoursLeft !== undefined) {
        const rem = Math.max(1, Math.round(af.siegeHoursLeft));
        const isNatoAttack = af.siegeAttackerFaction === 'nato';
        upcomingClocks.push({
          id: `clock-siege-${af.id}`,
          label: isNatoAttack
            ? `${af.id} NATO liberation assault (~${rem}h remaining)`
            : `${af.id} garrison siege (NATO Rapier/VADS holding Soviet advance)`,
          hoursRemaining: rem,
          severity: isNatoAttack ? 'info' : 'critical',
        });
      }
      if (af.owner !== 'soviet') continue;
      if (af.airheadStage === 'cratered' && af.repairCompleteHour !== null) {
        const rem = Math.max(1, Math.round(af.repairCompleteHour - c.elapsedHours));
        upcomingClocks.push({
          id: `clock-repair-${af.id}`,
          label: `${af.id} runway patched by Soviet engineers`,
          hoursRemaining: rem,
          severity: rem <= 6 ? 'warn' : 'info',
        });
      } else if (af.operational && af.stageNextHour !== null) {
        const rem = Math.max(1, Math.round(af.stageNextHour - c.elapsedHours));
        upcomingClocks.push({
          id: `clock-stage-${af.id}`,
          label: af.airheadStage === 'seized'
            ? `${af.id} VTA staging completes (${pack.airheadAir.supplyingText} ops)`
            : `${af.id} fighter ferry completes (${pack.airheadAir.fighterText} CAP)`,
          hoursRemaining: rem,
          severity: rem <= 3 ? 'critical' : 'warn',
        });
      }
    }

    const deso = c.taskForces.find((t) => t.id === 'tf-deso');
    if (deso && deso.nextOffloadHour !== null) {
      const lstLeft = deso.ships.filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length;
      if (lstLeft > 0) {
        const rem = Math.max(1, Math.round(deso.nextOffloadHour - c.elapsedHours));
        upcomingClocks.push({
          id: 'clock-deso-offload',
          label: `37th LSD beach offload wave (${lstLeft} landing craft)`,
          hoursRemaining: rem,
          severity: rem <= 3 ? 'critical' : 'warn',
        });
      }
    }

    if (relief !== null && !c.natoReliefArrived && c.status === 'active') {
      upcomingClocks.push({
        id: 'clock-nato-relief',
        label: `NATO relief convoy reaches ${pack.capitalName} (T+${reliefAt}h)`,
        hoursRemaining: Math.max(1, hoursUntilRelief),
        severity: reliefRace.verdict === 'losing' ? 'critical' : 'info',
      });
    }

    const bikfOpen = c.airfields.some((a) => a.id === pack.homeBase && a.owner === 'nato' && a.operational);
    if (pack.timedDeliveries && bikfOpen && c.status === 'active') {
      const rem = Math.max(1, Math.round(c.squadron.nextReplacementHour - c.elapsedHours));
      upcomingClocks.push({
        id: 'clock-uk-resupply',
        label: 'Transatlantic ordnance airlift & UK TSR-2 replacement',
        hoursRemaining: rem,
        severity: 'info',
      });
    }
  }

  for (const mq of c.squadron.maintenanceQueue ?? []) {
    const rem = Math.max(1, Math.round(mq.readyAtHour - c.elapsedHours));
    upcomingClocks.push({
      id: `clock-maint-${mq.id}`,
      label: `${mq.callsign} battle-damage repair completes`,
      hoursRemaining: rem,
      severity: 'info',
    });
  }
  upcomingClocks.sort((a, b) => a.hoursRemaining - b.hoursRemaining);

  // 4. Ranked Strategic Priorities
  const recommendedPriorities: StrategicPriority[] = [];
  if (c.status === 'defeat') {
    recommendedPriorities.push({
      rank: 1,
      label: pack.isIceland ? 'Execute Operation Last Watch Evacuation' : 'Execute Operation Westward Fold Evacuation',
      rationale: `${pack.capitalName} has fallen. Launch from ${pack.homeBase} and evacuate westbound.`,
      missionKind: 'EVACUATION',
    });
  } else if (c.status === 'stalemate') {
    recommendedPriorities.push({ rank: 1, label: 'Ceasefire', rationale: c.statusReason ?? 'Both sides have stopped where they stand.', missionKind: 'RECON' });
  } else if (c.status === 'victory') {
    recommendedPriorities.push({
      rank: 1,
      label: pack.isIceland ? 'Maintain GIUK Maritime Patrol' : 'Maintain Skagerrak Maritime Patrol',
      rationale: `All landing craft and ground spearheads shattered; Soviet naval forces are withdrawing.`,
      missionKind: 'RECON',
    });
  } else if (!c.hostilitiesOpen) {
    recommendedPriorities.push({
      rank: 1,
      label: pack.isIceland ? 'Confirm Northern Fleet Intentions (200 NM)' : 'Confirm Baltic Fleet Intentions (Skagerrak)',
      rationale: 'Overfly 37th/76th landing craft decks under Weapons Hold to confirm invasion armour and earn +3h scramble lead time.',
      missionKind: 'RECON',
    });
  } else {
    const candidates: Array<{ score: number; label: string; rationale: string; missionKind: MissionKind }> = [];
    for (const af of c.airfields) {
      if (af.owner === 'contested' && af.siegeAttackerFaction === 'nato') {
        const hrs = Math.max(1, Math.round(af.siegeHoursLeft ?? 3));
        candidates.push({
          score: 94,
          label: `Support NATO Liberation at ${af.id}`,
          rationale: `Eastbound Marines storming Soviet garrison at ${af.name} (~${hrs}h siege) — CAS reopens the diversion runway immediately.`,
          missionKind: 'GROUND-ATTACK',
        });
      }
    }
    const maxFront = Math.max(0, ...fronts.map((f) => f.progressPct));
    if (fastest && (reliefRace.verdict === 'losing' || reliefRace.verdict === 'race' || maxFront >= 55)) {
      candidates.push({
        score: maxFront >= 70 || reliefRace.verdict === 'losing' ? 100 : 82,
        label: `Blunt ${fastest.name}`,
        rationale: `Column of ${fastest.spearheadLabel} vehicles at ${fastest.progressPct}% (${fastest.distanceToReykjavikKm} km from ${pack.capitalName}) — hit armour & fuel trucks.`,
        missionKind: 'GROUND-ATTACK',
      });
    }

    const opAirhead = c.airfields.find((a) => a.owner === 'soviet' && a.operational);
    if (opAirhead) {
      candidates.push({
        score: opAirhead.airheadStage === 'fighter-ops' ? 92 : opAirhead.airheadStage === 'supplying' ? 86 : 80,
        label: `Crater ${opAirhead.id} Airhead`,
        rationale: opAirhead.airheadStage === 'seized'
          ? 'Stop VTA Il-76MD/An-22 staging before MiGs ferry into Iceland (-3h Relief ETA).'
          : `Ground forward tactical fighters at ${opAirhead.id} for 9–15h (-3h Relief ETA).`,
        missionKind: 'AIRFIELD-STRIKE',
      });
    }

    const deso = c.taskForces.find((t) => t.id === 'tf-deso');
    const lstLeft = deso?.ships.filter((s) => !s.destroyed && LANDING_SHIP_IDS.has(s.typeId)).length ?? 0;
    if (lstLeft > 0) {
      candidates.push({
        score: deso && deso.nextOffloadHour !== null && deso.nextOffloadHour - c.elapsedHours <= 3 ? 90 : 76,
        label: `Sink Landing Craft (${lstLeft} afloat)`,
        rationale: `Choke off follow-on Naval Infantry & tank waves before they reach ${pack.beachheadBase} beach.`,
        missionKind: 'ANTI-SHIP',
      });
    }

    const supplyTf = c.taskForces.find((t) => t.role === 'supply' && !t.landed);
    if (supplyTf) {
      candidates.push({
        score: 89,
        label: `Sink the ${supplyTf.name}`,
        rationale: 'The columns live on what these ships bring. A ship on the bottom does not come back with another load.',
        missionKind: 'ANTI-SHIP',
      });
    }

    const kirovAlive = c.taskForces.some((tf) => tf.ships.some((s) => s.typeId === 'ship-kirov' && !s.destroyed && !s.burning));
    if (isKievAlive(c) && c.sovietsKnowTsr2) {
      candidates.push({
        score: c.airfields.some((a) => a.owner === 'soviet' && a.operational && a.airheadStage === 'fighter-ops') ? 60 : 78,
        label: 'Sink the Carrier Kiev',
        rationale: 'Her jets are the only air cover over the landing until fighters fly from a captured airfield. Without them the other crews can strike the columns too.',
        missionKind: 'ANTI-SHIP',
      });
    }
    if ((isKievAlive(c) && !c.sovietsKnowTsr2) || kirovAlive) {
      candidates.push({
        score: 72,
        label: kirovAlive ? 'Break KUG S-300F Screen (Kirov)' : 'Eliminate Carrier Kiev',
        rationale: kirovAlive
          ? 'Sinking Kirov tears open the naval SAM umbrella and cuts NATO Relief ETA by 3h.'
          : 'Sinking Kiev permanently removes Yak-38M/Ka-27 carrier air and cuts Relief ETA by 4h.',
        missionKind: 'ANTI-SHIP',
      });
    }

    const liveLandSam = c.formations.find((f) => f.faction === 'soviet' && f.kind === 'sam-battery' && liveCount(f.units) > 0);
    if (liveLandSam) {
      candidates.push({
        score: 58,
        label: `Suppress ${liveLandSam.name}`,
        rationale: 'Silence SAM radars to open strike corridors and accelerate NATO Relief (-2h ETA).',
        missionKind: 'SEAD',
      });
    }

    candidates.sort((a, b) => b.score - a.score);
    for (let i = 0; i < Math.min(3, candidates.length); i++) {
      const item = candidates[i]!;
      recommendedPriorities.push({
        rank: i + 1,
        label: item.label,
        rationale: item.rationale,
        missionKind: item.missionKind,
      });
    }
  }

  // 5. Squadron Readiness & Low-Ordnance Alerts
  const maintQueue = (c.squadron.maintenanceQueue ?? []).map((m) => ({
    callsign: m.callsign,
    readyAtHour: m.readyAtHour,
    hoursRemaining: Math.max(1, Math.round(m.readyAtHour - c.elapsedHours)),
    reason: m.reason,
  }));
  const lowOrdnanceAlerts: string[] = [];
  if (c.ordnanceDepot) {
    for (const { key, label } of LOW_ORDNANCE_LABELS) {
      const qty = c.ordnanceDepot[key] ?? 0;
      if (qty <= 4) {
        lowOrdnanceAlerts.push(qty === 0 ? `${label}: DEPLETED (0 left)` : `${label}: LOW (${qty} left)`);
      }
    }
  }

  // 6. Overall Theater Posture & Headline
  const maxFrontPct = Math.max(0, ...fronts.map((f) => f.progressPct));
  let theaterPosture: StrategicForecastSnapshot['theaterPosture'];
  let headline: string;
  if (c.status === 'victory') {
    theaterPosture = 'VICTORY';
    headline = `NATO VICTORY — Soviet invasion defeated and ${pack.capitalName} saved.`;
  } else if (c.status === 'stalemate') {
    theaterPosture = 'CEASEFIRE';
    headline = `CEASEFIRE — ${pack.capitalName} is free, but Soviet troops are still ashore.`;
  } else if (c.status === 'defeat') {
    theaterPosture = 'DEFEAT';
    headline = pack.isIceland
      ? 'REYKJAVÍK CAPTURED — Execute Operation Last Watch west to Greenland.'
      : 'OSLO CAPTURED — Execute Operation Westward Fold to Bergen / UK.';
  } else if (!c.hostilitiesOpen) {
    theaterPosture = 'PEACETIME';
    headline = pack.isIceland
      ? 'Peacetime 200 NM shadowing — Northern Fleet approaching Icelandic waters.'
      : 'Peacetime Skagerrak shadowing — Baltic Fleet approaching Oslofjord narrows.';
  } else if (maxFrontPct >= 70 || reliefRace.verdict === 'losing') {
    theaterPosture = 'CRITICAL';
    headline = reliefRace.verdict === 'losing'
      ? `CRITICAL: Soviet column projected to reach ${pack.capitalName} before NATO Marine Relief!`
      : `CRITICAL: Soviet spearhead at ${maxFrontPct}% — ${pack.capitalName} approaches under immediate threat.`;
  } else if (c.natoAirSuperiorityPct >= 62 && reliefRace.verdict !== 'race') {
    theaterPosture = 'ADVANTAGE';
    headline = `NATO ADVANTAGE (${c.natoAirSuperiorityPct}% Air Sup.) — Allied counter-strikes active; keep pressing Soviet logistics.`;
  } else {
    theaterPosture = 'CONTESTED';
    headline = `CONTESTED THEATER (${c.natoAirSuperiorityPct}% Air Sup.) — ${reliefRace.summary}`;
  }

  return {
    theaterPosture,
    headline,
    fronts,
    reliefRace,
    toWin: victoryChecklist(c),
    supplies: supplyReport(c),
    upcomingClocks,
    recommendedPriorities,
    squadron: {
      name: c.squadron.name,
      airframesReady: c.squadron.airframesAvailable,
      airframesInMaintenance: maintQueue.length,
      airframesMax: c.squadron.airframesMax,
      airframesLost: c.squadron.airframesLost,
      nextResupplyHours: pack.timedDeliveries ? Math.max(1, Math.round(c.squadron.nextReplacementHour - c.elapsedHours)) : null,
      maintenanceQueue: maintQueue,
      lowOrdnanceAlerts,
      fatiguePct: Math.round(c.squadron.fatiguePct ?? 0),
      fatigueStatus: fatigueLabel(c.squadron.fatiguePct ?? 0),
      consecutiveSorties: c.squadron.consecutiveSorties ?? 0,
      roster: c.squadron.roster ?? [],
    },
  };
}
