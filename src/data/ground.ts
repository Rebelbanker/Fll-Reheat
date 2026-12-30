import typesRaw from '../../content/ground/targets.json';
import rangeRaw from '../../content/ground/range-reykjanes.json';
import { buildRange, parseGroundTypes, parseRange, type GroundTarget, type GroundTargetType, type RangeLayout } from '../sim';

// The weapons range: the kinds of ground target (content/ground/targets.json) and where they stand (content/ground/range-reykjanes.json), both
// checked once when the app starts so a broken file is reported in plain words.

let cache: { types: GroundTargetType[]; layout: RangeLayout } | null = null;

export function groundContent(): { types: GroundTargetType[]; layout: RangeLayout } {
  if (cache) return cache;
  const types = parseGroundTypes(typesRaw, 'The file content/ground/targets.json');
  const layout = parseRange(rangeRaw, types, 'The file content/ground/range-reykjanes.json');
  cache = { types, layout };
  return cache;
}

/** The range's targets, standing on the ground. */
export function buildGroundRange(groundAt: (x: number, y: number) => number): GroundTarget[] {
  const { types, layout } = groundContent();
  return buildRange(layout, types, groundAt);
}
