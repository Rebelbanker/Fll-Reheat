import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { aircraftLibrary } from '../../src/data/aircraft';
import type { RadarShapingSpec } from '../../src/sim';
import { synthesizeRadarSignature } from '../../src/sim/rcsModel';

const ROOT = process.cwd();
const AC_ROOT = join(ROOT, 'content/aircraft');

const SHAPING_PROFILES: Record<string, RadarShapingSpec> = {
  'a-50': { intake: 'straight-duct', leadingEdgeSweepDeg: 31, canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'none' },
  'an-12': { intake: 'turboprop', leadingEdgeSweepDeg: 8, canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'prop' },
  'an-22': { intake: 'turboprop', leadingEdgeSweepDeg: 8, canopy: 'framed-bomber', fins: 'twin-upright', skin: 'metal', rotors: 'contra-prop' },
  'c-130h': { intake: 'turboprop', leadingEdgeSweepDeg: 2, canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'prop' },
  'c-141b': { intake: 'straight-duct', leadingEdgeSweepDeg: 25, canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'none' },
  'e-3a': { intake: 'straight-duct', leadingEdgeSweepDeg: 35, canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'none' },
  'f-14a': { intake: 'shock-cone', leadingEdgeSweepDeg: 42, variableSweepDeg: [20, 68], canopy: 'standard', fins: 'twin-upright', skin: 'metal', rotors: 'none' },
  'f-15c': { intake: 'straight-duct', leadingEdgeSweepDeg: 45, canopy: 'standard', fins: 'twin-upright', skin: 'metal', rotors: 'none' },
  'f-16a': { intake: 'curved-duct', leadingEdgeSweepDeg: 40, canopy: 'standard', fins: 'single', skin: 'metal', rotors: 'none' },
  'f-5e': { intake: 'curved-duct', leadingEdgeSweepDeg: 32, canopy: 'standard', fins: 'single', skin: 'metal', rotors: 'none' },
  'hh-3e': { intake: 'turboshaft', leadingEdgeSweepDeg: 0, canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'helo-rotor' },
  'il-76md': { intake: 'straight-duct', leadingEdgeSweepDeg: 25, canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'none' },
  'ja-37': { intake: 'shock-cone', leadingEdgeSweepDeg: 57, canopy: 'standard', fins: 'single', skin: 'metal', rotors: 'none' },
  'ka-27': { intake: 'turboshaft', leadingEdgeSweepDeg: 0, canopy: 'framed-bomber', fins: 'twin-upright', skin: 'metal', rotors: 'helo-rotor' },
  'lightning-f6': { intake: 'shock-cone', leadingEdgeSweepDeg: 60, canopy: 'standard', fins: 'single', skin: 'metal', rotors: 'none' },
  'mi-24v': { intake: 'turboshaft', leadingEdgeSweepDeg: 12, canopy: 'standard', fins: 'single', skin: 'metal', rotors: 'helo-rotor' },
  'mi-8': { intake: 'turboshaft', leadingEdgeSweepDeg: 0, canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'helo-rotor' },
  'mig-21bis': { intake: 'shock-cone', leadingEdgeSweepDeg: 57, canopy: 'standard', fins: 'single', skin: 'metal', rotors: 'none' },
  'mig-23mld': { intake: 'curved-duct', leadingEdgeSweepDeg: 45, variableSweepDeg: [16, 72], canopy: 'standard', fins: 'single', skin: 'metal', rotors: 'none' },
  'mig-25pd': { intake: 'straight-duct', leadingEdgeSweepDeg: 42, canopy: 'standard', fins: 'twin-upright', skin: 'metal', rotors: 'none' },
  'mig-29': { intake: 'curved-duct', leadingEdgeSweepDeg: 42, canopy: 'standard', fins: 'twin-upright', skin: 'composite-partial', rotors: 'none' },
  'mig-31': { intake: 'straight-duct', leadingEdgeSweepDeg: 41, canopy: 'standard', fins: 'twin-upright', skin: 'metal', rotors: 'none' },
  'p-3c': { intake: 'turboprop', leadingEdgeSweepDeg: 3, canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'prop' },
  'su-25': { intake: 'curved-duct', leadingEdgeSweepDeg: 20, canopy: 'standard', fins: 'single', skin: 'metal', rotors: 'none' },
  'su-27s': { intake: 'curved-duct', leadingEdgeSweepDeg: 42, canopy: 'standard', fins: 'twin-upright', skin: 'composite-partial', rotors: 'none' },
  'tsr2': { intake: 's-duct-hidden', leadingEdgeSweepDeg: 60, canopy: 'coated', fins: 'single', skin: 'metal', rotors: 'none' },
  'tu-16k': { intake: 'curved-duct', leadingEdgeSweepDeg: 35, canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'none' },
  'tu-22m3': { intake: 'straight-duct', leadingEdgeSweepDeg: 40, variableSweepDeg: [20, 65], canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'none' },
  'tu-95': { intake: 'turboprop', leadingEdgeSweepDeg: 35, canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'contra-prop' },
  'vc10-c1': { intake: 'curved-duct', leadingEdgeSweepDeg: 32, canopy: 'framed-bomber', fins: 'single', skin: 'metal', rotors: 'none' },
  'yak-38': { intake: 'curved-duct', leadingEdgeSweepDeg: 45, canopy: 'standard', fins: 'single', skin: 'metal', rotors: 'none' },
};

