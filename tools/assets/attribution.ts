// Build C1: writes the "Outside textures and models" section of ATTRIBUTION.md from tools/assets/register.json.
//   npx tsx tools/assets/attribution.ts          rewrite the section
//   npx tsx tools/assets/attribution.ts --check  fail if ATTRIBUTION.md is out of date (used by the tests)
import { readFileSync, writeFileSync } from 'node:fs';
import { attributionSection, replaceBetweenMarkers, validateRegister, type Register } from './lib';

const reg = JSON.parse(readFileSync('tools/assets/register.json', 'utf8')) as Register;
const errs = validateRegister(reg);
if (errs.length) throw new Error(`The register has problems:\n- ${errs.join('\n- ')}`);
const before = readFileSync('ATTRIBUTION.md', 'utf8');
const after = replaceBetweenMarkers(before, attributionSection(reg));
if (process.argv.includes('--check')) {
  if (before !== after) { console.error('ATTRIBUTION.md is out of date: run npx tsx tools/assets/attribution.ts'); process.exit(1); }
  console.log('ATTRIBUTION.md is up to date.');
} else if (before !== after) {
  writeFileSync('ATTRIBUTION.md', after);
  console.log('ATTRIBUTION.md updated.');
} else {
  console.log('ATTRIBUTION.md already up to date.');
}
