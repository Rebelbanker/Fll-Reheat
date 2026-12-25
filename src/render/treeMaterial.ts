import { DoubleSide, FrontSide, Vector4, type IUniform } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  attribute, cameraPosition, clamp, Discard, distance, dot, float, Fn, max, mix, normalGeometry, normalize, positionGeometry,
  positionLocal, positionWorld, pow, sin, smoothstep, sqrt, texture, uniform, uv, varyingProperty, vec2, vec3, vec4,
  vertexColor, viewportCoordinate,
} from 'three/tsl';
import { treeFadeRange } from '../world/scenery';
import { getFloraAtlas } from './floraAtlas';
import { applyPlanetCurvatureInstancedNode, atmoUniforms, planetCurvatureDropNode } from './tsl/atmosphereNodes';
import { climateTslUniforms } from './tsl/climateNodes';
import { coverageAlpha, coverageCutoffThreshold, ignNode, type TslVal } from './tsl/noiseNodes';
import { wxCloudShadowTintNode, wxGroundSunVisNode, wxTslUniforms } from './tsl/weatherNodes';

export const [TREE_FADE_FROM_M, TREE_FADE_TO_M, TREE_END_FROM_M, TREE_END_TO_M] = treeFadeRange(800, 3000);

export type TreeRange = IUniform<Vector4>;
export const newTreeRange = (nearM = 800, farM = 3000): TreeRange => ({ value: new Vector4(...treeFadeRange(nearM, farM)) });

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function treePresence(level: 0 | 1, distM: number, range: readonly [number, number, number, number] = [TREE_FADE_FROM_M, TREE_FADE_TO_M, TREE_END_FROM_M, TREE_END_TO_M]): number {
  const s = smooth(range[0], range[1], distM);
  if (level === 0) return 1 - s;
  return s * (1 - smooth(range[2], range[3], distM));
}

export function swayStrength(windMs: number): number {
  return Math.min(1, Math.max(0, windMs / 18));
}

export function swayMetres(heightM: number, strength: number): { lean: number; swing: number } {
  return { lean: 0.045 * heightM * strength, swing: 0.03 * heightM * strength };
}

export type TreeSway = IUniform<Vector4>;
export const newTreeSway = (): TreeSway => ({ value: new Vector4(0, 1, 0, 0) });

/**
 * TSL PBR material for instanced trees (MeshStandardNodeMaterial) with wind sway,
 * screen-door distance dissolution, crown AO, and sunlit foliage tip highlights.
 */
