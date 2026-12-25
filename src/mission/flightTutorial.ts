// The flying lesson inside the first recon flight (Alex, 2026-12-23: "In flight tutorial during the recon flight"). There is no separate training
// mission: the navigator talks the pilot through the real one, a step at a time, from the runway at Keflavik to the Soviet fleet and home again.
// A step ends when the pilot has done it, however he did it, and a step already done is never shown, so a pilot who knows better is not held up.
// Pure: it sees numbers and gives words. ui/tutorialStrip.ts shows them and render/cockpit/controlMarker.ts rings the switch.

/** What the lesson needs to know of the flight, read a few times a second. */
export interface TutorialView {
  timeS: number;
  /** Looking out of the cockpit, where the head-up display and the switches are. */
  inCockpit: boolean;
  onGround: boolean;
  aglM: number;
  altitudeM: number;
  kias: number;
  throttle: number;
  reheat: boolean;
  gearDown: boolean;
  /** Flap lever: 0 up, `flapMax` landing. */
  flap: number;
  flapMax: number;
  autopilot: boolean;
  terrainFollowing: boolean;
  steering: 'off' | 'home' | 'runway';
  mapOpen: boolean;
  /** To the ship to be photographed, metres. */
  targetM: number;
  /** The pictures are taken. */
  photographed: boolean;
  /** To the home airfield, metres. */
  homeM: number;
  chuteOut: boolean;
}

export interface TutorialStep {
  id: string;
  /** What the navigator says aloud: no key names, those are for reading. */
  say: string;
  /** What is shown. `{action}` stands for the key of that action. */
  text: string | ((v: TutorialView) => string);
  /** The cockpit control to ring (an id in gr4-cockpit.json), if there is one to click. */
  control?: string;
  /** Not worth saying before this; nothing is shown until then. */
  ready?: (v: TutorialView) => boolean;
  done: (v: TutorialView) => boolean;
  /** Moves on after this long on screen even if the pilot leaves it: something to try, not something he must do. */
  maxS?: number;
  /** While this holds, `maxS` does not count: the aircraft is not ready for it yet. */
  waiting?: (v: TutorialView) => boolean;
}

const NM = 1852;
/** Shift+N skips to 70 km from the fleet (LOW_RUN_MIN_M in mission/skipArrival.ts), which is a little inside this. */
const FLEET_NEAR_M = 78_000;
/** On the way home the landing part begins inside this. */
const HOME_NEAR_M = 34_000;
/** The aircraft's own height above the ground when it stands on its wheels is a few metres. */
const FLYING_AGL_M = 15;

const nearFleet = (v: TutorialView): boolean => v.targetM < FLEET_NEAR_M || v.photographed;
const flying = (v: TutorialView): boolean => !v.onGround && v.aglM > FLYING_AGL_M;
const landed = (v: TutorialView): boolean => v.onGround && v.photographed;

