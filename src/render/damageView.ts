import { Vector3 } from 'three';
import { emitsFrom, partLevel, type DamagePart, type DamageSpec, type DamageState } from '../sim';

// What damage looks like (build D1). A hurt part gives off something that depends on how hurt it is: a thin grey wisp when lightly hurt, a thick
// dark trail when badly hurt or destroyed, flames with black smoke when burning, white vapour from a holed tank. The puffs are laid in the
// air where the part was, so a moving aircraft draws a trail. Explosions are several fireballs one after another, a ring, a smoke column and
// dark debris puffs flung out; a hit is a flash and a few sparks. Nothing here decides anything: src/sim/combat does.

export interface Emitters {
  smoke(p: Vector3, nowS: number, lifeS: number, size: number, shade: number): void;
  /** White vapour: drawn under the smoke, so black smoke on top of it stays black. */
  vapour(p: Vector3, nowS: number, lifeS: number, size: number, shade: number): void;
  glow(p: Vector3, nowS: number, lifeS: number, size: number, intensity: number): void;
}

interface Style { every: number; life: number; size: number; shade: number; gap: number }

/** How a level of damage looks: seconds between puffs, and each puff's life, size and shade (0 black, 1 white). Estimated by eye. */
const SMOKE: Record<string, Style> = {
  light: { every: 0.15, life: 5, size: 3.4, shade: 0.55, gap: 0.9 },
  heavy: { every: 0.08, life: 10, size: 6, shade: 0.1, gap: 0.7 },
  destroyed: { every: 0.08, life: 11, size: 7, shade: 0.06, gap: 0.7 },
};
const VAPOUR: Style = { every: 0.08, life: 6, size: 3, shade: 0.95, gap: 1 };
const FIRE: Style = { every: 0.04, life: 12, size: 10, shade: 0.08, gap: 0.5 };

const rnd = (a: number, b: number): number => a + (b - a) * Math.random();

export class DamageView {
  private readonly tmp = new Vector3();
  private readonly mid = new Vector3();
  /** Where each hurt part last gave something off, and when: the trail is laid along the line between there and where it is now. */
  private readonly trails = new Map<string, { t: number; p: Vector3 }>();

  /** Fires are drawn as strips (airFires.ts), not with puffs. */
  strips = false;

  constructor(private readonly em: Emitters) {}

  /**
   * Smoke, fire and vapour for every hurt part of one aircraft. `owner` keys the trails; `anchor` puts a part's give-off point in the world.
   * An aircraft at 200 m/s moves 20 m between two frames, more than a puff is wide, so the puffs are laid along the path it took (as the
   * missile trails are) and the trail is a line, not a string of beads. (The sim says what each part is doing; this only draws it.)
   */
  emitParts(owner: string, spec: DamageSpec, st: DamageState, anchor: (p: DamagePart, out: Vector3) => Vector3, nowS: number): void {
    for (const part of spec.parts) {
      const level = partLevel(st, part.id);
      const what = emitsFrom(part, level);
      if (what === 'none' || (what === 'fire' && this.strips)) continue;
      const key = `${owner}:${part.id}`;
      const style = what === 'fire' ? FIRE : what === 'vapour' ? VAPOUR : SMOKE[level === 'ok' ? 'light' : level]!;
      const p = anchor(part, this.tmp);
      const tr = this.trails.get(key);
      if (!tr) {
        this.trails.set(key, { t: nowS, p: p.clone() });
        this.puff(what, style, p, nowS);
        continue;
      }
      const dt = nowS - tr.t;
      if (dt <= 0) continue;
      const dist = tr.p.distanceTo(p);
      const spacing = Math.max(2, style.size * style.gap);
      if (dist < spacing && dt < style.every) continue;
      if (dist > 800) {
        // It jumped (a restart): begin again here.
        tr.p.copy(p);
        tr.t = nowS;
        this.puff(what, style, p, nowS);
        continue;
      }
      const n = Math.min(60, Math.max(1, Math.floor(dist / spacing)));
      for (let i = 1; i <= n; i++) {
        const f = i / n;
        this.puff(what, style, this.mid.lerpVectors(tr.p, p, f), tr.t + f * dt);
      }
      tr.p.copy(p);
      tr.t = nowS;
    }
  }

  private puff(what: 'smoke' | 'fire' | 'vapour', style: Style, at: Vector3, t: number): void {
    if (what === 'fire') this.em.glow(at, t, 0.35, rnd(5, 9), 0.3 + 0.7 * Math.random());
    if (what === 'vapour') this.em.vapour(at, t, style.life, style.size * rnd(0.8, 1.2), style.shade);
    else this.em.smoke(at, t, style.life, style.size * rnd(0.8, 1.2), style.shade);
  }

  /** The trails are kept by part; forget an aircraft's when it is gone. */
  forget(owner: string): void {
    for (const k of this.trails.keys()) if (k.startsWith(`${owner}:`)) this.trails.delete(k);
  }

