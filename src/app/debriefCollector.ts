import type { GeneratedMission, SortieReport } from '../campaign/engine';
import type { SortieEndReason } from '../mission/debrief';
import { findNearestFriendlyAirfield, type FriendlyAirfieldRef } from '../mission/landing';
import type { CarriedStore, CombatTarget, DamageState, GroundTarget, SimState } from '../sim';

// Pure sortie BDA & campaign report collector extracted from src/main.ts.
// Computes persistent ground/naval/air kills, exact Keflavik depot ordnance expended, and airframe recovery status.

export interface CollectSortieReportInput {
  mission: Pick<GeneratedMission, 'id' | 'kind' | 'secondaryTarget'>;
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
  wingmanAlive?: boolean;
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

/** Build the complete persistent SortieReport handed to resolveCampaignTurn() at the end of a sortie. */
export function collectCampaignSortieReport(input: CollectSortieReportInput): SortieReport {
  const destroyedUids = input.groundTargets.filter((g) => g.destroyed).map((g) => g.uid);
  const damagedUnits = input.groundTargets
    .filter((g) => !g.destroyed && g.damage >= 0.15)
    .map((g) => ({ uid: g.uid, damage: g.damage, burning: Boolean(g.burning) }));

  // Persistent air-to-air kills: include every aircraft splashed (falling wreck, destroyed damage state, or crashed)
  const isSplashed = (t: CombatTarget) => t.down || Boolean(t.fall) || Boolean(t.damage?.destroyed);
  const destroyedAirIds = input.airTargets
    .filter((t) => t.team === 'red' && isSplashed(t))
    .map((t) => t.data.id);
  const destroyedBlueAirIds = input.airTargets
    .filter((t) => t.team === 'blue' && isSplashed(t))
    .map((t) => t.data.id);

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

  let landedAtAirfield: string | null = input.landedAtOverride ?? null;
  if (!landedAtAirfield && !input.capturedAtAirfield && input.endReason !== 'ejected' && input.simState.data.weightOnWheels && !input.simState.crashed) {
    landedAtAirfield = findNearestFriendlyAirfield(input.simState.pos.x, input.simState.pos.y, input.friendlyLandingFields)?.id ?? null;
  }

  return {
    missionId: input.mission.id,
    kind: input.mission.kind,
    destroyedUids,
    damagedUnits,
    reconConfirmed: input.reconConfirmed,
    playerCrashed: input.simState.crashed !== null || input.endReason === 'ejected',
    landedAtAirfield,
    capturedAtAirfield: input.capturedAtAirfield,
    evacuationCompleted: input.evacuationCompleted,
    airKills: Math.max(input.airKillsCount, destroyedAirIds.length),
    destroyedAirIds,
    destroyedBlueAirIds,
    expendedWeapons,
    playerDamagePct: computeAirframeDamagePct(input.playerDamage),
    wingmanKills: input.wingmanKills,
    wingmanLost: input.wingmanAlive === undefined ? undefined : !input.wingmanAlive,
    secondaryTargetFocusId: input.mission.secondaryTarget?.focusId ?? null,
  };
}
