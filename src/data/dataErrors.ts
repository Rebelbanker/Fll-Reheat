import type { ProvenanceEntry } from '../sim/aircraft';

// Shared by the data loaders (aircraft, weapons, targets): JSON-Schema errors turned into plain English, and the check that every number
// in a data file says whether it is cited or estimated.

/** Top-level fields that are names, not numbers, and so need no provenance label. */
export const TOP_SKIP = ['provenance', 'schemaVersion', 'id', 'name', 'flyable', 'modules'] as const;

export class DataFileError extends Error {
  readonly problems: string[];
  constructor(what: string, problems: string[]) {
    super(`${what} has ${problems.length} problem${problems.length === 1 ? '' : 's'}:\n` + problems.map((p) => `  - ${p}`).join('\n'));
    this.name = 'DataFileError';
    this.problems = problems;
  }
}

export interface ErrorLike {
  keyword: string;
  instancePath: string;
  params: Record<string, unknown>;
  message?: string;
}

export function where(path: string): string {
  if (!path) return 'at the top level of the file';
  return `in "${path.slice(1).replace(/\//g, '.')}"`;
}

export function plainEnglish(e: ErrorLike): string {
  const place = where(e.instancePath);
  switch (e.keyword) {
    case 'required':
      return `"${String(e.params['missingProperty'])}" is missing ${place}.`;
    case 'additionalProperties':
      return `Unknown field "${String(e.params['additionalProperty'])}" ${place}. Check the spelling.`;
    case 'type':
      return `The value ${place} should be ${article(String(e.params['type']))}.`;
    case 'exclusiveMinimum':
      return `The value ${place} must be greater than ${String(e.params['limit'])}.`;
    case 'minimum':
      return `The value ${place} must be at least ${String(e.params['limit'])}.`;
    case 'maximum':
      return `The value ${place} must be at most ${String(e.params['limit'])}.`;
    case 'enum':
      return `The value ${place} must be one of: ${(e.params['allowedValues'] as unknown[]).join(', ')}.`;
    case 'minItems':
      return `The list ${place} needs at least ${String(e.params['limit'])} entries.`;
    case 'maxItems':
      return `The list ${place} can have at most ${String(e.params['limit'])} entries.`;
    case 'const':
      return `The value ${place} must be ${JSON.stringify(e.params['allowedValue'])} (this loader only reads schemaVersion 1).`;
    case 'pattern':
      return `The value ${place} may only use lower-case letters, digits, "-" and "_".`;
    default:
      return `${place}: ${e.message ?? 'not valid'}.`;
  }
}

export function article(type: string): string {
  switch (type) {
    case 'number':
      return 'a number';
    case 'integer':
      return 'a whole number';
    case 'string':
      return 'text';
    case 'boolean':
      return 'true or false';
    case 'array':
      return 'a list';
    case 'object':
      return 'a group of fields';
    default:
      return type;
  }
}

/** Every number-or-list leaf field path in an object, as dotted paths. The provenance block itself is skipped. */
export function leafPaths(obj: unknown, prefix = '', skipTop: readonly string[] = TOP_SKIP): string[] {
  if (obj === null || typeof obj !== 'object' || Array.isArray(obj)) return prefix ? [prefix] : [];
  const out: string[] = [];
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (!prefix && skipTop.includes(k)) continue;
    const p = prefix ? `${prefix}.${k}` : k;
    if (Array.isArray(v) && v.length > 0 && v.every((x) => x !== null && typeof x === 'object' && !Array.isArray(x))) {
      // A list of records (gear units, flap settings, crash points): treat each record's fields as leaves.
      v.forEach((item, i) => out.push(...leafPaths(item, `${p}[${i}]`, skipTop)));
    } else {
      out.push(...leafPaths(v, p, skipTop));
    }
  }
  return out;
}

export function stripIndexes(path: string): string {
  return path.replace(/\[\d+\]/g, '');
}

/** Which provenance entry covers a field? The longest matching pattern wins. */
export function provenanceFor(spec: { provenance: ProvenanceEntry[] }, path: string): 'cited' | 'estimated' | undefined {
  const target = stripIndexes(path);
  let bestLen = -1;
  let best: 'cited' | 'estimated' | undefined;
  for (const entry of spec.provenance) {
    for (const pattern of entry.fields) {
      let hit = false;
      let len = 0;
      if (pattern === '*') {
        hit = true; // the whole file; any narrower entry wins
      } else if (pattern.endsWith('.*')) {
        const stem = pattern.slice(0, -2);
        hit = target === stem || target.startsWith(stem + '.');
        len = stem.length;
      } else {
        hit = target === pattern;
        len = pattern.length + 1000; // an exact match beats any wildcard
      }
      if (hit && len > bestLen) {
        bestLen = len;
        best = entry.status;
      }
    }
  }
  return best;
}

/** Fields that have no cited/estimated label. A good aircraft file returns an empty list. */
export function unlabelledFields(raw: unknown, skipTop: readonly string[] = TOP_SKIP): string[] {
  const spec = raw as { provenance: ProvenanceEntry[] };
  return leafPaths(raw, '', skipTop)
    .map(stripIndexes)
    .filter((p, i, all) => all.indexOf(p) === i)
    .filter((p) => provenanceFor(spec, p) === undefined);
}
