import { describe, expect, it } from 'vitest';
import { RETIRE_FRAMES, flushRetired, retireTarget, retiredCount } from '../src/render/retireTargets';

function fake() {
  const t = { disposed: 0, dispose() { this.disposed++; } };
  return t;
}

describe('retired draw targets', () => {
  it('are kept for a few frames and then destroyed exactly once', () => {
    const a = fake();
    retireTarget(a);
    expect(retiredCount()).toBeGreaterThanOrEqual(1);
    for (let i = 0; i < RETIRE_FRAMES - 1; i++) {
      flushRetired();
      expect(a.disposed).toBe(0);
    }
    flushRetired();
    expect(a.disposed).toBe(1);
    flushRetired();
    flushRetired();
    expect(a.disposed).toBe(1);
  });

  it('ignores null, and keeps each target on its own clock', () => {
    retireTarget(null);
    retireTarget(undefined);
    const a = fake();
    const b = fake();
    retireTarget(a);
    flushRetired();
    flushRetired();
    retireTarget(b);
    flushRetired();
    flushRetired();
    expect(a.disposed).toBe(1);
    expect(b.disposed).toBe(0);
    flushRetired();
    flushRetired();
    expect(b.disposed).toBe(1);
  });
});
