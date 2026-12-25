import {
  BASE_HAZE_FOG, DEG, airTemperatureC, clamp, describeLocalWeather, hazeVisibilityM, meanWindAt, sampleSynoptic, sampleWeatherMap, smoothstep, synopticScene, trailBands, upperAir,
  type FrontKind, type SynopticLow, type SynopticScene, type TrailBand, type WeatherMap, type WeatherMapSample, type WeatherState,
} from '../sim';

// The words and numbers of the weather briefing, worked out from the same weather the flight will have (no drawing in here).
// Route weather reads the flight's own weather map at the time the aircraft gets there; the outlook reads the moving weather itself.

const KT = 1.943844;
const FT = 3.28084;
const NM = 1852;

export interface CloudLine {
  /** Eighths of the sky. */
  oktas: number;
  baseFt: number;
  topFt: number;
}

export interface PlaceWeather {
  words: string;
  windFromDeg: number;
  windKt: number;
  gustKt: number;
  visibilityM: number;
  clouds: CloudLine[];
  tempC: number;
  /** Rain, 0 to 1, and whether it falls as snow at sea level. */
  precip: number;
  snow: boolean;
  /** Heaped cloud (1) or sheets (0). */
  puff: number;
}

export interface RouteWeather extends PlaceWeather {
  name: string;
  /** Minutes after take-off. */
  minutes: number;
  x: number;
  y: number;
}

export interface WeatherBrief {
  home: PlaceWeather & { qnhMb: number; dewC: number; colour: ColourState };
  synopsis: string[];
  route: RouteWeather[];
  windsAloft: Array<{ altFt: number; fromDeg: number; kt: number; tempC: number }>;
  /** Feet above the sea; 0 when it freezes at the surface. */
  freezingLevelFt: number;
  /** Heights at which a jet leaves a trail over the airfield and the route, and where the trail lasts a quarter of an hour or more; null for none. */
  trails: { fromFt: number; toFt: number } | null;
  lastingTrails: { fromFt: number; toFt: number; near: string } | null;
  hazards: string[];
  outlook: Array<{ hoursAhead: number; words: string; windFromDeg: number; windKt: number; qnhMb: number; tempC: number }>;
}

/** The weather the forecaster expects `h` hours after take-off. `exact` takes the 1986 errors out (they start after 6 hours). */
export const forecastScene = (map: WeatherMap, h: number, exact = false): SynopticScene => synopticScene(map.model, map.hour + h, exact ? 0 : Math.max(0, h));

export type ColourState = 'BLU' | 'WHT' | 'GRN' | 'YLO' | 'AMB' | 'RED';

/** The NATO airfield colour state: the worse of cloud base (feet, lowest layer of 3 eighths or more) and visibility. */
export function colourState(baseFt: number, visibilityM: number): ColourState {
  if (baseFt >= 2500 && visibilityM >= 8000) return 'BLU';
  if (baseFt >= 1500 && visibilityM >= 5000) return 'WHT';
  if (baseFt >= 700 && visibilityM >= 3700) return 'GRN';
  if (baseFt >= 300 && visibilityM >= 1600) return 'YLO';
  if (baseFt >= 200 && visibilityM >= 800) return 'AMB';
  return 'RED';
}

const bearing = (e: number, n: number) => ((Math.atan2(e, n) / DEG) % 360 + 360) % 360;
const COMPASS = ['north', 'north-east', 'east', 'south-east', 'south', 'south-west', 'west', 'north-west'];
export const compassWord = (deg: number): string => COMPASS[Math.round((((deg % 360) + 360) % 360) / 45) % 8]!;
/** Wind bearings are given to the nearest ten degrees, north as 360. */
export const round10 = (deg: number): number => (Math.round(deg / 10) * 10) % 360 || 360;

