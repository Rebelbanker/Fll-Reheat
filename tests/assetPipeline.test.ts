import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  attributionSection, replaceBetweenMarkers,
  validateRegister, type Register,
} from '../tools/assets/lib';

describe('Build C1 asset pipeline', () => {
  it('accepts the project register and keeps ATTRIBUTION.md in step with it', () => {
    const reg = JSON.parse(readFileSync('tools/assets/register.json', 'utf8')) as Register;
    expect(validateRegister(reg)).toEqual([]);
    const attribution = readFileSync('ATTRIBUTION.md', 'utf8');
    expect(replaceBetweenMarkers(attribution, attributionSection(reg))).toBe(attribution);
  });
});
