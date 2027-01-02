import {
  BackSide, CustomBlending, Matrix4, NoBlending, OneFactor, OneMinusSrcAlphaFactor, OneMinusSrcColorFactor, Texture, Vector2, Vector4, ZeroFactor,
} from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  Break, Discard, Fn, If, Loop, abs, acos, cameraFar, cameraNear, cameraPosition, cameraViewMatrix, clamp, dot, exp, float, floor,
  fract, int, length, log2, max, min, mix, mod, normalize, outputStruct, positionLocal, pow, sin, smoothstep, sqrt, step, struct, texture, uniformTexture,
  uniform, vec2, vec3, vec4, viewportCoordinate, viewportUV,
} from 'three/tsl';
import { CLOUD_LAYERS, CLOUD_SIGMA } from '../sim';
import { atmoUniforms, evalAerialPerspectiveNode, evalSkyRadianceNode } from './tsl/atmosphereNodes';
import { SKY_MIRROR_PARTS, SKY_MIRROR_W, skyMirrorDir, type SkyMirrorMaterial } from './skyMirror';
import { cloudUnderlight } from './snowGlow';
import { CIRRUS_STRETCH } from './weatherUniforms';
import { renderScaleUniforms } from './tsl/renderScale';
import { ignNode, tex3DSampleLod, texSampleLod, type TslVal } from './tsl/noiseNodes';
import { marchStorms, stormTsl } from './tsl/stormNodes';
import { wxLocalLayerNode, wxNoiseOrgNode, wxNoisePuffNode, wxOrganisationNode, wxSunVisNode, wxThickCovNode, wxTopPuffNode, wxTslUniforms } from './tsl/weatherNodes';
import { depthOfViewZ } from './depthDir';

export const CLOUD_DEPTH_SCALE = 150000;
export const CLOUD_MAX_STEPS = 92;

/** Full-res X coordinate sampled at Pass 1 raw pixel `(rawX, y)` for checkerboard `parity` (0 or 1). */
export function checkerboardFullX(rawX: number, y: number, parity: number): number {
  return rawX * 2 + ((y + parity) & 1);
}

/** True when full-res pixel `(fullX, y)` receives a fresh Pass 1 sample on checkerboard `parity` (0 or 1). */
export function checkerboardIsFresh(fullX: number, y: number, parity: number): boolean {
  return ((fullX + y + parity) & 1) === 0;
}

const WX_R_EARTH = 6371000.0;
const WX_NEAR = 85.0;
const WX_MAX_DIST = 120000.0;
const WX_CIRRUS_MAX = 135000.0;
/** The march's steps: the length at distance t is (t + STEP_NEAR_M) times a small number; in empty air up to COARSE_STEP times longer (less far away, where a stride would jump over whole clouds). */
const STEP_NEAR_M = 1800.0;
/** How much wider than its outline a cloud is searched for, in units of the flat cloud map. */
const EDGE_MARGIN = 0.2;
const COARSE_STEP = 3.5;
/** The same on the Low setting: its steps are long already, and longer strides find a thin cloud tip at one pixel and miss it at the next (speckles). */
const COARSE_STEP_LOW = 1.5;
/** On Low, a ray that keeps finding cloud and backing up may take this many times its planned steps. Cut short, it ends inside the clouds at one pixel and not at the next (speckles). */
const STEP_RESERVE_LOW = 2.0;
/** Short steps taken after the last cloud before the ray starts to stride again. */
const FINE_STEPS_AFTER = 3.0;

// Rain curtains (Build G2): the falling rain under shower cloud, seen from a distance (nearer than WX_NEAR the rain streaks of rain.ts take over).
const RAIN_STEPS = 10;
const RAIN_RANGE_M = 22000.0;
/** Extinction of the heaviest rain (per metre): about 550 m of sight through it. */
const RAIN_SIGMA = 0.0018;


// Sunlight inside a cloud, fitted to a Monte Carlo calculation of light bouncing hundreds of times through 40 sample cloud fields with the sun 4 to 58
// degrees up (light1, see BUILD-LIGHT1-cloud-light.md): the bright rim towards the sun, and the body, lit from the side and (more so towards its top)
// from above. `gain` is brightness, `g` how much it favours looking towards the sun, `fade` how fast it dies with optical depth, `height` how much of it
// a low sun loses (below 0: gains).
const SUN_RIM = { gain: 0.072, g: 0.708, height: -0.35, fade: 2.68 };
const SUN_BODY = { gain: 0.38, g: 0.153, height: 0.65, fade: 0.28 };
const SUN_TOP = { base: 0.023, top: 0.56, height: 0.67 };
// The sky (skyModel.ts) is drawn about twice as bright, against the sun, as the ground's sunlight is: to look right in front of that sky a cloud needs
// 2.1 times the ground's sunlight. The sky's own light on it is taken down a little, so that sunlit tops stay below pure white.
const CLOUD_SUN = 2.1;
const CLOUD_SKY = 0.8;

const wxHGNode = Fn(([cosTheta, g]: [TslVal, TslVal]) => {
  const g2 = g.mul(g);
  return float(1.0).sub(g2).div(pow(max(float(1.0).add(g2).sub(g.mul(2.0).mul(cosTheta)), 0.012), 1.5));
});

const wxSphereHitNode = Fn(([camAlt, dz, zLayer]: [TslVal, TslVal, TslVal]) => {
  const b = float(WX_R_EARTH).add(camAlt).mul(dz);
  const c = camAlt.sub(zLayer).mul(float(2.0 * WX_R_EARTH).add(camAlt).add(zLayer));
  const disc = b.mul(b).sub(c);
  const out = vec2(-1.0).toVar();
  If(disc.greaterThanEqual(0.0), () => {
    const sq = sqrt(disc);
    If(c.lessThan(0.0), () => {
      const tExit = b.greaterThanEqual(0.0).select(c.negate().div(max(b.add(sq), 1e-4)), b.negate().add(sq));
      out.assign(vec2(-1.0, tExit));
    }).ElseIf(b.lessThan(0.0), () => {
      const tFar = b.negate().add(sq);
      const tNear = c.div(max(tFar, 1e-4));
      out.assign(vec2(tNear, tFar));
    });
  });
  return out;
});

const wxShellRangeNode = (camAlt: TslVal, dz: TslVal, base: TslVal, H: TslVal): { valid: TslVal; t0: TslVal; t1: TslVal } => {
  const top = base.add(H);
  const hIn = wxSphereHitNode(camAlt, dz, base);
  const hOut = wxSphereHitNode(camAlt, dz, top);
  const valid = float(0.0).toVar();
  const t0 = float(1e9).toVar();
  const t1 = float(1e9).toVar();

  If(hOut.y.greaterThan(0.0), () => {
    const ok = float(1.0).toVar();
    If(camAlt.lessThan(base), () => {
      If(hIn.y.lessThanEqual(0.0), () => {
        ok.assign(0.0);
      }).Else(() => {
        t0.assign(hIn.y);
        t1.assign(hOut.y);
      });
    }).ElseIf(camAlt.greaterThan(top), () => {
      If(hOut.x.lessThanEqual(0.0), () => {
        ok.assign(0.0);
      }).Else(() => {
        t0.assign(hOut.x);
        t1.assign(hIn.x.greaterThan(0.0).select(hIn.x, hOut.y));
      });
    }).Else(() => {
      t0.assign(0.0);
      t1.assign(hIn.x.greaterThan(0.0).select(hIn.x, hOut.y));
    });

    If(ok.greaterThan(0.5), () => {
      t0.assign(max(t0, WX_NEAR));
      t1.assign(min(t1, WX_MAX_DIST));
      If(t1.greaterThan(t0.add(1.0)), () => {
        valid.assign(1.0);
      });
    });
  });

  return { valid, t0, t1 };
};

/** Overhead, the high veil fades out between these two distances: closer than the first it is not drawn at all. */
const WX_CIRRUS_CLEAR = 380.0;
/** How much the veil counts, next to other cloud, in the one distance kept for each pixel. */
const VEIL_DISTANCE_SHARE = 0.03;
/**
 * Where a ray meets the high ice cloud, which is drawn as one thin sheet halfway up its layer. Inside the layer a ray only meets the part above the
 * camera or the part below it: the sheet then lies halfway through that part and is as much fainter as the part is thinner (`share`). So climbing
 * through the layer it thins away overhead and gathers underneath, instead of the sheet cutting across the view.
 */
const wxCirrusHitNode = (camAlt: TslVal, dz: TslVal, base: TslVal, H: TslVal): { t: TslVal; alt: TslVal; share: TslVal } => {
  const up = dz.greaterThanEqual(0.0);
  const inside = clamp(camAlt.sub(base).div(max(H, 1.0)), 0.0, 1.0);
  const within = camAlt.greaterThan(base).and(camAlt.lessThan(base.add(H)));
  const part = within.select(up.select(float(1.0).sub(inside), inside), float(1.0));
  const alt = within.select(up.select(base.add(H).sub(H.mul(part).mul(0.5)), base.add(H.mul(part).mul(0.5))), base.add(H.mul(0.5))).toVar();
  const hit = wxSphereHitNode(camAlt, dz, alt);
  const t = camAlt.lessThan(alt).select(hit.y, hit.x).toVar();
  return { t, alt, share: part.mul(smoothstep(WX_NEAR, WX_CIRRUS_CLEAR, t)) };
};

