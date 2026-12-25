// The fights the lab runs. Blue starts south heading north; red starts north heading south.

export interface LabElement {
  side: 'blue' | 'red';
  type: string;
  count: number;
  /** Middle of the element at the start, metres east and north. */
  x: number;
  y: number;
  altM: number;
  headingDeg: number;
  speedKt: number;
  /** Flies as the TSR-2's top cover. */
  escort?: boolean;
}

/** The TSR-2, flown by a script: straight and level at a set height and speed, no manoeuvres, no countermeasures. */
export interface LabTsr2 {
  x: number;
  y: number;
  altM: number;
  headingDeg: number;
  speedKt: number;
  loadout: string;
}

export interface LabScenario {
  id: string;
  title: string;
  durationS: number;
  elements: LabElement[];
  tsr2?: LabTsr2;
  /** Where the Soviet controller's radar stands. Default: 60 km behind the red start. */
  redPost?: { x: number; y: number };
}

const el = (side: 'blue' | 'red', type: string, x: number, y: number, altM: number, headingDeg: number, speedKt = 420): LabElement =>
  ({ side, type, count: 2, x, y, altM, headingDeg, speedKt });

const vsLightning = (id: string, title: string, red: string, altM: number, redKt = 420): LabScenario => ({
  id, title, durationS: 300,
  elements: [el('blue', 'lightning-f6', 0, -30_000, altM, 0), el('red', red, 0, 30_000, altM, 180, redKt)],
});

const run = (y: number, headingDeg: number): LabTsr2 => ({ x: 0, y, altM: 61, headingDeg, speedKt: 600, loadout: 'clean' });

/** Two fighters behind a TSR-2 running north at 200 ft. A radar stands beside the route, as a distant one cannot see that low. */
const chase = (id: string, title: string, red: string, asternM = 12_000): LabScenario => ({
  id, title, durationS: 240, tsr2: run(0, 0), elements: [el('red', red, 0, -asternM, 3000, 0, 450)], redPost: { x: 8000, y: 20_000 },
});

export const SCENARIOS: LabScenario[] = [
  vsLightning('ltg-yak38', '2 Lightning v 2 Yak-38, head-on, 3,000 m', 'yak-38', 3000, 360),
  vsLightning('ltg-mig23', '2 Lightning v 2 MiG-23MLD, head-on, 5,000 m', 'mig-23mld', 5000),
  vsLightning('ltg-mig29', '2 Lightning v 2 MiG-29, head-on, 5,000 m', 'mig-29', 5000),
  vsLightning('ltg-su27', '2 Lightning v 2 Su-27S, head-on, 5,000 m', 'su-27s', 5000),
  vsLightning('ltg-mig31', '2 Lightning v 2 MiG-31, head-on, 9,000 m', 'mig-31', 9000),
  chase('chase-mig23', '2 MiG-23MLD from 12 km astern of a TSR-2 at 200 ft, 600 kt', 'mig-23mld'),
  chase('chase-mig29', '2 MiG-29 from 12 km astern of a TSR-2 at 200 ft, 600 kt', 'mig-29'),
  chase('chase-mig31', '2 MiG-31 from 12 km astern of a TSR-2 at 200 ft, 600 kt', 'mig-31'),
  // The MiG-31 carries only radar missiles, which it will not fire inside 11 km, so it also gets a chase from outside that.
  chase('chase-mig31-far', '2 MiG-31 from 40 km astern of a TSR-2 at 200 ft, 600 kt', 'mig-31', 40_000),
  // Stage 3: the escape at 200 ft, clean and with stores outside, fast and slow.
  ...([['clean', 480], ['clean', 750], ['clean', 870], ['strike-bay', 750], ['sead-alarm', 650]] as const).flatMap(([loadout, speedKt]) =>
    ['mig-23mld', 'mig-29'].map((red): LabScenario => ({
      ...chase(`esc-${red}-${loadout}-${speedKt}`, `2 ${red} from 12 km astern of a ${loadout} TSR-2 at 200 ft, ${speedKt} kt`, red),
      tsr2: { ...run(0, 0), loadout, speedKt },
    }))),
  {
    id: 'meet-mig29', title: '2 MiG-29 meeting a TSR-2 head-on (TSR-2 at 200 ft, 600 kt)', durationS: 240,
    tsr2: run(-40_000, 0), elements: [el('red', 'mig-29', 0, 30_000, 3000, 180, 450)], redPost: { x: 8000, y: -10_000 },
  },
  {
    id: 'meet-yak38', title: '2 Yak-38 meeting a TSR-2 head-on (TSR-2 at 200 ft, 600 kt)', durationS: 240,
    tsr2: run(-25_000, 0), elements: [el('red', 'yak-38', 0, 15_000, 1500, 180, 360)], redPost: { x: 8000, y: -5000 },
  },
  // Two fighters after a TSR-2 at 200 ft, with and without two Lightnings over it.
  ...['mig-23mld', 'mig-29', 'mig-31', 'su-27s'].flatMap((red) => [false, true].map((cover): LabScenario => ({
    id: `${cover ? 'cover' : 'alone'}-${red}`, title: `2 ${red} after a TSR-2 at 200 ft, 500 kt, ${cover ? 'with 2 Lightnings over it' : 'alone'}`, durationS: 300,
    tsr2: { ...run(0, 0), speedKt: 500 }, elements: [...(cover ? [{ ...el('blue', 'lightning-f6', 0, -1500, 3000, 0, 480), escort: true }] : []), el('red', red, 30_000, 45_000, 5000, 215, 450)],
    redPost: { x: 8000, y: 30_000 },
  }))),
];