/** The weather at a place, `t` seconds after take-off. */
export function weatherAtPlace(state: WeatherState, map: WeatherMap, x: number, y: number, t: number): PlaceWeather {
  const m = sampleWeatherMap(map, x, y, map.driftEastMs * t, map.driftNorthMs * t);
  const windKt = state.windMs * m.windFactor * KT;
  return {
    words: describeLocalWeather(m),
    windFromDeg: (((state.windFromDeg + m.veerDeg) % 360) + 360) % 360,
    windKt,
    gustKt: windKt * (1.15 + 0.35 * state.gustiness),
    // The haze the pilot's eyes and the sensors get (render/weatherRig.ts), in the falling rain or snow.
    visibilityM: hazeVisibilityM(BASE_HAZE_FOG * m.hazeFactor * (1 + 3.2 * m.precip)),
    clouds: cloudLines(state, m),
    tempC: m.tempC,
    precip: m.precip,
    snow: m.tempC < 1.2,
    puff: m.puff,
  };
}

/** The three cloud layers the flight has over a place. The cover formulas are those of `WeatherSystem.effectiveLayerAt`. */
function cloudLines(state: WeatherState, m: WeatherMapSample): CloudLine[] {
  const base = clamp(state.layers[0]?.baseM ?? 600, 300, 900);
  const middle = Math.max(smoothstep(0.4, 0.92, m.cover) * 0.78, smoothstep(0.7, 0.95, m.highCover) * 0.92);
  const out: CloudLine[] = [];
  const add = (cover: number, baseM: number, topM: number) => {
    const oktas = cover < 0.06 ? 0 : clamp(Math.round(cover * 8), 1, 8);
    if (oktas > 0) out.push({ oktas, baseFt: Math.round((baseM * FT) / 100) * 100, topFt: Math.round((topM * FT) / 500) * 500 });
  };
  add(m.cover, base, base + (2650 - base) * (0.55 + 0.4 * Math.max(m.precip, 1 - m.puff)));
  add(middle, 3150, 3770);
  add(m.highCover, 8200, 9000);
  return out;
}

const okta = (n: number) => (n >= 8 ? 'overcast' : n >= 5 ? 'broken' : n >= 3 ? 'scattered' : 'few');
export const cloudWords = (c: readonly CloudLine[]): string =>
  c.length === 0 ? 'no cloud' : c.map((l) => `${okta(l.oktas)} ${l.baseFt.toLocaleString('en-US')} ft`).join(', ');

/** The first front to cross a place in the coming hours, or one that has just gone through (negative hours). */
export function nextFront(map: WeatherMap, x: number, y: number, within = 24, exact = false): { kind: FrontKind; hoursAhead: number } | null {
  for (let h = -4; h <= within; h++) {
    const scene = forecastScene(map, h, exact);
    let best = 35_000;
    let kind: FrontKind | null = null;
    for (const l of scene.lows) {
      if (l.strength < 0.35) continue;
      for (const f of l.fronts) {
        for (let i = 1; i < f.points.length; i++) {
          const d = distanceToPiece(x, y, f.points[i - 1]!, f.points[i]!);
          if (d < best) { best = d; kind = f.kind; }
        }
      }
    }
    if (kind) return { kind, hoursAhead: h };
  }
  return null;
}

function distanceToPiece(x: number, y: number, a: readonly [number, number], b: readonly [number, number]): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const t = clamp(((x - a[0]) * dx + (y - a[1]) * dy) / (dx * dx + dy * dy), 0, 1);
  return Math.hypot(x - a[0] - t * dx, y - a[1] - t * dy);
}

/** The low that matters most to a place: deep and near. */
export function mainLow(scene: SynopticScene, x: number, y: number): SynopticLow | null {
  let best: SynopticLow | null = null;
  let score = 4;
  for (const l of scene.lows) {
    const s = l.depthHpa * Math.exp(-((Math.hypot(l.x - x, l.y - y) / 1_700_000) ** 2));
    if (s > score) { score = s; best = l; }
  }
  return best;
}

