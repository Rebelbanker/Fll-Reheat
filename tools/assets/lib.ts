// Build C1 (cinematic plan): the asset pipeline's pure parts, shared by fetch.ts, pack.ts and attribution.ts and
// tested in tests/assetPipeline.test.ts. No file or network access here.
//
// The register (tools/assets/register.json) is the one list of outside textures and models. A file comes into the
// project only through it: fetch.ts downloads it, checks its checksum and saves its source and licence beside it;
// pack.ts turns material maps into KTX2 texture layers for the game; attribution.ts writes the credits section of
// ATTRIBUTION.md from it. Rules: claude/ASSETS-LICENSES.md in the project notes (CC0 first, CC BY 4.0 with credit,
// nothing whose licence forbids sharing the raw files).

export type Licence = 'CC0-1.0' | 'CC-BY-4.0';
export type AssetStatus = 'candidate' | 'downloaded' | 'in repo' | 'shipped' | 'removed';
export type MapKind = 'color' | 'normal' | 'roughness' | 'ao' | 'height';

export const ALLOWED_LICENCES: readonly Licence[] = ['CC0-1.0', 'CC-BY-4.0'];
export const LICENCE_URL: Record<Licence, string> = {
  'CC0-1.0': 'https://creativecommons.org/publicdomain/zero/1.0/',
  'CC-BY-4.0': 'https://creativecommons.org/licenses/by/4.0/',
};
export const LICENCE_NAME: Record<Licence, string> = {
  'CC0-1.0': 'CC0 1.0 (public domain dedication)',
  'CC-BY-4.0': 'CC BY 4.0 (credit required)',
};
const STATUSES: readonly AssetStatus[] = ['candidate', 'downloaded', 'in repo', 'shipped', 'removed'];
const MAP_KINDS: readonly MapKind[] = ['color', 'normal', 'roughness', 'ao', 'height'];

/** Default file-name endings of an ambientCG PNG material set (`Moss002_2K-PNG_Color.png` and so on). */
export const AMBIENTCG_MAPS: Record<MapKind, string> = {
  color: '_Color.png',
  normal: '_NormalGL.png',
  roughness: '_Roughness.png',
  ao: '_AmbientOcclusion.png',
  height: '_Displacement.png',
};

export interface RegisterEntry {
  /** Short unique id, used as the folder name under assets/src/. Lowercase letters, digits and dashes. */
  id: string;
  name: string;
  kind: 'material' | 'model';
  /** Site name, e.g. ambientCG or Poly Haven. */
  source: string;
  /** Asset origin: external (downloaded) or first-party generated. */
  origin?: 'external' | 'generated';
  /** The asset's own page, where its licence was read (external assets). */
  page?: string;
  /** The site's id for the asset. */
  assetId: string;
  licence: Licence;
  author: string;
  /** What to download (external assets). `file` is the name it is saved under. */
  download?: { url: string; file: string; unzip?: boolean };
  /** SHA-256 of each downloaded file, filled in by `fetch.ts --record` on first download, checked after. */
  sha256?: Record<string, string>;
  /** Material layer name in the game (materials only), e.g. moss-lava. */
  layer?: string;
  /** File-name endings of each map inside the download (default: ambientCG's). */
  maps?: Partial<Record<MapKind, string>>;
  /** 'dx' if the normal map is DirectX style (green down); the game uses OpenGL style. */
  normalConvention?: 'gl' | 'dx';
  /** Which build uses it, e.g. C3. */
  usedBy: string;
  status: AssetStatus;
  /** ISO date of the first download. */
  downloaded?: string;
  notes?: string;
}

export interface Register {
  version: 1;
  assets: RegisterEntry[];
}

