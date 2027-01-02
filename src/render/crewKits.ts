import type { KitKind } from '../sim';

// What flyers wear, by part (the order is that of PARTS in tools/crew/figure.py). RAF: olive suit, green anti-g trousers, grey-green helmet,
// orange life jacket. Soviet naval crews wear the orange sea suit over cold water. Shades are estimated from period photographs in general.
export const CREW_PARTS = ['suit', 'gsuit', 'skin', 'helmet', 'visor', 'mask', 'boot', 'glove', 'harness', 'stole', 'metal', 'pack'] as const;
type Part = (typeof CREW_PARTS)[number];

const RAF: Record<Part, string> = {
  suit: '#5a6047', gsuit: '#474e38', skin: '#b58a70', helmet: '#7f887b', visor: '#0d1114', mask: '#3f4a40', boot: '#151413', glove: '#b3ae9f',
  harness: '#45484a', stole: '#d2581a', metal: '#3c3f43', pack: '#5d6349',
};
export const CREW_KITS: Record<KitKind, Record<Part, string>> = {
  raf: RAF,
  nato: { ...RAF, helmet: '#c9cbc6' },
  us: { ...RAF, suit: '#66705a', gsuit: '#59624a', helmet: '#8b8f92', glove: '#5b6350', harness: '#4b5240', stole: '#c98a1e' },
  sov: { ...RAF, suit: '#5b6470', gsuit: '#4a5244', helmet: '#dcdcd6', mask: '#2f3a34', glove: '#3a2f26', harness: '#6a6a5a', stole: '#c64d17', metal: '#4b5a60', pack: '#4f5a42' },
  sovnavy: { ...RAF, suit: '#c5501b', gsuit: '#c5501b', helmet: '#dcdcd6', mask: '#2f3a34', glove: '#1f1f1f', harness: '#6a6a5a', stole: '#d9621e', metal: '#4b5a60', pack: '#4f5a42' },
};
