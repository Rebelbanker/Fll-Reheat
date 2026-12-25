// Pure, deterministic sortie telemetry tape recorder & interpolated playback sampler for the Post-Sortie Tacview Replay.
// Zero DOM, zero Three.js, zero wall-clock or Math.random calls.

export interface TacviewCraftSample {
  x: number;
  y: number;
  /** Altitude MSL (m). */
  z: number;
  /** Heading clockwise from North (rad). */
  hdgRad: number;
  speedKt: number;
  alive: boolean;
}

export interface TacviewAirSample {
  id: string;
  team: 'blue' | 'red';
  name: string;
  x: number;
  y: number;
  z: number;
  hdgRad: number;
  down: boolean;
}

export interface TacviewMissileSample {
  id: string;
  team: 'blue' | 'red';
  kind: 'aam' | 'ashm' | 'sam' | 'bomb';
  x: number;
  y: number;
  z: number;
}

export interface TacviewGroundManifestItem {
  uid: string;
  kind: string;
  name: string;
  x: number;
  y: number;
  /** Optional SAM threat ring radius (m) for map overlay. */
  samRangeM?: number;
}

export interface TacviewGroundDelta {
  uid: string;
  x: number;
  y: number;
  destroyed: boolean;
  burning: boolean;
}

export type TacviewFlashKind = 'explosion' | 'kill' | 'sam' | 'ciws' | 'chaff' | 'flare';

export interface TacviewFlash {
  t: number;
  x: number;
  y: number;
  kind: TacviewFlashKind;
  label?: string;
}

export interface TacviewFrame {
  t: number;
  player: TacviewCraftSample;
  wingman: TacviewCraftSample | null;
  air: TacviewAirSample[];
  missiles: TacviewMissileSample[];
  ground: TacviewGroundDelta[];
}

export interface TacviewBounds {
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
}

export interface TacviewTape {
  durationS: number;
  missionTitle: string;
  aircraftName: string;
  groundManifest: TacviewGroundManifestItem[];
  frames: TacviewFrame[];
  flashes: TacviewFlash[];
  bounds: TacviewBounds;
  maxAltFt: number;
  maxSpeedKt: number;
}

export interface TacviewSampleInput {
  t: number;
  player: TacviewCraftSample;
  wingman?: TacviewCraftSample | null;
  air?: ReadonlyArray<TacviewAirSample>;
  missiles?: ReadonlyArray<TacviewMissileSample>;
  ground?: ReadonlyArray<TacviewGroundDelta>;
  /** Force recording even if within sampleIntervalS (used at sortie start & termination). */
  force?: boolean;
}

export interface InterpolatedTacviewState {
  t: number;
  player: TacviewCraftSample;
  wingman: TacviewCraftSample | null;
  air: TacviewAirSample[];
  missiles: TacviewMissileSample[];
  ground: Array<TacviewGroundManifestItem & { destroyed: boolean; burning: boolean }>;
  activeFlashes: Array<TacviewFlash & { ageS: number }>;
  /** Index of the last frame at or before `t` (for efficient path slicing). */
  frameIndex: number;
}

const MAX_FRAMES = 720;
const MAX_FLASHES = 400;
const M_TO_FT = 3.28084;

function lerp(a: number, b: number, k: number): number {
  return a + (b - a) * k;
}

function lerpAngle(a: number, b: number, k: number): number {
  let d = ((b - a + Math.PI) % (Math.PI * 2)) - Math.PI;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * k;
}

/** Deterministic lightweight sortie telemetry recorder (~1 Hz default cadence, bounded memory). */
export class TacviewRecorder {
  private readonly frames: TacviewFrame[] = [];
  private readonly flashes: TacviewFlash[] = [];
  private readonly groundManifest: TacviewGroundManifestItem[] = [];
  private readonly manifestIds = new Set<string>();
  private lastSampleAt = -1e9;
  private sampleIntervalS: number;

  constructor(
    private readonly missionTitle: string,
    private readonly aircraftName: string,
    initialGround: ReadonlyArray<TacviewGroundManifestItem> = [],
    sampleIntervalS = 1.0,
  ) {
    this.sampleIntervalS = Math.max(0.25, sampleIntervalS);
    for (const g of initialGround) {
      this.registerGround(g);
    }
  }

  registerGround(item: TacviewGroundManifestItem): void {
    if (this.manifestIds.has(item.uid)) return;
    this.manifestIds.add(item.uid);
    this.groundManifest.push({ ...item });
  }