/** Everything wrong with a register, in plain words; empty when it is fine. */
export function validateRegister(reg: unknown): string[] {
  const errs: string[] = [];
  if (!reg || typeof reg !== 'object') return ['the register is not a JSON object'];
  const r = reg as Partial<Register>;
  if (r.version !== 1) errs.push('register version must be 1');
  if (!Array.isArray(r.assets)) return [...errs, 'register.assets must be a list'];
  const ids = new Set<string>();
  const layers = new Map<string, string>();
  r.assets.forEach((a, i) => {
    const at = `asset ${i + 1}${a && typeof a.id === 'string' ? ` (${a.id})` : ''}`;
    if (!a || typeof a !== 'object') { errs.push(`${at}: not an object`); return; }
    if (typeof a.id !== 'string' || !/^[a-z0-9][a-z0-9-]*$/.test(a.id)) errs.push(`${at}: id must be lowercase letters, digits and dashes`);
    else if (ids.has(a.id)) errs.push(`${at}: id used twice`);
    else ids.add(a.id);
    for (const k of ['name', 'source', 'assetId', 'author', 'usedBy'] as const) {
      if (typeof a[k] !== 'string' || a[k].trim() === '') errs.push(`${at}: ${k} is missing`);
    }
    if (a.kind !== 'material' && a.kind !== 'model') errs.push(`${at}: kind must be material or model`);
    if (!ALLOWED_LICENCES.includes(a.licence)) errs.push(`${at}: licence "${String(a.licence)}" is not allowed (only ${ALLOWED_LICENCES.join(', ')}; see ASSETS-LICENSES.md)`);
    if (!STATUSES.includes(a.status)) errs.push(`${at}: status must be one of ${STATUSES.join(', ')}`);
    if (a.origin !== undefined && a.origin !== 'external' && a.origin !== 'generated') {
      errs.push(`${at}: origin must be external or generated`);
    }
    if (a.origin !== 'generated') {
      if (typeof a.page !== 'string' || !a.page.startsWith('https://')) errs.push(`${at}: page must be an https:// address`);
      if (!a.download || typeof a.download.url !== 'string' || !a.download.url.startsWith('https://')) errs.push(`${at}: download.url must be an https:// address`);
      if (!a.download || typeof a.download.file !== 'string' || !/^[A-Za-z0-9._-]+$/.test(a.download.file)) errs.push(`${at}: download.file must be a plain file name`);
    }
    if (a.sha256) {
      for (const [f, h] of Object.entries(a.sha256)) if (!/^[0-9a-f]{64}$/.test(h)) errs.push(`${at}: sha256 of ${f} is not a SHA-256 hex string`);
    }
    if (a.kind === 'material') {
      if (typeof a.layer !== 'string' || !/^[a-z0-9-]+$/.test(a.layer)) errs.push(`${at}: a material needs a layer name (lowercase, dashes)`);
      else if (a.status !== 'removed') {
        const other = layers.get(a.layer);
        if (other) errs.push(`${at}: layer ${a.layer} is already taken by ${other}`);
        else layers.set(a.layer, a.id);
      }
      if (a.maps) for (const k of Object.keys(a.maps)) if (!MAP_KINDS.includes(k as MapKind)) errs.push(`${at}: unknown map kind ${k}`);
    }
    if (a.normalConvention !== undefined && a.normalConvention !== 'gl' && a.normalConvention !== 'dx') errs.push(`${at}: normalConvention must be gl or dx`);
    if ((a.status === 'downloaded' || a.status === 'in repo' || a.status === 'shipped') && (!a.sha256 || Object.keys(a.sha256).length === 0)) {
      errs.push(`${at}: status ${a.status} needs its sha256 recorded (run tools/assets/fetch.ts --record)`);
    }
  });
  return errs;
}

/** The map file-name endings for an entry (its own, else ambientCG's). */
export function mapPatterns(a: Pick<RegisterEntry, 'maps'>): Record<MapKind, string> {
  return { ...AMBIENTCG_MAPS, ...(a.maps ?? {}) };
}

/** Which of `files` is each map (first file whose name ends with the pattern, case-insensitive). */
export function findMaps(files: readonly string[], patterns: Record<MapKind, string>): Partial<Record<MapKind, string>> {
  const out: Partial<Record<MapKind, string>> = {};
  for (const k of MAP_KINDS) {
    const p = patterns[k].toLowerCase();
    const hit = files.find((f) => f.toLowerCase().endsWith(p));
    if (hit) out[k] = hit;
  }
  return out;
}

/** The text saved as SOURCE.txt beside a download. */
export function sourceText(a: RegisterEntry, isoDate: string): string {
  return [
    `Asset: ${a.name}`,
    `Source: ${a.source}`,
    `Page: ${a.page ?? 'local'}`,
    `Asset ID: ${a.assetId}`,
    `Author: ${a.author}`,
    `Downloaded from: ${a.download?.url ?? 'local'}`,
    `Downloaded on: ${isoDate}`,
    `Register id: ${a.id} (tools/assets/register.json)`,
    '',
  ].join('\n');
}

