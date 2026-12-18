/**
 * How far out the close-up ground detail reaches, as a multiple of the standard distances (1 = the standard look).
 * `?dreach=2` doubles the distances at which the ground material layers, the fine grain and the ground-cover maps fade out, so mid-distance
 * land keeps its surface (at a cost in frame time; measure before raising the default). Read once at start.
 */
export const DETAIL_REACH: number = (() => {
  if (typeof location === 'undefined') return 1;
  const v = Number(new URLSearchParams(location.search).get('dreach'));
  return Number.isFinite(v) && v >= 0.5 && v <= 4 ? v : 1;
})();

/**
 * How strong the far ground detail octaves (61 m and 233 m, fading in from 380 m out to about 60 km) are. Default 1.5 (picked from cloud pictures on
 * 2026-12-16: 1 was faint, 2 strong; the first Mac round showed an earlier, harsher version of the layer, so check the new one on the Mac). `?gfar=0` switches them off. Read once at start.
 */
export const FAR_DETAIL: number = (() => {
  if (typeof location === 'undefined') return 1;
  const raw = new URLSearchParams(location.search).get('gfar');
  if (raw === null) return 1.5;
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 && v <= 4 ? v : 1;
})();

/**
 * How much the fine ground grain is de-repeated: its strength (and the micro-cavity darkening) changes from patch to patch instead of being the
 * same everywhere, and rock and lava shift a little between warm and cool. 1 = the standard look, 0 = off (the old even grain), up to 2 =
 * stronger. Read once at start: `?gvary=N`. (Exported as MAT_VARY from the first version, which tried the material layers.)
 */
export const MAT_VARY: number = (() => {
  if (typeof location === 'undefined') return 1;
  const raw = new URLSearchParams(location.search).get('gvary');
  if (raw === null) return 1;
  const v = Number(raw);
  return Number.isFinite(v) && v >= 0 && v <= 2 ? v : 1;
})();