  recordFlash(flash: TacviewFlash): void {
    if (this.flashes.length >= MAX_FLASHES) return;
    this.flashes.push({
      t: Math.max(0, flash.t),
      x: flash.x,
      y: flash.y,
      kind: flash.kind,
      label: flash.label,
    });
  }

  sample(input: TacviewSampleInput): void {
    const t = Math.max(0, input.t);
    if (!input.force && this.frames.length > 0 && t - this.lastSampleAt < this.sampleIntervalS) {
      return;
    }
    this.lastSampleAt = t;

    const frame: TacviewFrame = {
      t,
      player: { ...input.player },
      wingman: input.wingman ? { ...input.wingman } : null,
      air: input.air ? input.air.map((a) => ({ ...a })) : [],
      missiles: input.missiles ? input.missiles.map((m) => ({ ...m })) : [],
      ground: input.ground ? input.ground.map((g) => ({ ...g })) : [],
    };
    this.frames.push(frame);

    // Keep memory tightly bounded on marathon sorties by thinning older frames 2:1 when hitting cap.
    if (this.frames.length > MAX_FRAMES) {
      const keep: TacviewFrame[] = [];
      for (let i = 0; i < this.frames.length; i++) {
        if (i === 0 || i === this.frames.length - 1 || i % 2 === 0) {
          keep.push(this.frames[i]!);
        }
      }
      this.frames.length = 0;
      this.frames.push(...keep);
      this.sampleIntervalS = Math.min(4.0, this.sampleIntervalS * 1.5);
    }
  }

  get frameCount(): number {
    return this.frames.length;
  }

  /** `shows` leaves out ground units the replay must not give away. */
  finalize(durationS: number, shows: (uid: string) => boolean = () => true): TacviewTape {
    const manifest = this.groundManifest.filter((g) => shows(g.uid));
    const dur = Math.max(durationS, this.frames.length > 0 ? this.frames[this.frames.length - 1]!.t : 0, 1);
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    let maxAltFt = 1000;
    let maxSpeedKt = 250;

    const expand = (x: number, y: number) => {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
    };

    for (const f of this.frames) {
      expand(f.player.x, f.player.y);
      maxAltFt = Math.max(maxAltFt, f.player.z * M_TO_FT);
      maxSpeedKt = Math.max(maxSpeedKt, f.player.speedKt);
      if (f.wingman) expand(f.wingman.x, f.wingman.y);
      for (const m of f.missiles) expand(m.x, m.y);
    }
    for (const fl of this.flashes) {
      expand(fl.x, fl.y);
    }
    // Include ground/naval units within 140 km of the action so nearby warships/SAMs frame nicely without blowing out the map
    if (Number.isFinite(minX)) {
      const cx = (minX + maxX) * 0.5;
      const cy = (minY + maxY) * 0.5;
      const diag = Math.hypot(maxX - minX, maxY - minY);
      const reach = Math.max(90_000, diag * 0.85);
      for (const g of manifest) {
        if (Math.hypot(g.x - cx, g.y - cy) <= reach) {
          expand(g.x, g.y);
        }
      }
    } else {
      // Fallback around Keflavík if no samples were captured
      minX = -25_000;
      maxX = 65_000;
      minY = -25_000;
      maxY = 45_000;
    }

    // Ensure a minimum tactical window of 24 km across so short sorties stay legible
    const spanX = maxX - minX;
    const spanY = maxY - minY;
    const padX = Math.max(12_000, spanX * 0.16);
    const padY = Math.max(12_000, spanY * 0.16);

    return {
      durationS: dur,
      missionTitle: this.missionTitle,
      aircraftName: this.aircraftName,
      groundManifest: manifest.map((g) => ({ ...g })),
      frames: this.frames.map((f) => ({
        ...f,
        player: { ...f.player },
        wingman: f.wingman ? { ...f.wingman } : null,
        air: f.air.map((a) => ({ ...a })),
        missiles: f.missiles.map((m) => ({ ...m })),
        ground: f.ground.map((g) => ({ ...g })),
      })),
      flashes: this.flashes.map((fl) => ({ ...fl })),
      bounds: {
        minX: minX - padX,
        maxX: maxX + padX,
        minY: minY - padY,
        maxY: maxY + padY,
      },
      maxAltFt: Math.ceil(maxAltFt / 500) * 500,
      maxSpeedKt: Math.ceil(maxSpeedKt / 50) * 50,
    };
  }
}

