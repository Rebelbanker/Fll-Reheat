import { RELIEF_TSR2_ID, type GeneratedMission, type SortieReport } from '../campaign/engine';
import type { SortieEndReason } from '../mission/debrief';
import { findNearestFriendlyAirfield, type FriendlyAirfieldRef } from '../mission/landing';
import { PLAYER, WINGMAN, isCivilShip, repairHours, routeProgressFraction, type CarriedStore, type CombatTarget, type DamageState, type GroundTarget, type RouteSet, type SimState } from '../sim';

// Pure sortie BDA & campaign report collector extracted from src/main.ts.
// Computes persistent ground/naval/air kills, exact Keflavik depot ordnance expended, and airframe recovery status.

export interface CollectSortieReportInput {
  mission: Pick<GeneratedMission, 'id' | 'kind' | 'secondaryTarget'> & Partial<Pick<GeneratedMission, 'focusId' | 'dmpiUid'>>;
  /** Soviet units found by anybody in the air. */
  sightings?: SortieReport['sightings'];
  simState: Pick<SimState, 'crashed' | 'pos' | 'data'>;
  endReason: SortieEndReason;
  landedAtOverride?: string | null;
  capturedAtAirfield: string | null;
  evacuationCompleted: boolean;
  reconConfirmed: boolean;
  airKillsCount: number;
  groundTargets: ReadonlyArray<GroundTarget>;
  airTargets: ReadonlyArray<CombatTarget>;
  initialStores: ReadonlyArray<CarriedStore>;
  remainingStores: ReadonlyArray<CarriedStore>;
  friendlyLandingFields: ReadonlyArray<FriendlyAirfieldRef>;
  playerDamage?: DamageState | null;
  wingmanKills?: number;
  wingmanGroundKills?: number;
  wingmanAlive?: boolean;
  /** What the wingman fired, dropped, jettisoned or lost (see `WingmanDirector.expendedStores`). */
  wingmanExpended?: Readonly<Record<string, number>>;
  /** Live sortie duration in simulated seconds. */
  sortieDurationS?: number;
  /** Freight/troop units physically disembarked onto shore mid-sortie from amphibious landing craft. */
  disembarkedCargoUids?: ReadonlyArray<string>;
  /** Route polylines used to convert live 3D coordinates into Route 1 progress percentages. */
  routes?: RouteSet;
  /** An exercise: how often range control called the player dead. */
  exercise?: SortieReport['exercise'];
  firstBombLateS?: number;
  /** True when Unlimited Sandbox mode was enabled inside Campaign Briefing. */
  sandboxUnlimited?: boolean;
}

/** Compute overall 0..100 airframe battle-damage percentage from live DamageState parts. */
export function computeAirframeDamagePct(dmg: DamageState | null | undefined): number {
  if (!dmg || !dmg.parts) return 0;
  let totalMax = 0;
  let totalLost = 0;
  for (const part of Object.values(dmg.parts)) {
    const maxHp = Math.max(0, part.maxHp);
    const curHp = part.destroyed ? 0 : Math.max(0, Math.min(maxHp, part.hp));
    totalMax += maxHp;
    totalLost += maxHp - curHp;
  }
  if (totalMax <= 0) return 0;
  return Math.round((totalLost / totalMax) * 100);
}

