import type { WarFile } from './campaignFile';

/** war.json with everything it left out filled in. */
export type WarPlan = Required<Omit<WarFile, 'sides' | 'fronts' | 'goals' | 'range'>> & Pick<WarFile, 'sides' | 'fronts' | 'goals' | 'range'> & {
  /** The campaign has a war.json. */
  given: boolean;
};

export function warPlanOf(f: WarFile | undefined): WarPlan {
  const landing = f?.landing ?? true;
  return {
    kind: 'war', startsAtHour: 12, endsAtHour: 144, atTheEnd: 'ceasefire', landing, relief: landing, alliesFromHour: 0, enemySupply: landing,
    airfields: {}, units: [], flights: [], onlyFlights: false, squadrons: [], enemyAir: [], jumpToFlights: false, resetsAtZulu: 20, ...f, given: f !== undefined,
  };
}
