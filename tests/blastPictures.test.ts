import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { expect, it } from 'vitest';
import tables from '../content/fx/blasts.json';

// A damaged file would go unnoticed: the game would quietly draw the older puffs.
it('has a whole set of explosion pictures and their timing', () => {
  let bytes = 0;
  for (let size = 2048; size >= 64; size /= 2) bytes += size * size * 6;
  expect(inflateSync(readFileSync('content/fx/blasts.bin')).length).toBe(bytes);
  for (const kind of [tables.air, tables.ground, tables.water]) {
    expect([kind.t.length, kind.span.length, kind.up.length]).toEqual([64, 64, 64]);
    expect(kind.t.every((t, i) => i === 0 || t > kind.t[i - 1]!)).toBe(true);
  }
});
