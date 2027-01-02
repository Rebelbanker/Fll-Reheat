import { Color, Data3DTexture, DataTexture, RGBAFormat, UnsignedByteType, Vector2, Vector3, Vector4 } from 'three';
import {
  abs, Break, cameraPosition, clamp, dot, exp, float, Fn, If, int, length, Loop, max, min, mix, smoothstep, uniformTexture, texture3D, uniform, uniformArray, vec2, vec3, vec4,
} from 'three/tsl';
import { CLOUD_LAYERS, CLOUD_SIGMA, ORG_SCALE, ORG_SHARE } from '../../sim';
import { SHADOW_MAX_LOOKS } from '../../sim/clouds';
import type { WeatherUniforms } from '../weatherUniforms';
import { horizonVisNode } from '../horizonShadow';
import { texSampleLod, type TslVal } from './noiseNodes';
import { stormSunVisNode, stormTsl } from './stormNodes';

// Shared TSL Weather & Cloud Shadow Nodes.
// Keeps `WeatherUniforms` compatible with plain Three.js IUniforms while mirroring every value into reactive
// TSL uniform nodes so clouds, ocean, terrain, lakes, roads, and airbases share one weather truth.

const dummyTex2D = new DataTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, RGBAFormat, UnsignedByteType);
dummyTex2D.needsUpdate = true;
const dummyTex3D = new Data3DTexture(new Uint8Array([0, 0, 0, 0]), 1, 1, 1);
dummyTex3D.needsUpdate = true;

const mkVec4Arr = () => Array.from({ length: CLOUD_LAYERS }, () => new Vector4());
const mkVec2Arr = () => Array.from({ length: CLOUD_LAYERS }, () => new Vector2());

export const wxLArray = mkVec4Arr();
export const wxMArray = mkVec4Arr();
export const wxDArray = mkVec4Arr();
export const wxUv0Array = mkVec2Arr();
export const wxShape0Array = mkVec2Arr();
export const wxDetail0Array = mkVec2Arr();

export const wxTslUniforms = {
  noiseTex: uniformTexture(dummyTex2D),
  mapTex: uniformTexture(dummyTex2D),
  shape3D: texture3D(dummyTex3D),
  detail3D: texture3D(dummyTex3D),
  blueNoiseTex: uniformTexture(dummyTex2D),
  mapBounds: uniform(new Vector4(0, 0, 1, 1)),
  mapDrift: uniform(new Vector2(0, 0)),
  mapOn: uniform(0),
  L: uniformArray(wxLArray, 'vec4'),
  M: uniformArray(wxMArray, 'vec4'),
  D: uniformArray(wxDArray, 'vec4'),
  uv0: uniformArray(wxUv0Array, 'vec2'),
  shape0: uniformArray(wxShape0Array, 'vec2'),
  detail0: uniformArray(wxDetail0Array, 'vec2'),
  sun: uniform(new Vector3(0, 0, 1)),
  cam: uniform(new Vector2(0, 0)),
  light: uniform(new Vector4(0.6, 1, 0.3, 0)),
  grade: uniform(new Color(1, 1, 1)),
  tint: uniform(new Color(1, 0.86, 0.62)),
  amb: uniform(new Color(0.7, 0.78, 0.9)),
  haze: uniform(new Color('#b8c6d6')),
  zenith: uniform(new Color('#4d7cb8')),
  view: uniform(new Vector4(0.00002, 0.001, 56, 1)),
  /** How strongly rain curtains are drawn: the weather's rain amount (1.15 with a weather map, as in the simulation's rainAt), 0 when rain is switched off. */
  rainK: uniform(0),
  /** For the check tools: 1 pretends the sun reaches the rain everywhere (to look at a rainbow without waiting for a sunny shower). */
  bowForce: uniform(0),
  /** Radiance / position uniforms for thunderstorm sheet scatter and night urban skyglow on low clouds (zero extra samplers). */
  lightningPos: uniform(new Vector4(0, 0, 0, 0)),
  lightningColor: uniform(new Color('#cce2ff')),
  townGlow0: uniform(new Vector4(0, 0, 4500, 0)),
  townGlow1: uniform(new Vector4(0, 0, 2500, 0)),
  time: uniform(0),
  frame: uniform(0),
};

