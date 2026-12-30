import Ajv from 'ajv';
import type { WeaponSpec } from '../sim/weapons';
import schema from '../../content/schemas/weapon.schema.json';
import { DataFileError, plainEnglish, unlabelledFields, type ErrorLike } from './dataErrors';

// Turns a content/weapons/<id>/weapon.json into a checked WeaponSpec, or throws a DataFileError in plain English.

const ajv = new Ajv({ allErrors: true, strict: false });
const validate = ajv.compile(schema);

/** Top-level fields that are names or categories, not numbers. */
const WEAPON_SKIP = ['provenance', 'schemaVersion', 'id', 'name', 'class', 'sf2'] as const;

function crossChecks(w: WeaponSpec): string[] {
  const problems: string[] = [];
  const s = w.seeker;
  if (s && s.loseSnr >= s.acquireSnr) problems.push('"seeker.loseSnr" must be lower than "seeker.acquireSnr", or a held lock would flicker on and off.');
  if (s && (s.kind === 'ir') !== Boolean(s.ir)) problems.push(s.kind === 'ir' ? 'A heat-seeker needs a "seeker.ir" block.' : '"seeker.ir" is only for heat-seekers.');
  if (s && (s.kind === 'radar' || s.kind === 'sarh') && !s.radar) problems.push('A radar seeker needs a "seeker.radar" block.');
  for (const t of ['cdMach', 'retardedCdMach'] as const) {
    const table = w.aero?.[t];
    if (!table) continue;
    for (let i = 1; i < table.length; i++) {
      if (table[i]![0] <= table[i - 1]![0]) {
        problems.push(`The Mach values in "aero.${t}" must increase from one row to the next.`);
        break;
      }
    }
  }
  const missing = unlabelledFields(w, WEAPON_SKIP);
  if (missing.length > 0) {
    problems.push(`These fields have no "cited" or "estimated" label in "provenance": ${missing.join(', ')}. Every number must say where it came from.`);
  }
  return problems;
}

export function parseWeapon(raw: unknown, file = 'This weapon file'): WeaponSpec {
  if (!validate(raw)) throw new DataFileError(file, [...new Set((validate.errors as ErrorLike[]).map(plainEnglish))]);
  const w = raw as unknown as WeaponSpec;
  const more = crossChecks(w);
  if (more.length > 0) throw new DataFileError(file, more);
  return w;
}