const wxCurvedAltNode = (camAlt: TslVal, dz: TslVal, t: TslVal): TslVal =>
  camAlt.add(t.mul(dz)).add(t.mul(t).mul(max(float(1.0).sub(dz.mul(dz)), 0.0)).div(2.0 * WX_R_EARTH));

const wxShapeScaleNode = (i: TslVal): TslVal =>
  clamp(min(wxTslUniforms.M.element(i).x.mul(0.28), wxTslUniforms.L.element(i).y.mul(3.2)), 1500.0, 5800.0);

/** The billows of the 3D noise (its second and third channels) spread over 0 to 1; the same numbers are in WeatherRig.visualCloudDensityAt. */
const wxBillowNode = (sn: TslVal): TslVal => clamp(sn.g.mul(0.7).add(sn.b.mul(0.3)).sub(0.2).mul(2.6), 0.0, 1.0);

const CloudMrt = struct({ col: 'vec4', dist: 'vec4' }, 'CloudMrt');

export interface CloudMarchNodes {
  material: NodeMaterial;
  uInvCurrVP: ReturnType<typeof uniform<Matrix4>>;
  uFullSize: ReturnType<typeof uniform<Vector2>>;
  uCloudParity: ReturnType<typeof uniform<number>>;
  uCamAlt: ReturnType<typeof uniform<number>>;
}

/**
 * Pass 1 Material: half-width checkerboard volumetric TSL cloud marcher outputting MRT `output` (premultiplied HDR RGBA)
 * and `dist` (transmittance-weighted distance normalised by CLOUD_DEPTH_SCALE).
 */
export function createCloudMarchMaterial(uCloudCfg: ReturnType<typeof uniform<Vector4>>): CloudMarchNodes {
  return cloudMarch(uCloudCfg, false);
}

/** The same march for the picture of the sky that water mirrors (skyMirror.ts): the whole sky, seen from as far below the sea as the camera is above it. */
export function createSkyMirrorMaterial(uCloudCfg: ReturnType<typeof uniform<Vector4>>): SkyMirrorMaterial {
  const m = cloudMarch(uCloudCfg, true);
  return { material: m.material, uCamAlt: m.uCamAlt, uBlend: m.uBlend };
}

