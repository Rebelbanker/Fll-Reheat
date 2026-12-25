import fs from 'node:fs';
import { FileBlobSource } from '../src/world/blobs';
import { loadWorld } from '../src/world/loadWorld';
import { decodeRoads, ROAD } from '../src/world/roads';

/** How far (m) a route may stray from the middle of the road it follows. Vehicles drive along the straight lines between its points. */
const ROUTE_TOLERANCE_M = 1.5;

interface Pt {
  x: number;
  y: number;
}

const NORTH_LANDMARKS: ReadonlyArray<{ name: string; x: number; y: number }> = [
  { name: 'Egilsstaðir Airhead (BIEG)', x: 381_899, y: 169_465 },
  { name: 'Mývatn Highlands', x: 285_000, y: 192_000 },
  { name: 'Akureyri (BIAR)', x: 208_464, y: 193_814 },
  { name: 'Blönduós Pass', x: 110_000, y: 185_000 },
  { name: 'Borgarnes Approach', x: 52_000, y: 68_000 },
  { name: 'Hvalfjörður Coast', x: 48_000, y: 39_000 },
  { name: 'Mosfellsbær Outskirts', x: 40_000, y: 20_000 },
  { name: 'Reykjavík City (BIRK)', x: 32_536, y: 16_257 },
];

const SOUTH_LANDMARKS: ReadonlyArray<{ name: string; x: number; y: number }> = [
  { name: 'Hornafjörður / Höfn Beachhead (BIHN)', x: 356_404, y: 55_334 },
  { name: 'Jökulsárlón Coastal Narrows', x: 313_369, y: 22_880 },
  { name: 'Skeiðarársandur Flats', x: 278_000, y: 3_000 },
  { name: 'Kirkjubæjarklaustur', x: 255_000, y: 6_000 },
  { name: 'Vík í Mýrdal / Mýrdalssandur', x: 208_000, y: -42_000 },
  { name: 'Hella / Rangá Crossing', x: 108_008, y: -16_746 },
  { name: 'Selfoss / Ölfusá Bridge', x: 78_448, y: -5_771 },
  { name: 'Hellisheiði Mountain Pass', x: 58_798, y: 4_114 },
  { name: 'Reykjavík City (BIRK)', x: 32_536, y: 16_257 },
];

function perpDist(p: Pt, a: Pt, b: Pt): number {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const len2 = dx * dx + dy * dy;
  if (len2 < 1e-6) return Math.hypot(p.x - a.x, p.y - a.y);
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / len2));
  return Math.hypot(p.x - (a.x + dx * t), p.y - (a.y + dy * t));
}

function rdpSimplify(pts: readonly Pt[], epsilon: number): Pt[] {
  if (pts.length <= 2) return [...pts];
  let maxD = 0;
  let idx = 0;
  const first = pts[0]!;
  const last = pts[pts.length - 1]!;
  for (let i = 1; i < pts.length - 1; i++) {
    const d = perpDist(pts[i]!, first, last);
    if (d > maxD) {
      maxD = d;
      idx = i;
    }
  }
  if (maxD > epsilon) {
    const left = rdpSimplify(pts.slice(0, idx + 1), epsilon);
    const right = rdpSimplify(pts.slice(idx), epsilon);
    return [...left.slice(0, -1), ...right];
  }
  return [first, last];
}

function nearestLandmark(p: Pt, landmarks: ReadonlyArray<{ name: string; x: number; y: number }>): string {
  let best = landmarks[0]!.name;
  let bd = Infinity;
  for (const lm of landmarks) {
    const d = Math.hypot(p.x - lm.x, p.y - lm.y);
    if (d < bd) {
      bd = d;
      best = lm.name;
    }
  }
  return best;
}