function synopsisFor(map: WeatherMap, x: number, y: number, homeName: string, zulu: (hoursAhead: number) => string, exact: boolean): string[] {
  const now = synopticScene(map.model, map.hour);
  const low = mainLow(now, x, y);
  const out: string[] = [];
  if (low) {
    const later = synopticScene(map.model, map.hour + 6).lows.find((l) => l.index === low.index);
    const change = (later?.depthHpa ?? 0) - low.depthHpa;
    const trend = change > 1.5 ? 'deepening' : change < -1.5 ? 'filling' : 'steady';
    const mb = Math.round(sampleSynoptic(now, low.x, low.y).pressureHpa);
    const nm = Math.round(Math.hypot(low.x - x, low.y - y) / NM / 10) * 10;
    const kt = Math.round(Math.hypot(low.ve, low.vn) * KT);
    out.push(nm < 60
      ? `Low ${mb} mb over ${homeName}, moving ${compassWord(bearing(low.ve, low.vn))} at ${kt} kt, ${trend}.`
      : `Low ${mb} mb, ${nm} NM ${compassWord(bearing(low.x - x, low.y - y))} of ${homeName}, moving ${compassWord(bearing(low.ve, low.vn))} at ${kt} kt, ${trend}.`);
  } else {
    out.push('No low of note near the area. Pressure is high or even, and the weather changes slowly.');
  }
  const front = nextFront(map, x, y, 24, exact);
  if (front) {
    const after = front.kind === 'warm' ? 'then low cloud and milder air' : 'then a quick clearance, and showers in colder air';
    const a = front.kind === 'warm' ? 'A warm' : front.kind === 'cold' ? 'A cold' : 'An occluded';
    out.push(front.hoursAhead < 0
      ? `${a} front went through ${homeName} about ${zulu(front.hoursAhead)}, ${after.replace('then ', 'with ')} behind it.`
      : front.hoursAhead <= 1
      ? `${a} front is crossing ${homeName} now, ${after}.`
      : `${front.kind === 'warm' ? 'Warm' : front.kind === 'cold' ? 'Cold' : 'Occluded'} front due at ${homeName} about ${zulu(front.hoursAhead)}: ${front.kind === 'cold' ? 'a narrow band of heavy rain' : 'high cloud first, then rain or snow'}, ${after}.`);
  } else {
    out.push(`No front reaches ${homeName} in the next 24 hours.`);
  }
  return out;
}