/** How far along the road the vehicles of the flight are, in percent. */
export function liveRoadProgress(ground: ReadonlyArray<GroundTarget>, routes: RouteSet): Pick<SortieReport, 'liveFrontProgressPct' | 'liveUnitProgressPct' | 'liveNatoFrontProgressPct'> {
  const sovMax: Partial<Record<string, number>> = {};
  const natoMin: Partial<Record<string, number>> = {};
  const byUnit: Record<string, number> = {};
  for (const g of ground) {
    if (g.destroyed || !g.mobile || g.supplyShuttle || g.brokenDown) continue;
    const fId = g.frontId ?? g.roadTrack?.routeId;
    const route = fId === undefined ? undefined : routes[fId];
    if (fId === undefined || !route || route.length < 2 || g.roadTrack?.mode === 'disembarking') continue;
    const pct = routeProgressFraction(g.pos.x, g.pos.y, route) * 100;
    if (g.type.faction === 'soviet') {
      byUnit[g.uid] = pct;
      sovMax[fId] = Math.max(sovMax[fId] ?? pct, pct);
    } else if (g.type.faction === 'nato') {
      natoMin[fId] = Math.min(natoMin[fId] ?? pct, pct);
    }
  }
  return {
    liveUnitProgressPct: byUnit,
    ...(Object.keys(sovMax).length > 0 ? { liveFrontProgressPct: sovMax } : {}),
    ...(Object.keys(natoMin).length > 0 ? { liveNatoFrontProgressPct: natoMin } : {}),
  };
}