export function treeMaterial(level: 0 | 1, sway: TreeSway, range: TreeRange = newTreeRange(), windy = true): MeshStandardNodeMaterial {
  const uSway = uniform(sway.value);
  const uTreeRange = uniform(range.value);

  const m = new MeshStandardNodeMaterial({
    roughness: 0.86,
    metalness: 0.02,
    envMapIntensity: 0.45,
    side: level === 0 ? DoubleSide : FrontSide,
  });
  m.userData.uSway = uSway;
  m.userData.uTreeRange = uTreeRange;

  // Keep external mutations to sway.value / range.value synced automatically on render
  m.onBeforeRender = () => {
    uSway.value.copy(sway.value);
    uTreeRange.value.copy(range.value);
  };

  const vColor = vertexColor();
  const vTreeUp = clamp(positionGeometry.y, 0.0, 1.0).toVarying('vTreeUp');
  const vTreeFoliage = vColor.a.toVarying('vTreeFoliage');
  const vTreeUv = uv().toVarying('vTreeUv');
  const atlas = level === 0 ? getFloraAtlas() : null;

  const aTreeInst = attribute('aTreeInst', 'vec3'); // worldX, -worldY, heightScale
  const orgXZ = aTreeInst.xy;

  if (level === 0 && windy) {
    m.positionNode = Fn(() => {
      const p = positionLocal.toVar();
      const up = clamp(positionGeometry.y, 0.0, 1.0);
      const strength = uSway.z;
      const t = uSway.w;
      const gust = float(0.5).add(sin(t.mul(0.45).sub(dot(orgXZ, uSway.xy).mul(0.012)).add(orgXZ.x.mul(0.002))).mul(0.5));
      const swell = float(0.35).add(gust.mul(0.65));
      const treeH = float(8.0);
      const freq = float(6.2).div(sqrt(max(treeH, 2.0)));
      const phase = orgXZ.x.mul(0.37).add(orgXZ.y.mul(0.53));
      const swing = sin(t.mul(freq).add(phase)).mul(0.6).add(sin(t.mul(freq.mul(2.3)).add(phase.mul(1.7))).mul(0.25));
      const bend = up.mul(up);
      const along = strength.mul(0.045).mul(swell).add(strength.mul(0.03).mul(swell).mul(swing)).mul(treeH).mul(bend);
      const across = strength.mul(0.012).mul(swell).mul(sin(t.mul(freq.mul(1.4)).add(phase.mul(2.1)))).mul(treeH).mul(bend);
      p.x.addAssign(uSway.x.mul(along).sub(uSway.y.mul(across)));
      p.z.addAssign(uSway.y.mul(along).add(uSway.x.mul(across)));
      return applyPlanetCurvatureInstancedNode(p, orgXZ, aTreeInst.z);
    })();
  } else {
    m.positionNode = applyPlanetCurvatureInstancedNode(positionLocal, orgXZ, aTreeInst.z);
  }

  const trOcRel = positionWorld.sub(cameraPosition);
  const trTrueY = positionWorld.y.add(planetCurvatureDropNode(positionWorld.xz));
  const cloudVis = wxGroundSunVisNode(vec2(trOcRel.x, trOcRel.z.negate()), trTrueY).toVar();
  m.receivedShadowNode = Fn(([s]: [TslVal]) => s.mul(mix(0.18, 1.0, cloudVis))) as never;

  m.colorNode = Fn(() => {
    const leafCover = float(1.0).toVar();
    // NodeMaterial multiplies colorNode by vInstanceColor when InstancedMesh has instanceColor;
    // divide out vInstanceColor on bark (vTreeFoliage == 0) so birch/pine bark keeps its natural colour.
    const instCol = varyingProperty('vec3', 'vInstanceColor');
    const barkUndo = mix(vec3(1.0).div(max(instCol, vec3(0.01))), vec3(1.0), vTreeFoliage).toVar();
    const baseRgb = vColor.rgb.mul(barkUndo).mul(wxCloudShadowTintNode(cloudVis)).toVar();
    const crownAo = mix(0.58, 1.15, smoothstep(0.08, 0.92, vTreeUp)).toVar();
    baseRgb.mulAssign(mix(1.0, crownAo, vTreeFoliage));

    if (atlas) {
      const leafTex = texture(atlas.colorTex, vTreeUv).toVar();
      const camDistTree = distance(cameraPosition.xz, positionWorld.xz);
      const distAlphaBoost = mix(float(1.0), float(1.48), smoothstep(80.0, 650.0, camDistTree));
      const foliageAlpha = mix(float(1.0), clamp(leafTex.a.mul(distAlphaBoost), 0.0, 1.0), stepFoliage(vTreeFoliage));
      leafCover.assign(coverageAlpha(foliageAlpha, 0.18));
      Discard(leafCover.lessThan(coverageCutoffThreshold(viewportCoordinate.xy)));
      const leafDetail = texture(atlas.detailTex, vTreeUv).toVar();
      // Preserve bark colour cleanly while multiplying foliage fronds by high-detail needle/leaf shading
      baseRgb.mulAssign(mix(vec3(1.0), leafTex.rgb.mul(leafDetail.b).mul(1.45), vTreeFoliage));

      // Backlit sun translucency through outer pine/birch foliage tips
      const viewDir = normalize(cameraPosition.sub(positionWorld)).toVar();
      const sssAmt = pow(clamp(dot(viewDir.negate(), atmoUniforms.sunDir), 0.0, 1.0), 3.0)
        .mul(leafDetail.a)
        .mul(clamp(wxTslUniforms.light.y, 0.0, 1.0))
        .mul(cloudVis)
        .mul(vTreeFoliage)
        .mul(0.38);
      baseRgb.addAssign(baseRgb.mul(vec3(0.68, 0.85, 0.24)).mul(sssAmt));
    }

    baseRgb.addAssign(baseRgb.mul(vec3(0.18, 0.24, 0.05)).mul(smoothstep(0.55, 1.0, vTreeUp)).mul(vTreeFoliage));
    // Snow held on the boughs of the evergreens, most on the ones that face the sky.
    const held = climateTslUniforms.roofSnow.mul(0.55).mul(vTreeFoliage).mul(smoothstep(0.45, 0.95, normalGeometry.y)).mul(smoothstep(0.1, 0.7, vTreeUp));
    baseRgb.assign(mix(baseRgb, vec3(0.80, 0.85, 0.92).div(max(instCol, vec3(0.02))), held));
    return vec4(baseRgb, leafCover);
  })();
  // Soft leaf edges: the 4x MSAA turns the coverage ramp into a smooth edge instead of a crawling hard cut.
  m.alphaToCoverage = Boolean(atlas);

  m.opacityNode = Fn(() => {
    const dd = distance(cameraPosition.xz, positionWorld.xz);
    const s = smoothstep(uTreeRange.x, uTreeRange.y, dd);
    const pres = level === 1
      ? s.mul(float(1.0).sub(smoothstep(uTreeRange.z, uTreeRange.w, dd)))
      : float(1.0).sub(s);
    const ignRaw = ignNode(viewportCoordinate.xy);
    const ign = level === 1 ? float(1.0).sub(ignRaw) : ignRaw;
    Discard(pres.lessThanEqual(ign));
    return float(1.0);
  })();

  return m;
}

function stepFoliage(v: ReturnType<typeof float>) {
  return smoothstep(0.25, 0.75, v);
}