export function buildWeatherBrief(opts: {
  state: WeatherState;
  map: WeatherMap;
  home: { name: string; x: number; y: number };
  route: ReadonlyArray<{ name: string; x: number; y: number }>;
  /** Ground speed along the route, m/s. */
  speedMs?: number;
  /** Zulu clock text for a number of hours after take-off. */
  zulu: (hoursAhead: number) => string;
  exactForecast?: boolean;
}): WeatherBrief {
  const { state, map, home, zulu } = opts;
  const exact = opts.exactForecast ?? false;
  const speed = opts.speedMs ?? 235;
  const scene = synopticScene(map.model, map.hour);
  const here = weatherAtPlace(state, map, home.x, home.y, 0);
  const ceiling = here.clouds.find((c) => c.oktas >= 3)?.baseFt ?? 99_999;
  const qnhMb = Math.round(sampleSynoptic(scene, home.x, home.y).pressureHpa);
  const spread = clamp(4.5 - 3 * here.precip - 1.8 * (here.clouds[0]?.oktas ?? 0) / 8, 0.4, 6);

  const route: RouteWeather[] = [];
  let run = 0;
  opts.route.forEach((p, i) => {
    if (i > 0) run += Math.hypot(p.x - opts.route[i - 1]!.x, p.y - opts.route[i - 1]!.y);
    route.push({ ...weatherAtPlace(state, map, p.x, p.y, run / speed), name: p.name, minutes: Math.round(run / speed / 60), x: p.x, y: p.y });
  });

  const windsAloft = [2000, 5000, 10_000, 18_000, 30_000].map((altFt) => {
    const w = meanWindAt(state, altFt / FT);
    return { altFt, fromDeg: w.fromDeg, kt: w.speed * KT, tempC: airTemperatureC(altFt / FT, here.tempC) };
  });

  // The height where the air reaches 0 C, found in steps of 100 ft.
  let freezingLevelFt = 0;
  while (freezingLevelFt < 15_000 && airTemperatureC(freezingLevelFt / FT, here.tempC) > 0) freezingLevelFt += 100;

  // Condensation trails: the air is the flight's own at take-off (sim/contrails.ts). The lowest height counts most: below it nobody is given away.
  const feet = (b: TrailBand) => ({ fromFt: Math.round((b.fromM * FT) / 500) * 500, toFt: Math.round((b.toM * FT) / 500) * 500 });
  let trails: WeatherBrief['trails'] = null;
  let lastingTrails: WeatherBrief['lastingTrails'] = null;
  for (const p of [home, ...opts.route]) {
    const m = sampleWeatherMap(map, p.x, p.y);
    const bands = trailBands((z) => upperAir(z, m.tempC, m.highCover, p.x - state.originEastM, p.y - state.originNorthM, map.seed));
    if (bands.any) {
      const b = feet(bands.any);
      trails = trails ? { fromFt: Math.min(trails.fromFt, b.fromFt), toFt: Math.max(trails.toFt, b.toFt) } : b;
    }
    const near = Math.hypot(p.x - home.x, p.y - home.y) < 15_000 ? home.name : p.name;
    if (bands.lasting && (!lastingTrails || bands.lasting.toM - bands.lasting.fromM > (lastingTrails.toFt - lastingTrails.fromFt) / FT)) lastingTrails = { ...feet(bands.lasting), near };
  }

  // Points beside the airfield go by the airfield's name.
  const all: Array<PlaceWeather & { name: string }> = [
    { ...here, name: home.name },
    ...route.map((r) => (Math.hypot(r.x - home.x, r.y - home.y) < 15_000 ? { ...r, name: home.name } : r)),
  ];
  const names = (pick: (p: PlaceWeather) => boolean) => [...new Set(all.filter(pick).map((p) => p.name))].slice(0, 3).join(', ');
  const hazards: string[] = [];
  const cb = names((p) => p.precip >= 0.3 && p.puff >= 0.45);
  if (cb) hazards.push(`Storm cells among the showers near ${cb}: hail, ice and lightning inside. Go round them and stay 20 NM clear.`);
  const wet = names((p) => p.precip >= 0.35 && p.puff < 0.45);
  if (wet) hazards.push(`Steady heavy ${all.some((p) => p.precip >= 0.35 && p.snow) ? 'snow or rain' : 'rain'} and poor visibility near ${wet}.`);
  const icy = all.find((p) => (p.clouds[0]?.oktas ?? 0) >= 5);
  if (icy) {
    const c = icy.clouds[0]!;
    if (c.topFt > freezingLevelFt) hazards.push(`Icing in cloud from ${Math.max(c.baseFt, freezingLevelFt).toLocaleString('en-US')} to ${c.topFt.toLocaleString('en-US')} ft. Climb or descend through it, do not stay in it.`);
  }
  const windy = all.reduce((a, b) => (b.windKt > a.windKt ? b : a));
  if (windy.windKt >= 30) hazards.push(`Strong wind near ${windy.name}: ${Math.round(windy.windKt)} kt with gusts to ${Math.round(windy.gustKt)} kt, rough at low level.`);
  const overHills = meanWindAt(state, 1000);
  if (overHills.speed * KT >= 28) hazards.push(`${Math.round(overHills.speed * KT)} kt over the hills from ${String(round10(overHills.fromDeg)).padStart(3, '0')}: calmer low down behind mountains, but rough along the edge of the shelter, with sinking air on the lee slopes.`);
  if (hazards.length === 0) hazards.push('None of note along this route.');

  const outlook = [3, 6, 12, 24].map((hoursAhead) => {
    const s = sampleSynoptic(forecastScene(map, hoursAhead, exact), home.x, home.y);
    return {
      hoursAhead, words: describeLocalWeather(s), windFromDeg: bearing(-s.windE, -s.windN), windKt: Math.hypot(s.windE, s.windN) * KT,
      qnhMb: Math.round(s.pressureHpa), tempC: s.tempC,
    };
  });

  return {
    home: { ...here, qnhMb, dewC: here.tempC - spread, colour: colourState(ceiling, here.visibilityM) },
    synopsis: synopsisFor(map, home.x, home.y, home.name, zulu, exact),
    route, windsAloft, freezingLevelFt, trails, lastingTrails, hazards, outlook,
  };
}