/** Synchronize reactive TSL weather nodes from `WeatherUniforms` once per frame (or on weather map change). */
export function syncWeatherTslNodes(u: WeatherUniforms): void {
  wxTslUniforms.noiseTex.value = u.uWxNoise.value;
  wxTslUniforms.mapTex.value = u.uWxMap.value;
  wxTslUniforms.shape3D.value = u.uWxShape3D.value;
  wxTslUniforms.detail3D.value = u.uWxDetail3D.value;
  wxTslUniforms.blueNoiseTex.value = u.uWxBlueNoise.value;
  wxTslUniforms.mapBounds.value.copy(u.uWxMapBounds.value);
  wxTslUniforms.mapDrift.value.copy(u.uWxMapDrift.value);
  wxTslUniforms.mapOn.value = u.uWxMapOn.value;
  for (let i = 0; i < CLOUD_LAYERS; i++) {
    wxLArray[i]!.copy(u.uWxL.value[i]!);
    wxMArray[i]!.copy(u.uWxM.value[i]!);
    wxDArray[i]!.copy(u.uWxD.value[i]!);
    wxUv0Array[i]!.copy(u.uWxUv0.value[i]!);
    wxShape0Array[i]!.copy(u.uWxShape0.value[i]!);
    wxDetail0Array[i]!.copy(u.uWxDetail0.value[i]!);
  }
  wxTslUniforms.sun.value.copy(u.uWxSun.value);
  wxTslUniforms.cam.value.copy(u.uWxCam.value);
  wxTslUniforms.light.value.copy(u.uWxLight.value);
  wxTslUniforms.grade.value.copy(u.uWxGrade.value);
  wxTslUniforms.tint.value.copy(u.uWxTint.value);
  wxTslUniforms.amb.value.copy(u.uWxAmb.value);
  wxTslUniforms.haze.value.copy(u.uWxHaze.value);
  wxTslUniforms.zenith.value.copy(u.uWxZenith.value);
  wxTslUniforms.view.value.copy(u.uWxView.value);
  wxTslUniforms.time.value = u.uWxTime.value;
  wxTslUniforms.frame.value = u.uWxFrame.value;
}

export const wxThresholdNode = Fn(([c]: [TslVal]) =>
  float(0.89).sub(c).sub(max(c.sub(0.85), 0.0).mul(0.8)),
);

export const wxMapAtNode = Fn(([relEn]: [TslVal]) => {
  const uvMap = clamp(
    wxTslUniforms.cam.add(relEn).sub(wxTslUniforms.mapDrift).sub(wxTslUniforms.mapBounds.xy).mul(wxTslUniforms.mapBounds.zw),
    0.004,
    0.996,
  );
  return texSampleLod(wxTslUniforms.mapTex, uvMap, 0.0);
});

export const wxLocalLayerNode = Fn(([i, relEn]: [TslVal, TslVal]) => {
  const l = wxTslUniforms.L.element(i);
  const m = wxTslUniforms.M.element(i);
  const out = vec4(l.z, l.w, m.y, m.w).toVar();
  If(wxTslUniforms.mapOn.greaterThanEqual(0.5), () => {
    const mp = wxMapAtNode(relEn);
    If(i.equal(0), () => {
      const dens = mix(0.52, 0.96, clamp(mp.r.mul(0.55).add(mp.g.mul(0.55)), 0.0, 1.0));
      out.assign(vec4(mp.r, mp.b, dens, mp.g));
    }).ElseIf(i.equal(1), () => {
      const c1 = max(smoothstep(0.40, 0.92, mp.r).mul(0.78), smoothstep(0.7, 0.95, mp.a).mul(0.92));
      out.assign(vec4(c1, mix(0.10, 0.28, mp.b), 0.36, mp.g.mul(0.35)));
    }).Else(() => {
      out.assign(vec4(mp.a, 0.0, 0.055, 0.0));
    });
  });
  return out;
});

/** The arranging picture is ORG_SCALE times coarser, so it needs this many fewer mip levels for the same size on the ground. */
const ORG_LOD = Math.log2(ORG_SCALE);