export const TUTORIAL_STEPS: readonly TutorialStep[] = [
  { id: 'cockpit', say: 'Good morning. Climb in, and I will talk you through it.', text: 'Climb in: press {viewCockpit} for the cockpit. {viewChase} looks from behind.', done: (v) => v.inCockpit || v.kias > 45 || flying(v), maxS: 25 },
  { id: 'power', say: 'Full power when you are ready. The brakes let go by themselves.', text: 'Full power: press {throttleReheat}, or push the throttle all the way forward. The parking brake lets go by itself.', done: (v) => v.kias > 45 || flying(v) },
  {
    id: 'lift-off', say: 'Keep her straight. At one forty knots, pull back gently.',
    text: (v) => (v.kias < 135 ? 'Keep her straight with {rudderLeft} and {rudderRight}. At 140 knots we pull back.' : 'Now pull back gently: hold {pitchUp} until she lifts off.'),
    done: flying,
  },
  { id: 'gear-up', say: 'We are flying. Wheels up.', text: 'Flying. Wheels up: press {gearToggle}, or click the wheel lever.', control: 'gear_lever', done: (v) => !v.gearDown },
  { id: 'flaps-up', say: 'Flaps up.', text: 'Flaps up before 230 knots: press {flapsRetract}, more than once if you need to.', control: 'flap_lever', done: (v) => v.flap === 0 },
  { id: 'climb', say: 'Climb to about three thousand feet.', text: 'Nose a little up, and climb to about 3,000 feet.', done: (v) => v.altitudeM > 850 || nearFleet(v), maxS: 90 },
  { id: 'speed-up', say: 'High enough. Nose down a little, and let her speed up.', text: 'High enough. Lower the nose to level, and let her speed up to 300 knots.', done: (v) => v.kias >= 300 || nearFleet(v), maxS: 60 },
  { id: 'reheat-off', say: 'Fast enough. Come out of reheat.', text: 'Fast enough. Press {throttleMilitary} to come out of reheat, it drinks fuel.', done: (v) => !v.reheat },
  { id: 'autopilot', say: 'Give her to the autopilot. She will fly us to the fleet.', text: 'Press {autopilot} for the autopilot. It holds this height and flies the route to the fleet.', control: 'ufc_ap', done: (v) => v.autopilot || nearFleet(v), maxS: 60 },
  { id: 'look', say: 'Hands off. Have a look around.', text: 'Hands off. Drag the mouse to look around, double-click to look ahead again. {theaterMap} opens the map.', done: (v) => v.mapOpen || nearFleet(v), maxS: 18 },
  {
    id: 'low-level', say: 'Now try what she is built for. Terrain following.', control: 'tfr_master',
    text: (v) => (v.kias < 255 ? 'Next, low flying. She needs more than 250 knots for it: {throttleReheat} gives full power if she is slow.' : 'Try what she is built for: press {tfrToggle} and she follows the ground by herself. You only steer.'),
    done: (v) => v.terrainFollowing || nearFleet(v), maxS: 40, waiting: (v) => v.kias < 255,
  },
  {
    id: 'cruise', say: 'It is a long way to the fleet. Skip ahead if you like.',
    text: (v) => `The Soviet fleet is ${Math.round(v.targetM / NM)} miles away. Enjoy Iceland, or press {skipEncounter} to skip most of the way.`,
    done: nearFleet,
  },
  {
    id: 'photograph', say: 'There they are. We are still at peace, so hold your fire. Fly over the flagship and I will take the pictures.',
    text: (v) => `Follow the gold marker: the flagship is ${Math.max(1, Math.round(v.targetM / NM))} miles ahead. We are still at peace, so hold your fire. Fly over her and I take the pictures.`,
    done: (v) => v.photographed,
  },
  { id: 'steer-home', say: 'Got them all. Let us go home.', text: 'Got them all. Press {steerCycle} and the head-up display shows the way home.', control: 'ufc_tcn', done: (v) => v.steering !== 'off' || v.homeM < HOME_NEAR_M || landed(v) },
  {
    id: 'go-home', say: 'Follow the circle home.',
    text: (v) => `${v.autopilot ? 'The autopilot takes us home.' : 'Turn towards the circle, or press {autopilot} and the autopilot does it.'} {skipEncounter} skips the ${Math.round(v.homeM / NM)} miles.`,
    done: (v) => v.homeM < HOME_NEAR_M || landed(v),
  },
  { id: 'runway-cue', say: 'Keflavik ahead. Set up for the runway.', text: 'Keflavik ahead. Press {steerCycle} for the circle that leads down to the runway.', control: 'ufc_ils', done: (v) => v.steering !== 'off' || landed(v), maxS: 40 },
  { id: 'slow-down', say: 'Slow her down, below two thirty knots.', text: 'Slow down to below 230 knots: power back with {throttleDown}, airbrakes with {speedBrake}.', ready: (v) => v.homeM < 26_000, done: (v) => v.kias < 230 || landed(v) },
  { id: 'gear-down', say: 'Wheels down.', text: 'Wheels down: press {gearToggle}.', control: 'gear_lever', done: (v) => v.gearDown || landed(v) },
  { id: 'flaps-down', say: 'Flaps all the way down.', text: 'Flaps all the way down: press {flapsExtend} until the lever says LAND.', control: 'flap_lever', done: (v) => v.flap >= v.flapMax || landed(v) },
  { id: 'cockpit-again', say: 'Come back inside for the landing.', text: 'Come back inside for this part: {viewCockpit}. The circle is on the head-up display.', done: (v) => v.inCockpit || landed(v), maxS: 25 },
  {
    id: 'approach', say: 'Follow the circle down. About one fifty knots.',
    text: 'Keep the small aircraft symbol in the circle, all the way down. Airbrakes in, about 150 knots: {apSpeed} holds the speed for you.',
    done: (v) => (v.aglM < 70 && v.homeM < 7_000) || landed(v),
  },
  { id: 'touch-down', say: 'Your landing. Close the throttle just before you touch.', text: 'Your landing. Aim at the start of the runway, close the throttle with {throttleIdle} just before you touch, and let her settle.', done: (v) => v.onGround },
  { id: 'stop', say: 'We are down. Brakes and parachute.', text: 'Down. Hold {wheelBrakes} for the brakes, and {brakeChute} throws out the parachute.', control: 'brake_chute', done: (v) => v.onGround && v.kias < 25 },
];