interface PoReport {
  physicalOpticsOnlyM2?: number[][];
  presentedAreaM2?: { front: number; side: number; top: number };
}

function readPoReport(id: string): PoReport | undefined {
  const reportPath = join(ROOT, 'tools/rcs', `${id}-rcs-report.json`);
  if (!existsSync(reportPath)) return undefined;
  return JSON.parse(readFileSync(reportPath, 'utf8')) as PoReport;
}

function main(): void {
  const lib = aircraftLibrary();
  const ids = readdirSync(AC_ROOT)
    .filter((d) => existsSync(join(AC_ROOT, d, 'aircraft.json')))
    .sort();

  let updated = 0;
  for (const id of ids) {
    const spec = lib.get(id);
    if (!spec) throw new Error(`Missing aircraft spec for ${id}`);
    const shaping = SHAPING_PROFILES[id];
    if (!shaping) throw new Error(`Missing SHAPING_PROFILES entry for ${id}`);
    const poReport = readPoReport(id);
    const poHull = poReport?.physicalOpticsOnlyM2;
    const radar = synthesizeRadarSignature(spec, shaping, poHull);

    const acPath = join(AC_ROOT, id, 'aircraft.json');
    const raw = JSON.parse(readFileSync(acPath, 'utf8')) as {
      signatures: {
        radar: unknown;
      };
      provenance?: Array<{ fields: string[]; status: string; note: string; url?: string }>;
    };
    raw.signatures.radar = radar;

    const note = poHull
      ? `Fused PO hull + 6-scatterer synthesizer (tools/lab/rcs-bake.ts + ${id}-rcs-report.json): ${shaping.intake}, ${shaping.leadingEdgeSweepDeg} deg LE sweep, ${shaping.canopy} canopy, ${shaping.fins} tail.`
      : `6-scatterer parametric multi-band RCS (tools/lab/rcs-bake.ts): ${shaping.intake}, ${shaping.leadingEdgeSweepDeg} deg LE sweep, ${shaping.canopy} canopy, ${shaping.fins} tail, X/S/VHF tables.`;

    if (Array.isArray(raw.provenance)) {
      const existing = raw.provenance.find((p) => p.fields.includes('signatures.radar.*'));
      if (existing) {
        existing.status = 'estimated';
        existing.note = note;
      } else {
        raw.provenance.push({
          fields: ['signatures.radar.*'],
          status: 'estimated',
          note,
        });
      }
    }

    writeFileSync(acPath, `${JSON.stringify(raw, null, 2)}\n`, 'utf8');
    updated++;
    const xLvl = radar.tables.find((t) => t.band === 'x')!.m2[1]!;
    const vhfLvl = radar.tables.find((t) => t.band === 'vhf')!.m2[1]!;
    console.log(
      `${id.padEnd(13)} | nose=${xLvl[0]!.toFixed(2).padStart(6)} m² | beam=${xLvl[3]!.toFixed(1).padStart(6)} m² | tail=${xLvl[6]!.toFixed(2).padStart(6)} m² | vhf=${vhfLvl[0]!.toFixed(2).padStart(6)} m²${poHull ? ' [PO-fused]' : ''}`,
    );
  }
  console.log(`\nBaked multi-band 3D RCS signatures for ${updated} aircraft.`);
}

main();