function findNearestDryLand(
  x: number,
  y: number,
  heightAt: (px: number, py: number) => number,
  minH = 1.2,
  maxRadius = 900,
): Pt {
  if (heightAt(x, y) >= minH) return { x: Math.round(x), y: Math.round(y) };
  for (let r = 40; r <= maxRadius; r += 40) {
    let best: { x: number; y: number; h: number } | null = null;
    for (let k = 0; k < 24; k++) {
      const ang = (k / 24) * Math.PI * 2;
      const cx = x + Math.cos(ang) * r;
      const cy = y + Math.sin(ang) * r;
      const z = heightAt(cx, cy);
      if (z >= minH && (!best || z < best.h)) {
        best = { x: cx, y: cy, h: z };
      }
    }
    if (best) return { x: Math.round(best.x), y: Math.round(best.y) };
  }
  return { x: Math.round(x), y: Math.round(y) };
}

async function main() {
  const w = await loadWorld(new FileBlobSource('./world'));
  if (!w) throw new Error('world/ folder is required to extract routes.');
  const g = w.grid;
  const heightAt = (x: number, y: number) => w.heights.heightAt(x, y);

  const segs: Array<{ cls: number; pts: Array<[number, number]> }> = [];
  const feederSegs: Array<{ cls: number; pts: Array<[number, number]> }> = [];
  for (const [key, packed] of w.roads.entries()) {
    const ty = Math.floor(key / g.nx);
    const tx = key - ty * g.nx;
    const west = g.west(tx);
    const south = g.north(ty) - g.tileM;
    const lines = await decodeRoads(packed);
    for (const ln of lines) {
      if (ln.cls > ROAD.unclassified) continue;
      const pts: Array<[number, number]> = [];
      for (let i = 0; i < ln.xy.length; i += 2) {
        pts.push([west + ln.xy[i]!, south + ln.xy[i + 1]!]);
      }
      if (pts.length < 2) continue;
      if (ln.cls === ROAD.trunk || ln.cls === ROAD.primary || ln.cls === ROAD.secondary) {
        segs.push({ cls: ln.cls, pts });
      }
      // Include local port & beach feeder roads (Reykjavik Sundahofn & Hornafjordur spit)
      const [px0, py0] = pts[0]!;
      const inRvkPort = px0 >= 30_000 && px0 <= 42_000 && py0 >= 13_000 && py0 <= 22_000;
      const inHofnBeach = px0 >= 353_000 && px0 <= 361_000 && py0 >= 48_000 && py0 <= 58_000;
      if (inRvkPort || inHofnBeach) {
        feederSegs.push({ cls: ln.cls, pts });
      }
    }
  }

  function solveRoadGraph(
    graphSegs: ReadonlyArray<{ cls: number; pts: Array<[number, number]> }>,
    sx: number,
    sy: number,
    gx: number,
    gy: number,
    dirBias: 'north' | 'south' | 'feeder',
  ): Pt[] {
    const snap = (x: number, y: number) => `${Math.round(x / 10)}_${Math.round(y / 10)}`;
    const nodes = new Map<string, number>();
    const coords: Pt[] = [];
    const adj: Array<Array<{ to: number; cost: number; cls: number }>> = [];
    const getNode = (x: number, y: number) => {
      const k = snap(x, y);
      let id = nodes.get(k);
      if (id === undefined) {
        id = coords.length;
        nodes.set(k, id);
        coords.push({ x, y });
        adj.push([]);
      }
      return id;
    };

    for (const seg of graphSegs) {
      let prev = getNode(seg.pts[0]![0], seg.pts[0]![1]);
      for (let i = 1; i < seg.pts.length; i++) {
        const cur = getNode(seg.pts[i]![0], seg.pts[i]![1]);
        if (cur !== prev) {
          const d = Math.hypot(coords[cur]!.x - coords[prev]!.x, coords[cur]!.y - coords[prev]!.y);
          adj[prev]!.push({ to: cur, cost: d, cls: seg.cls });
          adj[cur]!.push({ to: prev, cost: d, cls: seg.cls });
          prev = cur;
        }
      }
    }

    // Bridge small (< 160m) degree-1 gaps caused by tile boundaries or roundabouts
    const cell = 200;
    const grid = new Map<string, number[]>();
    for (let i = 0; i < coords.length; i++) {
      const cx = Math.floor(coords[i]!.x / cell);
      const cy = Math.floor(coords[i]!.y / cell);
      const k = `${cx}_${cy}`;
      let arr = grid.get(k);
      if (!arr) {
        arr = [];
        grid.set(k, arr);
      }
      arr.push(i);
    }
    for (let i = 0; i < coords.length; i++) {
      if (adj[i]!.length !== 1) continue;
      const cx = Math.floor(coords[i]!.x / cell);
      const cy = Math.floor(coords[i]!.y / cell);
      let bestJ = -1;
      let bestD = 160;
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          const arr = grid.get(`${cx + dx}_${cy + dy}`);
          if (!arr) continue;
          for (const j of arr) {
            if (j === i) continue;
            const d = Math.hypot(coords[i]!.x - coords[j]!.x, coords[i]!.y - coords[j]!.y);
            if (d < bestD && !adj[i]!.some((e) => e.to === j)) {
              bestD = d;
              bestJ = j;
            }
          }
        }
      }
      if (bestJ >= 0) {
        adj[i]!.push({ to: bestJ, cost: bestD, cls: ROAD.trunk });
        adj[bestJ]!.push({ to: i, cost: bestD, cls: ROAD.trunk });
      }
    }

    const nearestNode = (x: number, y: number): number => {
      let best = 0;
      let bd = Infinity;
      for (let i = 0; i < coords.length; i++) {
        const d = Math.hypot(coords[i]!.x - x, coords[i]!.y - y);
        if (d < bd) {
          bd = d;
          best = i;
        }
      }
      return best;
    };

    const s = nearestNode(sx, sy);
    const t = nearestNode(gx, gy);
    const dist = new Float64Array(coords.length).fill(Infinity);
    const prev = new Int32Array(coords.length).fill(-1);
    dist[s] = 0;
    const hq: number[] = [s];
    const push = (u: number) => {
      hq.push(u);
      let i = hq.length - 1;
      while (i > 0) {
        const p = (i - 1) >> 1;
        if (dist[hq[p]!]! <= dist[hq[i]!]!) break;
        [hq[p], hq[i]] = [hq[i]!, hq[p]!];
        i = p;
      }
    };
    const pop = () => {
      const top = hq[0]!;
      const last = hq.pop()!;
      if (hq.length) {
        hq[0] = last;
        let i = 0;
        for (;;) {
          let m = i;
          const l = 2 * i + 1;
          const r = 2 * i + 2;
          if (l < hq.length && dist[hq[l]!]! < dist[hq[m]!]!) m = l;
          if (r < hq.length && dist[hq[r]!]! < dist[hq[m]!]!) m = r;
          if (m === i) break;
          [hq[i], hq[m]] = [hq[m]!, hq[i]!];
          i = m;
        }
      }
      return top;
    };

    while (hq.length) {
      const u = pop();
      if (u === t) break;
      const du = dist[u]!;
      const pu = coords[u]!;
      for (const e of adj[u]!) {
        const pv = coords[e.to]!;
        let mult = e.cls === ROAD.trunk ? 1 : e.cls === ROAD.primary ? 1.45 : e.cls === ROAD.secondary ? 2.4 : 4.2;
        if (dirBias === 'north' && pv.y < 15_000 && pv.x > 80_000) mult *= 25;
        if (dirBias === 'south' && pv.y > 100_000) mult *= 25;
        // Strongly penalize any water/bridge/tunnel segment so routes follow continuous dry land
        const midX = (pu.x + pv.x) * 0.5;
        const midY = (pu.y + pv.y) * 0.5;
        const minSegH = Math.min(heightAt(pu.x, pu.y), heightAt(pv.x, pv.y), heightAt(midX, midY));
        if (minSegH <= 0.6) mult *= 5000;
        const nd = du + e.cost * mult;
        if (nd < dist[e.to]!) {
          dist[e.to] = nd;
          prev[e.to] = u;
          push(e.to);
        }
      }
    }

    if (!Number.isFinite(dist[t]!)) throw new Error(`No road path found for ${dirBias}`);
    const out: Pt[] = [];
    for (let u = t; u !== -1; u = prev[u]!) out.push(coords[u]!);
    out.reverse();
    return out;
  }

  function processRoute(
    raw: Pt[],
    startAnchor: Pt,
    endAnchor: Pt,
    landmarks: ReadonlyArray<{ name: string; x: number; y: number }>,
    epsilonM: number,
  ): Array<{ name: string; x: number; y: number }> {
    const anchored = [startAnchor, ...raw, endAnchor];
    // Simplify with tight tolerance so coastal bends stay on actual rendered asphalt
    const simplified = rdpSimplify(anchored, epsilonM);

    // Ensure every vertex is dry (>= 1.2 m)
    let dryVerts: Pt[] = simplified.map((p, idx) => {
      if (idx === 0 || idx === simplified.length - 1) return { x: Math.round(p.x), y: Math.round(p.y) };
      return findNearestDryLand(p.x, p.y, heightAt, 1.2, 2500);
    });

    // Iteratively subdivide any segment whose 35m-sampled points dip below 0.9m until 100% dry
    for (let pass = 0; pass < 6; pass++) {
      let changed = false;
      const next: Pt[] = [];
      for (let i = 0; i < dryVerts.length - 1; i++) {
        const a = dryVerts[i]!;
        const b = dryVerts[i + 1]!;
        next.push(a);
        const segLen = Math.hypot(b.x - a.x, b.y - a.y);
        const checks = Math.max(2, Math.ceil(segLen / 35));
        const inserted: Pt[] = [];
        for (let k = 1; k < checks; k++) {
          const f = k / checks;
          const mx = a.x + (b.x - a.x) * f;
          const my = a.y + (b.y - a.y) * f;
          if (heightAt(mx, my) < 0.9) {
            const dry = findNearestDryLand(mx, my, heightAt, 1.3, 3000);
            const prevPt = inserted.length > 0 ? inserted[inserted.length - 1]! : a;
            if (Math.hypot(dry.x - prevPt.x, dry.y - prevPt.y) > 18 && Math.hypot(dry.x - b.x, dry.y - b.y) > 18) {
              inserted.push(dry);
              changed = true;
            }
          }
        }
        next.push(...inserted);
      }
      next.push(dryVerts[dryVerts.length - 1]!);
      dryVerts = next;
      if (!changed) break;
    }

    // Deduplicate only near-identical (< 18m) points
    const deduped: Pt[] = [];
    for (const p of dryVerts) {
      if (
        deduped.length === 0 ||
        Math.hypot(p.x - deduped[deduped.length - 1]!.x, p.y - deduped[deduped.length - 1]!.y) >= 18
      ) {
        deduped.push(p);
      }
    }
    deduped[0] = { x: Math.round(startAnchor.x), y: Math.round(startAnchor.y) };
    deduped[deduped.length - 1] = { x: Math.round(endAnchor.x), y: Math.round(endAnchor.y) };

    return deduped.map((p, idx) => ({
      name:
        idx === 0
          ? landmarks[0]!.name
          : idx === deduped.length - 1
            ? landmarks[landmarks.length - 1]!.name
            : nearestLandmark(p, landmarks),
      x: p.x,
      y: p.y,
    }));
  }

  const northRaw = solveRoadGraph(segs, 381_899, 169_465, 32_536, 16_257, 'north');
  const southRaw = solveRoadGraph(segs, 356_404, 55_334, 32_536, 16_257, 'south');
  const beachFeederRaw = solveRoadGraph(feederSegs, 357_992, 49_709, 356_404, 55_334, 'feeder');
  const portFeederRaw = solveRoadGraph(feederSegs, 35_522, 19_172, 37_197, 15_738, 'feeder');

  const north = processRoute(northRaw, { x: 381_899, y: 169_465 }, { x: 32_536, y: 16_257 }, NORTH_LANDMARKS, ROUTE_TOLERANCE_M);
  const south = processRoute(southRaw, { x: 356_404, y: 55_334 }, { x: 32_536, y: 16_257 }, SOUTH_LANDMARKS, ROUTE_TOLERANCE_M);
  const southBeachFeeder = processRoute(
    beachFeederRaw,
    { x: 357_992, y: 49_709 },
    { x: 356_404, y: 55_334 },
    [
      { name: 'Hornafjörður Landing Ramp', x: 357_992, y: 49_709 },
      { name: 'Hornafjörður / Höfn Beachhead (BIHN)', x: 356_404, y: 55_334 },
    ],
    ROUTE_TOLERANCE_M,
  );
  const reykjavikPortFeeder = processRoute(
    portFeederRaw,
    { x: 35_522, y: 19_172 },
    { x: 37_197, y: 15_738 },
    [
      { name: 'Reykjavík Sundahöfn Cargo Pier', x: 35_522, y: 19_172 },
      { name: 'Reykjavík Route 1 Junction', x: 37_197, y: 15_738 },
    ],
    ROUTE_TOLERANCE_M,
  );

  const audit = (label: string, route: Array<{ name: string; x: number; y: number }>) => {
    let minH = Infinity;
    let totalM = 0;
    for (let i = 0; i < route.length; i++) {
      minH = Math.min(minH, heightAt(route[i]!.x, route[i]!.y));
      if (i > 0) {
        const a = route[i - 1]!;
        const b = route[i]!;
        const len = Math.hypot(b.x - a.x, b.y - a.y);
        totalM += len;
        const steps = Math.max(4, Math.ceil(len / 100));
        for (let k = 1; k < steps; k++) {
          const f = k / steps;
          const z = heightAt(a.x + (b.x - a.x) * f, a.y + (b.y - a.y) * f);
          if (z < 0.8) console.log(`  LOW ${label} seg ${i - 1}->${i} (${a.name}) h=${z.toFixed(2)}`);
          minH = Math.min(minH, z);
        }
      }
    }
    console.log(`${label}: ${route.length} pts, ${(totalM / 1000).toFixed(1)} km, minH=${minH.toFixed(2)} m`);
  };
  audit('NORTH_ROUTE', north);
  audit('SOUTH_ROUTE', south);
  audit('SOUTH_BEACH_FEEDER', southBeachFeeder);
  audit('REYKJAVIK_PORT_FEEDER', reykjavikPortFeeder);

  const serialize = (arr: Array<{ name: string; x: number; y: number }>) =>
    arr.map((p) => `  { name: ${JSON.stringify(p.name)}, x: ${p.x}, y: ${p.y} },`).join('\n');

  const out = `// Real Icelandic Route 1 (Hringvegur) polylines extracted from world/roads.js via tools/extract-routes.ts.
// Pure data (zero DOM / Three.js) ensuring Soviet armoured columns & NATO relief convoys follow authentic dry roads & bridges.

export interface InvasionRoutePoint {
  name: string;
  x: number;
  y: number;
}

export const NORTH_ROUTE: Array<InvasionRoutePoint> = [
${serialize(north)}
];

export const SOUTH_ROUTE: Array<InvasionRoutePoint> = [
${serialize(south)}
];

export const SOUTH_BEACH_FEEDER: Array<InvasionRoutePoint> = [
${serialize(southBeachFeeder)}
];

export const REYKJAVIK_PORT_FEEDER: Array<InvasionRoutePoint> = [
${serialize(reykjavikPortFeeder)}
];

/** Total cumulative road polyline length in kilometres. */
export function routeLengthKm(route: ReadonlyArray<{ x: number; y: number }>): number {
  let totalM = 0;
  for (let i = 1; i < route.length; i++) {
    totalM += Math.hypot(route[i]!.x - route[i - 1]!.x, route[i]!.y - route[i - 1]!.y);
  }
  return totalM / 1000;
}
`;

  fs.writeFileSync('./src/campaign/routes.ts', out, 'utf8');
  console.log('Wrote src/campaign/routes.ts');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
