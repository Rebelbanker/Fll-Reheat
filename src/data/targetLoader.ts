import Ajv from 'ajv';
import type { Signatures } from '../sim/signatures';
import type { ProvenanceEntry } from '../sim/aircraft';
import schema from '../../content/schemas/target.schema.json';
import signaturesSchema from '../../content/schemas/signatures.schema.json';
import damageSchema from '../../content/schemas/damage.schema.json';
import countermeasuresSchema from '../../content/schemas/countermeasures.schema.json';
import { fitProblems } from './countermeasureLoader';
import type { CountermeasureFitSpec } from '../sim/countermeasures';
import type { DamageSpec } from '../sim/combat/damage';
import { DataFileError, plainEnglish, unlabelledFields, type ErrorLike } from './dataErrors';

// Practice targets (content/targets/<id>/target.json): things to point sensors and weapons at (a drone, a Tu-95 Bear).

export interface TargetSpec {
  schemaVersion: 1;
  id: string;
  name: string;
  kind: 'drone' | 'bomber';
  lengthM: number;
  spanM: number;
  cruiseMs: number;
  /** Indicated airspeed flown, knots, and the heights offered on the quick-start screen, feet. */
  speedKias?: number;
  heightsFt?: number[];
  power: { power: number; reheat: number };
  /** Engine exhaust positions, [forward, right, down] metres (smoke and fire are drawn there). */
  enginesM?: Array<[number, number, number]>;
  /** Its 3D model (already at real size, in model axes) and who made it. */
  visual?: { model: string; credit?: string };
  signatures: Signatures;
  damage?: DamageSpec;
  /** Flares and chaff, and the crew that uses them (build CM1). */
  countermeasures?: CountermeasureFitSpec;
  provenance: ProvenanceEntry[];
}

const ajv = new Ajv({ allErrors: true, strict: false });
ajv.addSchema(signaturesSchema);
ajv.addSchema(damageSchema);
ajv.addSchema(countermeasuresSchema);
const validate = ajv.compile(schema);

export function parseTarget(raw: unknown, file = 'This target file'): TargetSpec {
  if (!validate(raw)) throw new DataFileError(file, [...new Set((validate.errors as ErrorLike[]).map(plainEnglish))]);
  const t = raw as unknown as TargetSpec;
  const problems: string[] = [];
  const ids = new Set<string>();
  for (const p of t.damage?.parts ?? []) {
    if (ids.has(p.id)) problems.push(`Two damage parts are both called "${p.id}".`);
    ids.add(p.id);
    if (p.kind === 'structure' || p.kind === 'control') {
      if (p.hp !== undefined) problems.push(`Damage part "${p.id}" is ${p.kind}: its hit points come from its box and structuralFactor, so it should not give "hp".`);
    } else if (p.hp === undefined) problems.push(`Damage part "${p.id}" is a ${p.kind}: it needs its own "hp".`);
    if (p.kind === 'engine' && (p.engine === undefined || p.engine >= (t.enginesM?.length ?? 0))) problems.push(`Engine part "${p.id}" needs "engine": the number of one of the engines in "enginesM".`);
  }
  problems.push(...fitProblems(t.countermeasures));
  if (problems.length > 0) throw new DataFileError(file, problems);
  const missing = unlabelledFields(t, ['provenance', 'schemaVersion', 'id', 'name', 'kind']);
  if (missing.length > 0) throw new DataFileError(file, [`These fields have no "cited" or "estimated" label in "provenance": ${missing.join(', ')}.`]);
  return t;
}
