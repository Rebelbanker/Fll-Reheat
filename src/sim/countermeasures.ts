import { atmosphere } from './atmosphere';
import type { RadarBand } from './signatures';
import { Vec3, add, length, normalize, scale, sub } from './vec';

// Flares and chaff (build CM1). A flare is a very hot pellet thrown out of a dispenser: it slows down fast in the air, falls, and burns for a
// few seconds, brighter than a jet engine. Chaff is a cloud of thin cut foil or glass fibre: it stops almost at once, then drifts with the
// wind and settles slowly, and for a while it echoes radar as strongly as an aircraft. Both are objects in the battlespace that every seeker
// looks at the same way as it looks at its target (src/sim/sensors/observe.ts), so a flare pulls a heat-seeker and chaff pulls a radar for
// the reasons it would in the real world, not by a dice roll. Numbers come from the cartridge files in content/countermeasures/.

export type DecoyKind = 'flare' | 'chaff';

/** One kind of cartridge, from content/countermeasures/<id>/countermeasure.json. All numbers are marked cited or estimated in the file. */
export interface CountermeasureSpec {
  schemaVersion: 1;
  id: string;
  name: string;
  kind: DecoyKind;
  flare?: {
    /** Heat at full burn, on the same scale as aircraft heat (a TSR-2 at full dry power seen from behind is about 3.4, at full reheat about 16). */
    peakHeat: number;
    /** Seconds to light up to full heat after leaving the dispenser. */
    riseS: number;
    /** Seconds it burns in all. */
    burnS: number;
    /** Seconds at the end of the burn over which it dies away. */
    fadeS: number;
    /** Drag per metre of speed at sea level (half of air density x drag coefficient x area / mass), 1/m. It scales with air density. */
    dragPerM: number;
    /** Heat falls as (air pressure / sea-level pressure) to this power: a flare burns less brightly in thin air. */
    pressureExponent: number;
  };
  chaff?: {
    /** Radar cross section when fully bloomed, square metres, per radar band. */
    rcsM2: Record<RadarBand, number>;
    /** Time constant of blooming (the bundle opening into a cloud), seconds. */
    bloomS: number;
    /** It holds its full echo this long, then fades as the cloud spreads out. */
    holdS: number;
    /** Time constant of that fading, seconds. */
    decayS: number;
    /** Time constant of it slowing to the speed of the air, seconds. */
    slowS: number;
    /** How fast it settles through the air, m/s. */
    fallMs: number;
    /** Gone after this long, seconds. */
    lifeS: number;
  };
  provenance: Array<{ fields: string[]; status: 'cited' | 'estimated'; note: string; url?: string }>;
}

/** A dispenser on an aircraft (or a target), as its data file gives it. */
export interface DispenserSpec {
  id: string;
  name: string;
  kind: DecoyKind;
  /** Cartridge id (a folder in content/countermeasures/). */
  cartridge: string;
  count: number;
  /** Where it is, [forward, right, down] metres from the aircraft's reference point. */
  posM: [number, number, number];
  /** Which way it throws a cartridge, aircraft axes (it is normalised), and how fast, m/s. */
  ejectDir: [number, number, number];
  ejectMs: number;
}

/** How a crew notices a missile coming and what it then throws out (targets only; the player presses keys). */
export interface CrewSpec {
  /** Farthest it can see a missile's smoke trail, metres. */
  seeRangeM: number;
  /** Chance per second of noticing a missile close by, straight behind, in clear air (it falls off with range, side and cloud). */
  seeRatePerS: number;
  /** How well each part of the sky is watched: behind (within 60 degrees of the tail), the sides, and ahead. 0..1. */
  aspect: { rear: number; side: number; front: number };
  /** The share of light that must get through the air (cloud, haze) for it to see the trail. */
  minVisibility: number;
  /** A trail can be seen for this long after launch, seconds (the motor's smoke). */
  trailS: number;
  /** Seconds from noticing to the first cartridge (the crew reacts; it varies by 30 % either way). */
  reactionS: number;
  /** What it throws out once it has seen a missile: this many salvos, this far apart, each with these cartridges. */
  program: { salvos: number; intervalS: number; flaresPerSalvo: number; chaffPerSalvo: number };
}

export interface CountermeasureFitSpec {
  dispensers: DispenserSpec[];
  crew?: CrewSpec;
}

/** A dispenser with its cartridge data looked up. */
export interface ResolvedDispenser extends DispenserSpec {
  spec: CountermeasureSpec;
}

export interface CountermeasureFit {
  dispensers: ResolvedDispenser[];
  crew?: CrewSpec;
}

