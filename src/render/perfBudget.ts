// Build C0: frame-time accounting and the per-pass GPU budget (CINEMATIC-PLAN.md section 7.4).
// Pure maths only (no three, no DOM), so tests can check it without a GPU.

/** Sections of the frame that the GPU timer reports, in drawing order. `gpuSection()` names the current one. */
export const PERF_SECTIONS = [
  'scenery-compute',
  'horizon-shadow',
  'env-probe',
  'clouds',
  'shadows',
  'world',
  'air',
  'taa',
  'flames',
  'vapour',
  'sea-refl',
  'exposure',
  'ao',
  'bloom',
  'cockpit',
  'composite',
  'other',
] as const;
export type PerfSection = (typeof PERF_SECTIONS)[number];

/** Plain words for each section, for the overlay and the CSV. */
export const PERF_SECTION_LABEL: Record<PerfSection, string> = {
  'scenery-compute': 'Sea waves, scenery compute',
  'horizon-shadow': 'Mountain shadow map',
  'env-probe': 'Sky reflections probe',
  clouds: 'Clouds',
  shadows: 'Aircraft and tree shadows',
  world: 'World (terrain, trees, towns, sea, aircraft)',
  air: 'Sun shafts, cliff mist, blowing snow',
  taa: 'Temporal anti-aliasing',
  flames: 'Reheat flames',
  vapour: 'Wing vapour',
  'sea-refl': 'Sea and wet-ground reflections',
  exposure: 'Eye adaptation',
  ao: 'Ambient occlusion',
  bloom: 'Glow',
  cockpit: 'Cockpit',
  composite: 'Tone mapping and final picture',
  other: 'Other',
};

/**
 * Budget in milliseconds per section for the plan's reference case: M2 Max, 4K output, Best tier, 60 fps (16.7 ms).
 * These are targets to measure against, not measurements. The plan's terrain, trees/towns, aircraft and sea lines are
 * one "world" pass here because three draws them in one render call.
 */
export const PERF_BUDGET_MS: Record<PerfSection, number> = {
  'scenery-compute': 0.5,
  'horizon-shadow': 0.3,
  'env-probe': 0.3,
  clouds: 2.5,
  shadows: 1.2,
  world: 7.7,
  air: 0.8,
  taa: 0.5,
  flames: 0.4,
  vapour: 0.4,
  'sea-refl': 0.3,
  exposure: 0.1,
  ao: 0.8,
  bloom: 0.4,
  cockpit: 0.7,
  composite: 0.2,
  other: 0.3,
};

/** The whole-frame target the budgets add up to (60 fps). */
export const PERF_FRAME_TARGET_MS = 1000 / 60;

export type BudgetState = 'ok' | 'near' | 'over';

/** Within 80% of budget is fine, up to 100% is close, beyond is over. */
export function budgetState(ms: number, budgetMs: number): BudgetState {
  if (!(budgetMs > 0)) return 'ok';
  if (ms > budgetMs) return 'over';
  if (ms > budgetMs * 0.8) return 'near';
  return 'ok';
}

export function isPerfSection(s: string): s is PerfSection {
  return (PERF_SECTIONS as readonly string[]).includes(s);
}

/** A ring of the last N frame times, with mean, percentile and worst. */
export class FrameTimes {
  private readonly buf: Float64Array;
  private n = 0;
  private head = 0;

  constructor(readonly capacity = 240) {
    this.buf = new Float64Array(capacity);
  }

  push(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.buf[this.head] = ms;
    this.head = (this.head + 1) % this.capacity;
    if (this.n < this.capacity) this.n++;
  }

  get count(): number {
    return this.n;
  }

  /** Oldest first. */
  values(): number[] {
    const out: number[] = [];
    const start = this.n < this.capacity ? 0 : this.head;
    for (let i = 0; i < this.n; i++) out.push(this.buf[(start + i) % this.capacity]!);
    return out;
  }

  mean(): number {
    if (this.n === 0) return 0;
    let s = 0;
    for (let i = 0; i < this.n; i++) s += this.buf[i]!;
    return s / this.n;
  }

  /** p in 0..100, nearest-rank. */
  percentile(p: number): number {
    if (this.n === 0) return 0;
    const v = this.values().sort((a, b) => a - b);
    const rank = Math.min(v.length - 1, Math.max(0, Math.ceil((p / 100) * v.length) - 1));
    return v[rank]!;
  }

  worst(): number {
    let w = 0;
    for (let i = 0; i < this.n; i++) w = Math.max(w, this.buf[i]!);
    return w;
  }

  clear(): void {
    this.n = 0;
    this.head = 0;
  }
}

/**
 * Smoothed GPU milliseconds per section. `addFrame` takes one frame's measured totals (sections missing from a frame
 * count as zero for that frame, so a pass that stops running fades out).
 */
export class SectionTimes {
  private readonly avg = new Map<PerfSection, number>();
  private frames = 0;

  constructor(private readonly smoothing = 0.1) {}

  addFrame(totals: ReadonlyMap<PerfSection, number>): void {
    this.frames++;
    const a = this.frames === 1 ? 1 : this.smoothing;
    const keys = new Set<PerfSection>([...this.avg.keys(), ...totals.keys()]);
    for (const k of keys) {
      const prev = this.avg.get(k) ?? 0;
      this.avg.set(k, prev + ((totals.get(k) ?? 0) - prev) * a);
    }
  }

  get framesMeasured(): number {
    return this.frames;
  }

  /** Smoothed ms per section, in drawing order, only sections seen so far. */
  snapshot(): { section: PerfSection; ms: number; budgetMs: number; state: BudgetState }[] {
    return PERF_SECTIONS.filter((s) => this.avg.has(s)).map((s) => {
      const ms = this.avg.get(s)!;
      return { section: s, ms, budgetMs: PERF_BUDGET_MS[s], state: budgetState(ms, PERF_BUDGET_MS[s]) };
    });
  }

  totalMs(): number {
    let t = 0;
    for (const v of this.avg.values()) t += v;
    return t;
  }
}

/**
 * Adds up timestamp pairs (start, end in nanoseconds) by section, counting each pass only from where the previous pass
 * ended (passes sorted by end time). On Apple GPUs a pass's start stamp can be taken early (before earlier passes in the
 * same command buffer finished), which made plain end - start add up to many times the frame on the M2 Max (2026-12-13
 * run). Pairs with an end before the start are skipped.
 */
export function sumSections(records: readonly (readonly [offset: number, section: PerfSection])[], times: ArrayLike<bigint>): Map<PerfSection, number> {
  const pairs: { start: bigint; end: bigint; section: PerfSection }[] = [];
  for (const [offset, section] of records) {
    const start = times[offset];
    const end = times[offset + 1];
    if (start === undefined || end === undefined || end < start) continue;
    pairs.push({ start, end, section });
  }
  pairs.sort((x, y) => (x.end < y.end ? -1 : x.end > y.end ? 1 : 0));
  const out = new Map<PerfSection, number>();
  let prevEnd = 0n;
  for (const p of pairs) {
    const from = p.start > prevEnd ? p.start : prevEnd;
    const ns = p.end > from ? p.end - from : 0n;
    out.set(p.section, (out.get(p.section) ?? 0) + Number(ns) / 1e6);
    prevEnd = p.end;
  }
  return out;
}
