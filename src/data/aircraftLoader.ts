import Ajv from 'ajv';
import type { AircraftSpec } from '../sim/aircraft';
import schema from '../../content/schemas/aircraft.schema.json';
import signaturesSchema from '../../content/schemas/signatures.schema.json';
import countermeasuresSchema from '../../content/schemas/countermeasures.schema.json';
import damageSchema from '../../content/schemas/damage.schema.json';
import { damageProblems } from './damageCheck';
import { fitProblems } from './countermeasureLoader';
import { plainEnglish, unlabelledFields, type ErrorLike } from './dataErrors';

export { leafPaths, provenanceFor, unlabelledFields } from './dataErrors';

// Turns an aircraft.json into a checked AircraftSpec. If anything is wrong, throws an Error whose
// message is plain English, so a modder (or Alex) can fix the file without reading code.

export class AircraftDataError extends Error {
  readonly problems: string[];
  constructor(problems: string[]) {
    super(
      `This aircraft file has ${problems.length} problem${problems.length === 1 ? '' : 's'}:\n` +
        problems.map((p) => `  - ${p}`).join('\n'),
    );
    this.name = 'AircraftDataError';
    this.problems = problems;
  }
}

const ajv = new Ajv({ allErrors: true, strict: false });
ajv.addSchema(signaturesSchema);
ajv.addSchema(countermeasuresSchema);
ajv.addSchema(damageSchema);
const validate = ajv.compile(schema);

/** A few extra sanity checks that a schema cannot express. */
function crossChecks(spec: AircraftSpec): string[] {
  const problems: string[] = [];
  problems.push(...fitProblems(spec.countermeasures));
  problems.push(...damageProblems(spec.damage, spec.propulsion.engineCount));
  const m = spec.mass;
  if (m.defaultFuelKg > m.fuelCapacityKg) problems.push('"mass.defaultFuelKg" is more than "mass.fuelCapacityKg".');
  const p = spec.propulsion;
  if (p.reheatThrustSeaLevelN < p.dryThrustSeaLevelN) {
    problems.push('"propulsion.reheatThrustSeaLevelN" is lower than the dry thrust. Reheat should add thrust.');
  }
  if (p.sfcMinDry !== undefined && p.sfcMinDry > p.sfcDry) {
    problems.push('"propulsion.sfcMinDry" must not exceed "propulsion.sfcDry".');
  }
  if (p.idleNByAltM) {
    for (let i = 0; i < p.idleNByAltM.length; i++) {
      const [alt, nVal] = p.idleNByAltM[i]!;
      if (i > 0 && alt <= p.idleNByAltM[i - 1]![0]) {
        problems.push('The altitude values in "propulsion.idleNByAltM" must increase from one row to the next.');
        break;
      }
      if (nVal < 0.3 || nVal > 0.9) {
        problems.push('The idle spool values in "propulsion.idleNByAltM" must lie between 0.3 and 0.9.');
        break;
      }
    }
  }
  if (p.militaryDetent >= p.reheatDetent) {
    problems.push('"propulsion.militaryDetent" must be lower than "propulsion.reheatDetent".');
  }
  const pp = spec.propulsion;
  if (pp.inletTempFadeEndK <= pp.inletTempFadeStartK) problems.push('"propulsion.inletTempFadeEndK" must be higher than "propulsion.inletTempFadeStartK".');
  if (pp.heatSoak.refTempK <= pp.heatSoak.soakStartK) problems.push('"propulsion.heatSoak.refTempK" must be higher than "propulsion.heatSoak.soakStartK".');
  const nosewheels = spec.gear.units.filter((u) => u.steer).length;
  if (nosewheels > 1) problems.push('More than one gear unit is marked as steering. Only one is supported.');
  for (const t of ['clAlphaPerRad', 'cd0', 'inducedK', 'cmAlphaPerRad', 'cmDeltaEPerRad', 'cnBetaPerRad'] as const) {
    const table = spec.aero[t];
    for (let i = 1; i < table.length; i++) {
      if (table[i]![0] <= table[i - 1]![0]) {
        problems.push(`The Mach values in "aero.${t}" must increase from one row to the next.`);
        break;
      }
    }
  }
  if (spec.aero.cm0Mach) {
    for (let i = 1; i < spec.aero.cm0Mach.length; i++) {
      if (spec.aero.cm0Mach[i]![0] <= spec.aero.cm0Mach[i - 1]![0]) {
        problems.push('The Mach values in "aero.cm0Mach" must increase from one row to the next.');
        break;
      }
    }
  }
  for (const t of ['intakeRecovery', 'thrustPerPtDry', 'thrustPerPtReheat', 'sfcMachFactor'] as const) {
    const table = spec.propulsion[t];
    for (let i = 1; i < table.length; i++) {
      if (table[i]![0] <= table[i - 1]![0]) {
        problems.push(`The Mach values in "propulsion.${t}" must increase from one row to the next.`);
        break;
      }
    }
  }
  if (spec.assist.nzMaxByMach) {
    for (let i = 0; i < spec.assist.nzMaxByMach.length; i++) {
      const [mach, nz] = spec.assist.nzMaxByMach[i]!;
      if (nz <= 0) problems.push('All g-limits in "assist.nzMaxByMach" must be positive.');
      if (i > 0 && mach <= spec.assist.nzMaxByMach[i - 1]![0]) {
        problems.push('The Mach values in "assist.nzMaxByMach" must increase from one row to the next.');
        break;
      }
    }
  }
  const ids = new Set<string>();
  for (const st of spec.stations ?? []) {
    if (ids.has(st.id)) problems.push(`Two stations are called "${st.id}".`);
    ids.add(st.id);
  }
  for (const l of spec.loadouts ?? []) {
    for (const s of l.stores) if (!ids.has(s.station)) problems.push(`Loadout "${l.id}" uses a station "${s.station}" that is not in "stations".`);
  }
  for (const t of spec.signatures?.radar.tables ?? []) {
    if (t.m2.length !== t.elDeg.length) problems.push(`The ${t.band}-band radar table needs one row of "m2" per height in "elDeg".`);
    if (t.m2.some((r) => r.length !== t.azDeg.length)) problems.push(`Every row of the ${t.band}-band radar table needs one value per angle in "azDeg".`);
    for (const xs of [t.azDeg, t.elDeg]) if (xs.some((v, i) => i > 0 && v <= xs[i - 1]!)) problems.push(`The angles of the ${t.band}-band radar table must increase.`);
  }
  const missing = unlabelledFields(spec);
  if (missing.length > 0) {
    problems.push(
      `These fields have no "cited" or "estimated" label in "provenance": ${missing.join(', ')}. ` +
        'Every number must say where it came from.',
    );
  }
  return problems;
}

/** Validate raw JSON and return a typed aircraft, or throw an AircraftDataError in plain English. */
export function parseAircraft(raw: unknown): AircraftSpec {
  if (!validate(raw)) {
    const problems = (validate.errors as ErrorLike[]).map(plainEnglish);
    throw new AircraftDataError([...new Set(problems)]);
  }
  const spec = raw as unknown as AircraftSpec;
  const more = crossChecks(spec);
  if (more.length > 0) throw new AircraftDataError(more);
  return spec;
}
