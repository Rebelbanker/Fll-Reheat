import Ajv from 'ajv';
import type { AircraftSpec } from '../sim/aircraft';
import schema from '../../content/schemas/aircraft.schema.json';
import avionicsSchema from '../../content/schemas/aircraft-avionics.schema.json';
import aiSchema from '../../content/schemas/aircraft-ai.schema.json';
import cockpitSchema from '../../content/schemas/aircraft-cockpit.schema.json';
import signaturesSchema from '../../content/schemas/signatures.schema.json';
import countermeasuresSchema from '../../content/schemas/countermeasures.schema.json';
import damageSchema from '../../content/schemas/damage.schema.json';
import { registeredGunType, type GunType } from '../sim/weaponRegistry';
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
ajv.addSchema(avionicsSchema);
ajv.addSchema(aiSchema);
ajv.addSchema(cockpitSchema);
const validate = ajv.compile(schema);

type JsonObj = Record<string, unknown>;
const isJsonObj = (v: unknown): v is JsonObj => typeof v === 'object' && v !== null && !Array.isArray(v);

function stripModuleMeta(mod: JsonObj): { body: JsonObj; provenance: Array<{ fields: string[]; status: 'cited' | 'estimated'; note: string; url?: string }> } {
  const { schemaVersion: _sv, provenance: rawProv, ...body } = mod;
  const provenance = Array.isArray(rawProv)
    ? (rawProv as Array<{ fields: string[]; status: 'cited' | 'estimated'; note: string; url?: string }>)
    : [];
  return { body, provenance };
}

function prefixProvenance(
  entries: Array<{ fields: string[]; status: 'cited' | 'estimated'; note: string; url?: string }>,
  sectionPrefix: string | null,
): Array<{ fields: string[]; status: 'cited' | 'estimated'; note: string; url?: string }> {
  if (!sectionPrefix) return entries;
  return entries.map((e) => ({
    ...e,
    fields: e.fields.map((f) => {
      if (f === '*') return `${sectionPrefix}.*`;
      if (f === sectionPrefix || f.startsWith(`${sectionPrefix}.`)) return f;
      return `${sectionPrefix}.${f}`;
    }),
  }));
}

/** A gun given as `{ "type": "aden", "maxRounds": 240 }` gets that gun's figures from content/guns/; what the aircraft itself says comes on top. */
function withGunFigures(avionics: unknown, gunOf: (id: string) => GunType | undefined): void {
  if (!isJsonObj(avionics) || !isJsonObj(avionics.gun) || typeof avionics.gun.type !== 'string') return;
  const g = gunOf(avionics.gun.type);
  if (!g?.aircraft) throw new AircraftDataError([`Its gun "${avionics.gun.type}" is not in content/guns/, or that file has no "aircraft" figures.`]);
  avionics.gun = { name: g.name, caliberMm: g.caliberMm, ...g.aircraft, ...avionics.gun };
}

/**
 * Assemble an aircraft folder's modular files (aircraft.json + optional avionics.json, loadouts.json, ai.json, cockpit.json,
 * or custom relative paths named in `aircraft.json`'s `modules` field, like SF2's AvionicsDataFile / LoadoutFile / CockpitDataFile).
 */
export function composeAircraftFolder(baseRaw: unknown, resolveModule: (relPath: string) => unknown | undefined, gunOf: (id: string) => GunType | undefined = registeredGunType): unknown {
  if (!isJsonObj(baseRaw)) return baseRaw;
  const out: JsonObj = structuredClone(baseRaw);
  const explicit = isJsonObj(out.modules) ? (out.modules as Record<string, string | undefined>) : {};
  const provenance: Array<{ fields: string[]; status: 'cited' | 'estimated'; note: string; url?: string }> = Array.isArray(out.provenance)
    ? structuredClone(out.provenance as Array<{ fields: string[]; status: 'cited' | 'estimated'; note: string; url?: string }>)
    : [];

  const loadSlot = (slot: 'avionics' | 'loadouts' | 'ai' | 'cockpit', defaultFile: string): JsonObj | null => {
    const rel = explicit[slot] ?? defaultFile;
    const found = resolveModule(rel);
    if (found === undefined) {
      if (explicit[slot]) {
        throw new AircraftDataError([`Module "${slot}" points to "${rel}", which was not found.`]);
      }
      return null;
    }
    if (!isJsonObj(found)) {
      throw new AircraftDataError([`Module "${rel}" must hold a JSON object { ... }.`]);
    }
    return structuredClone(found);
  };

  const av = loadSlot('avionics', 'avionics.json');
  if (av) {
    const { body, provenance: p } = stripModuleMeta(av);
    out.avionics = isJsonObj(out.avionics) ? { ...out.avionics, ...body } : body;
    provenance.push(...prefixProvenance(p, 'avionics'));
  }

  const ld = loadSlot('loadouts', 'loadouts.json');
  if (ld) {
    const { body, provenance: p } = stripModuleMeta(ld);
    if ('stations' in body) out.stations = body.stations;
    if ('loadouts' in body) out.loadouts = body.loadouts;
    provenance.push(...prefixProvenance(p, null));
  }

  const ai = loadSlot('ai', 'ai.json');
  if (ai) {
    const { body, provenance: p } = stripModuleMeta(ai);
    out.ai = isJsonObj(out.ai) ? { ...out.ai, ...body } : body;
    provenance.push(...prefixProvenance(p, 'ai'));
  }

  const ck = loadSlot('cockpit', 'cockpit.json');
  if (ck) {
    const { body, provenance: p } = stripModuleMeta(ck);
    out.cockpit = isJsonObj(out.cockpit) ? { ...out.cockpit, ...body } : body;
    if (Array.isArray(body.cockpitEyeM) && isJsonObj(out.visual) && !out.visual.cockpitEyeM) {
      out.visual = { ...out.visual, cockpitEyeM: body.cockpitEyeM };
    }
    provenance.push(...prefixProvenance(p, 'cockpit'));
  }

  withGunFigures(out.avionics, gunOf);
  out.provenance = provenance;
  return out;
}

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
