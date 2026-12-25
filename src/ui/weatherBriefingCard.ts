import { campaignWeatherSetup } from '../campaign/campaignWeather';
import { formatCampaignClock } from '../campaign/state';
import { theaterPackById } from '../campaign/theaterPacks';
import type { CampaignState } from '../campaign/types';
import type { PlannedWaypoint } from '../mission/routePlan';
import { buildWeatherBrief, cloudWords, round10, type PlaceWeather } from '../mission/weatherBrief';
import { drawRouteSection, drawSurfaceChart } from './weatherChart';

// The weather part of the briefing room: the chart, the forecaster's words and the route cross-section, all from the weather the flight will have.

const COLOUR_WORDS = {
  BLU: '2,500 ft / 8 km or better', WHT: '1,500 ft / 5 km or better', GRN: '700 ft / 3.7 km or better', YLO: '300 ft / 1.6 km or better',
  AMB: '200 ft / 800 m or better', RED: 'below limits',
} as const;

const wind = (p: Pick<PlaceWeather, 'windFromDeg' | 'windKt'> & { gustKt?: number }): string =>
  p.windKt < 2 ? 'calm' : `${String(round10(p.windFromDeg)).padStart(3, '0')}/${String(Math.round(p.windKt)).padStart(2, '0')}${p.gustKt && p.gustKt >= p.windKt + 8 ? `G${Math.round(p.gustKt)}` : ''} kt`;
const visibility = (m: number): string => (m >= 10_000 ? '10 km+' : m >= 5000 ? `${Math.round(m / 1000)} km` : `${Math.round(m / 100) * 100} m`);
const temp = (c: number): string => `${Math.round(c) > 0 ? '+' : ''}${Math.round(c) || 0}°C`;

function make(tag: string, cls = '', text = ''): HTMLElement {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  if (text) n.textContent = text;
  return n;
}

function table(head: string[], rows: string[][]): HTMLElement {
  const t = make('table', 'wx-table');
  const tr = make('tr');
  tr.append(...head.map((h) => make('th', '', h)));
  t.append(tr, ...rows.map((r) => { const row = make('tr'); row.append(...r.map((c) => make('td', '', c))); return row; }));
  return t;
}

/** Forecasts past 6 hours are as wrong as they were in 1986. Set to true, or open the game with `?wxforecast=exact`, for perfect ones. */
const EXACT_FORECAST = false;

export interface WeatherBriefingCard {
  element: HTMLElement;
  /** Call when the route changes. */
  update(waypoints: ReadonlyArray<PlannedWaypoint>): void;
}

/** Trail heights: a jet that stays below them is not given away by its own trail. */
function trailWords(b: ReturnType<typeof buildWeatherBrief>): string {
  const ft = (n: number) => n.toLocaleString('en-US');
  if (!b.trails) return 'No contrails at any height today.';
  const last = b.lastingTrails;
  return `Contrails form from ${ft(b.trails.fromFt)} to ${ft(b.trails.toFt)} ft: stay below to leave none. `
    + (last ? `They last for a long time near ${last.near}, about ${ft(last.fromFt)} to ${ft(last.toFt)} ft.` : 'They fade within minutes along this route.');
}