/** The text saved as LICENSE.txt beside a download. */
export function licenceText(a: RegisterEntry): string {
  const lines = [
    `${a.name} by ${a.author}, from ${a.source}${a.page ? ` (${a.page})` : ''}.`,
    `Licence: ${LICENCE_NAME[a.licence]}.`,
    `Licence text: ${LICENCE_URL[a.licence]}`,
  ];
  if (a.licence === 'CC0-1.0') lines.push('The author has dedicated this work to the public domain. Credit is given as a courtesy.');
  else lines.push(`Credit required: "${a.name}" by ${a.author}${a.page ? ` (${a.page})` : ''}, ${LICENCE_NAME[a.licence]}. Changes: resized, channels packed and compressed to KTX2 for Full Reheat.`);
  lines.push('Read on the asset page at download time; check the page again if in doubt.', '');
  return lines.join('\n');
}

export const ATTRIBUTION_BEGIN = '<!-- assets:begin (written by tools/assets/attribution.ts from tools/assets/register.json; do not edit by hand) -->';
export const ATTRIBUTION_END = '<!-- assets:end -->';

/** The "Outside textures and models" section of ATTRIBUTION.md. Lists everything not removed. */
export function attributionSection(reg: Register): string {
  const live = reg.assets.filter((a) => a.status !== 'removed' && a.status !== 'candidate');
  const lines = [ATTRIBUTION_BEGIN, '## Outside textures and models', ''];
  if (live.length === 0) {
    lines.push('None yet. Every outside texture or model is added through `tools/assets/register.json` (see `tools/assets/README.md`).');
  } else {
    lines.push('| What | Where it is used | Source and licence |', '| --- | --- | --- |');
    for (const a of live) {
      const where = a.kind === 'material' ? `Terrain material layer \`${a.layer}\` (\`world/mat/\`), ${a.usedBy}` : `${a.usedBy}`;
      const srcCol = a.origin === 'generated'
        ? `${a.author}, ${a.source} . ${LICENCE_NAME[a.licence]}.`
        : `${a.author}, ${a.source}, ${a.page ?? ''} . ${LICENCE_NAME[a.licence]}${a.licence === 'CC-BY-4.0' ? '. Resized, channels packed and compressed to KTX2.' : '.'}`;
      lines.push(`| ${a.name} (${a.assetId}) | ${where} | ${srcCol} |`);
    }
  }
  lines.push('', 'Textures are converted to KTX2 with the Basis Universal encoder (Apache 2.0, Binomial LLC) through the `ktx2-encoder` package (MIT).', ATTRIBUTION_END);
  return lines.join('\n');
}

/** Puts `section` (which carries its own markers) in place of the old one, or at the end if there is none. */
export function replaceBetweenMarkers(text: string, section: string): string {
  const b = text.indexOf(ATTRIBUTION_BEGIN);
  const e = text.indexOf(ATTRIBUTION_END);
  if (b >= 0 && e > b) return text.slice(0, b) + section + text.slice(e + ATTRIBUTION_END.length);
  return `${text.replace(/\s*$/, '')}\n\n${section}\n`;
}

// ---- Material packing ---------------------------------------------------------------------------------------------

export interface RgbaImage {
  width: number;
  height: number;
  /** RGBA, 8 bits per channel, top row first. */
  data: Uint8Array;
}

/** Resamples to size x size: box average when shrinking, bilinear when growing. Wraps (materials tile). */
export function resample(img: RgbaImage, size: number): RgbaImage {
  if (img.width === size && img.height === size) return img;
  const out = new Uint8Array(size * size * 4);
  const sx = img.width / size;
  const sy = img.height / size;
  if (sx >= 1 && sy >= 1) {
    for (let y = 0; y < size; y++) {
      const y0 = Math.floor(y * sy);
      const y1 = Math.max(y0 + 1, Math.floor((y + 1) * sy));
      for (let x = 0; x < size; x++) {
        const x0 = Math.floor(x * sx);
        const x1 = Math.max(x0 + 1, Math.floor((x + 1) * sx));
        const acc = [0, 0, 0, 0];
        let n = 0;
        for (let yy = y0; yy < y1; yy++) {
          for (let xx = x0; xx < x1; xx++) {
            const i = (yy * img.width + xx) * 4;
            for (let c = 0; c < 4; c++) acc[c]! += img.data[i + c]!;
            n++;
          }
        }
        const o = (y * size + x) * 4;
        for (let c = 0; c < 4; c++) out[o + c] = Math.round(acc[c]! / n);
      }
    }
    return { width: size, height: size, data: out };
  }
  for (let y = 0; y < size; y++) {
    const fy = (y + 0.5) * sy - 0.5;
    const yA = Math.floor(fy);
    const ty = fy - yA;
    for (let x = 0; x < size; x++) {
      const fx = (x + 0.5) * sx - 0.5;
      const xA = Math.floor(fx);
      const tx = fx - xA;
      const o = (y * size + x) * 4;
      for (let c = 0; c < 4; c++) {
        const p = (xx: number, yy: number) => img.data[((((yy % img.height) + img.height) % img.height) * img.width + (((xx % img.width) + img.width) % img.width)) * 4 + c]!;
        const top = p(xA, yA) * (1 - tx) + p(xA + 1, yA) * tx;
        const bot = p(xA, yA + 1) * (1 - tx) + p(xA + 1, yA + 1) * tx;
        out[o + c] = Math.round(top * (1 - ty) + bot * ty);
      }
    }
  }
  return { width: size, height: size, data: out };
}