function cloudMarch(uCloudCfg: ReturnType<typeof uniform<Vector4>>, mirror: boolean): CloudMarchNodes & { uBlend: ReturnType<typeof uniform<number>> } {
  const uBlend = uniform(1);
  // Size of one pixel at 1 m.
  const pixelM: TslVal = mirror ? float((Math.PI * 2) / SKY_MIRROR_W) : wxTslUniforms.view.y;
  const uInvCurrVP = uniform(new Matrix4());
  const uFullSize = uniform(new Vector2(1280, 720));
  const uCloudParity = uniform(0);
  const uCamAlt = uniform(100);

  const marchFn = Fn(() => {
    const rawPx = floor(viewportCoordinate.xy).toVar();
    const rowParity = mod(rawPx.y.add(uCloudParity), 2.0).toVar();
    const fullX = (mirror ? rawPx.x : rawPx.x.mul(2.0).add(rowParity)).toVar();
    const fullPx = vec2(fullX, rawPx.y).toVar();
    const fullUv = fullPx.add(0.5).div(max(uFullSize, vec2(2.0))).toVar();
    // viewportUV.y is 0 at top -> NDC y is +1 at top, -1 at bottom
    const ndc = vec2(fullUv.x.mul(2.0).sub(1.0), float(1.0).sub(fullUv.y.mul(2.0)));
    const relFar = uInvCurrVP.mul(vec4(ndc, 1.0, 1.0));
    const signW = relFar.w.greaterThanEqual(0.0).select(float(1.0), float(-1.0));
    const dir = (mirror ? skyMirrorDir(fullPx.add(0.5)) : normalize(relFar.xyz.div(max(abs(relFar.w), 1e-5)).mul(signW))).toVar();
    const d = vec3(dir.x, dir.z.negate(), dir.y).toVar();
    const camAlt = mirror ? uCamAlt.negate() : max(uCamAlt, 1.0);
    const cosS = dot(d, wxTslUniforms.sun).toVar();

    const bnRaw = texSampleLod(wxTslUniforms.blueNoiseTex, fullPx.div(64.0), 0.0).r;
    // A part of the mirrored sky is drawn once in so many frames: its grain goes by its own turns, or it would hardly change from one to the next.
    const turn = mirror ? floor(wxTslUniforms.frame.div(SKY_MIRROR_PARTS)) : wxTslUniforms.frame;
    const bn = fract(bnRaw.add(turn.mul(0.61803398875)));

    // Ray-invariant scattering terms hoisted once per pixel out of the 68-step march loop.
    const sunUp = max(wxTslUniforms.sun.z, 0.03);
    const sunRim = wxHGNode(cosS, float(SUN_RIM.g)).mul(pow(sunUp, SUN_RIM.height)).mul(SUN_RIM.gain * CLOUD_SUN).toVar();
    const sunBody = wxHGNode(cosS, float(SUN_BODY.g)).mul(pow(sunUp, SUN_BODY.height)).mul(SUN_BODY.gain * CLOUD_SUN).toVar();
    const sunBack = wxHGNode(cosS, float(-0.25)).mul(pow(sunUp, SUN_BODY.height)).mul(SUN_BODY.gain * CLOUD_SUN * 0.28).toVar();
    const sunTop = pow(sunUp, SUN_TOP.height).mul(CLOUD_SUN).toVar();
    const sunDeep = pow(sunUp, 0.4).mul(CLOUD_SUN * 0.22).toVar();
    const powderMix = smoothstep(0.4, -0.5, cosS).mul(0.55).toVar();
    const sunlight = (tau: TslVal, h: TslVal): TslVal => {
      const powder = mix(float(1.0), float(1.0).sub(exp(tau.mul(-2.2))).mul(1.35).add(0.28), powderMix);
      const bodyTerm = sunBody.add(sunBack).add(sunTop.mul(h.mul(SUN_TOP.top).add(SUN_TOP.base))).mul(exp(tau.mul(-SUN_BODY.fade))).mul(powder);
      return sunRim.mul(exp(tau.mul(-SUN_RIM.fade))).add(bodyTerm).add(sunDeep.mul(exp(tau.mul(-0.18))));
    };
    const skyTopCol = mix(wxTslUniforms.haze, wxTslUniforms.zenith, 0.28).mul(1.14).toVar();
    const skyBotCol = mix(wxTslUniforms.amb.mul(cloudUnderlight(d, camAlt)), wxTslUniforms.haze.mul(vec3(0.68, 0.74, 0.84)), 0.45).toVar();
    const raySunAlign5 = pow(max(dot(dir, normalize(atmoUniforms.sunDir)), 0.0), 5.0).toVar();

    const ta = Array.from({ length: CLOUD_LAYERS }, () => float(1e9).toVar());
    const tb = Array.from({ length: CLOUD_LAYERS }, () => float(1e9).toVar());
    const isCir = Array.from({ length: CLOUD_LAYERS }, () => float(0.0).toVar());

    for (let idx = 0; idx < CLOUD_LAYERS; idx++) {
      const i = int(idx);
      const l = wxTslUniforms.L.element(i);
      const m = wxTslUniforms.M.element(i);
      const active = wxTslUniforms.mapOn.greaterThanEqual(0.5).or(l.z.greaterThanEqual(0.002));
      If(active, () => {
        const cirFlag = m.z.greaterThan(0.3);
        If(cirFlag, () => {
          isCir[idx]!.assign(1.0);
          const { t } = wxCirrusHitNode(camAlt, d.z, l.x, l.y);
          If(t.greaterThan(WX_NEAR).and(t.lessThan(WX_CIRRUS_MAX)), () => {
            ta[idx]!.assign(t);
            tb[idx]!.assign(t.add(1.0));
          });
        }).Else(() => {
          const sh = wxShellRangeNode(camAlt, d.z, l.x, l.y);
          If(sh.valid.greaterThan(0.5), () => {
            ta[idx]!.assign(sh.t0);
            tb[idx]!.assign(sh.t1);
          });
        });
      });
    }

    const col = vec3(0.0).toVar();
    const T = float(1.0).toVar();
    const tWeighted = float(0.0).toVar();
    const wSum = float(0.0).toVar();
    // The same sum with the distance squared (km), for how far the cloud reaches along the ray.
    const tSquares = float(0.0).toVar();

    const sunDir3 = normalize(vec3(wxTslUniforms.sun.xy, max(wxTslUniforms.sun.z, 0.08)));

    // Precompute distant horizon LUT blend once per ray when any layer extends past 45 km.
    const raySkyHorizon = atmoUniforms.horizon.toVar();
    const hasFarHit = ta[0]!.lessThan(1e8).and(tb[0]!.greaterThan(45000.0))
      .or(ta[1]!.lessThan(1e8).and(tb[1]!.greaterThan(45000.0)))
      .or(ta[2]!.lessThan(1e8).and(tb[2]!.greaterThan(45000.0)));
    If(atmoUniforms.skyMatch.greaterThan(0.5).and(hasFarHit), () => {
      raySkyHorizon.assign(evalSkyRadianceNode(vec3(dir.x, 0.0, dir.z), camAlt, float(0.0)));
    });

    const evalStepAerial = (distM: TslVal, targetAltM: TslVal): TslVal => {
      const k = float(1.0).div(max(atmoUniforms.hazeScaleM, float(1.0)));
      const aH = max(camAlt, 0.0);
      const bH = max(targetAltM, 0.0);
      const dH = bH.sub(aH).mul(k);
      const midH = exp(aH.add(bH).mul(-0.5).mul(k));
      const exactH = exp(aH.negate().mul(k)).sub(exp(bH.negate().mul(k))).div(max(abs(dH), 0.01).mul(step(0.0, dH).mul(2.0).sub(1.0)));
      const hMean = mix(midH, exactH, smoothstep(0.008, 0.02, abs(dH)));
      const hFactor = float(1.0).add(atmoUniforms.hazeStrength.mul(hMean));
      const dHaze = atmoUniforms.hazeDensity;
      const fogFactor = float(1.0).sub(exp(dHaze.mul(dHaze).mul(distM).mul(distM).mul(hFactor).negate()));

      const altBlue = smoothstep(120.0, 1100.0, bH).mul(smoothstep(3000.0, 26000.0, distM));
      const baseAerial = mix(atmoUniforms.horizon, atmoUniforms.horizon.mul(vec3(0.86, 0.94, 1.11)), altBlue.mul(0.65));
      const mieIn = atmoUniforms.sunTint.mul(smoothstep(4000.0, 48000.0, distM).mul(raySunAlign5).mul(0.24).mul(atmoUniforms.sunStrength));
      const farMatch = smoothstep(45000.0, 210000.0, distM).mul(atmoUniforms.skyMatch);
      const aerialCol = mix(baseAerial.add(mieIn), raySkyHorizon, farMatch);
      return vec4(aerialCol, clamp(fogFactor, 0.0, 1.0));
    };

    const evalCirrus = (i: TslVal) => {
      const l = wxTslUniforms.L.element(i);
      const { t, alt: midAlt, share } = wxCirrusHitNode(camAlt, d.z, l.x, l.y);
      If(t.greaterThan(WX_NEAR).and(t.lessThan(WX_CIRRUS_MAX)), () => {
        const relEn = d.xy.mul(t);
        const lp = wxLocalLayerNode(i, relEn);
        const cover = lp.x;
        If(cover.greaterThanEqual(0.01), () => {
          const dVec = wxTslUniforms.D.element(i);
          const cs = dVec.z;
          const sn = dVec.w;
          // Mares' tails: ice falling out of small heads and drawn out by the wind, so long along it and fine across it. The repeats are whole
          // numbers, so the picture does not jump when the wrapped origin passes from 1 back to 0.
          const drawn = vec2(cs.mul(relEn.x).add(sn.mul(relEn.y)).mul(CIRRUS_STRETCH), sn.negate().mul(relEn.x).add(cs.mul(relEn.y)));
          const baseUv = wxTslUniforms.detail0.element(i).add(drawn.div(13500.0));
          const cFoot = max(t.mul(pixelM).mul(1.8), 120.0);
          const cLod = clamp(log2(max(cFoot.div(13500.0 / 64.0), 1.0)), 0.0, 2.8);
          const warpSample = tex3DSampleLod(wxTslUniforms.shape3D, vec3(baseUv, float(0.18).add(wxTslUniforms.time.mul(0.0003))), cLod);
          const bend = warpSample.gb.sub(0.4).mul(vec2(0.10, 0.16));
          const c1 = tex3DSampleLod(wxTslUniforms.detail3D, vec3(baseUv.add(bend), 0.31), cLod);
          const c2 = tex3DSampleLod(wxTslUniforms.detail3D, vec3(baseUv.add(bend.mul(0.6)).mul(vec2(1.0, 4.0)), 0.64), min(cLod.add(0.4), 2.8));

          const thresh = mix(0.62, 0.22, clamp(cover, 0.0, 1.0));
          const macroPatch = smoothstep(thresh, thresh.add(0.42), c1.a.mul(0.6).add(warpSample.g.mul(0.5)));
          const feather = smoothstep(0.30, 0.78, c2.a);
          const dens = macroPatch.mul(float(0.18).add(feather.mul(0.82))).mul(smoothstep(0.0, 0.08, cover));
          If(dens.greaterThanEqual(0.004), () => {
            const distFade = float(1.0).sub(smoothstep(40000.0, WX_CIRRUS_MAX, t));
            const elevFade = smoothstep(0.03, 0.18, abs(d.z));
            const a = clamp(dens.mul(float(0.38).add(cover.mul(0.34))), 0.0, 0.54).mul(distFade).mul(elevFade).mul(share);
            If(a.greaterThanEqual(0.003), () => {
              const ph = mix(0.88, wxHGNode(cosS, float(0.58)), 0.38);
              const direct = wxTslUniforms.tint.mul(wxTslUniforms.view.w.mul(1.22)).mul(float(0.68).add(ph.mul(0.38)));
              const amb = mix(wxTslUniforms.haze, wxTslUniforms.zenith, 0.25).mul(0.85);
              const aer = evalAerialPerspectiveNode(dir, min(t, 65000.0), camAlt, midAlt);
              const cCol = mix(direct.add(amb), aer.rgb, clamp(aer.a.mul(0.72), 0.0, 0.82));
              const w = T.mul(a);
              col.addAssign(cCol.mul(w));
              // The veil hardly counts in the picture's one distance: averaged with cloud far below or in front of it, it would put both at a height
              // where neither is, and the ground would show through as dots.
              const far = w.mul(VEIL_DISTANCE_SHARE);
              tWeighted.addAssign(far.mul(t));
              tSquares.addAssign(far.mul(t).mul(t).mul(1e-6));
              wSum.addAssign(far);
              T.mulAssign(float(1.0).sub(a));
            });
          });
        });
      });
    };

    // Storm cells (tsl/stormNodes.ts) are marched first, on their own; the result is laid in where the layers' march reaches their distance.
    const stormCol = vec3(0.0).toVar();
    const stormT = float(1.0).toVar();
    const stormDist = float(1e9).toVar();
    If(stormTsl.count.greaterThan(0), () => {
      const s = marchStorms({
        d, camAlt, bn,
        steps: clamp(uCloudCfg.x.mul(1.05), 22.0, 64.0),
        shape3D: wxTslUniforms.shape3D,
        detail3D: wxTslUniforms.detail3D,
        pixel: pixelM,
        time: wxTslUniforms.time as unknown as TslVal,
        sunDir: sunDir3,
        light: (relEn, alt, dist, tau, _dens, h, crease, rain, tall) => {
          const sunny = wxTslUniforms.tint.mul(wxTslUniforms.view.w).mul(sunlight(tau, clamp(h, 0.0, 1.0)));
          // The underside of a storm is the darkest cloud there is; its crown sees the whole sky.
          const sky = mix(skyBotCol.mul(mix(0.50, 0.30, tall)), skyTopCol, smoothstep(0.02, 0.85, h)).mul(mix(0.45, 1.0, exp(tau.mul(-0.25)))).mul(0.84);
          const cloudCol = sunny.add(sky).mul(crease);
          // Falling rain is grey against the light, snow paler.
          const fwd = min(wxHGNode(cosS, float(0.4)), 5.0).mul(0.05);
          const rainCol = wxTslUniforms.amb.mul(mix(0.42, 0.20, tall)).mul(mix(1.0, 0.72, clamp(h.mul(12.0).add(1.0), 0.0, 1.0))).add(wxTslUniforms.tint.mul(wxTslUniforms.view.w).mul(fwd));
          const raw = mix(cloudCol, rainCol, rain).toVar();
          If(wxTslUniforms.lightningPos.w.greaterThan(0.005), () => {
            const dLt = length(vec3(relEn.sub(wxTslUniforms.lightningPos.xy), alt.sub(wxTslUniforms.lightningPos.z).mul(0.7)));
            raw.addAssign(wxTslUniforms.lightningColor.mul(exp(dLt.div(-3600.0)).mul(wxTslUniforms.lightningPos.w).mul(3.0)));
          });
          // A storm stands above most of the haze, and its white crown shows from very far off: less haze on it than on the low cloud.
          const aer = evalStepAerial(dist.mul(mix(0.85, 0.32, smoothstep(0.0, 0.5, h))), max(alt, 0.0));
          return mix(raw, aer.rgb, clamp(aer.a.mul(mix(0.80, 0.55, smoothstep(0.0, 0.5, h))), 0.0, 0.85));
        },
      });
      stormCol.assign(s.col);
      stormT.assign(s.T);
      stormDist.assign(s.dist);
    });
    const layStorms = () => {
      const w = T.mul(float(1.0).sub(stormT)).toVar();
      col.addAssign(stormCol.mul(T));
      tWeighted.addAssign(w.mul(stormDist));
      tSquares.addAssign(w.mul(stormDist).mul(stormDist).mul(1e-6));
      wSum.addAssign(w);
      T.mulAssign(stormT);
      stormDist.assign(1e9);
    };

    const marchLayer = (i: TslVal, t0: TslVal, t1: TslVal) => {
      const l = wxTslUniforms.L.element(i);
      const m = wxTslUniforms.M.element(i);
      const dVec = wxTslUniforms.D.element(i);
      const base = l.x;
      const H = l.y;
      const cell = m.x;
      const shapeScale = wxShapeScaleNode(i);
      const shapeScaleZ = clamp(H.mul(1.15), 950.0, 2900.0);
      const windDir = vec2(dVec.z, dVec.w);

      // Step length grows with distance (what is far away is small on the screen). Empty air is crossed in long steps that only look at the
      // flat cloud map; at the first cloud the ray backs up and goes on in short steps, which is where all the detail and light work is.
      const layerBudget = i.equal(1).select(min(uCloudCfg.x.mul(0.6), 34.0), uCloudCfg.x);
      const nSteps = int(clamp(layerBudget, 12.0, float(CLOUD_MAX_STEPS)));
      const fineK = max(log2(t1.add(STEP_NEAR_M).div(t0.add(STEP_NEAR_M))).mul(0.6931).div(float(nSteps).mul(1.7)), 0.0035).toVar();
      const isLow = uCloudCfg.x.lessThan(26.0);
      const stride = isLow.select(float(COARSE_STEP_LOW), float(COARSE_STEP)).toVar();
      const stepLimit = isLow.select(int(float(nSteps).mul(STEP_RESERVE_LOW)), nSteps).toVar();
      const t = t0.toVar();
      const fine = float(0.0).toVar();
      // 1 while the ray is beside a cloud but not in it: the steps there may be longer.
      const beside = float(0.0).toVar();

      Loop(CLOUD_MAX_STEPS, ({ i: k }) => {
        If(int(k).greaterThanEqual(stepLimit).or(T.lessThan(0.03)).or(t.greaterThanEqual(t1)), () => {
          Break();
        });
        const searching = fine.lessThan(0.5).toVar();
        // Behind cloud that already hides most of the view the steps may be longer: what they add is weighted by what still shows through.
        const dt = t.add(STEP_NEAR_M).mul(fineK).mul(mix(2.4, 1.0, T)).mul(searching.select(mix(stride, 1.5, smoothstep(6000.0, 35000.0, t)), beside.mul(0.8).add(1.0))).toVar();
        beside.assign(0.0);
        const segA = t.toVar();
        If(segA.greaterThan(stormDist), () => {
          layStorms();
        });
        const tm = min(segA.add(dt.mul(bn)), t1).toVar();
        t.addAssign(dt);
        fine.assign(max(fine.sub(1.0), 0.0));

        const alt = wxCurvedAltNode(camAlt, d.z, tm);
        const h01 = alt.sub(base).div(H);
        If(h01.greaterThan(0.001).and(h01.lessThan(0.999)), () => {
          const relEn = d.xy.mul(tm);
          const lp = wxLocalLayerNode(i, relEn);
          If(lp.x.greaterThanEqual(0.004), () => {
            const cover = lp.x;
            const puff = lp.y;
            const rainShare = clamp(lp.w, 0.0, 1.0);
            const foot = max(tm.mul(pixelM).mul(1.85), dt.mul(0.42));
            const macroLod = clamp(log2(max(foot.div(cell.div(256.0)), 1.0)), 0.0, 4.5);
            const detailFade = float(1.0).sub(smoothstep(16000.0, 44000.0, tm)).mul(uCloudCfg.w);

            // The flat cloud map is slid sideways by an amount that changes with height, so the sides of a heap curve and lean. Read straight down it
            // stands every cloud on a sheer wall. The same formula is in WeatherRig.visualCloudDensityAt.
            const swayAt = wxTslUniforms.shape0.element(i).add(relEn.div(shapeScale)).mul(Math.PI * 2).toVar();
            const swayM = clamp(H.mul(0.17), 100.0, 420.0).mul(smoothstep(0.0, 0.3, h01)).mul(smoothstep(0.3, 0.65, puff));
            const relS = relEn.add(vec2(sin(swayAt.y.add(h01.mul(4.4))), sin(swayAt.x.sub(h01.mul(3.7)))).mul(swayM)).toVar();
            const org = wxOrganisationNode(i, relS, macroLod, puff, lp.w).toVar();
            const nMacro = wxNoiseOrgNode(i, relS, macroLod, puff, org);
            // Lumps smaller than the distance between samples would break up into crumbs, so they fade out as the samples get further apart.
            const lumpK = float(1.0).sub(smoothstep(240.0, 1100.0, foot).mul(0.75)).toVar();
            // How much the sides bulge: not in flat sheets, nor too far away to show it, nor on the Low setting, where it costs more than it shows.
            const bulge = smoothstep(0.3, 0.65, puff.mul(lumpK)).mul(step(26.0, uCloudCfg.x)).toVar();
            // A little more than the cloud's outline: the sides bulge out past the flat map (see `lean`), and the ray must look there too.
            const thNear = wxThickCovNode(cover, nMacro.add(bulge.mul(EDGE_MARGIN)), puff).toVar();
            If(thNear.greaterThanEqual(0.003), () => {
              const topPre = wxTopPuffNode(puff, thNear);
              If(h01.lessThanEqual(topPre.add(0.05)).and(searching), () => {
                // Found cloud while striding: go back to where this stride began and look again in short steps.
                t.assign(segA);
                fine.assign(FINE_STEPS_AFTER);
              }).ElseIf(h01.lessThanEqual(topPre.add(0.05)), () => {
                fine.assign(FINE_STEPS_AFTER);
                const shapeLod = clamp(log2(max(foot.div(shapeScale.div(96.0)), 1.0)), 0.0, 2.8);
                const sheared = relEn.add(windDir.mul(h01.mul(H).mul(0.16)));
                const uvShape = wxTslUniforms.shape0.element(i).add(sheared.div(shapeScale));
                const wShape = h01.mul(H).div(shapeScaleZ).add(float(i).mul(0.37));
                const sn = tex3DSampleLod(wxTslUniforms.shape3D, vec3(uvShape, wShape), shapeLod);

                // The outline bulges in and out with height, so a heap is not a column with straight sides and a lid.
                // The outline swells only where there is a cloud body to swell from: a thin fringe would turn into loose lumps.
                // The column is looked up a little to the side, by an amount that changes with height, so the sides bulge and lean at every height. This one look-up
                // decides where the cloud ends: a second limit taken from the flat map itself stands the cloud on a sheer, straight wall.
                const th = wxThickCovNode(cover, nMacro, puff).toVar();
                const leanBy = vec2(0.0).toVar();
                If(bulge.greaterThan(0.0), () => {
                  leanBy.assign(clamp(sn.gb.sub(0.42), -0.2, 0.2).mul(clamp(H.mul(1.9), 650.0, 2200.0)).mul(mix(0.55, 1.0, smoothstep(0.02, 0.35, h01))).mul(bulge));
                  th.assign(wxThickCovNode(cover, wxNoiseOrgNode(i, relS.add(leanBy), macroLod, puff, org), puff));
                });
                const thB = clamp(th.add(sn.g.sub(0.38).mul(mix(0.25, 0.75, puff)).mul(smoothstep(0.02, 0.35, h01)).mul(smoothstep(0.0, 0.22, th)).mul(lumpK)), 0.0, 1.0).toVar();
                beside.assign(step(th, 0.003));
                const topB = wxTopPuffNode(puff, thB);
                const baseMod = sn.g.sub(0.5).mul(0.11).mul(float(1.0).sub(smoothstep(0.0, 0.35, h01)));
                const hEff = clamp(h01.add(baseMod), 0.0, 1.0);
                // Cumulus congestus anvil crown flare near layer tops
                const anvil = smoothstep(0.64, 0.94, h01).mul(smoothstep(0.35, 0.92, puff));
                // Uneven tops: heaps on heaps for cumulus, soft swells for a layer. It only ever lowers the top, so nothing is cut flat by the slab.
                // The tallest tops lean away from the slab's ceiling instead of being cut off flat by it.
                const topRaw = topB.mul(mix(0.70, 1.12, sn.g.mul(0.6).add(sn.b.mul(0.4))));
                const topMod = clamp(min(topRaw, 0.72).add(float(1.0).sub(exp(max(topRaw.sub(0.72), 0.0).div(-0.25))).mul(0.25)), 0.06, 0.98);
                const baseRound = smoothstep(0.0, mix(0.24, 0.16, puff), hEff);
                const topStart = topMod.mul(mix(0.60, 0.32, puff));
                const topRound = float(1.0).sub(smoothstep(topStart, max(topMod, 0.05), hEff));
                const hGrad = baseRound.mul(topRound);

                If(hGrad.greaterThanEqual(0.003).and(thB.greaterThan(0.001)), () => {
                  const billow = mix(0.5, wxBillowNode(sn), lumpK);
                  const cov = smoothstep(0.0, mix(0.45, 0.30, puff), clamp(thB.add(anvil.mul(0.18)), 0.0, 1.0));
                  // How far inside the cloud's outline this is (0 at its edge, 1 in the middle), less what the billows bite out of it.
                  const inside = cov.mul(hGrad);
                  const bite = mix(0.34, 0.50, puff).sub(rainShare.mul(0.08));
                  const dPre = inside.sub(float(1.0).sub(billow).mul(bite)).toVar();

                  If(dPre.greaterThan(-0.23), () => {
                    const relief = float(0.0).toVar(); // the fine noise for the light: -1 in a small hollow, 1 on a small bump, 0 far away
                    If(detailFade.greaterThan(0.03), () => {
                      const detScale = shapeScale.mul(0.25);
                      const detScaleZ = shapeScaleZ.mul(0.34);
                      const detLod = clamp(log2(max(foot.div(detScale.div(48.0)), 1.0)), 0.0, 2.5);
                      const uvDet = wxTslUniforms.detail0.element(i).add(sheared.div(detScale));
                      const wDet = h01.mul(H).div(detScaleZ).sub(wxTslUniforms.time.mul(0.0014)).add(float(i).mul(0.53));
                      const dn = tex3DSampleLod(wxTslUniforms.detail3D, vec3(uvDet, wDet), detLod);
                      const hfFbm = clamp(dn.r.mul(0.55).add(dn.g.mul(0.28)).add(dn.b.mul(0.17)).sub(0.19).mul(2.4), 0.0, 1.0).toVar();
                      // Close by, a second, finer look at the same noise, so a cloud you fly past has curls of 10 to 40 m and not a smooth skin.
                      const nearK = float(1.0).sub(smoothstep(2500.0, 6500.0, tm));
                      If(nearK.greaterThan(0.02), () => {
                        const d2 = tex3DSampleLod(wxTslUniforms.detail3D, vec3(uvDet.mul(4.0), wDet.mul(4.0)), max(detLod, 0.0));
                        hfFbm.assign(clamp(hfFbm.add(d2.r.mul(0.6).add(d2.b.mul(0.4)).sub(0.40).mul(1.5).mul(nearK)), 0.0, 1.0));
                      });
                      const hfMod = mix(float(1.0).sub(hfFbm), hfFbm, clamp(h01.mul(1.45), 0.0, 1.0));
                      relief.assign(float(0.5).sub(hfMod).mul(2.0).mul(detailFade));
                      // Taken and given in equal parts, so the cloud does not grow as the fine noise fades with distance.
                      dPre.addAssign(float(0.5).sub(hfMod).mul(mix(0.28, 0.56, puff)).mul(detailFade));
                    });

                    const heightDensity = mix(0.66, 1.24, smoothstep(0.05, 0.55, hEff));
                    const localDens = clamp(smoothstep(0.0, mix(0.55, 0.24, puff), dPre).mul(heightDensity), 0.0, 1.0);
                    If(localDens.greaterThanEqual(0.003), () => {
                      const sigma = float(CLOUD_SIGMA).mul(lp.z).mul(1.18);
                      const nearFade = smoothstep(WX_NEAR, WX_NEAR + 360.0, tm);
                      const distFade = float(1.0).sub(smoothstep(70000.0, WX_MAX_DIST, tm)).mul(nearFade);
                      const a = float(1.0).sub(exp(sigma.negate().mul(localDens).mul(dt))).mul(distFade);

                      If(a.greaterThanEqual(0.002), () => {
                        // 2 to 6 looks towards the sun (early break once optically opaque)
                        const sunReach = clamp(H.mul(0.5).div(max(sunDir3.z, 0.35)), 280.0, 1500.0);
                        const sunTau = float(0.0).toVar();
                        const prevDist = float(0.0).toVar();
                        // Cloud seen through cloud gets a simpler shadow: little of its light reaches the eye.
                        const maxSunTaps = int(clamp(T.lessThan(0.5).select(min(uCloudCfg.y, 2.0), uCloudCfg.y), 1.0, 6.0)).toVar();
                        Loop(6, ({ i: stIdx }) => {
                          const stNode = int(stIdx);
                          If(stNode.greaterThanEqual(maxSunTaps).or(sunTau.greaterThan(4.2)), () => {
                            Break();
                          });
                          const fracS = float(stNode.add(1)).div(float(maxSunTaps));
                          const distS = sunReach.mul(fracS.mul(fracS));
                          const stepSpan = max(distS.sub(prevDist), 60.0);
                          prevDist.assign(distS);
                          const hs = alt.add(sunDir3.z.mul(distS)).sub(base).div(H);
                          If(hs.greaterThan(0.0).and(hs.lessThan(1.0)), () => {
                            // Next to the sample the billows themselves throw the shade; further on only the size of the clouds matters, and the flat map is enough.
                            If(stNode.equal(0), () => {
                            const ps = relEn.add(sunDir3.xy.mul(distS)).add(windDir.mul(hs.mul(H).mul(0.16)));
                            const ss = tex3DSampleLod(
                              wxTslUniforms.shape3D,
                              vec3(wxTslUniforms.shape0.element(i).add(ps.div(shapeScale)), hs.mul(H).div(shapeScaleZ).add(float(i).mul(0.37))),
                              shapeLod,
                            );
                            const insideS = cov.mul(float(1.0).sub(smoothstep(topMod.mul(0.5), topMod, hs)));
                            sunTau.addAssign(smoothstep(0.0, 0.30, insideS.sub(float(1.0).sub(wxBillowNode(ss)).mul(bite))).mul(stepSpan).mul(sigma).mul(1.9));
                            }).Else(() => {
                            // The column the light passes through there, not the one it ends in: so the side of a heap towards a low sun is bright.
                            const thS = wxThickCovNode(cover, wxNoiseOrgNode(i, relS.add(leanBy).add(sunDir3.xy.mul(distS)), macroLod.add(1.0), puff, org), puff);
                            const topS = max(wxTopPuffNode(puff, thS).mul(0.9), 0.05);
                            const gs = smoothstep(0.0, 0.12, hs).mul(float(1.0).sub(smoothstep(topS.mul(0.7), topS, hs)));
                            sunTau.addAssign(smoothstep(0.05, 0.45, thS).mul(gs).mul(stepSpan).mul(sigma).mul(1.1));
                            });
                          });
                        });

                        const stormBase = mix(1.0, 0.64, rainShare.mul(float(1.0).sub(smoothstep(0.02, 0.58, h01))));

                        const directCol = wxTslUniforms.tint
                          .mul(wxTslUniforms.view.w)
                          .mul(sunlight(sunTau, h01))
                          .mul(mix(1.0, 0.54, rainShare.mul(float(1.0).sub(smoothstep(0.05, 0.55, h01)))));
                        // Sky and ground light bounce around until they leave again, so none is lost inside: only the share from above changes with height.
                        const ambCol = mix(skyBotCol, skyTopCol, h01.mul(0.87).add(0.13));
                        // The creases between billows see less of the sky and of the sun than their crowns do.
                        const crease = mix(1.0, mix(0.60, 1.08, smoothstep(0.05, 0.75, billow)).mul(relief.mul(0.20).add(1.0)), mix(0.7, 1.0, puff));
                        const rawLit = directCol.add(ambCol.mul(stormBase).mul(CLOUD_SKY)).mul(crease).toVar();

                        If(wxTslUniforms.lightningPos.w.greaterThan(0.005), () => {
                          const dLt = length(vec3(relEn.sub(wxTslUniforms.lightningPos.xy), alt.sub(wxTslUniforms.lightningPos.z)));
                          rawLit.addAssign(wxTslUniforms.lightningColor.mul(exp(dLt.div(4800.0).negate()).mul(wxTslUniforms.lightningPos.w).mul(2.4)));
                        });

                        If(wxTslUniforms.townGlow0.w.greaterThan(0.005).and(alt.lessThan(2200.0)), () => {
                          const dG0 = length(relEn.sub(wxTslUniforms.townGlow0.xy)).div(max(wxTslUniforms.townGlow0.z, 100.0));
                          const dG1 = length(relEn.sub(wxTslUniforms.townGlow1.xy)).div(max(wxTslUniforms.townGlow1.z, 100.0));
                          const baseFade = float(1.0).sub(smoothstep(0.0, 0.45, h01));
                          const townK = exp(dG0.mul(dG0).negate()).mul(wxTslUniforms.townGlow0.w)
                            .add(exp(dG1.mul(dG1).negate()).mul(wxTslUniforms.townGlow1.w));
                          rawLit.addAssign(vec3(1.0, 0.50, 0.16).mul(townK.mul(baseFade).mul(0.048)));
                        });

                        const aer = evalStepAerial(tm, alt);
                        const lightCol = mix(rawLit, aer.rgb, clamp(aer.a.mul(0.84), 0.0, 0.90));

                        const w = T.mul(a);
                        col.addAssign(lightCol.mul(w));
                        tWeighted.addAssign(w.mul(tm));
                        tSquares.addAssign(w.mul(tm).mul(tm).mul(1e-6));
                        wSum.addAssign(w);
                        T.mulAssign(float(1.0).sub(a));
                      });
                    });
                  });
                });
              });
            });
          });
        });
      });
    };


    // Rain curtains (Build G2): the rain under shower cloud, drawn where the simulation says it rains (the same cloud-core rule as sim/weather.ts rainAt).
    const marchRain = (i: TslVal) => {
      const l = wxTslUniforms.L.element(i);
      const m = wxTslUniforms.M.element(i);
      const dVec = wxTslUniforms.D.element(i);
      const base = l.x;
      const windDir = vec2(dVec.z, dVec.w);
      const mapOn = wxTslUniforms.mapOn.greaterThanEqual(0.5);
      const rains = mapOn.or(m.w.greaterThan(0.01));
      const present = mapOn.or(l.z.greaterThanEqual(0.002));
      If(m.z.lessThan(0.3).and(rains).and(present).and(camAlt.lessThan(base)), () => {
        const sh = wxShellRangeNode(camAlt, d.z, float(0.0), base);
        If(sh.valid.greaterThan(0.5), () => {
          const t0 = sh.t0;
          const span = min(sh.t1.sub(t0), float(RAIN_RANGE_M));
          const nSteps = int(clamp(uCloudCfg.x.mul(0.16), 5.0, float(RAIN_STEPS)));
          const invN = float(1.0).div(float(nSteps));
          Loop(RAIN_STEPS, ({ i: k }) => {
            const kNode = int(k);
            If(kNode.greaterThanEqual(nSteps), () => {
              Break();
            });
            const f0 = pow(float(kNode).mul(invN), 1.5);
            const f1 = pow(float(kNode.add(1)).mul(invN), 1.5);
            const segA = t0.add(span.mul(f0));
            const dt = span.mul(f1.sub(f0));
            const tm = segA.add(dt.mul(bn));
            const alt = wxCurvedAltNode(camAlt, d.z, tm);
            If(alt.greaterThan(0.0).and(alt.lessThan(base)), () => {
              const relEn = d.xy.mul(tm);
              // The rain leans downwind as it falls: look up at the cloud a little upwind of where the rain is.
              const rp = relEn.add(windDir.mul(base.sub(alt).mul(0.28)));
              const lp = wxLocalLayerNode(i, rp);
              If(lp.w.greaterThan(0.02).and(lp.x.greaterThan(0.08)), () => {
                const foot = max(tm.mul(pixelM).mul(1.85), dt.mul(0.42));
                const macroLod = clamp(log2(max(foot.div(m.x.div(256.0)), 1.0)), 0.0, 4.5);
                const nMacro = wxNoisePuffNode(i, rp, macroLod, lp.y, lp.w);
                const thr = float(0.78).sub(smoothstep(0.85, 1.0, lp.x));
                // A little wider than the simulation's core so the edge of a shaft is soft, not a wall.
                const core = smoothstep(thr.sub(0.05), thr.add(0.16), nMacro);
                const th = wxThickCovNode(lp.x, nMacro, lp.y);
                const rainAmt = clamp(lp.w.mul(core).mul(wxTslUniforms.rainK), 0.0, 1.0).mul(smoothstep(0.03, 0.2, th));
                If(rainAmt.greaterThan(0.01), () => {
                  // Streaks: noise that varies a lot sideways and very little up and down.
                  const detLod = clamp(log2(max(foot.div(420.0 / 48.0), 1.0)), 0.0, 2.5);
                  const dn = tex3DSampleLod(
                    wxTslUniforms.detail3D,
                    vec3(wxTslUniforms.detail0.element(i).add(rp.div(420.0)), alt.div(5200.0).add(wxTslUniforms.time.mul(0.0004))),
                    detLod,
                  );
                  const streak = mix(0.4, 1.3, smoothstep(0.2, 0.8, dn.g));
                  const hUp = clamp(alt.div(max(base, 1.0)), 0.0, 1.0);
                  const sigma = float(RAIN_SIGMA).mul(rainAmt).mul(streak).mul(mix(1.0, 0.8, hUp));
                  const nearFade = smoothstep(WX_NEAR, WX_NEAR + 160.0, tm);
                  const a = float(1.0).sub(exp(sigma.negate().mul(dt))).mul(nearFade);
                  If(a.greaterThanEqual(0.002), () => {
                    // Grey sky light with a little sun scattered forward when the sun is behind the rain; darker up under the cloud.
                    const fwd = min(wxHGNode(cosS, float(0.5)), 6.0).mul(0.12);
                    const direct = wxTslUniforms.tint.mul(wxTslUniforms.view.w).mul(fwd).mul(0.35);
                    const ambient = wxTslUniforms.amb.mul(mix(0.86, 0.55, hUp));
                    const rawLit = ambient.add(direct).toVar();
                    If(wxTslUniforms.lightningPos.w.greaterThan(0.005), () => {
                      const dLt = length(vec3(relEn.sub(wxTslUniforms.lightningPos.xy), alt.sub(wxTslUniforms.lightningPos.z)));
                      rawLit.addAssign(wxTslUniforms.lightningColor.mul(exp(dLt.div(4800.0).negate()).mul(wxTslUniforms.lightningPos.w).mul(1.4)));
                    });
                    const aer = evalAerialPerspectiveNode(dir, tm, camAlt, alt);
                    const lightCol = mix(rawLit, aer.rgb, clamp(aer.a.mul(0.55), 0.0, 0.6));
                    const w = T.mul(a);
                    col.addAssign(lightCol.mul(w));
                    tWeighted.addAssign(w.mul(tm));
                    tSquares.addAssign(w.mul(tm).mul(tm).mul(1e-6));
                    wSum.addAssign(w);
                    T.mulAssign(float(1.0).sub(a));
                  });
                });
              });
            });
          });
        });
      });
    };

    If(wxTslUniforms.rainK.greaterThan(0.01), () => {
      marchRain(int(0));
      marchRain(int(1));
      // Rainbows: sun low and behind you, sunlit rain ahead: a bow 42 degrees from the point opposite the sun (and a faint second one at 51).
      const rainA = clamp(float(1.0).sub(T), 0.0, 1.0);
      const ang = acos(clamp(cosS.negate(), -1.0, 1.0)).mul(57.29578);
      If(
        rainA.greaterThan(0.04)
          .and(ang.greaterThan(36.0))
          .and(ang.lessThan(55.0))
          .and(wxTslUniforms.sun.z.greaterThan(0.02))
          .and(wxTslUniforms.sun.z.lessThan(0.69))
          .and(wxTslUniforms.view.w.greaterThan(0.55)),
        () => {
          const meanT = tWeighted.div(max(wSum, 1e-5));
          const sv = max(wxSunVisNode(d.xy.mul(meanT), wxCurvedAltNode(camAlt, d.z, meanT)), wxTslUniforms.bowForce);
          const p1 = clamp(ang.sub(40.0).div(2.5), 0.0, 1.0);
          const band1 = smoothstep(0.0, 0.15, p1).mul(float(1.0).sub(smoothstep(0.85, 1.0, p1))).mul(step(40.0, ang)).mul(step(ang, 42.5));
          const p2 = clamp(float(53.5).sub(ang).div(2.6), 0.0, 1.0);
          const band2 = smoothstep(0.0, 0.2, p2).mul(float(1.0).sub(smoothstep(0.8, 1.0, p2))).mul(step(50.9, ang)).mul(step(ang, 53.5)).mul(0.22);
          const p = mix(p1, p2, band2.greaterThan(band1).select(float(1.0), float(0.0)));
          const band = max(band1, band2);
          // Violet on the inside of the primary bow, red on the outside (the second bow is the other way round).
          const spec = vec3(
            smoothstep(0.50, 0.95, p).add(float(0.35).mul(float(1.0).sub(smoothstep(0.0, 0.25, p)))),
            smoothstep(0.20, 0.50, p).mul(float(1.0).sub(smoothstep(0.55, 0.95, p))),
            float(1.0).sub(smoothstep(0.10, 0.55, p)),
          );
          // The sky inside the primary bow is a little brighter than outside it.
          const glow = smoothstep(36.0, 41.5, ang).mul(float(1.0).sub(smoothstep(41.5, 43.0, ang))).mul(0.06);
          const strength = rainA.mul(sv).mul(wxTslUniforms.view.w).mul(float(1.0).sub(smoothstep(0.45, 0.69, wxTslUniforms.sun.z)));
          col.addAssign(wxTslUniforms.tint.mul(spec.mul(band).mul(0.75).add(vec3(glow))).mul(strength));
        },
      );
    });

    const used0 = float(0.0).toVar();
    const used1 = float(0.0).toVar();
    const used2 = float(0.0).toVar();
    Loop(3, () => {
      If(T.lessThan(0.025), () => {
        Break();
      });
      const best = int(-1).toVar();
      const bt = float(1e8).toVar();
      If(used0.lessThan(0.5).and(ta[0]!.lessThan(bt)), () => {
        bt.assign(ta[0]!);
        best.assign(0);
      });
      If(used1.lessThan(0.5).and(ta[1]!.lessThan(bt)), () => {
        bt.assign(ta[1]!);
        best.assign(1);
      });
      If(used2.lessThan(0.5).and(ta[2]!.lessThan(bt)), () => {
        bt.assign(ta[2]!);
        best.assign(2);
      });
      If(best.lessThan(0), () => {
        Break();
      });
      If(bt.greaterThan(stormDist), () => {
        layStorms();
      });
      If(best.equal(0), () => {
        used0.assign(1.0);
        If(isCir[0]!.greaterThan(0.5), () => {
          evalCirrus(int(0));
        }).Else(() => {
          marchLayer(int(0), ta[0]!, tb[0]!);
        });
      }).ElseIf(best.equal(1), () => {
        used1.assign(1.0);
        If(isCir[1]!.greaterThan(0.5), () => {
          evalCirrus(int(1));
        }).Else(() => {
          marchLayer(int(1), ta[1]!, tb[1]!);
        });
      }).Else(() => {
        used2.assign(1.0);
        If(isCir[2]!.greaterThan(0.5), () => {
          evalCirrus(int(2));
        }).Else(() => {
          marchLayer(int(2), ta[2]!, tb[2]!);
        });
      });
    });

    If(stormDist.lessThan(1e8), () => {
      layStorms();
    });

    // Crepuscular sun-shafts through broken cumulus decks (high / ultra)
    const crepWeight = uCloudCfg.z;
    const localCov = wxTslUniforms.mapOn.greaterThan(0.5).select(
      wxLocalLayerNode(int(0), vec2(0.0)).x,
      clamp(wxTslUniforms.L.element(int(0)).z.add(wxTslUniforms.L.element(int(1)).z), 0.0, 1.0),
    );
    If(
      crepWeight.greaterThan(0.02)
        .and(cosS.greaterThan(0.66))
        .and(wxTslUniforms.sun.z.greaterThan(0.03))
        .and(wxTslUniforms.view.w.greaterThan(0.12))
        .and(localCov.greaterThan(0.08))
        .and(d.z.greaterThan(-0.22))
        .and(d.z.lessThan(0.65)),
      () => {
        const shaftJit = texSampleLod(wxTslUniforms.blueNoiseTex, fullPx.add(vec2(17.0, 31.0)).div(64.0), 0.0).r;
        const meanT = wSum.greaterThan(0.01).select(tWeighted.div(wSum), float(12000.0));
        const maxShaftT = min(meanT, 11000.0);
        const shaftSum = float(0.0).toVar();
        Loop(3, ({ i: s }) => {
          const ts = mix(600.0, maxShaftT, float(s).add(shaftJit).mul(0.3333));
          const spAlt = wxCurvedAltNode(camAlt, d.z, ts);
          If(spAlt.greaterThan(0.0).and(spAlt.lessThan(5500.0)), () => {
            shaftSum.addAssign(wxSunVisNode(d.xy.mul(ts), spAlt));
          });
        });
        const beam = pow(clamp(cosS.sub(0.66).div(0.34), 0.0, 1.0), 2.2)
          .mul(shaftSum.mul(0.3333))
          .mul(localCov)
          .mul(wxTslUniforms.view.w)
          .mul(crepWeight);
        const shaftA = clamp(beam.mul(0.24).mul(T), 0.0, 0.26);
        If(shaftA.greaterThan(0.002), () => {
          col.addAssign(wxTslUniforms.tint.mul(shaftA).mul(1.48));
          tWeighted.addAssign(shaftA.mul(4500.0));
          tSquares.addAssign(shaftA.mul(20.25));
          wSum.addAssign(shaftA);
          T.mulAssign(float(1.0).sub(shaftA.mul(0.45)));
        });
      },
    );

    // The march stops once 3 percent of the view is left. At night that is enough for a star to shine through a thundercloud, so the last bit is closed here.
    const seen = T.mul(smoothstep(0.03, 0.16, T)).toVar();
    col.mulAssign(float(1.0).sub(seen).div(max(float(1.0).sub(T), 1e-3)));
    const alpha = clamp(float(1.0).sub(seen), 0.0, 1.0);
    const tDepth = wSum.greaterThan(5e-5).select(tWeighted.div(wSum), float(CLOUD_DEPTH_SCALE));
    // Spread of the distances over their mean: near 0 for a cloud seen from afar, 0.5 and more in rain or fog that starts at the camera.
    const tKm = tDepth.mul(1e-3);
    const spread = wSum.greaterThan(5e-5).select(sqrt(max(tSquares.div(max(wSum, 1e-5)).sub(tKm.mul(tKm)), 0.0)).div(max(tKm, 0.01)), float(0.0));
    if (mirror) {
      const sky = evalSkyRadianceNode(dir, uCamAlt, float(0.0));
      // The sun itself is left to the water's own glitter.
      return vec4(min(max(col, vec3(0.0)).add(sky.mul(float(1.0).sub(alpha))), vec3(3.0)), uBlend) as unknown as ReturnType<typeof CloudMrt>;
    }
    return CloudMrt(
      vec4(max(col, vec3(0.0)), alpha),
      vec4(clamp(tDepth.div(CLOUD_DEPTH_SCALE), 0.0, 1.0), alpha, clamp(spread, 0.0, 1.0), 1.0),
    );
  });

  const mat = new NodeMaterial();
  mat.transparent = false;
  mat.blending = NoBlending;
  mat.depthWrite = false;
  mat.depthTest = false;
  mat.fog = false;
  if (mirror) {
    mat.fragmentNode = marchFn() as unknown as ReturnType<typeof vec4>;
    return { material: mat, uInvCurrVP, uFullSize, uCloudParity, uCamAlt, uBlend };
  }
  const marchRes = (marchFn() as unknown as ReturnType<typeof vec4>).toVar();
  const marchFields = marchRes as unknown as { get(k: string): TslVal };
  mat.fragmentNode = outputStruct(marchFields.get('col'), marchFields.get('dist'));
  return { material: mat, uInvCurrVP, uFullSize, uCloudParity, uCamAlt, uBlend };
}