export function createWeatherBriefingCard(opts: {
  campaign: CampaignState;
  home: { name: string; x: number; y: number };
  groundAt?: (x: number, y: number) => number;
}): WeatherBriefingCard {
  const { campaign: c, home } = opts;
  const exactForecast = EXACT_FORECAST || new URLSearchParams(window.location.search).get('wxforecast') === 'exact';
  const pack = theaterPackById(c.packId);
  const { state, map } = campaignWeatherSetup(c);
  const clock = (h: number) => formatCampaignClock(c.elapsedHours + h, 0, { startDayOfMonth: pack.startDayOfMonth });
  const zulu = (h: number) => clock(h).zuluTime.replace(':', '');
  const office = `WEATHER OFFICE ${home.name.toUpperCase()}`;

  const element = make('section', 'brief-box wx-brief');
  const top = make('div', 'brief-top');
  const kicker = make('div', 'brief-kicker', 'Weather briefing');
  kicker.style.marginBottom = '0';
  const times = make('div', 'map-tb-group');
  top.append(kicker, times);
  const chart = make('canvas', 'wx-chart') as HTMLCanvasElement;
  chart.setAttribute('role', 'img');
  const form = make('div', 'wx-form');
  const section = make('canvas', 'wx-chart') as HTMLCanvasElement;
  section.setAttribute('role', 'img');
  section.setAttribute('aria-label', 'Cloud, rain and freezing level along the route');
  element.append(top, chart, form, section, make('p', 'wx-note', 'Route cross-section. Grey is cloud, green lines are rain (dashes) or snow (dots), red dashes are the freezing level, pink is your planned height.'));

  let route: ReadonlyArray<PlannedWaypoint> = [];
  let ahead = 0;
  const buttons = [0, 6, 12, 24].map((h) => {
    const b = make('button', 'mpill', h ? `+${h} h` : 'Now') as HTMLButtonElement;
    b.type = 'button';
    b.addEventListener('click', () => { ahead = h; drawChart(); });
    times.append(b);
    return { h, b };
  });

  function drawChart(): void {
    for (const { h, b } of buttons) { b.classList.toggle('on', h === ahead); b.setAttribute('aria-pressed', String(h === ahead)); }
    const label = `${zulu(ahead)} ${clock(ahead).dateLabel}`;
    chart.setAttribute('aria-label', `Surface weather chart, valid ${label}`);
    drawSurfaceChart(chart, { map, hoursAhead: ahead, validLabel: label, office, route, exactForecast });
  }

  function writeForm(): void {
    const b = buildWeatherBrief({ state, map, home, route: route.map((w) => ({ name: w.code, x: w.x, y: w.y })), zulu, exactForecast });
    const part = (title: string, ...body: HTMLElement[]) => { const d = make('div', 'wx-part'); d.append(make('h3', '', title), ...body); return d; };
    const lines = (l: string[]) => l.map((t) => make('p', '', t));
    const left = make('div');
    const h = b.home;
    left.append(
      part(`${home.name} at ${zulu(0)}`, table(['', ''], [
        ['Weather', h.words], ['Wind', wind(h)], ['Visibility', visibility(h.visibilityM)], ['Cloud', cloudWords(h.clouds)],
        ['Temp / dew', `${temp(h.tempC)} / ${temp(h.dewC)}`], ['QNH', `${h.qnhMb} mb / ${(h.qnhMb * 0.02953).toFixed(2)} in`],
        ['Colour state', `${h.colour} (${COLOUR_WORDS[h.colour]})`],
      ])),
      part('Situation', ...lines(b.synopsis)),
      part('Watch for', ...lines(b.hazards)),
    );
    const right = make('div');
    right.append(
      part('Along your route', table(['Point', 'Min', 'Weather', 'Wind', 'Vis', 'Lowest cloud'], b.route.map((r) => [
        r.name, `+${r.minutes}`, r.words, wind({ windFromDeg: r.windFromDeg, windKt: r.windKt }), visibility(r.visibilityM), cloudWords(r.clouds.slice(0, 1)),
      ]))),
      part('Winds aloft', table(['Height', 'Wind', 'Temp'], [
        ...b.windsAloft.map((w) => [`${w.altFt.toLocaleString('en-US')} ft`, wind({ windFromDeg: w.fromDeg, windKt: w.kt }), temp(w.tempC)]),
        ['Freezing level', b.freezingLevelFt ? `${b.freezingLevelFt.toLocaleString('en-US')} ft` : 'at the surface', ''],
      ]), make('p', '', trailWords(b))),
      part(`${home.name} later`, ...(exactForecast ? [] : [make('p', '', 'Past 6 hours, lows and fronts may be 80 to 110 NM from where they are drawn.')]), table(['Time', 'Weather', 'Wind', 'Temp', 'QNH'], b.outlook.map((l) => [
        `${zulu(l.hoursAhead)} (+${l.hoursAhead} h)`, l.words, wind(l), temp(l.tempC), `${l.qnhMb}`,
      ]))),
    );
    form.replaceChildren(left, right);
  }

  return {
    element,
    update(waypoints) {
      route = waypoints;
      drawChart();
      writeForm();
      drawRouteSection(section, {
        state, map, ...(opts.groundAt ? { groundAt: opts.groundAt } : {}),
        route: waypoints.map((w) => ({ x: w.x, y: w.y, code: w.code, altitudeFt: w.kind === 'home' || w.kind === 'rtb' ? 0 : w.altitudeFt })),
      });
    },
  };
}
