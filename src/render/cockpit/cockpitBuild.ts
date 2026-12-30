import type { Color, Group, Object3D, Vector3 } from 'three';
import type { HeadUpDisplay } from './headUp';
import type { InstrumentAtlas } from './instruments';
import type { CockpitContext, Mfd } from './mfd';

// What every cockpit gives to CockpitView. Each one is laid out in the eye frame (origin at the pilot's design eye point, x right, y up,
// -z forward; see geom.ts).

export interface CockpitEye {
  /** Metres forward of the centre of gravity. */
  fwd: number;
  right: number;
  /** Metres below the centre of gravity (positive down, like the aircraft file's body axes). */
  down: number;
}

export interface CockpitBuild {
  /** Everything, in the eye frame. */
  root: Group;
  /** All of the cockpit except the HUD symbols (hidden by the "HUD only" key). */
  art: Group;
  hud: HeadUpDisplay;
  mfds: Mfd[];
  atlas: InstrumentAtlas;
  /** Invisible click targets; `userData.click` is called with the hit point in the target's own frame. */
  pickables: Object3D[];
  /** Conservative inset opaque lower-tub hull for Early-Z world occlusion. */
  occlusionHull?: Group;
  /** Strength of the night floodlight against the usual one: light grey paint needs much less than dark paint. */
  floodScale?: number;
  /** What the pilot's lighting knobs do to that floodlight, 0 to about 1.5 (1 as delivered). */
  floodKnob?: () => number;
  /** The model carries its own baked sky light, so the sky's colour can be softened as the eye does indoors. */
  bakedLight?: boolean;
  /** The pointer is on a control at `point`, seen from `eye` (both in the eye frame): the pilot's arm gets out of the way if it hides it. */
  pointAt?: (eye: Vector3, point: Vector3) => void;
  /** Where the sun is (eye frame), its colour and strength, and where the eye is, for the scratches in the glass. */
  setSun?: (dir: Vector3, colour: Color, strength: number, eye: Vector3) => void;
  /** Move the stick, throttles, pedals and levers, and redraw what is due. */
  update(c: CockpitContext): void;
}
