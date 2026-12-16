import { DoubleSide } from 'three';
import { MeshStandardNodeMaterial } from 'three/webgpu';
import {
  abs, atan, clamp, dot, float, floor, Fn, fract, length, max, mix, normalView, positionLocal, positionView, pow,
  smoothstep, step, uniform, vec2, vec3, vec4,
} from 'three/tsl';
import { hash21Node, type TslVal } from '../tsl/noiseNodes';

export interface CanopyGlassUniforms {
  uRain: ReturnType<typeof uniform<number>>;
  uTime: ReturnType<typeof uniform<number>>;
  uFlow: ReturnType<typeof uniform<number>>;
  uNightGlow: ReturnType<typeof uniform<number>>;
  uNvis: ReturnType<typeof uniform<number>>;
}

/** Shared clear optical TSL PBR canopy glass with subtle neutral grazing Fresnel sheen, night-only CRT bounce, and airspeed-swept rain streaks. */
export function createCanopyGlassMaterial(baseColor = '#ffffff'): { material: MeshStandardNodeMaterial; uniforms: CanopyGlassUniforms } {
  void baseColor;
  const uRain = uniform(0);
  const uTime = uniform(0);
  const uFlow = uniform(1);
  const uNightGlow = uniform(0);
  const uNvis = uniform(0);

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

  const rainLayer = Fn(([gUv, scaleU, scaleV, timeMul, seedOff, thresh, stretch]: [TslVal, TslVal, TslVal, TslVal, TslVal, TslVal, TslVal]) => {
    const p = vec2(gUv.x.mul(scaleU).add(seedOff), gUv.y.mul(scaleV).add(uTime.mul(timeMul)));
    const cell = floor(p);
    const f = fract(p);
    const h = hash21Node(cell);
    const j = vec2(
      float(0.25).add(hash21Node(cell.add(3.1)).mul(0.5)),
      float(0.25).add(hash21Node(cell.add(7.9)).mul(0.5)),
    );
    const d = length(f.sub(j).mul(vec2(1.85, stretch)));
    return smoothstep(0.17, 0.02, d).mul(step(thresh, h));
  });

  const evalGlass = Fn(() => {
    const canFresnel = pow(float(1.0).sub(abs(dot(normalView.normalize(), positionView.negate().normalize()))), 3.6);
    const neutralTint = vec3(1.0, 1.0, 1.0);

    const speed = mix(0.55, 4.4, clamp(uFlow, 0.0, 1.0));
    const gUv = vec2(atan(vCanopyPos.x, max(vCanopyPos.y.add(0.45), 0.05)).mul(22.0), vCanopyPos.z.negate().mul(16.0));
    const stretch = mix(1.0, 0.18, clamp(uFlow, 0.0, 1.0));
    const dropA = rainLayer(gUv, float(1.0), float(1.0), speed, float(0.0), float(0.76), stretch);
    const dropB = rainLayer(gUv, float(1.65), float(1.35), speed.mul(1.32), float(7.3), float(0.80), stretch.mul(0.9));
    const rainMask = clamp(dropA.add(dropB.mul(0.75)).mul(uRain), 0.0, 1.0);

    const crtArc = smoothstep(0.45, -0.25, vCanopyPos.y).mul(smoothstep(-0.2, 0.75, vCanopyPos.z.negate())).mul(canFresnel).mul(uNightGlow);
    const crtCol = mix(vec3(0.95, 0.62, 0.28), vec3(0.26, 0.95, 0.52), uNvis);
    const rgb = mix(neutralTint.mul(canFresnel).mul(0.08), vec3(0.92, 0.95, 0.98), rainMask.mul(0.55))
      .add(crtCol.mul(crtArc.mul(0.16)));
    const alpha = clamp(canFresnel.mul(0.035).add(rainMask.mul(0.22)).add(crtArc.mul(0.06)), 0.0, 0.36);
    return vec4(rgb, alpha);
  });

  mat.emissiveNode = evalGlass().rgb;
  mat.opacityNode = evalGlass().a;

  return { material: mat, uniforms: { uRain, uTime, uFlow, uNightGlow, uNvis } };
}