function interpCraft(a: TacviewCraftSample, b: TacviewCraftSample, k: number): TacviewCraftSample {
  return {
    x: lerp(a.x, b.x, k),
    y: lerp(a.y, b.y, k),
    z: lerp(a.z, b.z, k),
    hdgRad: lerpAngle(a.hdgRad, b.hdgRad, k),
    speedKt: lerp(a.speedKt, b.speedKt, k),
    alive: k < 0.99 ? a.alive : b.alive,
  };
}

/** Smoothly interpolate a recorded TacviewTape at any playback timestamp `timeS`. */
export function sampleTapeAt(tape: TacviewTape, timeS: number): InterpolatedTacviewState {
  const frames = tape.frames;
  if (frames.length === 0) {
    return {
      t: Math.max(0, timeS),
      player: { x: 0, y: 0, z: 50, hdgRad: 0, speedKt: 0, alive: true },
      wingman: null,
      air: [],
      missiles: [],
      ground: tape.groundManifest.map((g) => ({ ...g, destroyed: false, burning: false })),
      activeFlashes: [],
      frameIndex: 0,
    };
  }

  const clampedT = Math.max(frames[0]!.t, Math.min(tape.durationS, timeS));

  // Binary search for the last frame with frame.t <= clampedT
  let lo = 0;
  let hi = frames.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (frames[mid]!.t <= clampedT) lo = mid;
    else hi = mid - 1;
  }
  const f0 = frames[lo]!;
  const f1 = frames[Math.min(frames.length - 1, lo + 1)]!;
  const dt = f1.t - f0.t;
  const k = dt > 1e-4 ? Math.max(0, Math.min(1, (clampedT - f0.t) / dt)) : 0;

  const player = interpCraft(f0.player, f1.player, k);
  const wingman = f0.wingman && f1.wingman
    ? interpCraft(f0.wingman, f1.wingman, k)
    : f0.wingman
      ? { ...f0.wingman }
      : null;

  const airMap1 = new Map<string, TacviewAirSample>();
  for (const a of f1.air) airMap1.set(a.id, a);
  const air: TacviewAirSample[] = f0.air.map((a0) => {
    const a1 = airMap1.get(a0.id);
    if (!a1) return { ...a0 };
    return {
      ...a0,
      x: lerp(a0.x, a1.x, k),
      y: lerp(a0.y, a1.y, k),
      z: lerp(a0.z, a1.z, k),
      hdgRad: lerpAngle(a0.hdgRad, a1.hdgRad, k),
      down: k < 0.99 ? a0.down : a1.down,
    };
  });

  const mslMap1 = new Map<string, TacviewMissileSample>();
  for (const m of f1.missiles) mslMap1.set(m.id, m);
  const missiles: TacviewMissileSample[] = f0.missiles.map((m0) => {
    const m1 = mslMap1.get(m0.id);
    if (!m1) return { ...m0 };
    return {
      ...m0,
      x: lerp(m0.x, m1.x, k),
      y: lerp(m0.y, m1.y, k),
      z: lerp(m0.z, m1.z, k),
    };
  });

  const g0Map = new Map<string, TacviewGroundDelta>();
  for (const g of f0.ground) g0Map.set(g.uid, g);
  const g1Map = new Map<string, TacviewGroundDelta>();
  for (const g of f1.ground) g1Map.set(g.uid, g);

  const ground = tape.groundManifest.map((base) => {
    const d0 = g0Map.get(base.uid);
    const d1 = g1Map.get(base.uid);
    const x = d0 && d1 ? lerp(d0.x, d1.x, k) : d0 ? d0.x : base.x;
    const y = d0 && d1 ? lerp(d0.y, d1.y, k) : d0 ? d0.y : base.y;
    const destroyed = d0 ? (k >= 0.99 && d1 ? d1.destroyed : d0.destroyed) : false;
    const burning = d0 ? (k >= 0.99 && d1 ? d1.burning : d0.burning) : false;
    return { ...base, x, y, destroyed, burning };
  });

  const activeFlashes: Array<TacviewFlash & { ageS: number }> = [];
  for (const fl of tape.flashes) {
    const ageS = clampedT - fl.t;
    if (ageS >= 0 && ageS <= 6.0) {
      activeFlashes.push({ ...fl, ageS });
    }
  }

  return {
    t: clampedT,
    player,
    wingman,
    air,
    missiles,
    ground,
    activeFlashes,
    frameIndex: lo,
  };
}
