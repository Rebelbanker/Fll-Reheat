import { aircraftById } from '../src/data/aircraft';
import { fitFor } from '../src/data/countermeasures';
import { weaponLibrary } from '../src/data/weapons';
import { SIM_DT, type Engagement, type SimState, type WingmanDirector, type WingmanKit, type WsoCallout } from '../src/sim';

/** What a wingman of this type flies with, as the game builds it. */
export function wingmanKit(aircraftId: string): WingmanKit {
  const spec = aircraftById(aircraftId);
  return { spec, weapons: weaponLibrary(), countermeasures: fitFor(spec.countermeasures, spec.name) };
}

/**
 * Fly the wingman and the battle together for `seconds`, one sim step each, as the game does: his missiles, bombs, flares and
 * everybody else's only move when the engagement is stepped.
 */
export function flyWith(
  wm: WingmanDirector,
  eng: Engagement,
  player: SimState,
  seconds: number,
  groundAt: (x: number, y: number) => number,
  weaponsFree: boolean,
  each?: (callouts: WsoCallout[]) => void,
): void {
  for (let i = 0; i < Math.round(seconds / SIM_DT); i++) {
    wm.step(SIM_DT, player, eng, groundAt, weaponsFree);
    eng.step(SIM_DT);
    eng.events.length = 0;
    each?.(wm.drainCallouts());
  }
}
