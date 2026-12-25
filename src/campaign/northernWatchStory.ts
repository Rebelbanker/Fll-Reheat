import { OSLO_STORY_EVENTS } from './osloTheater';
import { registerStoryEvent, type StoryEventDefinition } from './storyEvents';

// Data-driven March 1986 branching story & random theater dispatches for Operation Northern Watch.
// All events are pure, deterministic under the campaign PRNG, and pluggable for expansion packs.

export const NORTHERN_WATCH_STORY_EVENTS: readonly StoryEventDefinition[] = [
  {
    id: 'giuk-sosus-contact',
    title: 'GIUK SOSUS Acoustic Breakthrough',
    once: true,
    priority: 85,
    condition: {
      minTurn: 3,
      hostilitiesOpen: true,
      maxMaxFrontPct: 60,
      forbiddenFlags: ['sosusBreakthrough'],
      chance: 0.55,
    },
    effect: {
      category: 'intel',
      setFlags: { sosusBreakthrough: true },
      reliefEtaDeltaHours: -3,
      sovietAirDelta: { 'tu-95': -1 },
      theaterEvent: 'FLASH DISPATCH [GIUK SOSUS]: UK/Norwegian Nimrod MR.2 patrols cleared the Jan Mayen gap & downed 1× Tu-95RTs shadower (Relief ETA -3h).',
      strategicImpact: 'GIUK SOSUS breakthrough → Allied relief convoy route cleared (-3h ETA, -1× Bear-D).',
    },
  },
  {
    id: 'denmark-strait-storm',
    title: 'Polar Low Over Vestfirðir — Icing & Squalls',
    once: true,
    priority: 75,
    condition: {
      minTurn: 4,
      hostilitiesOpen: true,
      maxMaxFrontPct: 75,
      forbiddenFlags: ['polarLowHit'],
      chance: 0.35,
    },
    effect: {
      category: 'weather',
      setFlags: { polarLowHit: true },
      weatherOverride: 'storm',
      airheadRepairDeltaHours: 3,
      frontPushDeltaPct: -2,
      sovietAirDelta: { 'mi-24v': -1 },
      theaterEvent: 'FLASH DISPATCH [METEO STORM]: Severe Polar Low over Iceland forces storm conditions — Soviet Hinds iced (-1× Mi-24V), runway repair +3h & Route 1 slowed (-2%).',
      strategicImpact: 'Arctic gale delays Soviet airhead repairs (+3h), drops column push (-2%) & downs 1× Mi-24V.',
    },
  },
  {
    id: 'vta-airdrop-surge',
    title: '2nd VTA Mass Airlift Wave Detected',
    once: true,
    priority: 78,
    condition: {
      minTurn: 4,
      hostilitiesOpen: true,
      requireOperationalSovietAirhead: true,
      forbiddenFlags: ['vtaSurgeWave'],
      chance: 0.45,
    },
    effect: {
      category: 'crisis',
      setFlags: { vtaSurgeWave: true },
      frontPushDeltaPct: 4,
      airheadRepairDeltaHours: -3,
      sovietAirDelta: { 'mi-24v': 2 },
      theaterEvent: 'FLASH DISPATCH [VTA SURGE]: Soviet Il-76MDs dropped extra armour & air-to-ground spares into East Iceland (+4% push, +2 Mi-24V, -3h staging)!',
      strategicImpact: '2nd VTA wave strengthened Soviet forward airheads (+2 Mi-24V, +4% column surge).',
    },
  },
  {
    id: 'spetsnaz-fuel-sabotage',
    title: 'Spetsnaz Recon Raid Near Grindavík Pipeline',
    once: true,
    priority: 79,
    condition: {
      minTurn: 5,
      hostilitiesOpen: true,
      tempos: ['standard', 'hard', 'onslaught'],
      forbiddenFlags: ['spetsnazSabotage'],
      chance: 0.38,
    },
    effect: {
      category: 'crisis',
      setFlags: { spetsnazSabotage: true },
      depotDelta: { paveway: -2, maverick: -4 },
      reliefEtaDeltaHours: 2,
      theaterEvent: 'FLASH DISPATCH [SECURITY ALERT]: Soviet Spetsnaz team raided Grindavík fuel/munitions dump before capture (-2 Paveway II, -4 Maverick, Relief ETA +2h).',
      strategicImpact: 'Spetsnaz sabotage delayed Keflavík turnarounds (+2h Relief ETA, light munitions loss).',
    },
  },
  {
    id: 'icelandic-roads-demolition',
    title: 'Ring Road Bridge Demolitions at Jökulsá / Þjórsá',
    once: true,
    priority: 76,
    condition: {
      minTurn: 5,
      hostilitiesOpen: true,
      minMaxFrontPct: 45,
      maxMaxFrontPct: 85,
      forbiddenFlags: ['ringRoadBridgesBlown'],
      chance: 0.65,
    },
    effect: {
      category: 'intel',
      setFlags: { ringRoadBridgesBlown: true },
      frontPushDeltaPct: -4,
      theaterEvent: 'FLASH DISPATCH [ROYAL ENGINEERS]: Icelandic Civil Defence & Sappers dropped major Route 1 bridges ahead of Soviet armour (-4% front advance)!',
      strategicImpact: 'Route 1 river crossings blown → Soviet spearhead forced back -4% awaiting pontoon bridging.',
    },
  },
  {
    id: 'kiev-sunk-morale-collapse',
    title: 'TAKR Kiev Knocked Out — Northern Fleet Jamming Collapses',
    once: true,
    priority: 90,
    condition: {
      minTurn: 3,
      hostilitiesOpen: true,
      requireKievSunk: true,
      forbiddenFlags: ['kievShockApplied'],
    },
    effect: {
      category: 'intel',
      setFlags: { kievShockApplied: true },
      reliefEtaDeltaHours: -4,
      airheadRepairDeltaHours: 3,
      theaterEvent: 'FLASH DISPATCH [FLEET SHOCK]: Loss of flagship TAKR Kiev shattered Northern Fleet air-command & ECM screening — Relief ETA -4h & Soviet forward airfield repairs +3h!',
      strategicImpact: 'Flagship TAKR Kiev knocked out → NATO Relief ETA accelerated -4h & Soviet forward repair delayed +3h!',
      narrativeDispatch: 'NORTHERN FLEET FLAGSHIP LOST. With TAKR Kiev knocked out of the fight, Soviet naval air cover is in disarray and NATO sealift surges east across the GIUK gap.',
    },
  },
  {
    id: 'reykjavik-civil-defence',
    title: 'Operation Reykjavík Shield — Airport Barricades Manned',
    once: true,
    priority: 74,
    condition: {
      minTurn: 6,
      hostilitiesOpen: true,
      minMaxFrontPct: 68,
      forbiddenFlags: ['reykjavikBarricaded'],
      chance: 0.85,
    },
    effect: {
      category: 'reinforcement',
      setFlags: { reykjavikBarricaded: true },
      natoStrengthDelta: 6,
      frontPushDeltaPct: -3,
      theaterEvent: 'FLASH DISPATCH [REYKJAVÍK SHIELD]: 57th FIS security battalions & Icelandic Home Guard fortified eastern city ring roads (+6% NATO ground readiness, -3% Soviet push).',
      strategicImpact: 'Capital defenses hardened → +6% NATO defense strength & -3% Soviet spearhead push.',
    },
  },
  {
    id: 'soviet-arctic-jamming',
    title: 'High-Power Kola / Tu-16P Electronic Barrage',
    once: true,
    priority: 72,
    condition: {
      minTurn: 5,
      hostilitiesOpen: true,
      tempos: ['hard', 'onslaught'],
      forbiddenFlags: ['kolaEcmBarrage'],
      chance: 0.45,
    },
    effect: {
      category: 'crisis',
      setFlags: { kolaEcmBarrage: true },
      reliefEtaDeltaHours: 3,
      airheadRepairDeltaHours: -3,
      theaterEvent: 'FLASH DISPATCH [ECM BARRAGE]: Long-range Soviet Tu-16P Badger-J jamming disrupted GIUK datalink relays — Relief ETA +3h & Soviet BAO runway repair -3h.',
      strategicImpact: 'High-power Kola jamming masked Soviet engineering crews (-3h airhead repair, +3h Relief ETA).',
    },
  },
  {
    id: 'usmc-harpoon-battery',
    title: 'NATO Shore-Based Harpoon & MLRS Battery Operational',
    once: true,
    priority: 88,
    condition: {
      minTurn: 7,
      hostilitiesOpen: true,
      natoReliefArrived: true,
      maxLandingCraft: 3,
      forbiddenFlags: ['shoreHarpoonReady'],
      chance: 0.75,
    },
    effect: {
      category: 'reinforcement',
      setFlags: { shoreHarpoonReady: true },
      natoStrengthDelta: 10,
      frontPushDeltaPct: -4,
      theaterEvent: 'FLASH DISPATCH [COUNTER-BATTERY]: Offloaded NATO MLRS & mobile Harpoon batteries locked down Route 1 approaches (+10% NATO ground strength, -4% Soviet push)!',
      strategicImpact: 'NATO heavy artillery & shore batteries online → +10% ground combat power & -4% enemy push.',
    },
  },
  {
    id: 'eastern-fjord-liberation-lift',
    title: 'Eastern Diversion Reopened',
    once: true,
    priority: 92,
    condition: {
      minTurn: 6,
      hostilitiesOpen: true,
      natoReliefArrived: true,
      requireLiberatedAirfield: true,
      forbiddenFlags: ['easternDiversionOpened'],
    },
    effect: {
      category: 'liberation',
      setFlags: { easternDiversionOpened: true },
      natoStrengthDelta: 8,
      theaterEvent: 'FLASH DISPATCH [AIRFIELD LIBERATED]: Reclaimed eastern runway opened to C-130s: the wounded go out by air (+8% NATO ground strength)!',
      strategicImpact: 'Eastern Iceland airfield liberated → diversion runway open again (+8% NATO strength).',
      narrativeDispatch: 'EASTERN ICELAND RUNWAY RECLAIMED! Royal Marines and TSR-2 close support drove Soviet garrisons off the tarmac, reopening a NATO forward diversion strip behind the counter-offensive.',
    },
  },
];

/** Register Operation Northern Watch (Iceland 1986) branching events idempotently. */
export function registerNorthernWatchStoryEvents(): void {
  for (const def of NORTHERN_WATCH_STORY_EVENTS) {
    registerStoryEvent(def);
  }
}

/** Register Operation Skagerrak Shield (Oslo 1986) branching events idempotently. */
export function registerOsloStoryEvents(): void {
  for (const def of OSLO_STORY_EVENTS) {
    registerStoryEvent(def);
  }
}

registerNorthernWatchStoryEvents();
registerOsloStoryEvents();
