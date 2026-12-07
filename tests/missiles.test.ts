import { describe, expect, it } from 'vitest';
import { trial } from '../tools/miss-lab';

const rate = (id: string, aspect: number, range: number, d: Parameters<typeof trial>[3], n = 24) => {
  let hits = 0;
  for (let k = 0; k < n; k++) if (trial(id, aspect, range, d, 4000 + k * 7919)) hits++;
  return hits / n;
};

describe('air-to-air missiles hit and miss', () => {
  it('a radar missile hits a target flying straight across its path', () => {
    expect(rate('r-24r', 90, 7000, 'straight')).toBeGreaterThan(0.65);
  });

  it('usually hits a target that does nothing, but not every time', () => {
    const p = rate('r-73', 0, 3500, 'straight', 40);
    expect(p).toBeGreaterThan(0.65);
    expect(p).toBeLessThan(0.98);
  });

  it('is often beaten by a hard break at the last moment', () => {
    expect(rate('r-73', 45, 3500, 'late break 7g')).toBeLessThan(rate('r-73', 45, 3500, 'straight') - 0.2);
  });

  it('mostly loses a defending target, and not always', () => {
    const p = (rate('r-73', 0, 3500, 'decoys + break', 40) + rate('r-27r', 0, 5000, 'decoys + break', 40)) / 2;
    expect(p).toBeGreaterThan(0.03);
    expect(p).toBeLessThan(0.4);
  });
});
