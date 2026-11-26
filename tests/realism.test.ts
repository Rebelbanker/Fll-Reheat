import { describe, expect, it } from 'vitest';
import {
  DEFAULT_REALISM, REALISM_PRESETS, applyRealismParams, defaultRealism, describeRealism, matchRealismPreset,
  realismFromParams, realismPresetById, sanitizeRealism, type RealismSettings,
} from '../src/mission/realism';
import { applyChoice, choiceFromParams, defaultChoice, realismForChoice, sanitizeChoice } from '../src/mission/mission';

const q = (s: string) => new URLSearchParams(s);

describe('customizable difficulty & realism levers', () => {
  it('defines Arcade, Normal, Veteran, and Full Realism presets with distinct levers', () => {
    expect(REALISM_PRESETS.map((p) => p.id)).toEqual(['arcade', 'normal', 'veteran', 'realistic']);
    const arcade = realismPresetById('arcade')!.settings;
    expect(arcade).toMatchObject({
      enemySkill: 'cadet',
      views: 'all',
      hud: 'arcade',
      targeting: 'any',
      waypoints: 'full',
      flightModel: 'assisted',
    });
    const realistic = realismPresetById('realistic')!.settings;
    expect(realistic).toMatchObject({
      enemySkill: 'ace',
      views: 'cockpit-only',
      hud: 'instruments-only',
      targeting: 'radar-only',
      waypoints: 'off',
      flightModel: 'realistic',
    });
    for (const p of REALISM_PRESETS) {
      expect(matchRealismPreset(p.settings)).toBe(p.id);
    }
  });

  it('detects custom mixes when any single lever diverges from a preset', () => {
    const mix: RealismSettings = {
      ...realismPresetById('realistic')!.settings,
      enemySkill: 'cadet',
      flightModel: 'assisted',
    };
    expect(matchRealismPreset(mix)).toBe('custom');
    const desc = describeRealism(mix);
    expect(desc).toContain('Custom');
    expect(desc).toContain('Cockpit Only');
    expect(desc).toContain('Instruments Only');
    expect(desc).toContain('Radar Targeting');
  });

  it('sanitizes invalid or corrupt realism data back to safe defaults', () => {
    expect(sanitizeRealism(null)).toEqual(DEFAULT_REALISM);
    expect(sanitizeRealism({ enemySkill: 'godmode', views: 'topdown', hud: 'arcade', targeting: 'radar-only', waypoints: 'bad', flightModel: 'realistic' })).toEqual({
      enemySkill: DEFAULT_REALISM.enemySkill,
      views: DEFAULT_REALISM.views,
      hud: 'arcade',
      targeting: 'radar-only',
      waypoints: DEFAULT_REALISM.waypoints,
      flightModel: 'realistic',
    });
  });

  it('round-trips every preset and custom mix cleanly through URL params and MissionChoice', () => {
    for (const p of REALISM_PRESETS) {
      const c = { ...defaultChoice(), difficulty: p.settings.enemySkill, realism: { ...p.settings } };
      const params = applyChoice(q(''), c);
      const back = choiceFromParams(params);
      expect(realismForChoice(back)).toEqual(p.settings);
    }

    const custom: RealismSettings = {
      enemySkill: 'veteran',
      views: 'cockpit-only',
      hud: 'instruments-only',
      targeting: 'any',
      waypoints: 'full',
      flightModel: 'assisted',
    };
    const params = applyChoice(q(''), { ...defaultChoice(), difficulty: custom.enemySkill, realism: custom });
    expect(params.get('views')).toBe('cockpit-only');
    expect(params.get('rhud')).toBe('instruments-only');
    expect(params.get('rwp')).toBe('full');
    expect(params.get('diff')).toBe('veteran');

    const back = choiceFromParams(params);
    expect(realismForChoice(back)).toEqual(custom);
  });

  it('allows URL overrides on top of a named realism preset', () => {
    const r = realismFromParams(q('realism=realistic&diff=normal&rfm=assisted'));
    expect(r).toEqual({
      enemySkill: 'normal',
      views: 'cockpit-only',
      hud: 'instruments-only',
      targeting: 'radar-only',
      waypoints: 'off',
      flightModel: 'assisted',
    });
    const out = new URLSearchParams();
    applyRealismParams(out, defaultRealism());
    expect(out.has('realism')).toBe(false);
    expect(sanitizeChoice({ realism: customRealismFixture() }).realism).toEqual(customRealismFixture());
  });
});

function customRealismFixture(): RealismSettings {
  return {
    enemySkill: 'cadet',
    views: 'cockpit-only',
    hud: 'arcade',
    targeting: 'radar-only',
    waypoints: 'full',
    flightModel: 'realistic',
  };
}
