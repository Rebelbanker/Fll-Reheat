// How each type fights, and how its side directs it (AI overhaul stage 3). Data only: the decisions are in decisions.ts.
// Every figure is an estimate from the aircraft dossier's descriptions (claude/AI-AIRCRAFT-DOSSIER.md); none is a published number.

export interface FighterStyle {
  /** 'turn' stays and manoeuvres; 'slash' makes a pass and gets away; 'standoff' keeps its distance. */
  closeFight: 'turn' | 'slash' | 'standoff';
  /** A 'slash' or 'standoff' fighter breaks away inside this range, m, for this long, s. */
  breakAwayM: number;
  breakAwayS: number;
  /** Passes before it goes home (a 'turn' fighter has no limit). */
  passes: number;
  /** Goes home at bingo fuel times this (above 1 leaves early). */
  fuelMargin: number;
  /** Multipliers on a target's score by what it is; below 1 is preferred. */
  prefers: { fighter: number; highValue: number; other: number };
  /** Breaks off when known enemy fighters outnumber friendly ones nearby by more than this. */
  oddsLimit: number;
  /** Fires its radar missile only inside this fraction of the distance it otherwise would. */
  bvrRangeFrac: number;
  /** Sent to fight by a controller: flies its last order when contact is lost, then searches, then goes home. */
  controlled: boolean;
  /** Runs for its ships' missiles when threatened. */
  shelters: boolean;
  /** Fuel it burns closing fast, kg/s: used by the controller to judge whether an intercept can be done. */
  dashBurnKgS: number;
  /** Patrols forward, toward where the enemy was last reported. */
  sweeps: boolean;
  /** With no long-range missile of his own, he goes in low against a fighter that has them, and pulls up under it to shoot. */
  snapUp: boolean;
}

const BASE: FighterStyle = {
  closeFight: 'turn', breakAwayM: 2400, breakAwayS: 12, passes: Infinity, fuelMargin: 1, prefers: { fighter: 0.9, highValue: 0.9, other: 1 },
  oddsLimit: 2, bvrRangeFrac: 1, controlled: false, shelters: false, dashBurnKgS: 5, sweeps: false, snapUp: false,
};

const style = (o: Partial<FighterStyle>): FighterStyle => ({ ...BASE, ...o });

export const FIGHTER_STYLES: Record<string, FighterStyle> = {
  // Fleet picket: eyes only, a short-range shot of opportunity, home to the ships.
  'yak-38': style({ closeFight: 'slash', breakAwayM: 1200, passes: 2, fuelMargin: 1.15, oddsLimit: 1, controlled: true, shelters: true, dashBurnKgS: 2.5 }),
  // One fast controller-led pass, missiles, extend.
  'mig-23mld': style({ closeFight: 'slash', breakAwayM: 2400, passes: 1, oddsLimit: 1, controlled: true, dashBurnKgS: 5.5 }),
  // Late launch, deadly close in, leaves early on fuel.
  'mig-29': style({ closeFight: 'turn', fuelMargin: 1.3, bvrRangeFrac: 0.7, oddsLimit: 1.5, controlled: true, dashBurnKgS: 5 }),
  // Sweeps ahead, long shots, clears the escorts, can stay.
  'su-27': style({ closeFight: 'turn', prefers: { fighter: 0.65, highValue: 0.9, other: 1.1 }, oddsLimit: 2.5, controlled: true, dashBurnKgS: 7, sweeps: true }),
  // High and far back: big and high targets, never dogfights.
  'mig-31': style({ closeFight: 'standoff', breakAwayM: 9500, breakAwayS: 18, prefers: { fighter: 1.25, highValue: 0.55, other: 1 }, oddsLimit: 1, controlled: true, dashBurnKgS: 9 }),
  // Needs vectors, one sprint and pass, home early.
  'lightning-f6': style({ closeFight: 'slash', breakAwayM: 1600, passes: 1, fuelMargin: 1.25, prefers: { fighter: 0.85, highValue: 0.75, other: 1 }, oddsLimit: 3, dashBurnKgS: 6, snapUp: true }),
  // Radar missiles first, then slash.
  'f-4j': style({ closeFight: 'slash', breakAwayM: 2000, passes: 2, oddsLimit: 2, dashBurnKgS: 8 }),
  // Sees and shoots first, and stays.
  'f-15c': style({ closeFight: 'turn', prefers: { fighter: 0.7, highValue: 0.8, other: 1 }, oddsLimit: 3, dashBurnKgS: 8 }),
  'sea-harrier': style({ closeFight: 'turn', fuelMargin: 1.15, oddsLimit: 1.5, dashBurnKgS: 3 }),
  // Expansion pack fighter doctrines
  'mig-25pd': style({ closeFight: 'standoff', breakAwayM: 8500, breakAwayS: 16, passes: 1, prefers: { fighter: 1.15, highValue: 0.6, other: 1 }, oddsLimit: 1, controlled: true, dashBurnKgS: 11 }),
  'mig-21bis': style({ closeFight: 'slash', breakAwayM: 1800, passes: 2, fuelMargin: 1.25, oddsLimit: 1.5, controlled: true, dashBurnKgS: 4.5, snapUp: true }),
  'f-16a': style({ closeFight: 'turn', prefers: { fighter: 0.7, highValue: 0.9, other: 1 }, oddsLimit: 2.5, dashBurnKgS: 5 }),
  'ja-37': style({ closeFight: 'slash', breakAwayM: 2200, passes: 2, prefers: { fighter: 0.8, highValue: 0.8, other: 1 }, oddsLimit: 2, controlled: true, dashBurnKgS: 6 }),
  'f-14a': style({ closeFight: 'standoff', breakAwayM: 7500, breakAwayS: 15, prefers: { fighter: 0.85, highValue: 0.65, other: 1 }, oddsLimit: 2.5, dashBurnKgS: 9 }),
};

export function fighterStyle(aircraftId: string | undefined): FighterStyle {
  if (!aircraftId) return BASE;
  return FIGHTER_STYLES[aircraftId] ?? FIGHTER_STYLES[Object.keys(FIGHTER_STYLES).find((k) => aircraftId.startsWith(k)) ?? ''] ?? BASE;
}
