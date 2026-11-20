import { describe, expect, it } from 'vitest';
import { seaStateFromBeaufort, GRAVITY, foamCoverage } from '../src/render/oceanSpectrum';
import {
  CELLS_PER_WAVE, FFT_LAYOUT, LOOP_S, SeaSpectrum, TAIL_STEPS, binK, buildCascade, calibrateFftFoam, cascadeFields, cascadeLayouts, ifft2,
  jacobian, loopOmega, lnGamma, slopeTailTable, spreadNorm, type CascadeData,
} from '../src/render/oceanFftMath';

describe('direction spread', () => {
  it('lnGamma matches known values', () => {
    expect(Math.exp(lnGamma(5))).toBeCloseTo(24, 6);
    expect(Math.exp(lnGamma(0.5))).toBeCloseTo(Math.sqrt(Math.PI), 6);
  });
  it('spreadNorm equals the integral it stands for', () => {
    for (const s of [1.5, 7, 45]) {
      let sum = 0;
      const steps = 20000;
      for (let i = 0; i < steps; i++) {
        const a = -Math.PI + ((i + 0.5) / steps) * 2 * Math.PI;
        sum += Math.pow((1 + Math.cos(a)) / 2, s) * ((2 * Math.PI) / steps);
      }
      expect(spreadNorm(s) / sum).toBeCloseTo(1, 3);
    }
  });
});

describe('sea spectrum', () => {
  const state = seaStateFromBeaufort(6);
  const spec = new SeaSpectrum(state);

  it('the wind sea alone has the wave height the wind should raise', () => {
    const windOnly = new SeaSpectrum({ ...state, swellHsM: 0 });
    let m0 = 0;
    const steps = 6000;
    const lo = 0.1;
    const hi = 120;
    for (let i = 0; i < steps; i++) {
      const w = lo * Math.pow(hi / lo, (i + 0.5) / steps);
      m0 += windOnly.windOmega(w) * w * (Math.log(hi / lo) / steps);
    }
    const hs = 4 * Math.sqrt(m0);
    expect(hs).toBeGreaterThan(0.0246 * state.windMs ** 2 * 0.85 * 0.97);
    expect(hs).toBeLessThan(0.0246 * state.windMs ** 2 * 0.85 * 1.03);
  });

  it('the swell carries the swell height', () => {
    const swellOnly = new SeaSpectrum({ ...state, windMs: 0.5 });
    let m0 = 0;
    for (let w = 0.05; w < 3; w += 0.0005) m0 += swellOnly.swellOmega(w) * 0.0005;
    expect(4 * Math.sqrt(m0)).toBeCloseTo(state.swellHsM, 1);
  });

  it('the direction-resolved density adds up to the frequency spectrum (the conversion is right)', () => {
    // integral of G over k-space, done in polar form, must equal the integral of S over frequency.
    let total = 0;
    const nk = 1200;
    const na = 360;
    const kLo = 0.003;
    const kHi = 8;
    for (let i = 0; i < nk; i++) {
      const k = kLo * Math.pow(kHi / kLo, (i + 0.5) / nk);
      const dk = k * (Math.log(kHi / kLo) / nk);
      for (let j = 0; j < na; j++) {
        const a = ((j + 0.5) / na) * 2 * Math.PI;
        total += spec.density(k * Math.cos(a), k * Math.sin(a)) * k * dk * ((2 * Math.PI) / na);
      }
    }
    let expected = 0;
    const wLo = Math.sqrt(GRAVITY * kLo);
    const wHi = Math.sqrt(GRAVITY * kHi);
    const steps = 6000;
    for (let i = 0; i < steps; i++) {
      const w = wLo * Math.pow(wHi / wLo, (i + 0.5) / steps);
      expected += spec.omegaSpectrum(w) * w * (Math.log(wHi / wLo) / steps);
    }
    expect(total / expected).toBeGreaterThan(0.97);
    expect(total / expected).toBeLessThan(1.03);
  });

  it('wind sea runs downwind and swell along its own heading', () => {
    // wind from 250 deg blows towards (east -sin, south +cos)
    const w = (250 * Math.PI) / 180;
    const down = [-Math.sin(w), Math.cos(w)] as const;
    const peakK = (0.877 * GRAVITY) / state.windMs / GRAVITY * ((0.877 * GRAVITY) / state.windMs);
    const along = spec.density(down[0] * peakK, down[1] * peakK);
    const against = spec.density(-down[0] * peakK, -down[1] * peakK);
    expect(along).toBeGreaterThan(50 * against);
  });

  it('slope tail falls as the wave number rises and is a believable total', () => {
    const table = slopeTailTable(spec);
    expect(table.length).toBe(TAIL_STEPS);
    for (let i = 1; i < table.length; i++) expect(table[i]!).toBeLessThanOrEqual(table[i - 1]! * (1 + 1e-4));
    expect(table[0]!).toBeGreaterThan(0.01);
    expect(table[0]!).toBeLessThan(0.12);
  });
});

