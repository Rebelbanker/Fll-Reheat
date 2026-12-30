import { Vector2, Vector4, type Vector3 } from 'three';
import { Break, Fn, If, Loop, abs, clamp, dot, exp, float, int, length, log2, max, min, mix, smoothstep, sqrt, uniform, uniformArray, vec2, vec3 } from 'three/tsl';
import { ANVIL_FROM, type StormCell, type WeatherSystem } from '../../sim';
import { tex3DSampleLod, type TslVal } from './noiseNodes';

// Storm cells on the graphics card: the nearest storms of the simulation (sim/storms.ts) as a few numbers each, the shape the cloud shader marches
// through (tower, anvil, rain or snow shaft), and the shadow each storm throws. The outline is the same as `towerRadius` and `stormCloudAt` there,
// so the cloud you see is the cloud that shakes the aircraft. No textures of its own: the lumps come from the cloud noise that is already bound.

export const MAX_STORMS = 10;
/** How far off storms are drawn. */
export const STORM_REACH_M = 130_000;
/** Only the nearest few throw a shadow on ground and sea. */
const SHADOW_STORMS = 5;

const mkArr = () => Array.from({ length: MAX_STORMS }, () => new Vector4());
const placeArr = mkArr();
const shapeArr = mkArr();
const lookArr = mkArr();
const shadeArr = Array.from({ length: SHADOW_STORMS * 3 }, () => new Vector4());

export const stormTsl = {
  count: uniform(0, 'int'),
  /** x, y: middle of the base from the camera, east and north; z: base height; w: top height. */
  place: uniformArray(placeArr, 'vec4'),
  /** x: tower radius, y: anvil radius, z, w: lean (metres per metre of height). */
  shape: uniformArray(shapeArr, 'vec4'),
  /** x: how solid it is (0 to 1), y: 1 for a thunderhead, z: offset into the noise, w: strength of its rain or snow. */
  look: uniformArray(lookArr, 'vec4'),
  // The shadows, worked out once a frame (setStormCells) because every ground, tree and sea pixel reads them.
  shadeCount: uniform(0, 'int'),
  /** Sun direction over its height: how far a shadow moves per metre of height. */
  slant: uniform(new Vector2()),
  /**
   * Three entries a storm. One array, because each array is a uniform buffer of its own and a shader may have only 12 of those.
   * 0: x, y where the shadow of the tower's foot falls at sea level, from the camera; z, w from there to the shadow of its top.
   * 1: x, y middle of the anvil's shadow; z 1 / tower radius; w 1 / anvil radius.
   * 2: x light the tower takes; y light the anvil takes; z top height; w 1 / length of the tower's shadow squared.
   */
  shade: uniformArray(shadeArr, 'vec4'),
};

/** Hands the storms round the camera to the shaders (`sun`: direction to it as east, north, up). Storms at the edge of the drawn set fade, so none pops in. */
export function setStormCells(system: WeatherSystem | null, camEast: number, camNorth: number, sun: Vector3): void {
  const cells = system ? system.storms.near(camEast, camNorth, STORM_REACH_M) : [];
  const next = cells[MAX_STORMS];
  const reach = next ? Math.hypot(next.eastM - camEast, next.northM - camNorth) : STORM_REACH_M;
  const n = Math.min(cells.length, MAX_STORMS);
  for (let i = 0; i < n; i++) {
    const c = cells[i]!;
    const e = c.eastM - camEast;
    const nn = c.northM - camNorth;
    const far = Math.min(1, Math.max(0, (reach - Math.hypot(e, nn)) / (reach * 0.12)));
    placeArr[i]!.set(e, nn, c.baseM, c.topM);
    shapeArr[i]!.set(c.radiusM, Math.max(c.anvilM, 1), c.leanE, c.leanN);
    lookArr[i]!.set(stormSolid(c) * far, c.kind === 'thunderhead' ? 1 : 0, noiseOffset(c), c.strength * Math.min(1, Math.max(0, (c.age - 0.12) / 0.2)) * far);
  }
  stormTsl.count.value = n;
  setStormShadows(n, sun);
}