/** Where the arranging picture (cloud streets, open cells; see `layerNoise` in sim/clouds.ts) is read: x its value (streets or cell walls), y how much to use it, z its share of the sum. */
export const wxOrganisationNode = Fn(([i, relEn, lod, puff, precip]: [TslVal, TslVal, TslVal, TslVal, TslVal]) => {
  const org = smoothstep(0.45, 0.7, puff);
  const out = vec3(0.5, 0.0, 0.5).toVar();
  If(org.greaterThan(0.0), () => {
    const d = wxTslUniforms.D.element(i);
    const m = wxTslUniforms.M.element(i);
    const rx = d.z.mul(relEn.x).add(d.w.mul(relEn.y));
    const ry = d.w.negate().mul(relEn.x).add(d.z.mul(relEn.y));
    const t = texSampleLod(wxTslUniforms.noiseTex, d.xy.add(vec2(rx, ry).div(m.x.mul(ORG_SCALE))), max(lod.sub(ORG_LOD), 0.0));
    const k = smoothstep(0.1, 0.4, precip);
    out.assign(vec3(mix(t.b, t.a, k), org, mix(1 - ORG_SHARE, ORG_SHARE, k)));
  });
  return out;
});

/** The same as `evenSpread` in sim/clouds.ts, for the fixed share ORG_SHARE. */
const wxEvenSpreadNode = (x: TslVal): TslVal => {
  const q = 1 - ORG_SHARE;
  const k = 1 / (2 * ORG_SHARE * q);
  const low = x.mul(x).mul(k);
  const mid = x.sub(q / 2).div(ORG_SHARE);
  const high = float(1.0).sub(float(1.0).sub(x).mul(float(1.0).sub(x)).mul(k));
  return x.lessThan(q).select(low, x.lessThanEqual(ORG_SHARE).select(mid, high));
};

/** The layer's noise at a spot, with the arrangement `org` (from wxOrganisationNode) already read. */
export const wxNoiseOrgNode = Fn(([i, relEn, lod, puff, org]: [TslVal, TslVal, TslVal, TslVal, TslVal]) => {
  const d = wxTslUniforms.D.element(i);
  const m = wxTslUniforms.M.element(i);
  const uv0 = wxTslUniforms.uv0.element(i);
  const cs = d.z;
  const sn = d.w;
  const rx = cs.mul(relEn.x).add(sn.mul(relEn.y)).div(float(1.0).add(m.z.mul(5.0)));
  const ry = sn.negate().mul(relEn.x).add(cs.mul(relEn.y));
  const noiseUv = uv0.add(vec2(rx, ry).div(m.x));
  const t = texSampleLod(wxTslUniforms.noiseTex, noiseUv, lod).rgb;
  const heap = mix(t.r, t.g, puff);
  const mixed = wxEvenSpreadNode(mix(heap, org.x, org.z));
  return mix(mix(heap, mixed, org.y), t.b, m.z);
});

export const wxNoisePuffNode = Fn(([i, relEn, lod, puff, precip]: [TslVal, TslVal, TslVal, TslVal, TslVal]) =>
  wxNoiseOrgNode(i, relEn, lod, puff, wxOrganisationNode(i, relEn, lod, puff, precip)),
);

export const wxThickCovNode = Fn(([cover, n, puff]: [TslVal, TslVal, TslVal]) => {
  const t = wxThresholdNode(cover);
  return smoothstep(t, t.add(mix(0.45, max(float(1.0).sub(t), 0.45), puff.mul(float(1.0).sub(smoothstep(0.7, 1.0, cover))))), n).mul(smoothstep(0.0, 0.05, cover));
});

export const wxTopPuffNode = Fn(([puff, th]: [TslVal, TslVal]) => {
  const ll = min(1.0, th.mul(3.0));
  return mix(ll, float(1.0).sub(float(1.0).sub(th).mul(float(1.0).sub(th))), puff);
});

export const wxOpticalLocalNode = Fn(([i, th, puff, dens]: [TslVal, TslVal, TslVal, TslVal]) => {
  const l = wxTslUniforms.L.element(i);
  return float(CLOUD_SIGMA).mul(dens).mul(l.y).mul(smoothstep(0.0, 0.25, th)).mul(max(wxTopPuffNode(puff, th).mul(0.85).sub(0.04), 0.0));
});