/** Look up the cartridges a fit uses. Throws a plain-English error naming the dispenser if a cartridge is missing or the wrong kind. */
export function resolveFit(fit: CountermeasureFitSpec, library: Map<string, CountermeasureSpec>, owner = 'This aircraft'): CountermeasureFit {
  const dispensers = fit.dispensers.map((d) => {
    const spec = library.get(d.cartridge);
    if (!spec) throw new Error(`${owner}: dispenser "${d.id}" loads "${d.cartridge}", but there is no content/countermeasures/${d.cartridge}/countermeasure.json.`);
    if (spec.kind !== d.kind) throw new Error(`${owner}: dispenser "${d.id}" is for ${d.kind} but "${d.cartridge}" is ${spec.kind}.`);
    return { ...d, spec };
  });
  return { dispensers, crew: fit.crew };
}

/** A flare or a chaff cloud in the air. */
export interface Decoy {
  /** 'flare:12', 'chaff:7' (seekers report the part before the colon as what fooled them). */
  id: string;
  kind: DecoyKind;
  /** Who threw it out. */
  ownerId: string;
  spec: CountermeasureSpec;
  pos: Vec3;
  vel: Vec3;
  ageS: number;
  done: boolean;
}

const G = 9.80665;
const RHO0 = 1.225;
const P0 = 101325;

/** A flare's heat at this age and height (0 before it lights and after it has burnt out). */
export function flareHeat(spec: CountermeasureSpec, ageS: number, z: number): number {
  const f = spec.flare;
  if (!f || ageS < 0 || ageS >= f.burnS) return 0;
  const rise = ageS >= f.riseS ? 1 : (() => {
    const x = ageS / Math.max(f.riseS, 1e-6);
    return x * x * (3 - 2 * x);
  })();
  const fade = ageS <= f.burnS - f.fadeS ? 1 : Math.max(0, (f.burnS - ageS) / Math.max(f.fadeS, 1e-6));
  const pr = Math.max(0, atmosphere(Math.max(0, z)).pressure / P0);
  return f.peakHeat * rise * fade * Math.pow(pr, f.pressureExponent);
}

/** A chaff cloud's radar cross section at this age, square metres. */
export function chaffRcs(spec: CountermeasureSpec, band: RadarBand, ageS: number): number {
  const c = spec.chaff;
  if (!c || ageS < 0 || ageS >= c.lifeS) return 0;
  const bloom = 1 - Math.exp(-ageS / Math.max(c.bloomS, 1e-6));
  const spread = ageS <= c.holdS ? 1 : Math.exp(-(ageS - c.holdS) / Math.max(c.decayS, 1e-6));
  return (c.rcsM2[band] ?? 0) * bloom * spread;
}

/** How long a decoy lasts before it is taken away, seconds. */
export const decoyLifeS = (spec: CountermeasureSpec): number => (spec.kind === 'flare' ? spec.flare?.burnS ?? 0 : spec.chaff?.lifeS ?? 0);

/** A new decoy thrown out of a dispenser on a body at `hostPos`, moving at `hostVel`, with body-to-world rotation `rotate`. */
export function ejectDecoy(id: string, ownerId: string, d: ResolvedDispenser, hostPos: Vec3, hostVel: Vec3, rotate: (v: Vec3) => Vec3): Decoy {
  const at = rotate({ x: d.posM[0], y: d.posM[1], z: d.posM[2] });
  const dir = normalize(rotate({ x: d.ejectDir[0], y: d.ejectDir[1], z: d.ejectDir[2] }));
  return { id, kind: d.kind, ownerId, spec: d.spec, pos: add(hostPos, at), vel: add(hostVel, scale(dir, d.ejectMs)), ageS: 0, done: false };
}

/**
 * Move a decoy on by `dt` seconds. A flare: air drag on its speed through the air (the wind), and gravity. Chaff: it relaxes to the wind's
 * speed in a fraction of a second and then settles slowly.
 */
export function stepDecoy(d: Decoy, dt: number, wind: Vec3): void {
  d.ageS += dt;
  if (d.kind === 'flare' && d.spec.flare) {
    const k = d.spec.flare.dragPerM * (atmosphere(Math.max(0, d.pos.z)).density / RHO0);
    const rel = sub(d.vel, wind);
    const sp = length(rel);
    // Exact for the drag over one step (dv/dt = -k v^2 along the air speed), then gravity.
    const after = sp > 1e-9 ? sp / (1 + k * sp * dt) : 0;
    const relNew = sp > 1e-9 ? scale(rel, after / sp) : rel;
    d.vel = add(add(wind, relNew), { x: 0, y: 0, z: -G * dt });
  } else if (d.spec.chaff) {
    const target = add(wind, { x: 0, y: 0, z: -d.spec.chaff.fallMs });
    const a = 1 - Math.exp(-dt / Math.max(d.spec.chaff.slowS, 1e-6));
    d.vel = add(d.vel, scale(sub(target, d.vel), a));
  }
  d.pos = add(d.pos, scale(d.vel, dt));
  if (d.ageS >= decoyLifeS(d.spec)) d.done = true;
}
