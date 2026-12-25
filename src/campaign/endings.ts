import { knownTotal, sovietColumns } from './intel';
import type { TheaterPackDescriptor } from './theaterPacks';
import { LANDING_SHIP_IDS, type CampaignState, type GroundFormation } from './types';

// How the war ends: Reykjavík falls, the invasion is beaten, or a ceasefire stops it where it stands.

/** Campaign hour of the ceasefire: six days after the first sortie. */
export const CEASEFIRE_HOUR = 144;

export interface InvasionStrength {
  /** Live vehicles in the columns that can march on the capital. Supply trucks and SAM batteries cannot. */
  columnUnits: number;
  /** Troops and vehicles still aboard ships that can put them ashore. */
  cargoAfloat: number;
  landingCraft: number;
  /** Captured airfields the Soviets can fly from. */
  openAirheads: string[];
  /** Captured airfields, open or cratered. */
  heldFields: string[];
}

export function invasionStrength(c: CampaignState): InvasionStrength {
  const deso = c.taskForces.find((t) => t.id === 'tf-deso')?.ships.filter((s) => !s.destroyed && !s.withdrawing && !s.burning) ?? [];
  const landingCraft = deso.filter((s) => LANDING_SHIP_IDS.has(s.typeId)).length;
  return {
    columnUnits: c.formations
      .filter((f) => f.faction === 'soviet' && f.kind === 'armour-column')
      .reduce((n, f) => n + f.units.filter((u) => !u.destroyed).length, 0),
    // The Ro-Ro cannot unload without landing craft.
    cargoAfloat: landingCraft === 0 ? 0 : deso.reduce((n, s) => n + (s.embarkedUnits?.length ?? 0), 0),
    landingCraft,
    openAirheads: c.airfields.filter((a) => a.owner === 'soviet' && a.operational).map((a) => a.id),
    heldFields: c.airfields.filter((a) => a.owner !== 'nato').map((a) => a.id),
  };
}

/** The three jobs that win the war, for the campaign screen and the briefing. Empty before the shooting starts and after it ends. */
export function victoryChecklist(c: CampaignState): Array<{ done: boolean; text: string }> {
  if (c.status !== 'active' || !c.hostilitiesOpen) return [];
  const s = invasionStrength(c);
  return [
    { done: s.cargoAfloat === 0, text: s.cargoAfloat === 0 ? 'No more troops can land' : `Sink the landing ships: ${s.landingCraft} afloat, with troops and vehicles still aboard` },
    { done: s.columnUnits === 0, text: s.columnUnits === 0 ? 'No columns on the road' : `Break the columns: ${knownTotal(c, sovietColumns(c), s.columnUnits)} vehicles on the road` },
    { done: s.openAirheads.length === 0, text: s.openAirheads.length === 0 ? 'No captured airfield is open' : `Crater the captured airfields: ${s.openAirheads.join(', ')}` },
  ];
}

/** True for a Soviet formation that guards or serves the given captured airfield. */
export const garrisonsAirfield = (f: GroundFormation, afId: string, airheadBase: string): boolean =>
  f.faction === 'soviet'
  && (f.id === `airhead-${afId.toLowerCase()}` || (f.airfieldId === afId && f.kind === 'sam-battery') || (afId === airheadBase && f.id === 'vdv-bieg-sam'));

/** Work out whether the war is over after this turn, set the status and reason if so, and return the status. */
export function applyEnding(c: CampaignState, pack: TheaterPackDescriptor): CampaignState['status'] {
  if (c.status === 'active' && c.hostilitiesOpen) decide(c, pack);
  return c.status;
}

/** The invasion is over when it has been broken this long, not in the moment between two waves. */
const BROKEN_FOR_H = 2.5;

function decide(c: CampaignState, pack: TheaterPackDescriptor): void {
  if (c.fronts.some((f) => f.progressPct >= 100)) {
    c.status = 'defeat';
    const cap = c.airfields.find((a) => a.id === pack.capitalBase);
    if (cap) { cap.owner = 'soviet'; cap.operational = false; }
    c.statusReason = pack.isIceland
      ? 'Soviet troops and armour captured Reykjavík (BIRK). Operation Last Watch ordered — take off from Keflavík and head West to Greenland!'
      : `Soviet troops and armour captured Oslo Fornebu (${pack.capitalBase}). Operation Westward Fold ordered — evacuate from Gardermoen (${pack.homeBase})!`;
    return;
  }
  const s = invasionStrength(c);
  // The first landing comes a few turns in: an empty road before that proves nothing.
  const retaken = c.natoReliefArrived && s.heldFields.length === 0 && s.columnUnits <= 4;
  const broken = s.columnUnits === 0 && s.openAirheads.length === 0;
  if (!(c.turn >= 4 && s.cargoAfloat === 0 && (retaken || broken))) {
    if (c.war) c.war.brokenSince = undefined;
  } else if (!c.war || c.elapsedHours - (c.war.brokenSince ??= c.elapsedHours) >= BROKEN_FOR_H) {
    if (retaken) {
      c.status = 'victory';
      c.statusReason = pack.isIceland
        ? 'NATO COUNTER-OFFENSIVE VICTORY! The Marines have retaken Egilsstaðir (BIEG) and Hornafjörður (BIHN), and no more Soviet troops can land.'
        : `NATO COUNTER-OFFENSIVE VICTORY! Allied columns have retaken ${pack.airheadBase} and ${pack.beachheadBase}, and no more Soviet troops can land.`;
      return;
    }
    if (broken) {
      c.status = 'victory';
      c.statusReason = `NATO VICTORY! The columns are broken, the captured airfields are shut and no more troops can land. The invasion never reached ${pack.capitalName}.${pack.isIceland ? ' The Northern Fleet is withdrawing northeast.' : ''}`;
      return;
    }
  }
  if (c.elapsedHours >= CEASEFIRE_HOUR) {
    c.status = 'stalemate';
    c.statusReason = `CEASEFIRE. After six days both sides stop where they stand. ${pack.capitalName} is still free, but ${s.heldFields.length > 0 ? `the Soviets keep ${s.heldFields.join(' and ')}` : 'Soviet troops are still ashore'}.`;
  }
}
