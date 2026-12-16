// Pure horizontal-sector view frustum culling with generous sphere & close-proximity margins.
// Must remain free of Three.js and DOM globals so world streamers and tests can share it safely.

/**
 * Snap a horizontal `(fwdE, fwdN)` unit direction vector to the center of a discrete azimuth sector
 * (`stepRad` default `12°`) so instanced pools do not rebuild on micro heading jitter.
 */
export function quantizeHeadingSector(fwdE: number, fwdN: number, stepRad = (12 * Math.PI) / 180): { fwdE: number; fwdN: number; sector: number } {
  const len = Math.hypot(fwdE, fwdN);
  if (len < 1e-4) return { fwdE: 0, fwdN: 1, sector: 0 };
  const ang = Math.atan2(fwdE / len, fwdN / len);
  const sector = Math.round(ang / stepRad);
  const qAng = sector * stepRad;
  return { fwdE: Math.sin(qAng), fwdN: Math.cos(qAng), sector };
}

/**
 * Returns true if a batch centered at `(dx, dy)` metres east/north from the camera with bounding radius `radiusM`
 * falls within `alwaysNearM + radiusM` or inside a generous forward/peripheral view sector (`cos >= minCos`).
 * Default `minCos = -0.22` (~±103° horizontal half-angle) keeps wings/banking views and shadow casters safely covered.
 */
export function isBatchInViewSector(
  dx: number,
  dy: number,
  radiusM: number,
  fwdE: number,
  fwdN: number,
  alwaysNearM: number,
  minCos = -0.22,
): boolean {
  const dist = Math.hypot(dx, dy);
  if (dist <= alwaysNearM + radiusM) return true;
  const proj = dx * fwdE + dy * fwdN + radiusM;
  return proj / dist >= minCos;
}

/**
 * Returns true if a building batch at `(dx, dy)` metres east/north from camera should cast CSM shadows
 * (`shadowTier = 0`). Uses a tighter forward cone (`minCos = 0.05`, ±87°) than the visual sector while
 * retaining close casters (`alwaysNearM = 350`) and casters whose shadow falls into the forward cone.
 */
export function isShadowBatchInView(
  dx: number,
  dy: number,
  radiusM: number,
  fwdE: number,
  fwdN: number,
  sunE: number,
  sunN: number,
  alwaysNearM = 350,
): boolean {
  if (isBatchInViewSector(dx, dy, radiusM, fwdE, fwdN, alwaysNearM, 0.05)) return true;
  return isBatchInViewSector(dx - sunE * 120, dy - sunN * 120, radiusM, fwdE, fwdN, alwaysNearM, 0.05);
}
