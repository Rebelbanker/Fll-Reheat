import type { Vec3 } from '../sim';

// Things heard from afar: when a sound made somewhere reaches ears that may be moving faster than it, how loud it still is, and what the air has
// left of it. The bangs themselves are made here too, from noise (no recordings).

const SOUND_MS = 335;
/** Nobody waits longer than this for a bang (s). */
const LONGEST_S = 40;
/** The loudness that plays at full level, peak decibels, and how much closer loud and quiet are brought. */
const FULL_SCALE_DB = 156;
const ADAPTATION = 0.5;
/** Peak loudness 1 m away. */
const SOURCE_DB = { gun: 183, rocket: 178, naval: 204 } as const;

export interface Ears {
  pos: Vec3;
  vel: Vec3;
  /** Which way the right ear points, east, north, up. */
  right: Vec3;
}

/** How long a sound made at `from` takes to reach the ears, s; null when they outrun it. */
export function arrivalS(from: Vec3, ears: Pick<Ears, 'pos' | 'vel'>): number | null {
  const d = { x: ears.pos.x - from.x, y: ears.pos.y - from.y, z: ears.pos.z - from.z };
  const v = ears.vel;
  // |d + v t| = c t
  const a = SOUND_MS * SOUND_MS - (v.x * v.x + v.y * v.y + v.z * v.z);
  const b = d.x * v.x + d.y * v.y + d.z * v.z;
  const c = d.x * d.x + d.y * d.y + d.z * d.z;
  if (Math.abs(a) < 1) return b < 0 ? -c / (2 * b) : null;
  const root = b * b + a * c;
  if (root < 0) return null;
  const s = Math.sqrt(root);
  // Ears faster than sound meet only what is ahead of them.
  return a > 0 || b < 0 ? (b + s) / a : null;
}

export interface Heard {
  delayS: number;
  gain: number;
  /** What the air lets through, Hz. */
  cutoffHz: number;
  pan: number;
  distanceM: number;
}

/** A sound of `sourceDb` (peak, 1 m away) as it reaches the ears; null when it never does, or too faint to matter. */
export function hear(from: Vec3, sourceDb: number, ears: Ears): Heard | null {
  const delayS = arrivalS(from, ears);
  if (delayS === null || delayS > LONGEST_S) return null;
  const at = { x: ears.pos.x + ears.vel.x * delayS, y: ears.pos.y + ears.vel.y * delayS, z: ears.pos.z + ears.vel.z * delayS };
  const to = { x: from.x - at.x, y: from.y - at.y, z: from.z - at.z };
  const distanceM = Math.max(Math.hypot(to.x, to.y, to.z), 10);
  const db = sourceDb - 20 * Math.log10(distanceM) - distanceM / 1000;
  const gain = 10 ** ((Math.min(db - FULL_SCALE_DB, 0) * (1 - ADAPTATION)) / 20);
  if (gain < 0.02) return null;
  const side = (to.x * ears.right.x + to.y * ears.right.y + to.z * ears.right.z) / distanceM;
  return { delayS, gain, cutoffHz: Math.min(16000, 3800 * (1000 / distanceM) ** 0.65), pan: Math.max(-0.85, Math.min(0.85, side)), distanceM };
}

/** Peak loudness 1 m away of an explosion as strong as `kg` of TNT. */
export const blastDb = (kg: number): number => 192 + (20 / 3) * Math.log10(Math.max(kg, 0.1));

const RATE = 24000;

function buffer(ctx: BaseAudioContext, seconds: number, fill: (out: Float32Array) => void): AudioBuffer {
  const b = ctx.createBuffer(1, Math.round(seconds * RATE), RATE);
  const d = b.getChannelData(0);
  fill(d);
  let peak = 1e-6;
  for (const x of d) peak = Math.max(peak, Math.abs(x));
  for (let i = 0; i < d.length; i++) d[i]! /= peak;
  return b;
}

/** An explosion: the shock (up hard, then a longer pull the other way), the fireball's roar, and the ground and hills answering for seconds. */
function blast(ctx: BaseAudioContext): AudioBuffer {
  return buffer(ctx, 5, (d) => {
    const answers = Array.from({ length: 7 }, () => ({ at: 0.12 + Math.random() ** 1.5 * 2.6, size: Math.random() }));
    let body = 0;
    let rumble = 0;
    let deep = 0;
    for (let i = 0; i < d.length; i++) {
      const t = i / RATE;
      const white = Math.random() * 2 - 1;
      const u = t / 0.022;
      const shock = (1 - u) * Math.exp(-1.1 * u);
      // The roar starts bright and goes dull as the fireball slows.
      body += (0.5 * Math.exp(-t * 9) + 0.05) * (white - body);
      rumble += 0.022 * (white - rumble);
      deep += 0.02 * (rumble - deep);
      let echo = 0.5 * Math.exp(-t * 1.3);
      for (const a of answers) if (t > a.at) echo += 0.55 * a.size * (1 - Math.exp(-(t - a.at) * 30)) * Math.exp(-(t - a.at) * 3) * Math.exp(-a.at * 0.7);
      const fade = Math.min(1, (5 - t) * 2);
      d[i] = (shock * 1.15 + body * 1.5 * Math.exp(-t * 5.5) * Math.min(1, t * 200) + (rumble * 1.6 + deep * 5) * echo * Math.min(1, t * 12)) * fade;
    }
  });
}