/** Going round again puts the lesson back here. */
const APPROACH = TUTORIAL_STEPS.findIndex((s) => s.id === 'approach');
const TOUCH_DOWN = TUTORIAL_STEPS.findIndex((s) => s.id === 'touch-down');
/** A tick shows for this long before the next step. */
const PRAISE_S = 1.2;

export interface TutorialShown {
  id: string;
  text: string;
  control: string | null;
  step: number;
  of: number;
  /** Just done: show it ticked. */
  ticked: boolean;
}

export class FlightTutorial {
  private at = 0;
  private shownAtS: number | null = null;
  private tick: { index: number; text: string; untilS: number } | null = null;
  private news: string | null = null;
  /** The lesson's own time: skipping ahead (Shift+N) starts the simulation's clock at zero again. */
  private clockS = 0;
  private simS: number | null = null;

  constructor(private readonly steps: readonly TutorialStep[] = TUTORIAL_STEPS) {}

  get finished(): boolean { return this.at >= this.steps.length; }

  /** A new flight starts the lesson again. */
  reset(): void { this.at = 0; this.shownAtS = null; this.tick = null; this.news = null; }

  /** The pilot has had enough of this one. */
  skipStep(): void { if (!this.finished) { this.at++; this.shownAtS = null; this.tick = null; } }

  /** What the navigator should say aloud now: each step once, when it first shows. */
  takeSpoken(): string | null { const t = this.news; this.news = null; return t; }

  private textOf(i: number, v: TutorialView): string {
    const t = this.steps[i]!.text;
    return typeof t === 'function' ? t(v) : t;
  }

  private show(i: number, text: string, ticked: boolean): TutorialShown {
    return { id: this.steps[i]!.id, text, control: ticked ? null : this.steps[i]!.control ?? null, step: i + 1, of: this.steps.length, ticked };
  }

  /** What to show now, or null for nothing. */
  update(v: TutorialView): TutorialShown | null {
    this.clockS += Math.max(0, v.timeS - (this.simS ?? v.timeS));
    this.simS = v.timeS;
    if (this.at === TOUCH_DOWN && !v.onGround && v.aglM > 150 && this.steps === TUTORIAL_STEPS) { this.at = APPROACH; this.shownAtS = null; }
    while (!this.finished) {
      const s = this.steps[this.at]!;
      if (this.shownAtS !== null && s.waiting?.(v)) this.shownAtS = this.clockS;
      const tried = s.maxS !== undefined && this.shownAtS !== null && this.clockS - this.shownAtS > s.maxS;
      const done = s.done(v);
      if (!done && !tried) break;
      // Only what the pilot was asked to do gets a tick.
      if (done && this.shownAtS !== null) this.tick = { index: this.at, text: this.textOf(this.at, v), untilS: this.clockS + PRAISE_S };
      this.at++;
      this.shownAtS = null;
    }
    if (this.tick) {
      if (this.clockS < this.tick.untilS) return this.show(this.tick.index, this.tick.text, true);
      this.tick = null;
    }
    if (this.finished) return null;
    const step = this.steps[this.at]!;
    if (step.ready && !step.ready(v)) return null;
    const text = this.textOf(this.at, v);
    if (this.shownAtS === null) { this.shownAtS = this.clockS; this.news = step.say; }
    return this.show(this.at, text, false);
  }
}
