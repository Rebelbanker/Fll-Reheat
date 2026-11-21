import type { DamageSpec } from '../sim/combat/damage';

/**
 * Checks on a damage block that a schema cannot express (shared by aircraft and target files). Returns plain-English problems.
 * `engineCount` is how many engines the object has; engine parts must name one of them.
 */
export function damageProblems(d: DamageSpec | undefined, engineCount: number): string[] {
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const p of d?.parts ?? []) {
    if (ids.has(p.id)) problems.push(`Two damage parts are both called "${p.id}".`);
    ids.add(p.id);
    if (p.kind === 'structure' || p.kind === 'control') {
      if (p.hp !== undefined) problems.push(`Damage part "${p.id}" is ${p.kind}: its hit points come from its box and structuralFactor, so it should not give "hp".`);
    } else if (p.hp === undefined) problems.push(`Damage part "${p.id}" is a ${p.kind}: it needs its own "hp".`);
    if (p.kind === 'engine' && (p.engine === undefined || p.engine >= engineCount)) problems.push(`Engine part "${p.id}" needs "engine": the number of one of the engines in "enginesM".`);
    for (const e of p.effects ?? []) {
      if (e.kind === 'lift' && e.side === undefined) problems.push(`Damage part "${p.id}" carries lift, so its effect needs "side": -1 for the left wing or 1 for the right.`);
      if (e.kind === 'leak' && !(e.leakKgS && e.leakKgS > 0)) problems.push(`Damage part "${p.id}" leaks, so its effect needs "leakKgS": the fuel lost per second when it is destroyed.`);
      if (e.kind === 'leak' && p.kind !== 'fuel') problems.push(`Damage part "${p.id}" leaks, so it should be a fuel part.`);
    }
  }
  return problems;
}