/**
 * Layers whose base is above this height (the 8 km cirrus) throw no shadow. Thin ice cloud scatters most of the light it takes from the beam forward,
 * so its real shadow is faint; drawn as a hard 20 percent shadow it made long dark bands on the sea and across the sun glint when seen from high
 * up, where the cirrus itself is not drawn, and every ground, sea, tree and road pixel paid for one more noise read to do it.
 */
const HIGH_LAYER_NO_SHADOW_M = 5500;

/** The cloud-shadow picture's two parts (see cloudShadowMap.ts): pixels across, metres a pixel, and where the part starts in the picture. */
export const NEAR_SHADOW = { size: 1536, texelM: 40, x: 0 };
export const FAR_SHADOW = { size: 1024, texelM: 400, x: 1536 };
export const SHADOW_ATLAS_W = NEAR_SHADOW.size + FAR_SHADOW.size;
export const SHADOW_ATLAS_H = NEAR_SHADOW.size;
/** A pixel of the cloud noise on the ground, about (14 km cells, 256 pixels). */
export const SHADOW_LEVEL_M = 55;

const shadowReachArray = mkVec4Arr();

export const cloudShadowUniforms = {
  tex: uniformTexture(dummyTex2D),
  /** 0: no clouds, so the sun is out everywhere. */
  ready: uniform(0),
  /** Where the near (far) part was drawn: the camera's east and north then, and how far east and north the sun's ray runs per metre up. */
  nearAt: uniform(new Vector4()),
  farAt: uniform(new Vector4()),
  /** Share of the picture's near part that is in use across: half with a low sun, when every pixel takes many looks and shadows are soft anyway. */
  nearScale: uniform(1),
  /** Per layer: how far over the ground the sunray runs inside it (m), and how many looks to take along that (see shadowReachM in sim/clouds.ts). */
  reach: uniformArray(shadowReachArray, 'vec4'),
  /** x: how much direct sun there is to cast cloud shadows on the ground (0 with the sun down), y: the average light under these clouds. */
  cast: uniform(new Vector2(1, 1)),
};

/** Share of the sun that gets through cloud layer `idx` on its way to the camera-relative point `relEn` at sea level. */
export const wxLayerSunNode = (layer: number, relEn: TslVal, lod: number): TslVal =>
  Fn(() => {
    const idx = int(layer);
    const up = max(wxTslUniforms.sun.z, 0.05);
    const t = float(1.0).toVar();
    const l = wxTslUniforms.L.element(idx);
    const skipStatic = wxTslUniforms.mapOn.lessThan(0.5).and(l.z.lessThan(0.001));
    If(skipStatic.not().and(l.x.lessThan(HIGH_LAYER_NO_SHADOW_M)), () => {
      const mid = relEn.add(wxTslUniforms.sun.xy.mul(l.x.add(l.y.mul(0.5)).div(up))).toVar();
      const reach = cloudShadowUniforms.reach.element(idx);
      const looks = reach.y;
      const alongSun = wxTslUniforms.sun.xy.div(max(length(wxTslUniforms.sun.xy), 1e-4)).mul(reach.x).toVar();
      const lit = float(0.0).toVar();
      Loop(SHADOW_MAX_LOOKS, ({ i }) => {
        If(float(i).greaterThanEqual(looks), () => {
          Break();
        });
        const sp = mid.add(alongSun.mul(float(i).add(0.5).div(looks).sub(0.5))).toVar();
        const lp = wxLocalLayerNode(idx, sp).toVar();
        const one = float(1.0).toVar();
        If(lp.x.greaterThanEqual(0.002), () => {
          const th = wxThickCovNode(lp.x, wxNoisePuffNode(idx, sp, float(lod), lp.y, lp.w), lp.y);
          one.assign(exp(wxOpticalLocalNode(idx, th, lp.y, lp.z).negate().div(clamp(up, 0.15, 1.0))));
        });
        lit.addAssign(one);
      });
      t.assign(lit.div(looks));
    });
    return t;
  })();