function setStormShadows(n: number, sun: Vector3): void {
  const up = Math.max(sun.z, 0.05);
  const sx = sun.x / up;
  const sy = sun.y / up;
  stormTsl.slant.value.set(sx, sy);
  let k = 0;
  for (let i = 0; i < n && k < SHADOW_STORMS; i++) {
    const p = placeArr[i]!;
    const s = shapeArr[i]!;
    const l = lookArr[i]!;
    if (l.x < 0.02) continue;
    const h = p.w - p.z;
    const dx = (s.z - sx) * h;
    const dy = (s.w - sy) * h;
    shadeArr[k * 3]!.set(p.x - sx * p.z, p.y - sy * p.z, dx, dy);
    const lean = Math.max(Math.hypot(s.z, s.w), 1e-3);
    const at = p.z + h * 0.88;
    const out = s.y * 0.45 / lean;
    shadeArr[k * 3 + 1]!.set(p.x + s.z * (h * 0.88 + out) - sx * at, p.y + s.w * (h * 0.88 + out) - sy * at, 1 / s.x, 1 / s.y);
    const t = Math.min(1, Math.max(0, (s.y - 1500) / 3500));
    shadeArr[k * 3 + 2]!.set(0.94 * l.x, 0.5 * l.x * t * t * (3 - 2 * t), p.w, 1 / Math.max(dx * dx + dy * dy, 1));
    k++;
  }
  stormTsl.shadeCount.value = k;
}

/** The same fade as in `stormCloudAt`. */
function stormSolid(c: StormCell): number {
  const t = Math.min(1, Math.max(0, (c.strength - 0.02) / 0.28));
  return t * t * (3 - 2 * t);
}

function noiseOffset(c: StormCell): number {
  let h = 0;
  for (let i = 0; i < c.id.length; i++) h = (Math.imul(h, 31) + c.id.charCodeAt(i)) | 0;
  return ((h >>> 0) % 997) / 997;
}

/** `towerRadius` in sim/storms.ts. */
export const stormTowerRadiusNode = (h: TslVal): TslVal =>
  mix(1.0, 0.68, smoothstep(0.0, 0.55, h)).mul(float(1.0).sub(smoothstep(0.86, 1.0, h).mul(0.35)));

/** Share of direct sunlight that gets past the storms to a point (from the camera, east and north; and its height). */
export const stormSunVisNode = Fn(([relEn, worldZ]: [TslVal, TslVal]) => {
  const vis = float(1.0).toVar();
  // Slid down the sun's ray to sea level, where the shadows lie.
  const g = relEn.sub(stormTsl.slant.mul(worldZ)).toVar();
  Loop(SHADOW_STORMS, ({ i }) => {
    const k = int(i);
    If(k.greaterThanEqual(stormTsl.shadeCount), () => {
      Break();
    });
    const line = stormTsl.shade.element(k.mul(3));
    const size = stormTsl.shade.element(k.mul(3).add(1));
    const force = stormTsl.shade.element(k.mul(3).add(2));
    const o = g.sub(line.xy);
    const q = length(o.sub(line.zw.mul(clamp(dot(o, line.zw).mul(force.w), 0.0, 1.0)))).mul(size.z);
    const qa = length(g.sub(size.xy)).mul(size.w);
    // The anvil is thin: it takes about half of the light.
    const dark = max(float(1.0).sub(smoothstep(0.62, 1.12, q)).mul(force.x), float(1.0).sub(smoothstep(0.55, 1.0, qa)).mul(force.y));
    vis.mulAssign(worldZ.lessThan(force.z).select(float(1.0).sub(dark), float(1.0)));
  });
  return vis;
});

export interface StormMarchInputs {
  /** The ray: unit direction as (east, north, up), camera height, blue noise 0 to 1. */
  d: TslVal;
  camAlt: TslVal;
  bn: TslVal;
  /** Steps a storm may take at most, and the looks towards the sun. */
  steps: TslVal;
  shape3D: Parameters<typeof tex3DSampleLod>[0];
  detail3D: Parameters<typeof tex3DSampleLod>[0];
  /** Size of one pixel at 1 m. */
  pixel: TslVal;
  time: TslVal;
  /** Lights a sample: (place from the camera, height, distance, optical depth to the sun, density, height share, crease shade, 1 for rain, 1 for a thunderhead) to a colour with the haze in front of it. */
  light: (relEn: TslVal, alt: TslVal, dist: TslVal, tau: TslVal, dens: TslVal, h: TslVal, crease: TslVal, rain: TslVal, tall: TslVal) => TslVal;
  sunDir: TslVal;
}

/** Highest number of steps for one storm (the ultra setting). */
const STORM_MAX_STEPS = 64;
/** Extinction of the densest storm cloud, and of its heaviest rain, per metre. */
const STORM_SIGMA = 0.011;
const SHAFT_SIGMA = 0.0011;

const R_EARTH = 6371000.0;