/** Build the complete persistent SortieReport handed to resolveCampaignTurn() at the end of a sortie. */
export function collectCampaignSortieReport(input: CollectSortieReportInput): SortieReport {
  // Bridges are kept apart: the campaign knows them by site, and one that lay in the river at take-off has no killer.
  // Civilian ships are not the campaign's units, and sinking one is no kill.
  const destroyedUids = input.groundTargets.filter((g) => g.destroyed && !g.bridge && !isCivilShip(g)).map((g) => g.uid);
  const civilShipsSunk = input.groundTargets.filter((g) => g.destroyed && isCivilShip(g) && g.killedBy !== 'allied' && g.killedBy !== 'soviet').map((g) => g.trueName ?? g.type.name);
  const bridgesDropped = input.groundTargets
    .filter((g) => g.bridge && g.destroyed && g.killedBy)
    .map((g) => ({ id: g.bridge!.site.id, gapAtM: Math.round(g.bridge!.gapAtM), ...(g.killedBy === 'allied' || g.killedBy === 'soviet' ? { byAi: true } : {}) }));
  const bridgeDamage = Object.fromEntries(input.groundTargets.filter((g) => g.bridge && !g.destroyed && g.damage > 0.02).map((g) => [g.bridge!.site.id, g.damage]));
  const aiDestroyedUids = input.groundTargets
    .filter((g) => g.destroyed && !g.bridge && (g.killedBy === 'allied' || g.killedBy === 'soviet'))
    .map((g) => g.uid);
  const damagedUnits = input.groundTargets
    .filter((g) => !g.destroyed && !g.bridge && !isCivilShip(g) && g.damage >= 0.15)
    .map((g) => ({ uid: g.uid, damage: g.damage, burning: Boolean(g.burning) }));

  // Persistent air-to-air kills: include every aircraft splashed (falling wreck, destroyed damage state, or crashed)
  // (A mortally damaged aircraft still in the air when the sortie ends is lost too; safely landed aircraft are NOT lost.)
  const isSplashed = (t: CombatTarget) => Boolean(t.calledDead) || (!t.landed && (t.down || Boolean(t.fall) || Boolean(t.damage?.destroyed) || Boolean(t.damage?.crippled)));
  const destroyedAirIds = [
    ...input.airTargets.filter((t) => t.team === 'red' && isSplashed(t)).map((t) => t.data.id),
    ...input.groundTargets.filter((g) => g.destroyed && g.qraAircraftId && g.type.faction === 'soviet').map((g) => g.qraAircraftId!),
  ];
  // The wingman is reported on his own (wingmanLost).
  const destroyedBlueAirIds = [
    ...input.airTargets.filter((t) => t.team === 'blue' && t.id !== WINGMAN && !t.calledDead && isSplashed(t)).map((t) => (t.data.id === 'tsr2' && t.data.name.startsWith('DAGGER') ? RELIEF_TSR2_ID : t.data.id)),
    ...input.groundTargets.filter((g) => g.destroyed && g.qraAircraftId && g.type.faction === 'nato').map((g) => g.qraAircraftId!),
  ];
  // Kills go to whoever did the damage, or was fighting him when he went in.
  const creditedAir = (who: string): number => input.airTargets.filter((t) => t.team === 'red' && (t.creditedTo === who || (t.creditedTo === undefined && Boolean(t.damage?.crippled) && t.hurtBy === who))).length;
  const wingmanAirKills = creditedAir(WINGMAN);

  // Compute exact ordnance expended from Keflavik depot (if airframe crashed/ejected/captured, full carried stores are lost)
  const lostAirframe = input.simState.crashed !== null || input.endReason === 'ejected' || Boolean(input.capturedAtAirfield);
  const expendedWeapons: Record<string, number> = {};
  for (const st of input.initialStores) {
    if (st.weapon.class === 'pod') continue;
    expendedWeapons[st.weapon.id] = (expendedWeapons[st.weapon.id] ?? 0) + 1;
  }
  if (!lostAirframe) {
    for (const rem of input.remainingStores) {
      if (rem.weapon.class === 'pod') continue;
      expendedWeapons[rem.weapon.id] = Math.max(0, (expendedWeapons[rem.weapon.id] ?? 0) - 1);
    }
  }

  // The wingman draws on the same depot.
  for (const [id, n] of Object.entries(input.wingmanExpended ?? {})) expendedWeapons[id] = (expendedWeapons[id] ?? 0) + n;

  let landedAtAirfield: string | null = input.landedAtOverride ?? null;
  if (!landedAtAirfield && !input.capturedAtAirfield && input.endReason !== 'ejected' && input.simState.data.weightOnWheels && !input.simState.crashed) {
    landedAtAirfield = findNearestFriendlyAirfield(input.simState.pos.x, input.simState.pos.y, input.friendlyLandingFields)?.id ?? null;
  }

  const wingmanTarget = input.airTargets.find((t) => t.id === WINGMAN);
  const wingmanSplashed = Boolean(wingmanTarget && (isSplashed(wingmanTarget) || wingmanTarget.limp));

  const road = input.routes ? liveRoadProgress(input.groundTargets, input.routes) : {};

  return {
    missionId: input.mission.id,
    kind: input.mission.kind,
    focusId: input.mission.focusId,
    dmpiUid: input.mission.dmpiUid,
    sightings: input.sightings,
    ...(input.exercise ? { exercise: input.exercise } : {}),
    ...(input.firstBombLateS !== undefined ? { firstBombLateS: input.firstBombLateS } : {}),
    destroyedUids,
    damagedUnits,
    bridgesDropped,
    bridgeDamage,
    runwayRepairH: Object.fromEntries(input.groundTargets.filter((g) => g.runway && g.destroyed).map((g) => [g.uid, repairHours(g.runway!)])),
    reconConfirmed: input.reconConfirmed,
    playerCrashed: input.simState.crashed !== null || input.endReason === 'ejected',
    landedAtAirfield,
    capturedAtAirfield: input.capturedAtAirfield,
    evacuationCompleted: input.evacuationCompleted,
    airKills: Math.max(input.airKillsCount, creditedAir(PLAYER)),
    destroyedAirIds,
    destroyedBlueAirIds,
    expendedWeapons,
    playerDamagePct: computeAirframeDamagePct(input.playerDamage),
    wingmanKills: input.wingmanKills,
    wingmanAirKills,
    wingmanGroundKills: input.wingmanGroundKills,
    wingmanLost: input.wingmanAlive === undefined ? undefined : (!input.wingmanAlive || wingmanSplashed),
    wingmanDamagePct: computeAirframeDamagePct(wingmanTarget?.damage),
    wingmanFlew: input.wingmanAlive !== undefined,
    secondaryTargetFocusId: input.mission.secondaryTarget?.focusId ?? null,
    aiDestroyedUids,
    ...(civilShipsSunk.length > 0 ? { civilShipsSunk } : {}),
    sortieDurationS: input.sortieDurationS,
    ...road,
    disembarkedCargoUids: input.disembarkedCargoUids && input.disembarkedCargoUids.length > 0
      ? [...input.disembarkedCargoUids]
      : undefined,
    ...(input.sandboxUnlimited ? { sandboxUnlimited: true } : {}),
  };
}
