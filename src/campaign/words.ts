// What a campaign says: the names and sentences that the briefing, the map, the forecast and the debrief put in front of the player. The words below
// are plain ones that suit any campaign. A campaign's words.json replaces as many of them as it likes; what it leaves out stays as it is here.
//
// {curly} names are filled in by the game. These work in every line:
//   {home} {homeId} {capital} {capitalId} {airhead} {airheadId} {beachhead} {beachheadId} {country} {area} {coverArea} {fleet} {bomberHome}
//   {patrolSea} {evacuateTo} {operation} {shortName} {squadron}
// The others are live figures, and only work in the lines that have them below.

/** The names above. */
export const STEADY_NAMES: readonly string[] = ['home', 'homeId', 'capital', 'capitalId', 'airhead', 'airheadId', 'beachhead', 'beachheadId', 'country', 'area', 'coverArea',
  'fleet', 'bomberHome', 'patrolSea', 'evacuateTo', 'operation', 'shortName', 'squadron'];

export interface Chapter {
  badge: string;
  title: string;
  headline: string;
  text: string[];
}

export type ChapterId = 'peacetime' | 'hot' | 'beaches' | 'march' | 'lastStand' | 'victory' | 'ceasefire' | 'defeat';

export const DEFAULT_WORDS = {
  // ---- Names ----
  /** The home airfield in a word, the country, and the part of it the war is about. */
  homeName: '{homeId}',
  country: '{capital}',
  area: '{country}',
  /** Where the enemy is strongest: under his ships and his first airfields. */
  coverArea: '{beachhead}',
  /** "Aircraft {offshore}" */
  offshore: 'offshore',
  /** "Shot down over {openWater}" */
  openWater: 'the sea',
  /** What a low jet hides behind. */
  ridges: 'the hills',
  /** The invasion fleet, after the word "Soviet". */
  fleet: 'Fleet',
  /** Where the long-range aircraft come from. */
  bomberHome: 'Soviet',
  /** The naval infantry brigade: its number, before "Naval Infantry". */
  marines: 'Soviet',
  landingUnit: 'Soviet landing force',
  supplyConvoy: 'Soviet Supply Convoy',
  /** What is left off the beach when the landing ships have gone home. */
  gunfireGroup: 'Soviet Gunfire Group',
  /** The two roads to the capital. */
  northRoad: 'Northern',
  southRoad: 'Southern',
  /** "Rolled ashore onto {beachRoad}" */
  beachRoad: 'the road at {beachhead}',
  northAxis: 'Northern Axis',
  southAxis: 'Southern Axis',
  northPlace: '{airheadId} / North Axis',
  southPlace: '{beachheadId} / South Axis',

  // ---- Start screen and map ----
  /** Above the title of the start screen. */
  brand: '{shortName}',
  /** On the campaign's card. */
  theatre: '{area}',
  welcome: 'Fly the BAC TSR-2 GR.4 in a dynamic campaign: {operation}. Or pick Quick Start for free flight.',
  modeBlurb: 'Dynamic campaign: reconnaissance, anti-ship strikes, air defence suppression and the ground war in the TSR-2.',
  pickerNote: '',
  chartTitle: '{area} TACTICAL THEATER CHART',
  /** The label of the third group of ships on the map, when it has no carrier. */
  carrierTag: 'ESCORT GROUP',

  // ---- Before the shooting ----
  /** The first entry in the history. {squadron}, {home} and {homeId} work here too. */
  opening: '{operation} has begun. A Soviet fleet is at sea and nobody knows yet what it is coming for. {squadron} stands ready.',
  /** {nm}: how far out the fleet is. */
  reconSummary: 'Weapons Hold overflight of the Soviet fleet, {nm} NM out, to find out what its landing ships carry.',
  reconBriefing: 'PEACETIME ROE: WEAPONS HOLD. The Soviet fleet is {nm} NM out and closing. Fly over its landing ships, look at what is on their decks, and return to {home} ({homeId}).',
  reconPriority: 'Find Out What the Soviet Fleet Carries',
  peacetimeHeadline: 'Peacetime: the Soviet fleet is approaching {country}.',
  peacetimeForecast: 'Peacetime: the Soviet fleet is at sea, and NATO has no ground forces at {capital} yet.',
  peacetimeMilestone: 'The Soviet {fleet} is at sea: off the coast in about 12 hours.',
  /** The moment the war begins. */
  hot: 'THE WAR HAS BEGUN: the Soviet fleet has crossed the 12-mile line and paratroops have taken {airhead} ({airheadId})! ANTI-SHIP STRIKES AUTHORIZED. NATO has no ground forces in place yet.',
  /** With and without pictures from the first flight. */
  luckPictures: 'The pictures from the first flight showed loaded landing ships. The strike was ready early, and the first landing comes 3 hours later.',
  luckNoPictures: 'Nobody had seen what was on the landing ships. The first landing is already forming up.',

  // ---- The fleet ----
  /** Where the ships are. {nm}: how far out. */
  fleetOffshore: '~{nm} NM off {country}',
  fleetAnchored: 'Anchored ~{nm} NM off {beachhead}',
  fleetSeaward: 'At sea ~{nm} NM off {beachhead}',
  anchoredTag: 'INSIDE 12 NM',
  /** The third group of ships, when it has no carrier. */
  offshoreTag: 'ESCORT SCREEN',
  /** {n}: ships left. */
  screenSummary: 'Break the escort screen ({n} ships)!',
  screenNote: 'Escorts and radar ships guarding the approaches.',
  carrierAirTitle: 'Shipborne Aircraft',
  carrierAirStatus: 'With the fleet',
  longRangeTitle: 'Long-Range Aviation',
  longRangeStatus: 'Operating from home bases',
  /** A ship on fire goes home. "Burning hull {withdrawing}" */
  withdrawing: 'withdrawing toward home',
  /** "Burning Kirov {clearedTheater}" */
  clearedTheater: 'has left the theater',
  /** {hull}: the ship. */
  shipLeaves: '{hull} crippled & burning → out of the fight.',

  // ---- Our side ----
  /** Where the NATO brigades arrive. */
  reliefPort: '{capital}',
  /** "NATO Marines {reliefHere}" */
  reliefHere: 'ASHORE',
  airlift: 'STRATEGIC',
  squalls: 'squalls',
  barrierCap: 'F-15C Barrier CAP',
  approachCap: 'Home approach defensive CAP',
  awacsTask: 'Airborne radar surveillance & fighter control',
  patrolArea: '{area} Sea Approaches',
  patrolSea: 'Coastal',
  victoryPatrol: 'Victory Patrol',
  victoryPriority: 'Maintain {patrolSea} Maritime Patrol',

  // ---- The end ----
  capitalLost: 'Soviet troops and armour captured {capital} ({capitalId}). The evacuation is ordered: take off from {home} ({homeId})!',
  counterOffensiveWon: 'NATO COUNTER-OFFENSIVE VICTORY! Allied columns have retaken {airheadId} and {beachheadId}, and no more Soviet troops can land.',
  /** In the air, when the last jet is clear. */
  evacLog: 'Clear to the west, bound for {evacuateTo}',
  evacFlash: 'CLEAR TO THE WEST: COURSE SET FOR {evacuateTo}.',
  /** Put after the news that the invasion is broken. */
  fleetLeaves: '',
  liberated: '{area} LIBERATED',
  evacPriority: 'Fly the Evacuation',
  evacuateTo: 'the west',
  evacHeadline: '{capital} CAPTURED: evacuate to {evacuateTo}.',
  evacMissionTitle: 'Evacuation to {evacuateTo}',
  evacLost: 'Your aircraft was lost during the final {home} evacuation departure.',
  evacDone: 'Cleared the {home} runway and set course for {evacuateTo}. The crew is safe.',
  evacShort: 'The evacuation ended before you were clear to the west.',
  evacDoneStory: 'Behind you, {capital} is burning. You climb out towards {evacuateTo} to fight another day.',
  evacShortStory: 'With {capital} in Soviet hands, NATO operations here have ended.',
  evacDoneEvent: 'The last jet of the squadron has left {home} for {evacuateTo}.',

  // ---- The briefing sheet ----
  /** NATO troops on the road, and the same when the capital is about to fall. {natoGround}: their strength. */
  groundNone: 'NATO has no ground forces here yet: TSR-2 strikes are all that stands in the way.',
  groundSome: 'NATO troops ({natoGround}) hold blocking positions while your TSR-2s hammer Soviet armour and landing ships.',
  lastStandNone: 'NATO still has no ground forces on the road: every TSR-2 sortie counts.',
  lastStandSome: 'NATO troops ({natoGround} strength) are fighting on the edge of {capital} and need close support.',
  /** While no captured airfield is open. */
  noAirheads: 'With the captured airfields shut, Soviet fighters cannot fly from here.',
  noAirheadsThreat: 'No Soviet fighters are flying from captured airfields.',
  /** The beacon at home, such as "TACAN KEF 51X". */
  navaid: '',
  /** The evacuation: two places on the way, and a note to each. */
  evacRoute: ['Clear of the coast, westbound', 'On to {evacuateTo}'] as string[],
  evacRouteNotes: ['Turn west. The mission ends by itself once you are clear.', 'One way, without tankers.'] as string[],
  /** A heading and a sentence. */
  evacThreat: ['{capital} Captured', 'Stay away from {capital}. Turn west straight after take-off.'] as string[],
  evacTips: ['Take off from {home} ({homeId}), gear up promptly, and turn west.', 'Keep going west: the evacuation ends by itself in flight.'] as string[],
  peacetimeThreat: ['Soviet {fleet} (PEACETIME / HOLD FIRE)', 'Radars are searching only. The ships are not firing yet.'] as string[],
  antiShipTips: ['Drop to 200 ft (60 m) TFR at the IP: SA-N-3 and SA-N-1 cannot reach below 100 m, so skimming the sea passes under them.', 'The big cruisers (S-300F, 25 m floor) and Sovremenny (SA-N-7, 18 m floor) shield the landing ships: switch on the jammer (Z) and fire 2 or more Sea Eagles at once to overwhelm the guns.', 'Every landing ship sunk is troops and tanks that never reach the road to {capital}.'] as string[],
  standingArmy: 'NATO has no standing army here: every vehicle destroyed slows the advance on {capital}!',
  eagles: 'USAF F-15C Eagles — air patrol, arrived with NATO relief',
  awacsOn: 'E-3A Sentry MAGIC 01 — on station',
  awacsOff: 'E-3A lost — ground radar only',

  // ---- The briefing, chapter by chapter ----
  // {aircraft} {landingShips} {ships} {front} {natoGround} {fields} {days} {hours} {sorties} {shipsSunk} {fieldsClosed} {reason}, and whole sentences
  // that depend on how the war stands: {carrierNote} {landingNote} {airheadNote} {groundNote}.
  chapters: {
    peacetime: {
      badge: 'PEACETIME — WEAPONS HOLD',
      title: 'Chapter I · Exercise or Invasion?',
      headline: 'A Soviet fleet is at sea and closing on {country}.',
      text: [
        'A large Soviet naval force with landing ships is on its way towards {country}. Moscow calls it an exercise. Your {aircraft} at {home} is to look at the decks of the landing ships and find out.',
        'WEAPONS HOLD. The ships will not fire during this flight. Photograph them from low overhead and come home to {home}.',
      ],
    },
    hot: {
      badge: 'SCENARIO HOT — ANTI-SHIP AUTHORIZED',
      title: 'Chapter II · {airhead} Taken',
      headline: 'The fleet has crossed the 12-mile line and paratroops have taken {airhead} ({airheadId}).',
      text: [
        'The fleet did not turn back. Its missile ships are anchored off {beachhead} to cover the landing, and Soviet paratroops have taken {airhead} ({airheadId}).',
        'NATO has no ground forces in place yet. Your TSR-2s may attack the fleet with Sea Eagle, and the runway at {airheadId} before transports bring in fighters.',
      ],
    },
    beaches: {
      badge: 'HIGH TEMPO — WEAPONS FREE',
      title: 'Chapter III · The Beaches and the Airfields',
      headline: 'The Soviet fleet is at anchor ({landingShips} landing craft left) while columns form up for {capital}.',
      text: [
        'Anchored Soviet cruisers hold a heavy SAM umbrella over the landing{carrierNote}. {landingNote}',
        'If you are damaged or low on fuel, land at any NATO-held airfield ({fields}).',
      ],
    },
    march: {
      badge: 'HIGH TEMPO — WEAPONS FREE',
      title: 'Chapter IV · The Road to {capital}',
      headline: 'Soviet columns are {front}% of the way to {capital}; {ships} Soviet vessels afloat; NATO ground forces: {natoGround}.',
      text: [
        'Soviet troops and armour are driving on {capital}. {airheadNote}',
        '{groundNote}',
      ],
    },
    lastStand: {
      badge: 'CRITICAL — {capital} IN DANGER',
      title: 'Chapter V · Last Stand Before {capital}',
      headline: 'Soviet forces at {front}% — closing on {capital}!',
      text: [
        'The fate of {capital} hangs by a thread. If Soviet columns enter the city, the evacuation to {evacuateTo} begins at once.',
        '{groundNote}',
      ],
    },
    victory: {
      badge: 'OPERATION COMPLETE — VICTORY',
      title: 'Epilogue · {capital} Saved',
      headline: 'The invasion is broken and the Soviet fleet is going home.',
      text: [
        'After {days} days ({hours}h) and {sorties} sorties from {home} the invasion has collapsed: {shipsSunk} vessels sunk, {fieldsClosed} airfields cratered, and the columns broken before they reached {capital}.',
        '{capital} and {home} are in NATO hands. You may fly a victory patrol or start a new campaign.',
      ],
    },
    ceasefire: {
      badge: 'CEASEFIRE — OPERATION SUSPENDED',
      title: 'Epilogue · The Guns Stop',
      headline: '{reason}',
      text: [
        'After {days} days and {sorties} sorties the fighting has stopped without a winner. Your squadron kept the Soviets out of the capital, but did not throw them out of {country}.',
        'To win outright, sink the landing ships before they unload, break the columns on the road and keep the captured airfields cratered. You may fly a last patrol or start a new campaign.',
      ],
    },
    defeat: {
      badge: 'EVACUATE TO {evacuateTo}',
      title: 'Final Mission · Evacuation',
      headline: '{capital} has been captured. Take off from {home} and leave for {evacuateTo}.',
      text: [
        'Despite {sorties} sorties from {home}, Soviet troops have entered {capital} ({capitalId}) and are on their way to you.',
        'Your {aircraft} is fuelled for one flight, to {evacuateTo}. Take off and turn west: once you are clear the sortie ends by itself.',
      ],
    },
  } as Record<ChapterId, Chapter>,
};