/** Marches the storms from near to far. Returns premultiplied colour, transmittance and the mean distance of what was seen. */
export function marchStorms(m: StormMarchInputs): { col: TslVal; T: TslVal; dist: TslVal } {
  const col = vec3(0.0).toVar();
  const T = float(1.0).toVar();
  const tSum = float(0.0).toVar();
  const wSum = float(0.0).toVar();
  const { d, camAlt } = m;

  /** Where a ray crosses an upright cylinder and a layer: (t0, t1), t1 < t0 for a miss. */
  const span = (o: TslVal, dir: TslVal, r: TslVal, z0: TslVal, z1: TslVal): TslVal => {
    const a = max(dot(dir, dir), 1e-6);
    const b = dot(o, dir);
    const disc = b.mul(b).sub(a.mul(dot(o, o).sub(r.mul(r))));
    const sq = sqrt(max(disc, 0.0));
    const dz = abs(d.z).lessThan(1e-4).select(float(1e-4), d.z);
    const za = z0.sub(camAlt).div(dz);
    const zb = z1.sub(camAlt).div(dz);
    const t0 = max(max(b.negate().sub(sq).div(a), min(za, zb)), 60.0);
    const t1 = min(b.negate().add(sq).div(a), max(za, zb));
    return disc.greaterThan(0.0).select(vec2(t0, t1), vec2(1.0, 0.0));
  };

  Loop(MAX_STORMS, ({ i }) => {
    // Copied into variables: the loop inside this one has a counter of the same name, which would hide this one.
    const k = int(i).toVar();
    If(k.greaterThanEqual(stormTsl.count).or(T.lessThan(0.03)), () => {
      Break();
    });
    const pl = stormTsl.place.element(k).toVar();
    const sh = stormTsl.shape.element(k).toVar();
    const lk = stormTsl.look.element(k).toVar();
    // The earth curves away: a storm far off stands lower.
    const drop = dot(pl.xy, pl.xy).div(2.0 * R_EARTH);
    const base = pl.z.sub(drop).toVar();
    const top = pl.w.sub(drop).toVar();
    const H = top.sub(base).toVar();
    const R = sh.x;
    const lean = sh.zw;
    const leanDir = lean.div(max(length(lean), 1e-3)).toVar();
    // Everything in a frame that leans with the tower, so the tower is upright in it and the ray is still straight.
    const o = pl.xy.negate().sub(lean.mul(camAlt.sub(base))).toVar();
    const dir = d.xy.sub(lean.mul(d.z)).toVar();
    const anvilAt = leanDir.mul(sh.y).mul(0.45).toVar();
    const tower = span(o, dir, R.mul(1.34), drop.negate(), top.add(H.mul(0.04))).toVar();
    const spread = span(o.sub(anvilAt), dir, sh.y.mul(1.12), mix(base, top, ANVIL_FROM - 0.1), top).toVar();
    const hitT = tower.y.greaterThan(tower.x);
    const hitA = spread.y.greaterThan(spread.x);
    If(hitT.or(hitA).and(lk.x.greaterThan(0.01).or(lk.w.greaterThan(0.01))), () => {
      const t = min(hitT.select(tower.x, float(1e9)), hitA.select(spread.x, float(1e9))).toVar();
      const tEnd = max(hitT.select(tower.y, float(0.0)), hitA.select(spread.y, float(0.0))).toVar();
      Loop(STORM_MAX_STEPS, ({ i: j }) => {
        If(int(j).greaterThanEqual(int(m.steps)).or(T.lessThan(0.03)).or(t.greaterThanEqual(tEnd)), () => {
          Break();
        });
        // Between the two shapes there is nothing: jump to the next one.
        const inT = hitT.and(t.greaterThanEqual(tower.x)).and(t.lessThan(tower.y));
        const inA = hitA.and(t.greaterThanEqual(spread.x)).and(t.lessThan(spread.y));
        If(inT.or(inA).not(), () => {
          t.assign(max(hitT.and(tower.x.greaterThan(t)).select(tower.x, float(0.0)), hitA.and(spread.x.greaterThan(t)).select(spread.x, float(0.0))));
        });
        const fineDt = clamp(t.mul(0.0075).add(R.mul(0.012)), 70.0, 620.0).mul(float(48.0).div(m.steps)).mul(mix(2.2, 1.0, T)).toVar();
        // Never run out of steps half way through: the fewer are left, the longer they get.
        fineDt.assign(max(fineDt, tEnd.sub(t).div(max(m.steps.sub(float(int(j))), 1.0)).mul(0.5)));
        const tm = t.add(fineDt.mul(m.bn)).toVar();
        const p = o.add(dir.mul(tm)).toVar();
        const alt = camAlt.add(d.z.mul(tm)).toVar();
        const h = alt.sub(base).div(H).toVar();
        const hc = clamp(h, 0.0, 1.0);
        const q = length(p).div(R).toVar();
        const qa = length(p.sub(anvilAt)).div(sh.y).toVar();
        const r = stormTowerRadiusNode(hc);
        // Distance to the nearest thing worth a close look, so empty air is crossed in long strides.
        const dTower = q.sub(r.add(0.16)).mul(R);
        const dBelow = q.sub(0.98).mul(R);
        const dAnvil = max(qa.sub(1.05).mul(sh.y), mix(float(ANVIL_FROM - 0.02), float(0.93), smoothstep(0.15, 1.0, qa.sub(0.25))).sub(0.07).sub(h).mul(H));
        // The anvil is smooth and thin: longer steps do for it.
        fineDt.assign(max(fineDt, q.greaterThan(r.add(0.2)).and(h.greaterThan(0.5)).select(min(sh.y.mul(0.03), 600.0), float(0.0))));
        const gap = min(min(h.lessThan(0.0).select(dBelow, dTower), dAnvil), tEnd.sub(t)).toVar();
        const dt = max(fineDt, gap.mul(0.8)).toVar();
        const dens = float(0.0).toVar();
        const crease = float(1.0).toVar();
        const isRain = float(0.0).toVar();
        const anvilTau = float(0.0).toVar();
        const foot = max(tm.mul(m.pixel).mul(1.85), fineDt.mul(0.42));

        If(gap.lessThan(fineDt), () => {
          const np = vec3(p, h.mul(H)).toVar();
          If(h.greaterThan(-0.012), () => {
            const big = R.mul(0.95).toVar();
            const lodB = clamp(log2(max(foot.div(big.div(96.0)), 1.0)), 0.0, 2.8);
            // The heaps rise slowly up the tower.
            const rise = m.time.mul(4.0);
            const n1 = tex3DSampleLod(m.shape3D, vec3(np.xy.div(big).add(lk.z), np.z.sub(rise).div(big.mul(0.9)).add(lk.z)), lodB);
            const mid = big.mul(0.31);
            const lodM = clamp(log2(max(foot.div(mid.div(96.0)), 1.0)), 0.0, 3.5);
            const n2 = tex3DSampleLod(m.shape3D, vec3(np.xy.div(mid).add(lk.z.mul(3.1)), np.z.sub(rise).div(mid)), lodM);
            const heap = clamp(n1.g.mul(0.7).add(n1.b.mul(0.3)).sub(0.2).mul(2.2), 0.0, 1.0);
            const lump = clamp(n2.g.mul(0.7).add(n2.b.mul(0.3)).sub(0.2).mul(2.4), 0.0, 1.0);
            // Tops stand at different heights: the middle is highest, turrets round it are lower.
            const peak = float(1.02).sub(q.mul(q).mul(mix(0.5, 0.16, lk.y))).sub(float(1.0).sub(heap).mul(mix(0.16, 0.08, lk.y)));
            // Bumps shallower than they are wide stay joined to the tower; deeper ones break off as loose puffs.
            const edge = r.sub(0.04).add(heap.sub(0.5).mul(0.23).add(lump.sub(0.5).mul(0.055)).mul(smoothstep(-0.02, 0.12, h)));
            const side = smoothstep(0.0, 0.13, edge.sub(q));
            const lid = smoothstep(0.0, 0.07, peak.sub(h).add(lump.sub(0.5).mul(0.03)));
            const foot0 = smoothstep(-0.015, 0.02, h.add(lump.sub(0.5).mul(0.03)));
            const fineN = float(0.5).toVar();
            If(foot.lessThan(260.0), () => {
              const small = mid.mul(0.24);
              const dn = tex3DSampleLod(m.detail3D, vec3(np.xy.div(small), np.z.sub(rise).div(small)), clamp(log2(max(foot.div(small.div(48.0)), 1.0)), 0.0, 3.0));
              fineN.assign(mix(0.5, clamp(dn.r.mul(0.6).add(dn.g.mul(0.4)).sub(0.19).mul(2.0), 0.0, 1.0), float(1.0).sub(smoothstep(90.0, 260.0, foot))));
            });
            const body = side.mul(lid).mul(foot0);
            const towerD = smoothstep(0.0, 0.45, body.sub(fineN.mul(0.5).mul(float(1.0).sub(body))));
            crease.assign(mix(0.46, 1.16, lump.mul(0.4).add(heap.mul(0.6))).mul(mix(1.1, 0.9, fineN)));
            // The anvil: ice blown out flat under the tropopause, drawn into fibres downwind, thick at the middle and thin at the rim.
            const along = dot(p, leanDir);
            const across = p.x.mul(leanDir.y).sub(p.y.mul(leanDir.x));
            const fib = tex3DSampleLod(m.shape3D, vec3(along.div(26000.0).add(lk.z), across.div(5200.0), h.mul(1.3)), clamp(log2(max(foot.div(60.0), 1.0)), 0.0, 2.8));
            const rim = qa.add(fib.g.sub(0.45).mul(0.75));
            const under = mix(float(ANVIL_FROM - 0.02), float(0.93), smoothstep(0.15, 1.0, rim));
            const sheet = float(1.0).sub(smoothstep(0.45, 1.0, rim)).mul(smoothstep(under.sub(0.03), under.add(0.03), h.add(fib.b.sub(0.4).mul(0.08)))).mul(float(1.0).sub(smoothstep(0.92, 0.99, h)))
              .mul(smoothstep(1500.0, 4000.0, sh.y)).mul(mix(0.10, 0.17, lk.y));
            dens.assign(max(towerD, sheet).mul(lk.x));
            // From below the anvil is grey: the light has come down through the ice above.
            anvilTau.assign(clamp(float(0.96).sub(h).mul(9.0), 0.0, 1.6).mul(smoothstep(0.0, 0.06, sheet.sub(towerD))));
          }).Else(() => {
            // Rain or snow under it: streaks that vary a lot sideways and little up and down, leaning back as they fall.
            const sn = tex3DSampleLod(m.shape3D, vec3(np.xy.div(3400.0).add(lk.z), np.z.div(16000.0).add(m.time.mul(0.002))), clamp(log2(max(foot.div(36.0), 1.0)), 0.0, 2.8));
            const shaft = float(1.0).sub(smoothstep(0.45, 0.98, q.add(sn.g.sub(0.4).mul(0.6))));
            isRain.assign(1.0);
            dens.assign(shaft.mul(mix(0.35, 1.25, smoothstep(0.2, 0.75, sn.b))).mul(lk.w).mul(SHAFT_SIGMA / STORM_SIGMA));
          });
        });

        If(dens.greaterThan(0.002), () => {
          const a = float(1.0).sub(exp(dens.mul(-STORM_SIGMA).mul(dt))).mul(smoothstep(60.0, 500.0, tm)).mul(float(1.0).sub(smoothstep(105000.0, STORM_REACH_M, tm))).toVar();
          If(a.greaterThan(0.002), () => {
            // The storm shades itself: how much of its outline lies between here and the sun (no noise needed for that).
            const tau = float(0.0).toVar();
            const sDir = m.sunDir.xy.sub(lean.mul(m.sunDir.z));
            const looks = [0.045, 0.16, 0.42, 0.9];
            const weights = [0.045, 0.14, 0.30, 0.45];
            for (let s = 0; s < looks.length; s++) {
              const ds = R.mul(looks[s]!);
              const ps = p.add(sDir.mul(ds));
              const hs = h.add(m.sunDir.z.mul(ds).div(H));
              const qs = length(ps).div(R);
              const inS = smoothstep(-0.14, 0.22, stormTowerRadiusNode(clamp(hs, 0.0, 1.0)).sub(qs))
                .mul(smoothstep(-0.02, 0.03, hs)).mul(float(1.0).sub(smoothstep(0.8, 1.0, hs.add(qs.mul(qs).mul(mix(0.45, 0.12, lk.y))))));
              tau.addAssign(inS.mul(R).mul(weights[s]!));
            }
            tau.mulAssign(float(STORM_SIGMA * 0.30).mul(lk.x));
            // Hollows between the heaps are shaded by the heaps beside them.
            tau.addAssign(max(float(1.0).sub(crease), 0.0).mul(2.5));
            tau.addAssign(anvilTau);
            const lit = m.light(d.xy.mul(tm), alt, tm, tau, dens, h, crease, isRain, lk.y);
            const w = T.mul(a);
            col.addAssign(lit.mul(w));
            tSum.addAssign(w.mul(tm));
            wSum.addAssign(w);
            T.mulAssign(float(1.0).sub(a));
          });
        });
        t.addAssign(dt);
      });
    });
  });
  return { col, T, dist: wSum.greaterThan(1e-3).select(tSum.div(max(wSum, 1e-3)), float(1e9)) };
}