/** Values used where a map is missing: mid height, fairly rough, no occlusion, a flat normal. */
export const MAP_DEFAULTS = { height: 128, roughness: 204, ao: 255, normalX: 128, normalY: 128 } as const;

/**
 * Packs one material into the game's two layer images (CINEMATIC-PLAN.md 4.3):
 * A (sRGB): RGB albedo, A height. B (linear): R,G normal X,Y (OpenGL style; Z is rebuilt in the shader), B roughness, A AO.
 * Grey maps are read from their red channel. A DirectX-style normal map has its green flipped.
 */
export function packMaterial(maps: Partial<Record<MapKind, RgbaImage>>, size: number, normalConvention: 'gl' | 'dx' = 'gl'): { a: RgbaImage; b: RgbaImage } {
  if (!maps.color) throw new Error('a material needs at least its colour map');
  const r = (k: MapKind) => (maps[k] ? resample(maps[k]!, size) : null);
  const color = r('color')!;
  const height = r('height');
  const normal = r('normal');
  const rough = r('roughness');
  const ao = r('ao');
  const n = size * size;
  const a = new Uint8Array(n * 4);
  const b = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    a[o] = color.data[o]!;
    a[o + 1] = color.data[o + 1]!;
    a[o + 2] = color.data[o + 2]!;
    a[o + 3] = height ? height.data[o]! : MAP_DEFAULTS.height;
    b[o] = normal ? normal.data[o]! : MAP_DEFAULTS.normalX;
    const ny = normal ? normal.data[o + 1]! : MAP_DEFAULTS.normalY;
    b[o + 1] = normalConvention === 'dx' ? 255 - ny : ny;
    b[o + 2] = rough ? rough.data[o]! : MAP_DEFAULTS.roughness;
    b[o + 3] = ao ? ao.data[o]! : MAP_DEFAULTS.ao;
  }
  return { a: { width: size, height: size, data: a }, b: { width: size, height: size, data: b } };
}

/**
 * The manifest the game reads: one entry per layer, in texture-array order. `a`/`b` are the KTX2 files (for a future web build);
 * `aJs`/`bJs` are what the game loads today: the same two images as raw RGBA bytes, zlib, wrapped as `__sf2w("key","base64")` .js
 * files like the rest of world/. The KTX2 transcoder (a WebAssembly worker) cannot start when the game is opened from disk (file://),
 * which is how Alex plays it, so the game decodes these instead (Build C3). The manifest itself is also written as `materials.js`.
 */
export interface MaterialManifest {
  version: 1;
  size: number;
  layers: { layer: string; id: string; a: string; b: string; aJs: string; bJs: string; licence: Licence }[];
}

export function manifestFor(reg: Register, size: number): MaterialManifest {
  const mats = reg.assets
    .filter((a) => a.kind === 'material' && a.layer && (a.status === 'downloaded' || a.status === 'in repo' || a.status === 'shipped'))
    .sort((x, y) => (x.layer! < y.layer! ? -1 : x.layer! > y.layer! ? 1 : 0));
  return { version: 1, size, layers: mats.map((m) => ({ layer: m.layer!, id: m.id, a: `${m.layer}_a.ktx2`, b: `${m.layer}_b.ktx2`, aJs: `${m.layer}_a.js`, bJs: `${m.layer}_b.js`, licence: m.licence })) };
}
