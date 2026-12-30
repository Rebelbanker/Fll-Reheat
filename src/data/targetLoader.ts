import Ajv from 'ajv';
import type { Signatures } from '../sim/signatures';
import type { ProvenanceEntry } from '../sim/aircraft';
import schema from '../../content/schemas/target.schema.json';
import signaturesSchema from '../../content/schemas/signatures.schema.json';
import damageSchema from '../../content/schemas/damage.schema.json';
import gunSchema from '../../content/schemas/gun.schema.json';
import countermeasuresSchema from '../../content/schemas/countermeasures.schema.json';
import { fitProblems } from './countermeasureLoader';
import { damageProblems } from './damageCheck';
import type { CountermeasureFitSpec } from '../sim/countermeasures';
import type { DamageSpec } from '../sim/combat/damage';
import type { GunSpec } from '../sim/combat/gun';
import { DataFileError, plainEnglish, unlabelledFields, type ErrorLike } from './dataErrors';

// Practice targets (content/targets/<id>/target.json): things to point sensors and weapons at (a drone, a Tu-95 Bear).

export interface TargetSpec {
  schemaVersion: 1;
  id: string;
  name: string;
  kind: 'drone' | 'bomber' | 'fighter';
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
  /** A defensive cannon and its gunner (build D1). */
  gun?: GunSpec;
  /** Flares and chaff, and the crew that uses them (build CM1). */
  countermeasures?: CountermeasureFitSpec;
  provenance: ProvenanceEntry[];
}

const ajv = new Ajv({ allErrors: true, strict: false });
ajv.addSchema(signaturesSchema);
ajv.addSchema(damageSchema);
ajv.addSchema(gunSchema);
ajv.addSchema(countermeasuresSchema);
const validate = ajv.compile(schema);

export function parseTarget(raw: unknown, file = 'This target file'): TargetSpec {
  if (!validate(raw)) throw new DataFileError(file, [...new Set((validate.errors as ErrorLike[]).map(plainEnglish))]);
  const t = raw as unknown as TargetSpec;
  const problems: string[] = [];
  problems.push(...damageProblems(t.damage, t.enginesM?.length ?? 0));
  if (t.gun) {
    if (!t.damage) problems.push('A target with a "gun" needs a "damage" block: the gunner is one of its damage parts.');
    else if (!t.damage.parts.some((p) => p.id === t.gun!.crewPart && p.kind === 'crew')) problems.push(`The gun's "crewPart" ("${t.gun.crewPart}") must be one of the damage parts, of kind "crew".`);
    if (t.gun.maxRangeM < t.gun.engageRangeM) problems.push('The gun\'s "maxRangeM" must be at least its "engageRangeM".');
    if (t.gun.burst.maxS < t.gun.burst.minS || t.gun.burst.pauseMaxS < t.gun.burst.pauseMinS) problems.push('In the gun\'s "burst", each "max" must be at least its "min".');
  }
  problems.push(...fitProblems(t.countermeasures));
  if (problems.length > 0) throw new DataFileError(file, problems);
  const missing = unlabelledFields(t, ['provenance', 'schemaVersion', 'id', 'name', 'kind']);
  if (missing.length > 0) throw new DataFileError(file, [`These fields have no "cited" or "estimated" label in "provenance": ${missing.join(', ')}.`]);
  return t;
}
