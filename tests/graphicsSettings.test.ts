import { describe, expect, it } from 'vitest';
import { resolveGraphicsProfile } from '../src/mission/graphics';
import { applyChoice, choiceFromParams, defaultChoice } from '../src/mission/mission';

describe('H-menu graphics settings', () => {
  it('survives the trip through the web address (choice -> address -> choice)', () => {
    const ov = { taa: false, autoExposure: false, mountainShadows: false, wetReflections: false, ao: 'medium' as const, airfx: 'low' as const, maxDpr: 1 };
    const choice = { ...defaultChoice(), graphics: 'high' as const, graphicsOverrides: ov };
    const back = choiceFromParams(applyChoice(new URLSearchParams(''), choice));
    expect(resolveGraphicsProfile(back.graphics, back.graphicsOverrides)).toEqual(resolveGraphicsProfile('high', ov));
  });
});
