import Ajv from 'ajv';
import type { CountermeasureFitSpec, CountermeasureSpec } from '../sim/countermeasures';
import schema from '../../content/schemas/countermeasure.schema.json';
import { DataFileError, plainEnglish, unlabelledFields, type ErrorLike } from './dataErrors';

// Turns a content/countermeasures/<id>/countermeasure.json (a flare or chaff cartridge) into a checked CountermeasureSpec, or throws a
// DataFileError in plain English.

const ajv = new Ajv({ allErrors: true, strict: false });
const validate = ajv.compile(schema);

export function parseCountermeasure(raw: unknown, file = 'This countermeasure file'): CountermeasureSpec {
  if (!validate(raw)) {
    const errs = (validate.errors as ErrorLike[]).filter((e) => e.keyword !== 'oneOf' && e.keyword !== 'not' && e.keyword !== 'const');
    const words = errs.length > 0 ? errs.map(plainEnglish) : ['A flare file needs a "flare" block and no "chaff" block; a chaff file the other way round.'];
    throw new DataFileError(file, [...new Set(words)]);
  }
  const c = raw as unknown as CountermeasureSpec;
  const problems: string[] = [];
  if (c.flare && c.flare.fadeS > c.flare.burnS) problems.push('"flare.fadeS" cannot be longer than "flare.burnS".');
  if (c.flare && c.flare.riseS >= c.flare.burnS) problems.push('"flare.riseS" must be shorter than "flare.burnS".');
  const missing = unlabelledFields(c, ['provenance', 'schemaVersion', 'id']);
  if (missing.length > 0) problems.push(`These fields have no "cited" or "estimated" label in "provenance": ${missing.join(', ')}.`);
  if (problems.length > 0) throw new DataFileError(file, problems);
  return c;
}

/** Checks on an aircraft's or a target's dispenser list that a schema cannot express. */
export function fitProblems(fit: CountermeasureFitSpec | undefined): string[] {
  if (!fit) return [];
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const d of fit.dispensers) {
    if (ids.has(d.id)) problems.push(`Two dispensers are both called "${d.id}".`);
    ids.add(d.id);
    if (Math.hypot(...d.ejectDir) < 1e-6) problems.push(`Dispenser "${d.id}" has an "ejectDir" of zero length: it must point somewhere.`);
  }
  return problems;
}