export interface CloudDenoiseNodes {
  material: NodeMaterial;
  uCloudRaw: ReturnType<typeof texture>;
  uCloudDepth: ReturnType<typeof texture>;
  uCloudHist: ReturnType<typeof texture>;
  uCloudHistDepth: ReturnType<typeof texture>;
  uCloudTexel: ReturnType<typeof uniform<Vector2>>;
  uFullSize: ReturnType<typeof uniform<Vector2>>;
  uCloudParity: ReturnType<typeof uniform<number>>;
  uInvCurrVP: ReturnType<typeof uniform<Matrix4>>;
  uPrevVP: ReturnType<typeof uniform<Matrix4>>;
  uHasHistory: ReturnType<typeof uniform<number>>;
}

/**
 * Pass 2 Material: full-res checkerboard reconstruction + bilateral denoise + variance-bounded camera-reprojected TAA.
 */
export function createCloudDenoiseMaterial(placeholderTex: Texture): CloudDenoiseNodes {
  const uCloudRaw = uniformTexture(placeholderTex);
  const uCloudDepth = uniformTexture(placeholderTex);
  const uCloudHist = uniformTexture(placeholderTex);
  const uCloudHistDepth = uniformTexture(placeholderTex);
  const uCloudTexel = uniform(new Vector2(1 / 1280, 1 / 720));
  const uFullSize = uniform(new Vector2(1280, 720));
  const uCloudParity = uniform(0);
  const uInvCurrVP = uniform(new Matrix4());
  const uPrevVP = uniform(new Matrix4());
  const uHasHistory = uniform(0);

  const denoiseFn = Fn(() => {
    const vUv = viewportUV;
    const fullPx = floor(viewportCoordinate.xy).toVar();
    const rawSize = vec2(max(uFullSize.x.mul(0.5), 1.0), max(uFullSize.y, 1.0)).toVar();
    const rowParity = mod(fullPx.y.add(uCloudParity), 2.0).toVar();
    const isFresh = abs(mod(fullPx.x, 2.0).sub(rowParity)).lessThan(0.5).toVar();

    const sampleFreshUv = (fx: TslVal, fy: TslVal): TslVal => {
      const cx = clamp(fx, 0.0, uFullSize.x.sub(1.0));
      const cy = clamp(fy, 0.0, uFullSize.y.sub(1.0));
      const rx = clamp(floor(cx.mul(0.5)), 0.0, rawSize.x.sub(1.0));
      return vec2(rx.add(0.5), cy.add(0.5)).div(rawSize);
    };

    const acc = vec4(0.0).toVar();
    const wSum = float(0.0).toVar();
    const dAcc = float(0.0).toVar();
    const dWSum = float(0.0).toVar();
    const m1 = vec4(0.0).toVar();
    const m2 = vec4(0.0).toVar();
    const sampleCount = float(4.0).toVar();

    const addTap = (fx: TslVal, fy: TslVal, kW: number, refCol: TslVal, refDepth: TslVal) => {
      const suv = sampleFreshUv(fx, fy);
      const cs = texSampleLod(uCloudRaw, suv, 0.0);
      const ds = texSampleLod(uCloudDepth, suv, 0.0).r;
      const bilat = refCol.a.lessThan(0.01).or(cs.a.lessThan(0.01)).select(float(1.0), exp(abs(ds.sub(refDepth)).negate().mul(14.0)));
      const w = float(kW).mul(bilat);
      acc.addAssign(cs.mul(w));
      wSum.addAssign(w);
      const dw = cs.a.mul(float(kW));
      dAcc.addAssign(ds.mul(dw));
      dWSum.addAssign(dw);
      m1.addAssign(cs);
      m2.addAssign(cs.mul(cs));
    };

    const spread = float(0.0).toVar();
    If(isFresh, () => {
      sampleCount.assign(5.0);
      const uvC = sampleFreshUv(fullPx.x, fullPx.y);
      const c0 = texSampleLod(uCloudRaw, uvC, 0.0).toVar();
      const dist0 = texSampleLod(uCloudDepth, uvC, 0.0).toVar();
      const d0 = dist0.r;
      spread.assign(dist0.b);
      acc.assign(c0.mul(4.0));
      wSum.assign(4.0);
      const dw0 = c0.a.mul(4.0);
      dAcc.assign(d0.mul(dw0));
      dWSum.assign(dw0);
      m1.assign(c0);
      m2.assign(c0.mul(c0));
      addTap(fullPx.x.sub(1.0), fullPx.y.sub(1.0), 1.5, c0, d0);
      addTap(fullPx.x.add(1.0), fullPx.y.sub(1.0), 1.5, c0, d0);
      addTap(fullPx.x.sub(1.0), fullPx.y.add(1.0), 1.5, c0, d0);
      addTap(fullPx.x.add(1.0), fullPx.y.add(1.0), 1.5, c0, d0);
    }).Else(() => {
      sampleCount.assign(4.0);
      const uvRef = sampleFreshUv(fullPx.x.add(1.0), fullPx.y);
      const cRef = texSampleLod(uCloudRaw, uvRef, 0.0).toVar();
      const distRef = texSampleLod(uCloudDepth, uvRef, 0.0).toVar();
      const dRef = distRef.r;
      spread.assign(distRef.b);
      addTap(fullPx.x.sub(1.0), fullPx.y, 1.0, cRef, dRef);
      addTap(fullPx.x.add(1.0), fullPx.y, 1.0, cRef, dRef);
      addTap(fullPx.x, fullPx.y.sub(1.0), 1.0, cRef, dRef);
      addTap(fullPx.x, fullPx.y.add(1.0), 1.0, cRef, dRef);
    });

    const spatCol = acc.div(max(wSum, 1e-4));
    const smoothDepth = dWSum.greaterThan(0.0005).select(dAcc.div(dWSum), float(1.0));
    const finalCol = spatCol.toVar();
    const finalDepth = smoothDepth.toVar();

    If(uHasHistory.greaterThan(0.5), () => {
      // viewportUV.y is 0 at top -> NDC y is +1 at top, -1 at bottom
      const ndc = vec2(vUv.x.mul(2.0).sub(1.0), float(1.0).sub(vUv.y.mul(2.0)));
      const relFar = uInvCurrVP.mul(vec4(ndc, 1.0, 1.0));
      const signW = relFar.w.greaterThanEqual(0.0).select(float(1.0), float(-1.0));
      const dir = normalize(relFar.xyz.div(max(abs(relFar.w), 1e-5)).mul(signW));
      const relWorld = dir.mul(smoothDepth.mul(CLOUD_DEPTH_SCALE));
      const prevClip = uPrevVP.mul(vec4(relWorld, 1.0));

      If(prevClip.w.greaterThan(0.0), () => {
        const prevUv = vec2(prevClip.x.div(prevClip.w).mul(0.5).add(0.5), float(0.5).sub(prevClip.y.div(prevClip.w).mul(0.5)));
        If(
          prevUv.x.greaterThan(0.002)
            .and(prevUv.x.lessThan(0.998))
            .and(prevUv.y.greaterThan(0.002))
            .and(prevUv.y.lessThan(0.998)),
          () => {
            const histCol0 = texSampleLod(uCloudHist, prevUv, 0.0);
            const histDepth = texSampleLod(uCloudHistDepth, prevUv, 0.0).r;

            const mean = m1.div(sampleCount);
            const sigma = sqrt(max(m2.div(sampleCount).sub(mean.mul(mean)), vec4(0.0)));
            // Only what is clearly out of range is pulled back. The handful of points round a pixel are themselves grainy, and holding the past
            // tightly to them brings their grain back into the picture every frame: clouds shimmer.
            const slack = sigma.mul(2.5).add(0.02).toVar();
            const histCol = clamp(histCol0, mean.sub(slack), mean.add(slack));

            const pixVel = length(prevUv.sub(vUv).div(max(uCloudTexel, vec2(1e-5))));
            const baseBlend = isFresh.select(
              mix(0.22, 0.36, smoothstep(1.0, 14.0, pixVel)),
              mix(0.10, 0.24, smoothstep(1.0, 14.0, pixVel)),
            );
            const bothCloud = smoothstep(0.01, 0.06, spatCol.a).mul(smoothstep(0.01, 0.06, histCol.a));
            const jumpCap = isFresh.select(float(0.85), float(0.88));
            const depthJump = smoothstep(0.05, 0.16, abs(histDepth.sub(smoothDepth))).mul(bothCloud);
            const blend = mix(baseBlend, jumpCap, depthJump);

            finalCol.assign(mix(histCol, spatCol, blend));
            finalDepth.assign(mix(histDepth, smoothDepth, max(blend, 0.32)));
          },
        );
      });
    });

    return CloudMrt(
      max(finalCol, vec4(0.0)),
      vec4(clamp(finalDepth, 0.0, 1.0), clamp(finalCol.a, 0.0, 1.0), spread, 1.0),
    );
  });

  const material = new NodeMaterial();
  material.depthTest = false;
  material.depthWrite = false;
  material.fog = false;
  material.blending = NoBlending;
  const denoiseRes = (denoiseFn() as unknown as ReturnType<typeof vec4>).toVar();
  const denoiseFields = denoiseRes as unknown as { get(k: string): TslVal };
  material.fragmentNode = outputStruct(denoiseFields.get('col'), denoiseFields.get('dist'));

  return {
    material,
    uCloudRaw,
    uCloudDepth,
    uCloudHist,
    uCloudHistDepth,
    uCloudTexel,
    uFullSize,
    uCloudParity,
    uInvCurrVP,
    uPrevVP,
    uHasHistory,
  };
}

