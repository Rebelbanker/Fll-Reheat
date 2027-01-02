import { apronHeight, loadApron, type Apron } from './apron';
import { parseAirfield, sortAirfields, type Airfield } from '../data/airfieldLoader';
import type { BlobSource } from './blobs';
import { parseBuildingPack, type BuildingTile } from './buildingData';
import { WorldGrid, type WorldIndex } from './grid';
import { TiledHeights, decodeHeights } from './heights';
import { levelInlandVoids } from './lakes';
import { parseRoadPack } from './roads';
import { parseShorePack } from './shore';
import { WorldStreamer, DEFAULT_STREAMER, type StreamerOptions } from './streamer';

export interface WorldMapVectors {
  origin: { lat: number; lon: number };
  bounds: { west: number; east: number; south: number; north: number };
  coastlines: Array<Array<[number, number]>>;
  inlandWaters: Array<Array<[number, number]>>;
}

export interface LoadedWorld {
  /** Where the world files come from (the terrain also loads world/mat/ through it, Build C3). */
  source: BlobSource;
  grid: WorldGrid;
  heights: TiledHeights;
  streamer: WorldStreamer;
  /** Small photo (50 m per pixel) of every land tile, WebP bytes by tile key. Used for tiles too far for the detail photo. */
  overview: Map<number, Uint8Array>;
  buildings: BuildingTile[];
  /** Packed shoreline distance map (see shore.ts) of every tile that touches the sea, by tile key. Empty in an older world folder. */
  shore: Map<number, Uint8Array>;
  /** Packed road lines (see roads.ts) of every tile that has roads, by tile key. Empty in an older world folder. */
  roads: Map<number, Uint8Array>;
  /** The coarse grid keeping the highest ground near each post, for line of sight (coarsemax.js, W0). Null in an older world folder. */
  coarseMax: Float32Array | null;
  /** Optional packed theater airfield catalog parsed from airfields.js (present in expansion packs). */
  airfields?: Airfield[];
  /** Optional simplified coastline & lake vectors parsed from map_vectors.js (present in expansion packs). */
  mapVectors?: WorldMapVectors;
  /** The land round the map's edge (maps cut out of a continent). */
  apron?: Apron;
}

/** The overview pack: u32 header length, a JSON header {"tiles": {"tx_ty": [offset, length]}}, then the WebP images back to back. */
export function parseOverviewPack(bytes: Uint8Array, grid: WorldGrid): Map<number, Uint8Array> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const headerLen = view.getUint32(0, true);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(4, 4 + headerLen))) as { tiles: Record<string, [number, number]> };
  const base = 4 + headerLen;
  const out = new Map<number, Uint8Array>();
  for (const [name, [offset, length]] of Object.entries(header.tiles)) {
    const [tx, ty] = name.split('_').map(Number) as [number, number];
    out.set(grid.key(tx, ty), bytes.subarray(base + offset, base + offset + length));
  }
  return out;
}

/**
 * Loads the parts of the world that are always resident: the tile index, the coarse country-wide heights, the overview photos and
 * every building. Fine height tiles and detail photos stream in later. Returns null when there is no world folder at all, so the
 * caller can fall back to the small built-in Keflavik terrain.
 */
export async function loadWorld(source: BlobSource, opts: StreamerOptions = DEFAULT_STREAMER): Promise<LoadedWorld | null> {
  const indexBytes = await source.fetchBlob('index.js');
  if (!indexBytes) return null;
  const index = JSON.parse(new TextDecoder().decode(indexBytes)) as WorldIndex;
  const grid = new WorldGrid(index);
  const [coarseBytes, overviewBytes, buildingBytes, shoreBytes, roadBytes, coarseMaxBytes, airfieldsBytes, mapVectorsBytes] = await Promise.all([
    source.fetchBlob('coarse.js'),
    source.fetchBlob('ov.js'),
    source.fetchBlob('buildings.js'),
    source.fetchBlob('shore.js'),
    source.fetchBlob('roads.js'),
    source.fetchBlob('coarsemax.js'),
    source.fetchBlob('airfields.js'),
    source.fetchBlob('map_vectors.js'),
  ]);
  if (!coarseBytes) throw new Error('The world folder is incomplete: coarse.js is missing.');
  if (!overviewBytes) throw new Error('The world folder is incomplete: ov.js is missing.');
  const rows = grid.ny * index.coarseCells + 1;
  const cols = grid.nx * index.coarseCells + 1;
  const coarse = await decodeHeights(coarseBytes, rows, cols, index);
  levelInlandVoids(coarse, rows, cols); // lakes the elevation model has no data for: lifted from sea level to their shore
  const heights = new TiledHeights(grid, coarse);
  const apron = index.apron ? await loadApron(source) : null;
  if (apron) heights.beyond = (x, y) => apronHeight(apron, x, y);
  const buildings = buildingBytes ? await parseBuildingPack(buildingBytes) : [];
  const coarseMax = coarseMaxBytes ? await decodeHeights(coarseMaxBytes, rows, cols, index) : null;
  let airfields: Airfield[] | undefined;
  if (airfieldsBytes) {
    const raw = JSON.parse(new TextDecoder().decode(airfieldsBytes)) as { airfields?: unknown[] };
    if (Array.isArray(raw.airfields) && raw.airfields.length > 0) {
      airfields = sortAirfields(raw.airfields.map((entry, idx) => parseAirfield(entry, `airfields.js#${idx}`)));
    }
  }
  let mapVectors: WorldMapVectors | undefined;
  if (mapVectorsBytes) {
    mapVectors = JSON.parse(new TextDecoder().decode(mapVectorsBytes)) as WorldMapVectors;
  }
  return {
    source, grid, heights, streamer: new WorldStreamer(grid, heights, source, opts), overview: parseOverviewPack(overviewBytes, grid), buildings,
    shore: shoreBytes ? parseShorePack(shoreBytes, grid) : new Map(), roads: roadBytes ? parseRoadPack(roadBytes, grid) : new Map(), coarseMax,
    ...(airfields ? { airfields } : {}),
    ...(mapVectors ? { mapVectors } : {}),
    ...(apron ? { apron } : {}),
  };
}
