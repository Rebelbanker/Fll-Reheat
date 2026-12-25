import type { AeroPart, AircraftSpec } from './aircraft';
import { lookup } from './tables';
import { DEG, clamp } from './vec';

// The part-by-part flight model, for aircraft that come from Strike Fighters 2 number files.
//
// SF2 describes an aircraft as a list of parts (nose, left wing, right tailplane and so on). Each part has its own lift, drag, pitching
// moment and stall, already measured against the whole aircraft's wing area, so the parts simply add up. Our own aircraft have no
// `aero.parts` and never come here. The aircraft file still carries whole-aircraft figures (clAlphaPerRad, cd0 and so on) made from the
// same parts, for everything that only wants an estimate: fuel planning, the flight computer, computer pilots.

const scaleAt = (table: AeroPart['clAlphaMach'], x: number): number => (table ? lookup(table, x) : 1);

/** How far past its own stall a part is: 0 attached, 1 fully stalled. */
function stalled(p: AeroPart, alpha: number, clMaxScale: number): number {
  if (p.alphaStallDeg === undefined) return 0;
  const blend = Math.max(1, ((p.alphaMaxDeg ?? p.alphaStallDeg + 6) - p.alphaStallDeg) / 3) * DEG;
  return 1 / (1 + Math.exp(-(Math.abs(alpha) - p.alphaStallDeg * clamp(clMaxScale, 0.5, 1) * DEG) / blend));
}

/** Lift coefficient of one part, on the whole aircraft's wing area. */
export function partLift(p: AeroPart, mach: number, alpha: number, clMaxScale = 1): number {
  const slope = p.clAlpha * scaleAt(p.clAlphaMach, mach);
  const cl0 = p.cl0 * scaleAt(p.cl0Mach, mach);
  const attached = cl0 + slope * 0.5 * Math.sin(2 * alpha);
  const s = stalled(p, alpha, clMaxScale);
  if (s < 1e-4 || p.alphaStallDeg === undefined) return attached;
  const stallAt = p.alphaStallDeg * DEG;
  const peak = p.clMax ?? cl0 + slope * 0.5 * Math.sin(2 * stallAt);
  const separated = 0.8 * peak * clamp(Math.sin(2 * alpha) / Math.sin(2 * Math.min(stallAt, 45 * DEG)), -1, 1);
  return (1 - s) * attached + s * separated;
}

export function partsLift(spec: AircraftSpec, mach: number, alpha: number, clMaxScale = 1): number {
  let cl = 0;
  for (const p of spec.aero.parts!) cl += partLift(p, mach, alpha, clMaxScale);
  return cl;
}

/** Drag of every part: the part's own drag, plus its drag due to lift, which SF2 gives at 4 degrees with a table against angle of attack. */
export function partsDrag(spec: AircraftSpec, mach: number, alpha: number): number {
  const aDeg = alpha / DEG;
  let cd = 0;
  for (const p of spec.aero.parts!) {
    const lift = p.cdLiftAlpha ? lookup(p.cdLiftAlpha, aDeg) : (aDeg / 4) ** 2;
    cd += p.cd0 * scaleAt(p.cd0Mach, mach) + p.cdLift * scaleAt(p.cdLiftMach, mach) * lift;
  }
  return cd;
}

/** Pitching moment from every part's lift acting ahead of (+) or behind (-) the centre of gravity. */
export function partsPitchMoment(spec: AircraftSpec, mach: number, alpha: number, clMaxScale = 1): number {
  let cm = 0;
  for (const p of spec.aero.parts!) {
    const arm = p.armMach ? lookup(p.armMach, mach) : p.armM;
    cm += p.cm0 + (partLift(p, mach, alpha, clMaxScale) * arm) / spec.geometry.meanChordM;
  }
  return cm;
}