describe('cascades', () => {
  it('the bands of neighbouring cascades meet exactly', () => {
    for (const q of ['low', 'medium', 'high'] as const) {
      const c = cascadeLayouts(q);
      expect(c.length).toBe(FFT_LAYOUT[q].tiles.length);
      expect(c[0]!.kLo).toBe(0);
      for (let i = 1; i < c.length; i++) expect(c[i]!.kLo).toBeCloseTo(c[i - 1]!.kHi, 12);
      // every cascade can hold the band it is given: its lowest wave number is a whole bin and below the band's start
      for (let i = 1; i < c.length; i++) expect((2 * Math.PI) / c[i]!.tileM).toBeLessThan(c[i]!.kLo);
      // the top of a band spans CELLS_PER_WAVE cells
      const last = c[0]!;
      expect((2 * Math.PI) / last.kHi / (last.tileM / last.n)).toBeCloseTo(CELLS_PER_WAVE, 6);
    }
  });
});

/** A small sea for the field tests. */
function smallCascade(): CascadeData {
  const spec = new SeaSpectrum(seaStateFromBeaufort(6));
  return buildCascade(spec, { n: 64, tileM: 600, foam: true, kLo: 0, kHi: 0.4, seed: 7 });
}

describe('FFT', () => {
  it('matches a plain DFT', () => {
    const n = 8;
    const re = new Float64Array(n * n);
    const im = new Float64Array(n * n);
    for (let i = 0; i < n * n; i++) {
      re[i] = Math.sin(i * 1.7) + 0.3 * i;
      im[i] = Math.cos(i * 0.9);
    }
    const out = ifft2({ re, im }, n);
    for (const [x, z] of [[0, 0], [3, 5], [7, 2]] as const) {
      let sr = 0;
      let si = 0;
      for (let v = 0; v < n; v++) {
        for (let u = 0; u < n; u++) {
          const a = (2 * Math.PI * (u * x + v * z)) / n;
          sr += re[v * n + u]! * Math.cos(a) - im[v * n + u]! * Math.sin(a);
          si += re[v * n + u]! * Math.sin(a) + im[v * n + u]! * Math.cos(a);
        }
      }
      expect(out.re[z * n + x]).toBeCloseTo(sr, 8);
      expect(out.im[z * n + x]).toBeCloseTo(si, 8);
    }
  });

  it('the height is real and carries the variance the spectrum promised', () => {
    const c = smallCascade();
    const { n, tileM } = c.layout;
    const re = new Float64Array(n * n);
    const im = new Float64Array(n * n);
    for (let v = 0; v < n; v++) {
      for (let u = 0; u < n; u++) {
        const i = v * n + u;
        const [kx, kz] = binK(u, v, n, tileM);
        if (kx === 0 && kz === 0) continue;
        // t = 0: a + conj(a(-k))
        re[i] = c.h0[i * 4]! + c.h0[i * 4 + 2]!;
        im[i] = c.h0[i * 4 + 1]! + c.h0[i * 4 + 3]!;
      }
    }
    const f = ifft2({ re, im }, n);
    let maxIm = 0;
    let maxRe = 0;
    let meanSq = 0;
    for (let i = 0; i < n * n; i++) {
      maxIm = Math.max(maxIm, Math.abs(f.im[i]!));
      maxRe = Math.max(maxRe, Math.abs(f.re[i]!));
      meanSq += f.re[i]! ** 2 / (n * n);
    }
    expect(maxIm).toBeLessThan(1e-4 * Math.max(maxRe, 1e-9));
    expect(c.variance).toBeGreaterThan(0.05);
    expect(meanSq / c.variance).toBeGreaterThan(0.6);
    expect(meanSq / c.variance).toBeLessThan(1.6);
  });

  it('a single wave has the right height, slope, squeeze and speed', () => {
    const n = 16;
    const tileM = 160;
    const h0 = new Float32Array(n * n * 4);
    const A = 1.5;
    // wave along +x in bin u = 2; its mirror bin (-k) holds the conjugate part automatically through h0's 3rd/4th channels
    const u = 2;
    const mirror = n - u;
    h0[u * 4] = A / 2; // a(k) (v = 0 row)
    h0[mirror * 4 + 2] = A / 2; // conj(a(-(-k))) at the mirror bin: its a(k)
    const c: CascadeData = { layout: { n, tileM, foam: true, kLo: 0, kHi: 10, seed: 1 }, h0, variance: 0, slopeVariance: 0, cov: new Float64Array(6) };
    const [k] = binK(u, 0, n, tileM);
    const w = loopOmega(k);
    for (const t of [0, 3.7]) {
      const f = cascadeFields(c, t);
      for (const j of [0, 3, 8, 13]) {
        const x = (j * tileM) / n;
        const phase = k * x - w * t;
        expect(f.h[j]).toBeCloseTo(A * Math.cos(phase), 5);
        expect(f.sx[j]).toBeCloseTo(-A * k * Math.sin(phase), 5);
        expect(f.sz[j]).toBeCloseTo(0, 6);
        expect(f.dxx[j]).toBeCloseTo(-A * k * Math.cos(phase), 5); // points move towards the crest
        expect(f.dzz[j]).toBeCloseTo(0, 6);
        expect(f.dxz[j]).toBeCloseTo(0, 6);
      }
    }
    // at the crest the squeeze is 1 - A k
    const f0 = cascadeFields(c, 0);
    expect(jacobian(f0.dxx[0]!, f0.dzz[0]!, f0.dxz[0]!, 1)).toBeCloseTo(1 - A * k, 5);
  });

  it('waves travel towards where the wind blows to', () => {
    const c = smallCascade();
    const f0 = cascadeFields(c, 0);
    const f1 = cascadeFields(c, 1.5);
    const { n, tileM } = c.layout;
    // find the shift (in cells, along x and along z) that best lines the later surface up with the earlier one
    const corr = (sx: number, sz: number): number => {
      let sum = 0;
      for (let v = 0; v < n; v++) {
        for (let u = 0; u < n; u++) sum += f0.h[v * n + u]! * f1.h[((v + sz + n) % n) * n + ((u + sx + n) % n)]!;
      }
      return sum;
    };
    let best = -Infinity;
    let bx = 0;
    let bz = 0;
    for (let sz = -4; sz <= 4; sz++) {
      for (let sx = -4; sx <= 4; sx++) {
        const v = corr(sx, sz);
        if (v > best) {
          best = v;
          bx = sx;
          bz = sz;
        }
      }
    }
    // wind from 250 deg blows to (-sin, +cos) = (+0.94, -0.34): east and a little north (north is -z in three's axes)
    expect(bx).toBeGreaterThan(0);
    expect(tileM / n).toBeGreaterThan(1); // cells are metres wide, so shifts of a few cells are real distances
    expect(bz).toBeLessThanOrEqual(0);
  });

  it('the loop frequency is a multiple of the loop rate', () => {
    for (const kl of [0.006, 0.05, 0.4, 3]) {
      const w = loopOmega(kl);
      const cycles = (w * LOOP_S) / (2 * Math.PI);
      expect(Math.abs(cycles - Math.round(cycles))).toBeLessThan(1e-9);
      expect(Math.abs(w / Math.sqrt(GRAVITY * kl) - 1)).toBeLessThan(0.3);
    }
  });
});