/** One round leaving a gun: a hard crack and a short thud. */
function shot(ctx: BaseAudioContext): AudioBuffer {
  return buffer(ctx, 0.5, (d) => {
    let low = 0;
    for (let i = 0; i < d.length; i++) {
      const t = i / RATE;
      const white = Math.random() * 2 - 1;
      const u = t / 0.0035;
      low += 0.12 * (white - low);
      d[i] = (1 - u) * Math.exp(-0.9 * u) + white * 0.45 * Math.exp(-t * 90) + low * 1.4 * Math.exp(-t * 14);
    }
  });
}

/** A rocket motor: it lights with a crack, tears at the air and goes away. */
function rocket(ctx: BaseAudioContext): AudioBuffer {
  return buffer(ctx, 4, (d) => {
    let mid = 0;
    let low = 0;
    let rough = 0;
    for (let i = 0; i < d.length; i++) {
      const t = i / RATE;
      const white = Math.random() * 2 - 1;
      mid += (0.1 + 0.5 * Math.exp(-t * 1.6)) * (white - mid);
      low += 0.03 * (white - low);
      if (i % 64 === 0) rough += 0.25 * (Math.random() - rough);
      const away = Math.min(1, t * 40) * Math.exp(-t * 1.15) * Math.min(1, (4 - t) * 3);
      d[i] = (mid * (0.45 + 1.1 * rough) + low * 1.8) * away + white * 0.5 * Math.exp(-t * 60);
    }
  });
}

export class WorldSound {
  private readonly blasts: AudioBuffer[];
  private readonly shots: AudioBuffer;
  readonly rockets: AudioBuffer;
  private turn = 0;
  ears: Ears = { pos: { x: 0, y: 0, z: 0 }, vel: { x: 0, y: 0, z: 0 }, right: { x: 1, y: 0, z: 0 } };
  /** How many times faster than real the game runs: sound then needs less of our time. */
  warp = 1;
  /** In the cockpit the ear gets no help with faint sounds: what is half as loud is half as loud. */
  inCockpit = false;

  constructor(private readonly ctx: BaseAudioContext, private readonly out: () => AudioNode) {
    this.blasts = [blast(ctx), blast(ctx), blast(ctx)];
    this.shots = shot(ctx);
    this.rockets = rocket(ctx);
  }

  explosion(from: Vec3, kg: number): void {
    const h = hear(from, blastDb(kg), this.ears);
    // A big charge booms deeper, by the cube root of its size.
    if (h) this.play(this.blasts[this.turn++ % this.blasts.length]!, h, Math.max(0.6, Math.min(2.2, (200 / Math.max(kg, 0.1)) ** (1 / 6))));
  }

  /** An explosion so close that there is no waiting for it. */
  explosionHere(out: AudioNode, volume: number, rate = 0.8): void {
    this.start(this.blasts[this.turn++ % this.blasts.length]!, 0, volume, 9000, 0, rate, out);
  }

  motor(from: Vec3, big: boolean): void {
    const h = hear(from, SOURCE_DB.rocket + (big ? 8 : 0), this.ears);
    if (h) this.play(this.rockets, h, big ? 0.62 : 1);
  }

  /** A burst of `rounds` in `durS` seconds from an aircraft's gun. */
  burst(from: Vec3, durS: number, rounds: number): void {
    const h = hear(from, SOURCE_DB.gun, this.ears);
    if (!h) return;
    for (let i = 0; i < rounds; i++) this.play(this.shots, { ...h, delayS: h.delayS + (i * durS) / rounds, gain: h.gain * (0.75 + 0.25 * Math.random()) * 0.6 }, 1.25);
  }

  /** One round from a gun on a ship or on the ground. */
  round(from: Vec3, caliberMm: number): void {
    const h = hear(from, SOURCE_DB.naval + 20 * Math.log10(caliberMm / 100), this.ears);
    if (h) this.play(this.shots, h, Math.max(0.35, Math.min(1.4, (30 / caliberMm) ** 0.5)));
  }

  private play(buf: AudioBuffer, h: Heard, rate: number): void {
    this.start(buf, h.delayS / Math.max(this.warp, 1), this.inCockpit ? h.gain * h.gain : h.gain, h.cutoffHz, h.pan, rate, this.out());
  }

  private start(buf: AudioBuffer, delayS: number, gain: number, cutoffHz: number, pan: number, rate: number, out: AudioNode): void {
    const { ctx } = this;
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = rate;
    const air = ctx.createBiquadFilter();
    air.type = 'lowpass';
    air.Q.value = -4;
    air.frequency.value = cutoffHz;
    const g = ctx.createGain();
    g.gain.value = gain;
    const side = ctx.createStereoPanner();
    side.pan.value = pan;
    src.connect(air).connect(g).connect(side).connect(out);
    src.start(ctx.currentTime + delayS);
    src.onended = () => side.disconnect();
  }
}