export type CampaignWords = typeof DEFAULT_WORDS;

/** Plain words for a war without a landing (`"landing": false` in war.json), in place of those above. */
export const WORDS_WITHOUT_A_LANDING: Partial<CampaignWords> = {
  modeBlurb: 'Dynamic campaign in the TSR-2: {operation}.',
  opening: '{operation} has begun. {squadron} stands ready at {home}.',
  reconSummary: 'Look at the Soviet ships, {nm} NM out.',
  reconBriefing: 'WEAPONS HOLD. Look at the Soviet ships, {nm} NM out, and return to {home} ({homeId}).',
  reconPriority: 'Look at the Soviet Ships',
  peacetimeHeadline: '{operation}: weapons hold.',
  peacetimeForecast: 'Nobody is shooting yet.',
  peacetimeMilestone: 'Nobody is shooting yet.',
  hot: 'WEAPONS FREE: {operation} has begun.',
  fleetOffshore: 'At sea',
  fleetAnchored: 'At anchor',
  fleetSeaward: 'At sea',
  anchoredTag: 'AT ANCHOR',
  reliefHere: 'IN PLACE',
  victoryPriority: 'Fly a Last Patrol',
  evacHeadline: '{operation} has ended in defeat.',
  groundNone: 'There are no NATO troops on the road.',
  groundSome: 'NATO troops ({natoGround}) are on the road and need you over them.',
  standingArmy: 'Every vehicle destroyed counts.',
  peacetimeThreat: ['Weapons Hold', 'Radars are searching only. Nobody is firing yet.'],
  antiShipTips: [
    'Drop to 200 ft (60 m) TFR at the IP: most ship missiles cannot reach you below 100 m.',
    'Switch on the jammer (Z) and fire 2 or more Sea Eagles at once to overwhelm the guns.',
  ],
  chapters: {
    peacetime: {
      badge: 'WEAPONS HOLD', title: '{operation} · Before the First Shot', headline: 'Weapons hold.',
      text: ['Your {aircraft} is ready at {home}. Nobody is shooting yet, and you are not to be the first.'],
    },
    hot: { badge: 'WEAPONS FREE', title: '{operation}', headline: 'Weapons free.', text: ['{squadron} flies from {home}. The list of goals shows what has to be done.'] },
    beaches: { badge: 'WEAPONS FREE', title: '{operation}', headline: '{sorties} sorties flown.', text: ['Land at any NATO-held airfield if you are damaged or low on fuel: {fields}.'] },
    march: { badge: 'WEAPONS FREE', title: '{operation}', headline: '{sorties} sorties flown.', text: ['Land at any NATO-held airfield if you are damaged or low on fuel: {fields}.', '{groundNote}'] },
    lastStand: { badge: 'CRITICAL', title: '{operation}', headline: 'Soviet forces are {front}% of the way.', text: ['There is not much road left behind our own troops.', '{groundNote}'] },
    victory: { badge: 'VICTORY', title: '{operation} · Won', headline: '{reason}', text: ['{days} days and {sorties} sorties. You may fly a last patrol, or start any campaign.'] },
    ceasefire: { badge: 'OVER', title: '{operation} · The End', headline: '{reason}', text: ['{days} days and {sorties} sorties. You may fly a last patrol, or start any campaign.'] },
    defeat: { badge: 'DEFEAT', title: '{operation} · Lost', headline: '{reason}', text: ['{days} days and {sorties} sorties. You may fly a last patrol, or start any campaign.'] },
  },
};

/** Put the live figures into a line. A name that is not known stays as it is, so that a mistake in a file can be seen. */
export function fill(line: string, values: Readonly<Record<string, string | number>>): string {
  return line.replace(/\{(\w+)\}/g, (whole, name: string) => (name in values ? String(values[name]) : whole));
}

/** Put the names that stay the same all through a campaign into all of its words. The live figures stay open. */
export function fillWords<T>(words: T, values: Readonly<Record<string, string>>): T {
  if (typeof words === 'string') return fill(words, values) as T;
  if (Array.isArray(words)) return words.map((w: unknown) => fillWords(w, values)) as T;
  if (typeof words === 'object' && words !== null) return Object.fromEntries(Object.entries(words).map(([k, v]) => [k, fillWords(v, values)])) as T;
  return words;
}
