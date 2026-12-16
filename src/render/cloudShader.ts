import {
  BackSide, CustomBlending, Matrix4, NoBlending, OneFactor, OneMinusSrcAlphaFactor, OneMinusSrcColorFactor, Texture, Vector2, Vector4, ZeroFactor,
} from 'three';
import { NodeMaterial } from 'three/webgpu';
import {
  Break, Discard, Fn, If, Loop, abs, acos, cameraFar, cameraNear, cameraPosition, cameraViewMatrix, clamp, dot, exp, float, floor,
  fract, int, length, log2, max, min, mix, mod, normalize, outputStruct, positionLocal, pow, smoothstep, sqrt, step, struct, texture,
  uniform, vec2, vec3, vec4, viewZToPerspectiveDepth, viewportCoordinate, viewportUV,
} from 'three/tsl';
import { CLOUD_LAYERS, CLOUD_SIGMA } from '../sim';
import { atmoUniforms, evalAerialPerspectiveNode, evalSkyRadianceNode } from './tsl/atmosphereNodes';
import { tex3DSampleLod, texSampleLod, type TslVal } from './tsl/noiseNodes';
import { wxLocalLayerNode, wxNoisePuffNode, wxSunVisNode, wxThickCovNode, wxTopPuffNode, wxTslUniforms } from './tsl/weatherNodes';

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
const WX_MAX_DIST = 96000.0;
const WX_CIRRUS_MAX = 135000.0;

// Rain curtains (Build G2): the falling rain under shower cloud, seen from a distance (nearer than WX_NEAR the rain streaks of rain.ts take over).
const RAIN_STEPS = 10;
const RAIN_RANGE_M = 22000.0;
/** Extinction of the heaviest rain (per metre): about 550 m of sight through it. */
const RAIN_SIGMA = 0.0018;

const wxRemapNode = Fn(([v, lo, hi, nlo, nhi]: [TslVal, TslVal, TslVal, TslVal, TslVal]) =>
  clamp(nlo.add(v.sub(lo).div(max(hi.sub(lo), 1e-5)).mul(nhi.sub(nlo))), min(nlo, nhi), max(nlo, nhi)),
);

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

const wxCurvedAltNode = (camAlt: TslVal, dz: TslVal, t: TslVal): TslVal =>
  camAlt.add(t.mul(dz)).add(t.mul(t).mul(max(float(1.0).sub(dz.mul(dz)), 0.0)).div(2.0 * WX_R_EARTH));