  /** A round hits: a flash and sparks; a bigger flash when a part is destroyed, and flames if it caught fire. */
  hit(p: Vector3, nowS: number, strength: number, destroyed: boolean, fire: boolean): void {
    const s = Math.max(0.3, Math.min(1.5, strength));
    this.em.glow(p, nowS, 0.12, 2.5 * s + 1, 1);
    for (let i = 0; i < 3; i++) {
      this.tmp.set(p.x + rnd(-1, 1), p.y + rnd(-1, 1), p.z + rnd(-1, 1));
      this.em.glow(this.tmp, nowS + i * 0.02, 0.1, 1.2, 0.9);
    }
    this.em.smoke(p, nowS, 2.5, 3 * s + 1, 0.2);
    if (destroyed) {
      this.em.glow(p, nowS, 0.3, 6 * s + 3, 0.8);
      for (let i = 0; i < 4; i++) this.em.smoke(this.tmp.set(p.x + rnd(-2, 2), p.y + rnd(-2, 2), p.z + rnd(-2, 2)), nowS + i * 0.05, 6, 5, 0.1);
    }
    if (fire) for (let i = 0; i < 3; i++) this.em.glow(this.tmp.set(p.x + rnd(-1.5, 1.5), p.y + rnd(-1.5, 1.5), p.z + rnd(-1.5, 1.5)), nowS + i * 0.05, 0.5, 5, Math.random());
  }

  /**
   * An aircraft blows up: a white-hot flash, then a lumpy fireball made of many flames growing over the next half second, black smoke boiling
   * out around it, dark debris flung in every direction (each piece a short streak of puffs, with a spark at its head), a flat ring pushed
   * out, and a column of smoke to follow it down. `scale` is about the size of the aircraft in metres. Many small puffs, not a few big ones,
   * so that it does not look like a ball.
   */
  explosion(p: Vector3, nowS: number, scale: number): void {
    const R = scale;
    const around = (r: number, out: Vector3): Vector3 => {
      // A random point inside a ball of radius r.
      let x = 0, y = 0, z = 0;
      do { x = rnd(-1, 1); y = rnd(-1, 1); z = rnd(-1, 1); } while (x * x + y * y + z * z > 1);
      return out.set(p.x + x * r, p.y + y * r, p.z + z * r);
    };
    this.em.glow(p, nowS, 0.18, R * 1.3, 1);
    // The fireball: flames born over the first third of a second, each a different size and heat, the biggest in the middle.
    for (let k = 0; k < 22; k++) {
      const q = around(R * 0.55, this.tmp);
      const born = nowS + rnd(0, 0.35);
      this.em.glow(q, born, rnd(0.5, 1.1), R * rnd(0.25, 0.6), rnd(0.35, 1));
    }
    // Black smoke boiling out around it, and rolling on afterwards.
    for (let k = 0; k < 18; k++) {
      const q = around(R * 0.8, this.tmp);
      this.em.smoke(q, nowS + rnd(0.05, 0.7), rnd(8, 14), R * rnd(0.3, 0.7), rnd(0.03, 0.2));
    }
    // A flat ring.
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2 + rnd(-0.1, 0.1);
      this.tmp.set(p.x + Math.cos(a) * R * 1.0, p.y + rnd(-0.1, 0.1) * R, p.z + Math.sin(a) * R * 1.0);
      this.em.glow(this.tmp, nowS + 0.15, 0.45, R * 0.3, 0.5);
      this.em.smoke(this.tmp, nowS + 0.2, 8, R * 0.45, 0.25);
    }
    // Debris: each piece goes out on its own line, leaving a streak of small smoke puffs, with a spark at the head that burns out.
    for (let k = 0; k < 26; k++) {
      const dir = new Vector3(rnd(-1, 1), rnd(-0.5, 1), rnd(-1, 1)).normalize();
      const speed = rnd(30, 90);
      for (let j = 1; j <= 7; j++) {
        const t = j * 0.1 * rnd(0.9, 1.1);
        this.tmp.set(p.x + dir.x * speed * t, p.y + dir.y * speed * t - 4.9 * t * t, p.z + dir.z * speed * t);
        this.em.smoke(this.tmp, nowS + t, rnd(3, 6), rnd(1.5, 3), 0.05 + 0.15 * Math.random());
        if (j % 2 === 0) this.em.glow(this.tmp, nowS + t, 0.2, rnd(1.5, 3), rnd(0.4, 1));
      }
    }
    // The smoke column.
    for (let k = 0; k < 14; k++) {
      this.tmp.set(p.x + rnd(-0.3, 0.3) * R, p.y + k * R * 0.25, p.z + rnd(-0.3, 0.3) * R);
      this.em.smoke(this.tmp, nowS + 0.3 + k * 0.1, 14, R * rnd(0.7, 1.2), 0.1 + 0.1 * Math.random());
    }
  }
}