/** Direct sunlight visibility (0..1) reaching camera-relative ENU point (relEn.xy, worldZ). Reads the cloud-shadow picture (cloudShadowMap.ts). */
export const wxSunVisNode = Fn(([relEn, worldZ]: [TslVal, TslVal]) => {
  const t = float(1.0).toVar();
  If(cloudShadowUniforms.ready.greaterThan(0.5), () => {
    // Follow the sunray down to sea level, then look there: on the near part, or on the far one.
    const uvIn = (at: TslVal, level: typeof NEAR_SHADOW): TslVal => {
      const en = relEn.add(wxTslUniforms.cam.sub(at.xy)).sub(at.zw.mul(worldZ)).div(level.size * level.texelM);
      return vec2(en.x.add(0.5), float(0.5).sub(en.y));
    };
    const toAtlas = (p: TslVal, level: typeof NEAR_SHADOW): TslVal => {
      const scale = (level === NEAR_SHADOW ? cloudShadowUniforms.nearScale : float(1.0)) as TslVal;
      const half = float(0.5 / level.size).div(scale);
      return clamp(p, half, float(1.0).sub(half)).mul(scale).mul(level.size).add(vec2(level.x, 0)).div(vec2(SHADOW_ATLAS_W, SHADOW_ATLAS_H));
    };
    const pn = uvIn(cloudShadowUniforms.nearAt as unknown as TslVal, NEAR_SHADOW).toVar();
    const isNear = max(abs(pn.x.sub(0.5)), abs(pn.y.sub(0.5))).lessThan(0.495);
    const at = isNear.select(toAtlas(pn, NEAR_SHADOW), toAtlas(uvIn(cloudShadowUniforms.farAt as unknown as TslVal, FAR_SHADOW), FAR_SHADOW));
    const lit = texSampleLod(cloudShadowUniforms.tex, at, 0).toVar();
    // A layer whose top is below the point does not shade it.
    const through = (layer: number, v: TslVal): TslVal => {
      const l = wxTslUniforms.L.element(int(layer));
      return worldZ.greaterThan(l.x.add(l.y)).select(float(1.0), v);
    };
    t.assign(through(0, lit.r).mul(through(1, lit.g)).mul(through(2, lit.b)));
  });
  // Storms last: under an overcast there is no sunlight left for them to take.
  If(stormTsl.shadeCount.greaterThan(0).and(t.greaterThan(0.03)), () => {
    t.mulAssign(stormSunVisNode(relEn, worldZ));
  });
  return t;
});

/**
 * wxSunVisNode for the land and the sea. With the sun on the horizon most light comes from the whole sky, which casts no shadows, so the pattern
 * fades into the average light under these clouds. Light in the air (shafts) keeps the full pattern.
 */
export const wxSurfaceSunVisNode = Fn(([relEn, worldZ]: [TslVal, TslVal]) =>
  mix(cloudShadowUniforms.cast.y, wxSunVisNode(relEn, worldZ), cloudShadowUniforms.cast.x),
);

/**
 * Direct sunlight reaching a point on the GROUND: cloud shadows (wxSurfaceSunVisNode) times the shadows of hills (horizonVisNode, Build G1).
 * Use this for anything that sits on the land; the sky and the clouds themselves use wxSunVisNode.
 */
export const wxGroundSunVisNode = Fn(([relEn, worldY]: [TslVal, TslVal]) => wxSurfaceSunVisNode(relEn, worldY).mul(horizonVisNode(relEn, worldY)));

/** Direct sunlight visibility (0..1) reaching a Three.js world-space point `worldPos` on the ground (clouds and hills). */
export const wxCloudShadowVisNode = Fn(([worldPos]: [TslVal]) =>
  wxGroundSunVisNode(vec2(worldPos.x.sub(cameraPosition.x), worldPos.z.sub(cameraPosition.z).negate()), worldPos.y),
);

/** Cool sky-bounce tint applied to cloud-shaded surfaces so shadow patches carry atmospheric contrast. */
export const wxCloudShadowTintNode = Fn(([vis]: [TslVal]) => mix(vec3(0.76, 0.86, 1.08), vec3(1.0), vis));

/** Applies cloud-shadow darkening, shade desaturation, and sunlight color grade to `col`. */
export const wxLightNode = Fn(([col, vis]: [TslVal, TslVal]) => {
  const luma = dot(col, vec3(0.299, 0.587, 0.114));
  const desat = mix(col, vec3(luma), wxTslUniforms.light.z.mul(float(1.0).sub(vis)));
  return desat.mul(mix(wxTslUniforms.light.x, 1.0, vis)).mul(wxTslUniforms.light.y).mul(wxTslUniforms.grade);
});