const wxShapeScaleNode = (i: TslVal): TslVal =>
  clamp(wxTslUniforms.M.element(i).x.mul(0.28), 2200.0, 5800.0);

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
  const uInvCurrVP = uniform(new Matrix4());
  const uFullSize = uniform(new Vector2(1280, 720));
  const uCloudParity = uniform(0);
  const uCamAlt = uniform(100);

  const marchFn = Fn(() => {
    const rawPx = floor(viewportCoordinate.xy).toVar();
    const rowParity = mod(rawPx.y.add(uCloudParity), 2.0).toVar();
    const fullX = rawPx.x.mul(2.0).add(rowParity).toVar();
    const fullPx = vec2(fullX, rawPx.y).toVar();
    const fullUv = fullPx.add(0.5).div(max(uFullSize, vec2(2.0))).toVar();
    // viewportUV.y is 0 at top -> NDC y is +1 at top, -1 at bottom
    const ndc = vec2(fullUv.x.mul(2.0).sub(1.0), float(1.0).sub(fullUv.y.mul(2.0)));
    const relFar = uInvCurrVP.mul(vec4(ndc, 1.0, 1.0));
    const signW = relFar.w.greaterThanEqual(0.0).select(float(1.0), float(-1.0));
    const dir = normalize(relFar.xyz.div(max(abs(relFar.w), 1e-5)).mul(signW)).toVar();
    const d = vec3(dir.x, dir.z.negate(), dir.y).toVar();
    const camAlt = max(uCamAlt, 1.0);
    const cosS = dot(d, wxTslUniforms.sun).toVar();

    const bnRaw = texSampleLod(wxTslUniforms.blueNoiseTex, fullPx.div(64.0), 0.0).r;
    const bn = fract(bnRaw.add(wxTslUniforms.frame.mul(0.61803398875)));

    // Ray-invariant scattering terms hoisted once per pixel out of the 68-step march loop.
    const phOct0 = mix(wxHGNode(cosS, float(-0.26)), wxHGNode(cosS, float(0.76)), 0.64).toVar();
    const phOct1 = mix(wxHGNode(cosS, float(-0.26 * 0.52)), wxHGNode(cosS, float(0.76 * 0.52)), 0.64).toVar();
    const phOct2 = mix(wxHGNode(cosS, float(-0.26 * 0.52 * 0.52)), wxHGNode(cosS, float(0.76 * 0.52 * 0.52)), 0.64).toVar();
    const silverCos = pow(max(cosS, 0.0), 12.0).mul(0.72).toVar();
    const powderCosMix = smoothstep(-0.25, 0.72, cosS).toVar();
    const skyTopCol = mix(wxTslUniforms.haze, wxTslUniforms.zenith, 0.28).mul(1.14).toVar();
    const skyBotCol = mix(wxTslUniforms.amb.mul(vec3(0.72, 0.80, 0.92)), wxTslUniforms.haze.mul(vec3(0.68, 0.74, 0.84)), 0.45).toVar();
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
          const midAlt = l.x.add(l.y.mul(0.5));
          const hit = wxSphereHitNode(camAlt, d.z, midAlt);
          const t = camAlt.lessThan(midAlt).select(hit.y, hit.x);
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
      const midAlt = l.x.add(l.y.mul(0.5));
      const hit = wxSphereHitNode(camAlt, d.z, midAlt);
      const t = camAlt.lessThan(midAlt).select(hit.y, hit.x);
      If(t.greaterThan(WX_NEAR).and(t.lessThan(WX_CIRRUS_MAX)), () => {
        const relEn = d.xy.mul(t);
        const lp = wxLocalLayerNode(i, relEn);
        const cover = lp.x;
        If(cover.greaterThanEqual(0.01), () => {
          const dVec = wxTslUniforms.D.element(i);
          const cs = dVec.z;
          const sn = dVec.w;
          const gentle = vec2(cs.mul(relEn.x).add(sn.mul(relEn.y)).mul(0.42), sn.negate().mul(relEn.x).add(cs.mul(relEn.y)));
          const baseUv = wxTslUniforms.detail0.element(i).add(gentle.div(13500.0));
          const cFoot = max(t.mul(wxTslUniforms.view.y).mul(1.8), 120.0);
          const cLod = clamp(log2(max(cFoot.div(13500.0 / 64.0), 1.0)), 0.0, 2.8);
          const warpSample = tex3DSampleLod(wxTslUniforms.detail3D, vec3(baseUv.mul(0.65), float(0.18).add(wxTslUniforms.time.mul(0.0003))), cLod);
          const curl = warpSample.rg.sub(0.5).mul(0.55);
          const c1 = tex3DSampleLod(wxTslUniforms.shape3D, vec3(baseUv.add(curl.mul(0.65)), 0.31), cLod);
          const c2 = tex3DSampleLod(wxTslUniforms.detail3D, vec3(baseUv.add(curl).mul(2.3), 0.64), min(cLod.add(0.4), 2.8));

          const thresh = mix(0.68, 0.26, clamp(cover, 0.0, 1.0));
          const macroPatch = smoothstep(thresh, thresh.add(0.34), c1.r.mul(0.62).add(c1.g.mul(0.38)));
          const feather = smoothstep(0.28, 0.88, c2.a.mul(0.55).add(c2.r.mul(0.45)));
          const dens = macroPatch.mul(float(0.28).add(feather.mul(0.72))).mul(smoothstep(0.0, 0.08, cover));
          If(dens.greaterThanEqual(0.004), () => {
            const distFade = float(1.0).sub(smoothstep(40000.0, WX_CIRRUS_MAX, t));
            const elevFade = smoothstep(0.03, 0.18, abs(d.z));
            const a = clamp(dens.mul(float(0.38).add(cover.mul(0.34))), 0.0, 0.54).mul(distFade).mul(elevFade);
            If(a.greaterThanEqual(0.003), () => {
              const ph = mix(0.88, wxHGNode(cosS, float(0.58)), 0.38);
              const direct = wxTslUniforms.tint.mul(wxTslUniforms.view.w.mul(1.22)).mul(float(0.68).add(ph.mul(0.38)));
              const amb = mix(wxTslUniforms.haze, wxTslUniforms.zenith, 0.25).mul(0.85);
              const aer = evalAerialPerspectiveNode(dir, min(t, 65000.0), camAlt, midAlt);
              const cCol = mix(direct.add(amb), aer.rgb, clamp(aer.a.mul(0.72), 0.0, 0.82));
              const w = T.mul(a);
              col.addAssign(cCol.mul(w));
              tWeighted.addAssign(w.mul(t));
              wSum.addAssign(w);
              T.mulAssign(float(1.0).sub(a));
            });
          });
        });
      });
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

      const L = min(t1.sub(t0), mix(24000.0, 62000.0, smoothstep(800.0, 3600.0, t0)));
      const layerBudget = i.equal(1).select(min(uCloudCfg.x.mul(0.55), 28.0), uCloudCfg.x);
      const nSteps = int(clamp(layerBudget, 12.0, float(CLOUD_MAX_STEPS)));
      const stepPow = mix(1.38, 1.10, smoothstep(350.0, 4200.0, t0));
      const invN = float(1.0).div(float(nSteps));

      Loop(CLOUD_MAX_STEPS, ({ i: k }) => {
        const stepIdx = int(k);
        If(stepIdx.greaterThanEqual(nSteps).or(T.lessThan(0.025)), () => {
          Break();
        });
        const f0 = pow(float(stepIdx).mul(invN), stepPow);
        const f1 = pow(float(stepIdx.add(1)).mul(invN), stepPow);
        const segA = t0.add(L.mul(f0));
        const segB = t0.add(L.mul(f1));
        const dt = segB.sub(segA);
        const tm = segA.add(dt.mul(bn));

        const alt = wxCurvedAltNode(camAlt, d.z, tm);
        const h01 = alt.sub(base).div(H);
        If(h01.greaterThan(0.001).and(h01.lessThan(0.999)), () => {
          const relEn = d.xy.mul(tm);
          const lp = wxLocalLayerNode(i, relEn);
          If(lp.x.greaterThanEqual(0.004), () => {
            const cover = lp.x;
            const puff = lp.y;
            const rainShare = clamp(lp.w, 0.0, 1.0);
            const foot = max(tm.mul(wxTslUniforms.view.y).mul(1.85), dt.mul(0.42));
            const macroLod = clamp(log2(max(foot.div(cell.div(256.0)), 1.0)), 0.0, 4.5);
            const detailFade = float(1.0).sub(smoothstep(10000.0, 30000.0, tm)).mul(uCloudCfg.w);

            const nMacro = wxNoisePuffNode(i, relEn, macroLod, puff);
            const th = wxThickCovNode(cover, nMacro);
            If(th.greaterThanEqual(0.003), () => {
              const topPre = wxTopPuffNode(puff, th);
              If(h01.lessThanEqual(topPre.add(0.15)), () => {
                const shapeLod = clamp(log2(max(foot.div(shapeScale.div(96.0)), 1.0)), 0.0, 2.8);
                const sheared = relEn.add(windDir.mul(h01.mul(H).mul(0.16)));
                const uvShape = wxTslUniforms.shape0.element(i).add(sheared.div(shapeScale));
                const wShape = h01.mul(H).div(shapeScaleZ).add(float(i).mul(0.37));
                const sn = tex3DSampleLod(wxTslUniforms.shape3D, vec3(uvShape, wShape), shapeLod);

                const baseMod = sn.g.sub(0.5).mul(0.11).mul(float(1.0).sub(smoothstep(0.0, 0.35, h01)));
                const hEff = clamp(h01.add(baseMod), 0.0, 1.0);
                // Cumulus congestus anvil crown flare near layer tops
                const anvil = smoothstep(0.64, 0.94, h01).mul(smoothstep(0.35, 0.92, puff));
                const topMod = clamp(topPre.mul(mix(0.82, 1.12, sn.g.mul(0.6).add(sn.b.mul(0.4)))), 0.06, 1.0);
                const baseRound = smoothstep(0.0, mix(0.24, 0.16, puff), hEff);
                const topStart = topMod.mul(mix(0.60, 0.32, puff));
                const topRound = float(1.0).sub(smoothstep(topStart, max(topMod, 0.05), hEff));
                const hGrad = baseRound.mul(topRound);

                If(hGrad.greaterThanEqual(0.003), () => {
                  const lowFreqFbm = sn.g.mul(0.625).add(sn.b.mul(0.25)).add(sn.a.mul(0.125));
                  const baseShape = wxRemapNode(sn.r, float(1.0).sub(lowFreqFbm).negate(), float(1.0), float(0.0), float(1.0));
                  const cov = smoothstep(0.0, mix(0.45, 0.30, puff), clamp(th.add(anvil.mul(0.18)), 0.0, 1.0));
                  const sculpted = wxRemapNode(baseShape.mul(hGrad), float(1.0).sub(cov.mul(mix(0.92, 0.85, puff))), float(1.0), float(0.0), float(1.0));
                  const dPre = sculpted.mul(cov).toVar();

                  If(dPre.greaterThanEqual(0.003), () => {
                    If(detailFade.greaterThan(0.03), () => {
                      const detScale = shapeScale.mul(0.25);
                      const detScaleZ = shapeScaleZ.mul(0.34);
                      const detLod = clamp(log2(max(foot.div(detScale.div(48.0)), 1.0)), 0.0, 2.5);
                      const uvDet = wxTslUniforms.detail0.element(i).add(sheared.div(detScale));
                      const wDet = h01.mul(H).div(detScaleZ).sub(wxTslUniforms.time.mul(0.0014)).add(float(i).mul(0.53));
                      const dn = tex3DSampleLod(wxTslUniforms.detail3D, vec3(uvDet, wDet), detLod);
                      const hfFbm = dn.r.mul(0.55).add(dn.g.mul(0.28)).add(dn.b.mul(0.17));
                      const hfMod = mix(float(1.0).sub(hfFbm), hfFbm, clamp(h01.mul(1.45), 0.0, 1.0));
                      const erodeAmt = hfMod.mul(mix(0.30, 0.50, puff)).mul(detailFade).mul(float(1.0).sub(smoothstep(0.25, 0.88, dPre)));
                      dPre.assign(wxRemapNode(dPre, erodeAmt, float(1.0), float(0.0), float(1.0)));
                    });

                    const heightDensity = mix(0.66, 1.24, smoothstep(0.05, 0.55, hEff));
                    const localDens = clamp(pow(dPre, 1.32).mul(smoothstep(0.0, 0.22, dPre)).mul(heightDensity), 0.0, 1.0);
                    If(localDens.greaterThanEqual(0.003), () => {
                      const sigma = float(CLOUD_SIGMA).mul(lp.z).mul(1.18);
                      const nearFade = smoothstep(WX_NEAR, WX_NEAR + 360.0, tm);
                      const distFade = float(1.0).sub(smoothstep(50000.0, WX_MAX_DIST, tm)).mul(nearFade);
                      const dte = min(dt, float(0.62).div(max(sigma.mul(localDens), 1e-6)));
                      const a = float(1.0).sub(exp(sigma.negate().mul(localDens).mul(dte))).mul(distFade);

                      If(a.greaterThanEqual(0.002), () => {
                        // Variable 2..6-tap directional sun self-shadow march (early break once optically opaque)
                        const sunReach = clamp(H.mul(0.48), 280.0, 1100.0);
                        const sunTau = float(0.0).toVar();
                        const prevDist = float(0.0).toVar();
                        const maxSunTaps = int(clamp(uCloudCfg.y, 1.0, 6.0));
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
                          If(hs.greaterThan(0.0).and(hs.lessThan(topMod)), () => {
                            const ps = relEn.add(sunDir3.xy.mul(distS)).add(windDir.mul(hs.mul(H).mul(0.16)));
                            const ss = tex3DSampleLod(
                              wxTslUniforms.shape3D,
                              vec3(wxTslUniforms.shape0.element(i).add(ps.div(shapeScale)), hs.mul(H).div(shapeScaleZ).add(float(i).mul(0.37))),
                              min(shapeLod.add(float(stIdx).mul(0.35)), 3.0),
                            ).r;
                            const gs = smoothstep(0.0, 0.18, hs).mul(float(1.0).sub(smoothstep(topMod.mul(0.35), max(topMod, 0.05), hs)));
                            sunTau.addAssign(clamp(ss.mul(gs).mul(th), 0.0, 1.0).mul(stepSpan).mul(sigma).mul(1.08));
                          });
                        });

                        const crownDepth = max(topMod.sub(h01), 0.0).mul(H).mul(smoothstep(0.0, 0.30, th)).mul(sigma).mul(0.38).div(clamp(sunDir3.z, 0.22, 1.0));
                        sunTau.addAssign(crownDepth);

                        // 3-octave energy-conserving Beer-Powder multi-scattering using ray-hoisted HG phases
                        const tauBase = sunTau.negate().mul(1.15);
                        const scatter = phOct0.mul(exp(tauBase))
                          .add(phOct1.mul(0.50).mul(exp(tauBase.mul(0.42))))
                          .add(phOct2.mul(0.25).mul(exp(tauBase.mul(0.42 * 0.42))));
                        const powder = float(1.0).sub(exp(sunTau.negate().mul(1.8).sub(localDens.mul(0.45))).mul(0.54));
                        const powderMix = mix(powder, float(1.0), powderCosMix);
                        const sunEnergy = scatter.mul(mix(1.0, powderMix, float(0.52).mul(mix(0.4, 1.0, puff))));
                        const silver = silverCos.mul(exp(sunTau.negate().mul(0.35))).mul(float(1.0).sub(smoothstep(0.25, 0.85, localDens)));
                        const stormBase = mix(1.0, 0.64, rainShare.mul(float(1.0).sub(smoothstep(0.02, 0.58, h01))));

                        const directCol = wxTslUniforms.tint
                          .mul(wxTslUniforms.view.w.mul(1.42))
                          .mul(sunEnergy.mul(0.88).add(silver))
                          .mul(mix(1.0, 0.54, rainShare.mul(float(1.0).sub(smoothstep(0.05, 0.55, h01)))));
                        const ambCol = mix(skyBotCol, skyTopCol, smoothstep(0.04, 0.78, h01));
                        const ambAO = mix(0.62, 1.05, exp(sunTau.negate().mul(0.15))).mul(mix(0.76, 1.10, smoothstep(0.0, 0.85, h01)));
                        const rawLit = directCol.add(ambCol.mul(ambAO).mul(0.96).mul(stormBase)).toVar();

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
                const foot = max(tm.mul(wxTslUniforms.view.y).mul(1.85), dt.mul(0.42));
                const macroLod = clamp(log2(max(foot.div(m.x.div(256.0)), 1.0)), 0.0, 4.5);
                const nMacro = wxNoisePuffNode(i, rp, macroLod, lp.y);
                const thr = float(0.78).sub(smoothstep(0.85, 1.0, lp.x));
                // A little wider than the simulation's core so the edge of a shaft is soft, not a wall.
                const core = smoothstep(thr.sub(0.05), thr.add(0.16), nMacro);
                const th = wxThickCovNode(lp.x, nMacro);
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
          const meanT = tWeighted.div(max(wSum, 1e-4));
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
          wSum.addAssign(shaftA);
          T.mulAssign(float(1.0).sub(shaftA.mul(0.45)));
        });
      },
    );

    const alpha = clamp(float(1.0).sub(T), 0.0, 1.0);
    const tDepth = wSum.greaterThan(0.002).select(tWeighted.div(wSum), float(CLOUD_DEPTH_SCALE));
    return CloudMrt(
      vec4(col, alpha),
      vec4(clamp(tDepth.div(CLOUD_DEPTH_SCALE), 0.0, 1.0), alpha, 0.0, 1.0),
    );
  });

  const mat = new NodeMaterial();
  mat.transparent = false;
  mat.blending = NoBlending;
  mat.depthWrite = false;
  mat.depthTest = false;
  mat.fog = false;
  const marchRes = (marchFn() as unknown as ReturnType<typeof vec4>).toVar();
  const marchFields = marchRes as unknown as { get(k: string): TslVal };
  mat.fragmentNode = outputStruct(marchFields.get('col'), marchFields.get('dist'));
  return { material: mat, uInvCurrVP, uFullSize, uCloudParity, uCamAlt };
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
  const uCloudRaw = texture(placeholderTex);
  const uCloudDepth = texture(placeholderTex);
  const uCloudHist = texture(placeholderTex);
  const uCloudHistDepth = texture(placeholderTex);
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
    const bMin = vec4(1e6).toVar();
    const bMax = vec4(-1e6).toVar();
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
      bMin.assign(min(bMin, cs));
      bMax.assign(max(bMax, cs));
    };

    If(isFresh, () => {
      sampleCount.assign(5.0);
      const uvC = sampleFreshUv(fullPx.x, fullPx.y);
      const c0 = texSampleLod(uCloudRaw, uvC, 0.0).toVar();
      const d0 = texSampleLod(uCloudDepth, uvC, 0.0).r.toVar();
      acc.assign(c0.mul(4.0));
      wSum.assign(4.0);
      const dw0 = c0.a.mul(4.0);
      dAcc.assign(d0.mul(dw0));
      dWSum.assign(dw0);
      m1.assign(c0);
      m2.assign(c0.mul(c0));
      bMin.assign(c0);
      bMax.assign(c0);
      addTap(fullPx.x.sub(1.0), fullPx.y.sub(1.0), 1.5, c0, d0);
      addTap(fullPx.x.add(1.0), fullPx.y.sub(1.0), 1.5, c0, d0);
      addTap(fullPx.x.sub(1.0), fullPx.y.add(1.0), 1.5, c0, d0);
      addTap(fullPx.x.add(1.0), fullPx.y.add(1.0), 1.5, c0, d0);
    }).Else(() => {
      sampleCount.assign(4.0);
      const uvRef = sampleFreshUv(fullPx.x.add(1.0), fullPx.y);
      const cRef = texSampleLod(uCloudRaw, uvRef, 0.0).toVar();
      const dRef = texSampleLod(uCloudDepth, uvRef, 0.0).r.toVar();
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
            const clipSigma = isFresh.select(float(1.45), float(1.55));
            const clipMin = max(bMin, mean.sub(sigma.mul(clipSigma)));
            const clipMax = min(bMax, mean.add(sigma.mul(clipSigma)));
            const histCol = clamp(histCol0, clipMin, clipMax);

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
      finalCol,
      vec4(clamp(finalDepth, 0.0, 1.0), finalCol.a, 0.0, 1.0),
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
}

/**
 * Pass 3 Material: main-scene full-resolution premultiplied composite with hardware depth occlusion against peaks & jets.
 */
export function createCloudCompositeMaterial(placeholderTex: Texture): CloudCompositeNodes {
  const uCloudSmooth = texture(placeholderTex);
  const uCloudDepth = texture(placeholderTex);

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

  const compFn = Fn(() => {
    const c = texSampleLod(uCloudSmooth, viewportUV, 0.0);
    Discard(c.a.lessThan(0.006));
    const feather = smoothstep(0.006, 0.036, c.a);
    const outA = clamp(c.a, 0.0, 1.0).mul(feather);
    Discard(outA.lessThan(0.002));
    return vec4(c.rgb.mul(feather), outA);
  });

  const tDepth = max(texSampleLod(uCloudDepth, viewportUV, 0.0).r.mul(CLOUD_DEPTH_SCALE), float(10.0));
  const worldPos = cameraPosition.add(normalize(positionLocal).mul(tDepth));
  const viewPos = cameraViewMatrix.mul(vec4(worldPos, 1.0));
  material.fragmentNode = compFn();
  material.depthNode = clamp(viewZToPerspectiveDepth(min(viewPos.z, float(-1.0)), cameraNear, cameraFar), 0.0, 0.99999);

  return {
    material,
    uCloudSmooth,
    uCloudDepth,
  };
}

export { OneMinusSrcColorFactor };
