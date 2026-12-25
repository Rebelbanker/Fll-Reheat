import type { RunwaySpec } from '../world';
import { runwayFrame } from '../world';

// Cutting a runway (ADR-080). A runway is not destroyed, it is cut: it is shut while no clear strip is left that is long and wide enough for the
// aircraft that use it. Engineers do not mend every hole either, only those in the strip that is quickest to clear. So where the holes are counts
// for more than how many there are, and one bomb near the end of a long runway shuts nothing. Pure and deterministic.

/** The strip a loaded fighter or transport needs (m). NATO reckoned with 15 m by 1,500 m in the 1980s; the heavy Soviet fighters lift off in less. */
export const STRIP_WIDTH_M = 18;
export const STRIP_LENGTH_M = 1200;
/** A short runway is only used by aircraft that can do with less. */
const SHORT_RUNWAY_SHARE = 0.7;

/** A bomb must come down at least this fast (m/s) to go through concrete before it bursts. Retarded bombs and flat drops only scar it. */
export const PIERCE_MS = 85;

export type CraterKind = 'bomb' | 'bomblet';
/** Hole with the broken and lifted concrete round it (m, radius), and the hours a crew needs for it. */
const HOLE: Record<CraterKind, { r: number; workH: number }> = {
  bomb: { r: 6.5, workH: 2.5 },
  bomblet: { r: 2.5, workH: 0.5 },
};
/** Bombs this close together (m) make one hole. */
const SAME_HOLE_M = 8;
/** Finding the holes, clearing the rubble and marking the strip out. */
const SURVEY_H = 2;
/** Mines lie among the craters: they go off by themselves for hours, and when a bulldozer pushes them. */
const MINES_H = 5;
export const LONGEST_REPAIR_H = 24;

export interface RunwayCrater {
  /** Metres from the first end, and right of the centreline. */
  along: number;
  across: number;
  kind: CraterKind;
}

export interface RunwayState {
  x0: number;
  y0: number;
  ux: number;
  uy: number;
  lengthM: number;
  widthM: number;
  craters: RunwayCrater[];
  mined: boolean;
}

export function runwayState(spec: RunwaySpec): RunwayState {
  const f = runwayFrame(spec);
  return { x0: f.x0, y0: f.y0, ux: f.ux, uy: f.uy, lengthM: f.length, widthM: spec.widthM, craters: [], mined: false };
}

export function onRunway(r: RunwayState, x: number, y: number): { along: number; across: number; inside: boolean } {
  const dx = x - r.x0;
  const dy = y - r.y0;
  const along = dx * r.ux + dy * r.uy;
  const across = dx * r.uy - dy * r.ux;
  return { along, across, inside: along >= 0 && along <= r.lengthM && Math.abs(across) <= r.widthM / 2 };
}

/** Put a hole in it. Returns false if it fell beside the runway. */
export function addCrater(r: RunwayState, x: number, y: number, kind: CraterKind): boolean {
  const p = onRunway(r, x, y);
  if (!p.inside) return false;
  if (kind === 'bomblet' || !r.craters.some((c) => c.kind === 'bomb' && Math.hypot(c.along - p.along, c.across - p.across) < SAME_HOLE_M)) {
    r.craters.push({ along: p.along, across: p.across, kind });
  }
  return true;
}

export const stripNeededM = (r: RunwayState): number => Math.min(STRIP_LENGTH_M, r.lengthM * SHORT_RUNWAY_SHARE);

/** The craters in the way of a strip whose middle runs `mid` metres right of the centreline, in order along it. */
function* lanes(r: RunwayState): Generator<RunwayCrater[]> {
  const width = Math.min(STRIP_WIDTH_M, r.widthM);
  const room = (r.widthM - width) / 2;
  const sorted = [...r.craters].sort((a, b) => a.along - b.along);
  const steps = Math.max(1, Math.ceil((room * 2) / 1.5));
  for (let i = 0; i <= steps; i++) {
    const mid = -room + (i / steps) * room * 2;
    yield sorted.filter((c) => Math.abs(c.across - mid) < width / 2 + HOLE[c.kind].r);
  }
}

/** The longest clear strip left (m). */
export function clearStripM(r: RunwayState): number {
  let best = 0;
  for (const lane of lanes(r)) {
    let from = 0;
    for (const c of lane) {
      best = Math.max(best, c.along - HOLE[c.kind].r - from);
      from = Math.max(from, c.along + HOLE[c.kind].r);
    }
    best = Math.max(best, r.lengthM - from);
  }
  return best;
}

export const isCut = (r: RunwayState): boolean => clearStripM(r) < stripNeededM(r);

/** Hours until a strip is open again: the quickest one to clear. 0 when it was never cut. */
export function repairHours(r: RunwayState): number {
  const need = stripNeededM(r);
  if (clearStripM(r) >= need) return 0;
  let least = Infinity;
  for (const lane of lanes(r)) {
    // A strip worth looking at starts at the runway's end or just behind a crater.
    for (const from of [0, ...lane.map((c) => c.along + HOLE[c.kind].r)]) {
      if (from + need > r.lengthM) continue;
      let work = 0;
      for (const c of lane) if (c.along + HOLE[c.kind].r > from && c.along - HOLE[c.kind].r < from + need) work += HOLE[c.kind].workH;
      least = Math.min(least, work);
    }
    // Or it ends at the far end.
    let work = 0;
    for (const c of lane) if (c.along + HOLE[c.kind].r > r.lengthM - need) work += HOLE[c.kind].workH;
    least = Math.min(least, work);
  }
  return Math.min(LONGEST_REPAIR_H, SURVEY_H + least + (r.mined ? MINES_H : 0));
}