describe('foam calibration', () => {
  it('finds a threshold for a breezy sea and none for a calm one', () => {
    const state = seaStateFromBeaufort(6);
    const cascades = cascadeLayouts('medium').map((l) => buildCascade(new SeaSpectrum(state), l));
    const rough = calibrateFftFoam(cascades, 1, state.windMs);
    expect(rough.threshold).toBeGreaterThan(-0.9);
    expect(rough.threshold).toBeLessThan(1.5);
    expect(rough.target).toBeGreaterThan(0.005);
    expect(rough.target).toBeLessThan(foamCoverage(state.windMs));
    const calm = seaStateFromBeaufort(1);
    const quiet = calibrateFftFoam(cascades, 1, calm.windMs);
    expect(quiet.target).toBe(0);
    expect(quiet.threshold).toBe(-1);
  });
  it('a stronger wind lets more foam through', () => {
    const t = (bf: number) => {
      const s = seaStateFromBeaufort(bf);
      const cascades = cascadeLayouts('medium').map((l) => buildCascade(new SeaSpectrum(s), l));
      return calibrateFftFoam(cascades, 1, s.windMs).threshold;
    };
    // At higher wind the squeeze is bigger, so the threshold needed for the same share is lower than the share asked for;
    // the target grows quickly with wind, so the threshold rises (more of the squeeze counts as breaking).
    expect(t(8)).toBeGreaterThan(t(5));
  });
});