export interface CloudCompositeNodes {
  material: NodeMaterial;
  uCloudSmooth: ReturnType<typeof texture>;
  uCloudDepth: ReturnType<typeof texture>;
  uCloudSize: ReturnType<typeof uniform<Vector2>>;
  uFrame: ReturnType<typeof uniform<number>>;
}

/**
 * Pass 3 Material: main-scene full-resolution premultiplied composite with hardware depth occlusion against peaks & jets.
 */
export function createCloudCompositeMaterial(placeholderTex: Texture): CloudCompositeNodes {
  const uCloudSmooth = uniformTexture(placeholderTex);
  const uCloudDepth = uniformTexture(placeholderTex);
  const uCloudSize = uniform(new Vector2(1280, 720));
  /** Frame number, 0 to 63. */
  const uFrame = uniform(0);

  const material = new NodeMaterial();
  material.side = BackSide;
  material.transparent = true;
  material.depthWrite = false;
  material.depthTest = true;
  material.fog = false;
  material.blending = CustomBlending;
  material.blendSrc = OneFactor;
  material.blendDst = OneMinusSrcAlphaFactor;
  material.blendSrcAlpha = ZeroFactor;
  material.blendDstAlpha = OneFactor;

  // The world is drawn nudged by a part of a pixel, another one every frame, and the blending of the frames undoes that. The cloud picture is not
  // nudged, so it must be read where this pixel's line of sight really goes, or every cloud edge trembles.
  const at0 = viewportUV.sub(renderScaleUniforms.nudge);
  const compFn = Fn(() => {
    // The cloud picture is drawn smaller than the screen: a smooth (cubic B-spline) enlargement in four reads, or its pixels show as squares on edges.
    // Clear sky ends here, after one read.
    Discard(texSampleLod(uCloudSmooth, at0, 0.0).a.lessThan(0.0005));
    const px = at0.mul(uCloudSize).sub(0.5);
    const f = fract(px);
    const at = floor(px).add(0.5);
    const g = float(1.0).sub(f);
    const w0 = g.mul(g).mul(g).div(6.0);
    const w1 = f.mul(f).mul(f.sub(2.0)).mul(0.5).add(2.0 / 3.0);
    const w3 = f.mul(f).mul(f).div(6.0);
    const w2 = vec2(1.0).sub(w0).sub(w1).sub(w3);
    const sA = w0.add(w1);
    const sB = w2.add(w3);
    const pA = at.sub(1.0).add(w1.div(sA)).div(uCloudSize);
    const pB = at.add(1.0).add(w3.div(sB)).div(uCloudSize);
    const c = texSampleLod(uCloudSmooth, pA, 0.0).mul(sA.x.mul(sA.y))
      .add(texSampleLod(uCloudSmooth, vec2(pB.x, pA.y), 0.0).mul(sB.x.mul(sA.y)))
      .add(texSampleLod(uCloudSmooth, vec2(pA.x, pB.y), 0.0).mul(sA.x.mul(sB.y)))
      .add(texSampleLod(uCloudSmooth, pB, 0.0).mul(sB.x.mul(sB.y))).toVar();
    Discard(c.a.lessThan(0.006));
    const feather = smoothstep(0.006, 0.036, c.a);
    const outA = clamp(c.a, 0.0, 1.0).mul(feather);
    // Against the dark sky high up even 0.2 percent of white cloud shows, so anything cut off here must be far fainter than that or it leaves an edge.
    Discard(outA.lessThan(0.0001));
    return vec4(c.rgb.mul(feather), outA);
  });

  // The depth test shows all of the cloud or none of it, so one mean distance tears the picture where land runs into fog. Each pixel therefore
  // takes its own distance from the stretch the cloud fills, a new one every frame, and temporal anti-aliasing turns the mix into a fade.
  const dist = texSampleLod(uCloudDepth, at0, 0.0);
  const pick = ignNode(viewportCoordinate.xy.add(uFrame.mul(5.588238))).sub(0.5).mul(1.45);
  const tDepth = max(dist.r.mul(CLOUD_DEPTH_SCALE).mul(exp(pick.mul(smoothstep(0.16, 0.44, dist.b)).mul(dist.b))), float(10.0));
  const worldPos = cameraPosition.add(normalize(positionLocal).mul(tDepth));
  const viewPos = cameraViewMatrix.mul(vec4(worldPos, 1.0));
  material.fragmentNode = compFn();
  material.depthNode = depthOfViewZ(min(viewPos.z, float(-1.0)), cameraNear, cameraFar);

  return {
    material,
    uCloudSmooth,
    uCloudDepth,
    uCloudSize,
    uFrame,
  };
}

export { OneMinusSrcColorFactor };
