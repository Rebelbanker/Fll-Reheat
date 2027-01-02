// Lays one data file over another, for files that say "basedOn" and then only what is different.

export type Json = Record<string, unknown>;
export const isObject = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v);
const UNSAFE = new Set(['__proto__', 'constructor', 'prototype']);

/** `over` laid on top of `under`: groups are merged, everything else (lists too) is replaced. With `nullRemoves`, null takes a field away. */
export function mergeData(under: unknown, over: unknown, nullRemoves = false): unknown {
  if (!isObject(under) || !isObject(over)) return structuredClone(over);
  const out: Json = structuredClone(under);
  for (const [k, v] of Object.entries(over)) {
    if (UNSAFE.has(k)) continue;
    if (v === null && nullRemoves) delete out[k];
    else out[k] = k in out ? mergeData(out[k], v, nullRemoves) : structuredClone(v);
  }
  return out;
}
