import { Color, DoubleSide, Vector3 } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  Fn, If, abs, atan, clamp, cos, dFdy, dot, float, floor, fract, fwidth, length, max, mix, normalView, positionLocal, positionView, pow, sin, smoothstep, step, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import { gnoise2Node, hash21Node, hash22Node, type TslVal } from '../tsl/noiseNodes';
import { wxTslUniforms } from '../tsl/weatherNodes';

export interface CanopyGlassUniforms {
  uRain: ReturnType<typeof uniform<number>>;
  uTime: ReturnType<typeof uniform<number>>;
  uFlow: ReturnType<typeof uniform<number>>;
  uNightGlow: ReturnType<typeof uniform<number>>;
  uNvis: ReturnType<typeof uniform<number>>;
  uFrost: ReturnType<typeof uniform<number>>;
  uSunDir: { value: Vector3 };
  uSunGlow: { value: Color };
  /** Where the pilot's eye is, in the glass's own frame. */
  uEye: { value: Vector3 };
}

/** Shared clear optical TSL PBR canopy glass with subtle neutral grazing Fresnel sheen, night-only CRT bounce, rain streaks, and airframe icing rim frost. */
export function createCanopyGlassMaterial(baseColor = '#ffffff'): { material: MeshStandardNodeMaterial; uniforms: CanopyGlassUniforms } {
  void baseColor;
  const uRain = uniform(0);
  const uTime = uniform(0);
  const uFlow = uniform(1);
  const uNightGlow = uniform(0);
  const uNvis = uniform(0);
  const uFrost = uniform(0);
  const uSunDir = uniform(new Vector3(0, 1, 0));
  const uSunGlow = uniform(new Color(0, 0, 0));
  const uGlassEye = uniform(new Vector3());

  const vCanopyPos = positionLocal.toVarying('vCanopyPos');
  const mat = new MeshStandardNodeMaterial({
    color: '#ffffff',
    transparent: true,
    opacity: 0.0,
    roughness: 0.04,
    metalness: 0.02,
    depthWrite: false,
    side: DoubleSide,
    envMapIntensity: 0.22,
  });

  // Water on the glass. A drop is a tiny lens: it shows the scene behind it upside down, so the bright sky fills its lower half and the dark ground
  // its upper half, with a dark rim and a small glint. `up` is the way up on the glass, `q` the place inside the drop (length 1 = its edge).
  const skyCol = vec3(wxTslUniforms.haze).mul(wxTslUniforms.light.y).mul(1.05);
  const dropLook = (q: TslVal, up: TslVal): TslVal => {
    const high = dot(q, up);
    const inside = float(1.0).sub(smoothstep(0.80, 1.0, length(q)));
    const col = mix(skyCol, skyCol.mul(0.20), smoothstep(-0.45, 0.65, high)).mul(float(1.0).sub(smoothstep(0.55, 1.0, length(q)).mul(0.55)));
    const glint = smoothstep(0.30, 0.05, length(q.sub(up.mul(0.42)))).mul(0.9);
    return vec4(col.add(skyCol.mul(glint)), inside);
  };

  /**
   * Drops running along the second axis of `p` (in cells): a head that travels, wobbling, and a thin broken trail of small beads behind it.
   * `amount` 0..1 is how many of the lanes carry one. Returns colour and cover.
   */
  const runners = (p: TslVal, up: TslVal, amount: TslVal, travel: TslVal, longness: number): TslVal => {
    const lane = floor(p.x).toVar();
    const h = hash21Node(vec2(lane, float(17.0))).toVar();
    const along = p.y.div(longness).sub(travel.mul(mix(float(0.6), float(1.4), h))).add(h.mul(7.0)).toVar();
    const id = floor(along).toVar();
    const f = fract(along).toVar();
    const h2 = hash21Node(vec2(lane.add(3.7), id.sub(floor(id.div(512.0)).mul(512.0)))).toVar();
    const wob = sin(p.y.mul(0.9).add(h.mul(40.0))).mul(0.16).add(sin(p.y.mul(2.3).add(h2.mul(20.0))).mul(0.07));
    const x = fract(p.x).sub(0.5).sub(wob).toVar();
    const r = mix(float(0.13), float(0.24), h2);
    const head = float(0.78);
    const q = vec2(x, f.sub(head).mul(longness)).div(r).toVar();
    const drop = dropLook(q, up).toVar();
    // The trail: thin water, a little darker than the sky, breaking into beads towards its end.
    const behind = smoothstep(0.05, head, f).mul(step(f, head));
    const bead = smoothstep(0.35, 0.75, hash21Node(vec2(lane.add(9.1), floor(p.y.mul(3.0)))).add(behind.mul(0.45)));
    const trail = float(1.0).sub(smoothstep(0.25, 1.0, abs(x).div(r.mul(0.55)))).mul(behind).mul(bead).mul(0.5);
    const on = step(h2, amount);
    return vec4(mix(skyCol.mul(0.62), drop.rgb, drop.a), max(drop.a, trail)).mul(vec4(1.0, 1.0, 1.0, on));
  };

  /** Beads that sit on the glass, grow and are wiped off again, each in its own time. */
  const beads = (p: TslVal, up: TslVal, amount: TslVal, size: TslVal, rate: number): TslVal => {
    const cell = floor(p).toVar();
    const h = hash21Node(cell).toVar();
    const age = fract(uTime.mul(rate).mul(float(0.5).add(h)).add(h.mul(9.0))).toVar();
    const j = vec2(hash21Node(cell.add(3.1)), hash21Node(cell.add(7.9))).mul(0.5).add(0.25);
    const r = mix(float(0.08), float(0.30), h.mul(h)).mul(smoothstep(0.0, 0.15, age)).mul(size).max(0.001);
    const look = dropLook(fract(p).sub(j).div(r), up);
    const on = step(hash21Node(cell.add(vec2(13.0, 29.0))), amount).mul(float(1.0).sub(smoothstep(0.85, 1.0, age)));
    return vec4(look.rgb, look.a.mul(on));
  };

  /** Ice feathers: the glass is split into patches, each a crystal with a spine, barbs slanting off it and finer barbs on those. 0..1. */
  const feathers = (p: TslVal): TslVal => {
    const base = floor(p).toVar();
    const best = float(9.0).toVar();
    const next = float(9.0).toVar();
    const to = vec2(0.0).toVar();
    const turn = float(0.0).toVar();
    for (let j = -1; j <= 1; j++) {
      for (let i = -1; i <= 1; i++) {
        const cell = base.add(vec2(i, j));
        const c = cell.add(hash22Node(cell.add(200.0)).mul(0.9).add(0.05));
        const d = p.sub(c).toVar();
        const l = dot(d, d).toVar();
        If(l.lessThan(best), () => {
          next.assign(best);
          best.assign(l);
          to.assign(d);
          turn.assign(hash21Node(cell.add(311.0)).mul(6.283));
        }).ElseIf(l.lessThan(next), () => { next.assign(l); });
      }
    }
    const along = to.x.mul(cos(turn)).add(to.y.mul(sin(turn)));
    const side = abs(to.y.mul(cos(turn)).sub(to.x.mul(sin(turn)))).toVar();
    const stripe = (x: TslVal, w: number): TslVal => smoothstep(w, w * 0.25, abs(fract(x).sub(0.5)));
    const spine = smoothstep(0.03, 0.0, side).mul(0.7);
    const barbs = stripe(along.add(side.mul(1.5)).mul(11.0), 0.24).mul(smoothstep(0.75, 0.05, side)).mul(0.75);
    const fine = stripe(along.sub(side.mul(0.7)).mul(27.0), 0.26).mul(smoothstep(0.6, 0.1, side)).mul(0.55);
    // Darker seams where two crystals meet.
    return max(spine, max(barbs, fine)).mul(smoothstep(0.0, 0.10, next.sub(best)).mul(0.75).add(0.25));
  };

  /**
   * Fine scratches from years of cleaning: short straight hairs in every direction. Only those lying across the line to the sun send its light to
   * the eye, so they show as broken rings round it. `towards` is the way to the sun on the glass, `g` the place in metres,
   * `px` the size of a screen pixel there.
   */
  const hairs = (g: TslVal, size: number, towards: TslVal, px: TslVal, seed: number): TslVal => {
    const p = g.div(size).add(seed).toVar();
    const cell = floor(p).toVar();
    const h = hash22Node(cell).toVar();
    const turn = h.x.mul(3.1416);
    const line = vec2(cos(turn), sin(turn)).toVar();
    const d = fract(p).sub(0.5).sub(h.yx.sub(0.5).mul(0.5)).toVar();
    const off = abs(d.x.mul(line.y).sub(d.y.mul(line.x)));
    const along = abs(dot(d, line));
    const w = max(px.div(size).mul(0.6), 0.004);
    const across = float(1.0).sub(pow(dot(line, towards), 2.0));
    return smoothstep(w, 0.0, off).mul(smoothstep(0.5, 0.2, along)).mul(pow(across, 9.0)).mul(h.y.mul(0.7).add(0.3)).mul(clamp(float(0.03).div(w), 0.0, 1.0));
  };

  // For test pictures: `?wetglass=0.8` and `?iceglass=0.6` put at least that much water or ice on the glass whatever the weather.
  const asked = (name: string): number => {
    const v = typeof location === 'undefined' ? NaN : Number(new URLSearchParams(location.search).get(name) ?? NaN);
    return Number.isFinite(v) ? Math.min(Math.max(v, 0), 1) : 0;
  };
  const rainOn = max(uRain, uniform(asked('wetglass')));
  const frostOn = max(uFrost, uniform(asked('iceglass')));

  const evalGlass = Fn(() => {
    const canFresnel = pow(float(1.0).sub(abs(dot(normalView.normalize(), positionView.negate().normalize()))), 3.6).toVar();
    const rim = canFresnel.mul(0.08);
    const flow = clamp(uFlow, 0.0, 1.0).toVar();
    // Place on the glass in metres: round the canopy and along it (towards the nose).
    const ang = atan(vCanopyPos.x, max(vCanopyPos.y.add(0.45), 0.05)).toVar();
    const g = vec2(ang.mul(0.62), vCanopyPos.z.negate()).toVar();
    const sy = dFdy(g).negate().toVar();
    const up = sy.div(max(length(sy), 1e-6)).toVar();
    const rgb = vec3(rim).toVar();
    const alpha = canFresnel.mul(0.035).toVar();
    const over = (layer: TslVal, strength: TslVal): void => {
      const a = layer.a.mul(strength).toVar();
      rgb.assign(mix(rgb, layer.rgb, a));
      alpha.assign(alpha.add(a.mul(float(1.0).sub(alpha))));
    };

    If(rainOn.greaterThan(0.01), () => {
      const wet = clamp(rainOn, 0.0, 1.0).toVar();
      const seen = smoothstep(0.0, 0.25, wet);
      // At rest and at taxi speed drops sit and run down the sides; in flight the air strips the beads and drives the water back in fine lines.
      over(beads(g.div(0.017), up, wet.mul(float(0.85).sub(flow.mul(0.6))), float(1.0).sub(flow.mul(0.45)), 0.10).toVar(), seen.mul(0.80));
      over(beads(g.div(0.0075).add(41.0), up, wet.mul(float(0.75).sub(flow.mul(0.45))), float(1.0), 0.35).toVar(), seen.mul(0.55));
      const still = float(1.0).sub(smoothstep(0.10, 0.35, flow)).toVar();
      If(still.greaterThan(0.01), () => {
        over(runners(vec2(g.y.div(0.022), abs(g.x).negate().div(0.022)), up, wet.mul(0.45), uTime.mul(-0.10), 14.0).toVar(), still.mul(0.85));
      });
      If(flow.greaterThan(0.10), () => {
        const speed = mix(float(0.25), float(2.6), flow);
        over(runners(vec2(g.x.div(0.013), g.y.div(0.013)), up, wet.mul(0.80), uTime.mul(speed).negate(), 26.0).toVar(), smoothstep(0.10, 0.35, flow).mul(0.85));
        over(runners(vec2(g.x.div(0.0065).add(77.0), g.y.div(0.0065)), up, wet.mul(0.75), uTime.mul(speed).mul(-1.7), 40.0).toVar(), smoothstep(0.25, 0.7, flow).mul(0.65));
      });
    });

    // Ice: it starts at the frames and the sill and grows inwards in feathers, first a thin haze, then white rime.
    const frostAmt = clamp(frostOn, 0.0, 1.0).toVar();
    If(frostAmt.greaterThan(0.02), () => {
      const edge = smoothstep(0.14, 0.44, abs(vCanopyPos.x)).max(smoothstep(0.24, -0.04, vCanopyPos.y).mul(0.8)).toVar();
      const broad = gnoise2Node(g.mul(9.0)).toVar();
      const bend = vec2(gnoise2Node(g.mul(14.0).add(5.0)), gnoise2Node(g.mul(14.0).add(31.0))).sub(0.5);
      const feather = max(feathers(g.mul(38.0).add(bend.mul(2.4))).mul(0.65), feathers(g.mul(71.0).add(bend.mul(2.6)).add(19.0)).mul(0.75)).toVar();
      // The middle of the windscreen is heated, so it ices last.
      const heated = smoothstep(0.30, 0.08, abs(vCanopyPos.x)).mul(smoothstep(0.35, 0.75, vCanopyPos.z.negate()));
      const grown = edge.mul(0.8).add(broad.sub(0.5).mul(0.8)).add(frostAmt.mul(0.95)).sub(0.95).sub(heated.mul(0.35)).toVar();
      const haze = smoothstep(-0.05, 0.75, grown);
      const crystal = feather.mul(smoothstep(-0.15, 0.20, grown)).add(smoothstep(0.45, 1.0, grown).mul(0.35));
      const ice = clamp(haze.mul(mix(float(0.16), float(0.42), feather)).add(crystal.mul(0.48)), 0.0, 0.85);
      over(vec4(mix(skyCol.mul(0.72), skyCol.mul(1.12), crystal), ice), float(1.0));
    });

    // The sun on the glass: a thin veil of dust close to it and the scratches a little further out.
    const toPane = vCanopyPos.sub(uGlassEye).normalize().toVar();
    const px = fwidth(vCanopyPos.x).add(fwidth(vCanopyPos.y)).add(fwidth(vCanopyPos.z)).mul(0.5).toVar();
    const near = max(dot(toPane, uSunDir), 0.0).toVar();
    If(near.greaterThan(0.80).and(uSunGlow.g.greaterThan(0.001)), () => {
      const toSun = uSunDir.sub(toPane.mul(near)).toVar();
      const away = vec2(vCanopyPos.x, vCanopyPos.y.add(0.45)).normalize().toVar();
      // The same two directions as g: round the canopy, and forward along it.
      const t = vec2(toSun.x.mul(away.y).sub(toSun.y.mul(away.x)), toSun.z.negate()).toVar();
      const towards = t.div(max(length(t), 1e-4)).toVar();
      const ring = pow(near, 34.0).toVar();
      const lines = hairs(g, 0.017, towards, px, 3.0).add(hairs(g, 0.010, towards, px, 71.0)).add(hairs(g, 0.026, towards, px, 131.0));
      const light = ring.mul(lines).mul(0.8).add(pow(near, 160.0).mul(0.05)).toVar();
      // The picture is mixed by cover, so the light has to bring its own.
      over(vec4(uSunGlow.mul(4.0), 1.0), clamp(light, 0.0, 0.6));
    });
    // The pale coaming and sills mirrored low in the side panes.
    const mirror = canFresnel.mul(smoothstep(0.22, 0.42, abs(vCanopyPos.x))).mul(smoothstep(0.16, -0.20, vCanopyPos.y)).mul(float(1.0).sub(uNightGlow));
    alpha.addAssign(mirror.mul(0.10));
    rgb.addAssign(skyCol.mul(mirror).mul(0.05));

    const crtArc = smoothstep(0.45, -0.25, vCanopyPos.y).mul(smoothstep(-0.2, 0.75, vCanopyPos.z.negate())).mul(canFresnel).mul(uNightGlow);
    const crtCol = mix(vec3(0.95, 0.62, 0.28), vec3(0.26, 0.95, 0.52), uNvis);
    rgb.addAssign(crtCol.mul(crtArc.mul(0.16)));
    return vec4(rgb, clamp(alpha.add(crtArc.mul(0.06)), 0.0, 0.95));
  });

  const glass = evalGlass();
  mat.emissiveNode = glass.rgb;
  mat.opacityNode = glass.a;
  // The drops and the ice carry their own light; the material's own white would wash them out.
  mat.colorNode = vec3(0.04);

  return { material: mat, uniforms: { uRain, uTime, uFlow, uNightGlow, uNvis, uFrost, uSunDir, uSunGlow, uEye: uGlassEye } };
}
