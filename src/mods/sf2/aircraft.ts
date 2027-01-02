import type { AeroPart, AircraftGunSpec, AircraftSpec, Vec3Tuple } from '../../sim/aircraft';
import type { RadarShapingSpec } from '../../sim/signatures';
import { synthesizeRadarSignature } from '../../sim/rcsModel';
import { maxRackCountFor, type LoadoutSpec, type LoadoutStoreEntry, type StationSpec, type WeaponSpec } from '../../sim/weapons';
import { computeAero } from '../../sim/aero';
import { atmosphere } from '../../sim/atmosphere';
import { partsDrag, partsLift } from '../../sim/aeroParts';
import type { Table } from '../../sim/tables';
import { DEG } from '../../sim/vec';
import { scaledTemplate } from '../template';
import type { Ini, IniSection } from './ini';

// Turns a Strike Fighters 2 aircraft (its <name>.INI, <name>_DATA.INI and <name>_LOADOUT.INI) into one of ours.
//
// What is known about the files comes from public modding guides and forum posts, not from Third Wire's code: SI units, positions as
// right, forward, up; inertia as pitch, roll, yaw; aerodynamic numbers per radian on the whole aircraft's wing area; tables as a start,
// a step and a list; fuel use per hour. Whatever a file does not say is filled in from an aircraft of ours, scaled to size, and said so.

export interface Sf2Source {
  id: string;
  /** <name>.INI */
  main: Ini;
  /** <name>_DATA.INI */
  data: Ini;
  /** <name>_LOADOUT.INI */
  loadout?: Ini;
}

export interface Sf2Result {
  spec: AircraftSpec;
  /** Things the player may want to know: what was guessed or left out. */
  notes: string[];
}

export class Sf2Error extends Error {}

const KT = 0.514444;
const G = 9.80665;
const MACHS = [0, 0.4, 0.8, 0.9, 1, 1.1, 1.2, 1.4, 1.6, 1.8, 2, 2.2, 2.5];
const r = (v: number, places = 4): number => { const k = 10 ** places; return Math.round(v * k) / k; };
const sum = (xs: readonly number[]): number => xs.reduce((a, b) => a + b, 0);

interface Pos { fwd: number; right: number; down: number }

/** The parts named under [AircraftData] and, below them, each part's systems. */
function collect(data: Ini): { parts: IniSection[]; systems: IniSection[] } {
  const root = data.section('AircraftData')!;
  const seen = new Set<string>();
  const get = (names: string[]): IniSection[] => names.flatMap((n) => {
    const s = data.section(n);
    if (!s || seen.has(s.name.toLowerCase())) return [];
    seen.add(s.name.toLowerCase());
    return [s];
  });
  const parts = get(root.list('Component'));
  for (const s of data.all()) if (s.has('ParentComponentName')) parts.push(...get([s.name]));
  const systems = [root, ...parts].flatMap((p) => get(p.list('SystemName')));
  for (const s of data.all()) if (s.has('SystemType')) systems.push(...get([s.name]));
  return { parts, systems };
}

const kindOf = (s: IniSection): string => (s.text('SystemType') ?? '').toUpperCase().replace(/[^A-Z]/g, '');

function aeroPart(s: IniSection): AeroPart {
  const n = (k: string): number => s.num(k) ?? 0;
  const pos = (k: string): number | undefined => { const v = s.num(k); return v !== undefined && v > 0 ? v : undefined; };
  const part: AeroPart = {
    name: s.name, cl0: n('CL0'), clAlpha: n('CLa'), cd0: Math.max(0, n('CD0')), cdLift: Math.max(0, n('CDL')), cm0: n('Cmac') + n('Cm0'),
    armM: s.num('Xac') ?? s.table('XacMach')?.[0]?.[1] ?? 0,
  };
  const stall = pos('AlphaStall');
  if (stall !== undefined) {
    part.alphaStallDeg = stall;
    const max = pos('AlphaMax') ?? pos('AlphaDepart');
    if (max !== undefined && max > stall) part.alphaMaxDeg = max;
    const clMax = pos('CLmax');
    if (clMax !== undefined) part.clMax = clMax;
  }
  const tables = [['cl0Mach', 'CL0Mach'], ['clAlphaMach', 'CLaMach'], ['cd0Mach', 'CD0Mach'], ['cdLiftMach', 'CDLMach'], ['cdLiftAlpha', 'CDLAlpha'], ['armMach', 'XacMach']] as const;
  for (const [ours, theirs] of tables) {
    const t = s.table(theirs);
    if (t) part[ours] = t;
  }
  return part;
}

/** Sum of one number over sections, each times its own Mach table at this Mach number. */
const total = (list: readonly IniSection[], key: string, mach?: number): number =>
  sum(list.map((s) => {
    const v = s.num(key) ?? 0;
    const t = mach === undefined || v === 0 ? undefined : s.table(`${key}Mach`);
    return t ? v * at(t, mach!) : v;
  }));

function at(t: Table, x: number): number {
  if (x <= t[0]![0]) return t[0]![1];
  for (let i = 1; i < t.length; i++) {
    const [x1, y1] = t[i]!;
    const [x0, y0] = t[i - 1]!;
    if (x <= x1) return y0 + ((y1 - y0) * (x - x0)) / (x1 - x0);
  }
  return t[t.length - 1]![1];
}

/** SF2's weapon names, by how they start, and the nearest weapon we have. The list is short on purpose: unknown names are reported. */
const WEAPONS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^(aim-?9|gar-?8)/i, 'aim-9l'],
  [/^(aim-?7|aim-?101)/i, 'aim-7m'],
  [/^sky ?flash/i, 'skyflash'],
  [/^(red ?top|firestreak)/i, 'red-top'],
  [/^(r-?60|aa-?8)/i, 'r-60m'],
  [/^(r-?73|aa-?11)/i, 'r-73'],
  [/^(r-?3s|r-?13|k-?13|aa-?2)/i, 'r-60m'],
  [/^(r-?27|aa-?10)/i, 'r-27r'],
  [/^(r-?2[34]|aa-?7)/i, 'r-24r'],
  [/^(agm-?65|maverick)/i, 'agm-65d'],
  [/^(agm-?45|agm-?78|agm-?88|alarm|shrike)/i, 'alarm'],
  [/^(gbu|paveway|kmu)/i, 'paveway-ii-1000'],
  [/^(cbu|mk-?20|rockeye|bl-?755)/i, 'bl755'],
  [/^(mk-?8[234].*(se|r|snakeye)$|.*retarded)/i, 'mc-1000-ret'],
  [/^(mk-?8[234]|m-?11[78]|m-?6[45]|fab|.*(500|750|1000) ?lb)/i, 'mc-1000'],
];

function ourWeapon(name: string): string | null {
  return WEAPONS.find(([re]) => re.test(name))?.[1] ?? null;
}

const tidyName = (s: string): string => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/_/g, ' ');

export function convertSf2Aircraft(src: Sf2Source, base: AircraftSpec, weapons: ReadonlyMap<string, WeaponSpec>): Sf2Result {
  const notes: string[] = [];
  const ad = src.data.section('AircraftData');
  if (!ad) throw new Sf2Error('Its data file has no [AircraftData] part.');
  const need = (key: string): number => {
    const v = ad.num(key);
    if (v === undefined || v <= 0) throw new Sf2Error(`"${key}" is missing from [AircraftData] in its data file.`);
    return v;
  };
  const emptyKg = need('EmptyMass');
  const spanM = need('ReferenceSpan');
  const chordM = need('ReferenceChord');
  const areaM2 = need('ReferenceArea');
  const cg = ad.nums('CGPosition');
  const place = (v: readonly number[]): Pos => ({ right: (v[0] ?? 0) - (cg[0] ?? 0), fwd: (v[1] ?? 0) - (cg[1] ?? 0), down: -((v[2] ?? 0) - (cg[2] ?? 0)) });
  const tuple = (p: Pos): Vec3Tuple => [r(p.fwd, 2), r(p.right, 2), r(p.down, 2)];

  const { parts: all, systems } = collect(src.data);
  const flying = all.filter((s) => !/^false$/i.test(s.text('HasAeroCoefficients') ?? '') && ['CLa', 'CD0', 'Cyb', 'CDL'].some((k) => s.has(k)));
  const parts = flying.map(aeroPart);
  const ofKind = (re: RegExp): IniSection[] => systems.filter((s) => re.test(kindOf(s)));

  // ---- Size ----
  const boxes = all.flatMap((s) => { const a = s.nums('MinExtentPosition'); const b = s.nums('MaxExtentPosition'); return a.length === 3 && b.length === 3 ? [[place(a), place(b)] as const] : []; });
  const reach = (pick: (p: Pos) => number): [number, number] => { const v = boxes.flatMap(([a, b]) => [pick(a), pick(b)]); return [Math.min(...v), Math.max(...v)]; };
  let lengthM = 0;
  let heightM = 0;
  let nose = 0;
  let top = 0;
  if (boxes.length > 0) {
    const [x0, x1] = reach((p) => p.fwd);
    const [z0, z1] = reach((p) => p.down);
    lengthM = x1 - x0; nose = x1; top = -z0; heightM = z1 - z0;
  }
  if (lengthM < 4 || lengthM > 90 || nose <= 0) {
    lengthM = spanM * 1.4; nose = lengthM * 0.48; heightM = 0;
    notes.push('Its length is not in its files, so it was guessed from the wing span.');
  }
  if (heightM < 1.5) { heightM = lengthM * 0.29; top = heightM * 0.62; } else heightM += 1;

  // ---- Fuel and engines ----
  const tanks = ofKind(/FUELTANK/).filter((t) => (t.num('MaxFuelAmount') ?? 0) > 0);
  const fuelKg = sum(tanks.map((t) => t.num('MaxFuelAmount')!));
  if (fuelKg <= 0) throw new Sf2Error('Its data file has no fuel tanks, so it could not fly.');
  const engines = ofKind(/ENGINE/);
  if (engines.length === 0) throw new Sf2Error('Its data file has no engine.');
  if (engines.some((e) => /PROP|PISTON/.test(kindOf(e)))) throw new Sf2Error('It has propellers. Only jets can be flown so far.');
  const engine = engines[0]!;
  const dryN = engine.num('SLThrustDry') ?? 0;
  if (dryN <= 0) throw new Sf2Error('"SLThrustDry" is missing from its engine.');
  const wetN = Math.max(dryN, engine.num('SLThrustWet') ?? 0);
  const engineCount = Math.min(4, engines.length);
  if (engines.length > 4) notes.push('It has more than four engines; four are used.');
  const scaleN = engines.length / engineCount;
  const hasReheat = wetN > dryN * 1.01;

  const refMassKg = emptyKg + 100 + fuelKg * 0.6;
  const spec = scaledTemplate(base, { lengthM, spanM, heightM, massKg: refMassKg, engineCount });
  spec.id = src.id;
  spec.name = src.main.section('AircraftData')?.text('AircraftFullName') ?? src.id;
  delete spec.loadouts;
  delete spec.stations;

  // ---- Weight ----
  const inertia = ad.nums('EmptyInertia').map(Math.abs);
  const grow = refMassKg / emptyKg;
  spec.mass = {
    emptyKg, crewKg: 100, fuelCapacityKg: r(fuelKg, 1), defaultFuelKg: r(fuelKg, 1), referenceMassKg: r(refMassKg, 1),
    inertiaKgM2: inertia.length === 3 && inertia.every((v) => v > 0)
      ? { iyy: Math.round(inertia[0]! * grow), ixx: Math.round(inertia[1]! * grow), izz: Math.round(inertia[2]! * grow), ixz: 0 }
      : { ixx: Math.round(refMassKg * (spanM * 0.133) ** 2), iyy: Math.round(refMassKg * (lengthM * 0.173) ** 2), izz: Math.round(refMassKg * ((spanM + lengthM) * 0.1) ** 2), ixz: 0 },
  };
  // SF2 files are often out of proportion here. A yaw or pitch inertia far below what the size allows would make it twitch.
  const least = { ixx: refMassKg * (spanM * 0.07) ** 2, iyy: refMassKg * (lengthM * 0.12) ** 2, izz: refMassKg * (lengthM * 0.13) ** 2 };
  const i3 = spec.mass.inertiaKgM2;
  for (const k of ['ixx', 'iyy', 'izz'] as const) if (i3[k] < least[k]) i3[k] = Math.round(least[k]);
  spec.geometry = { wingAreaM2: areaM2, spanM, meanChordM: chordM, lengthM: r(lengthM, 2), heightM: r(heightM, 2) };

  // ---- Lift, drag and balance ----
  const a = spec.aero;
  a.parts = parts;
  delete a.vortexLift;
  delete a.highAlpha;
  delete a.inducedHard;
  delete a.flapBlow;
  if (parts.length === 0 || partsLift(spec, 0.4, 5 * DEG) - partsLift(spec, 0.4, 0) < 0.05) throw new Sf2Error('No wing with lift numbers (CLa) was found in its data file.');
  const slope = (m: number): number => (partsLift(spec, m, 2 * DEG) - partsLift(spec, m, -2 * DEG)) / (4 * DEG);
  a.clAlphaPerRad = MACHS.map((m) => [m, r(slope(m))]);
  a.alphaZeroDeg = r(-partsLift(spec, 0.4, 0) / slope(0.4) / DEG, 2);
  a.cd0 = MACHS.map((m) => [m, r(partsDrag(spec, m, 0), 5)]);
  a.inducedK = MACHS.map((m) => { const cl = partsLift(spec, m, 6 * DEG) - partsLift(spec, m, 0); return [m, r(Math.max(0, partsDrag(spec, m, 6 * DEG) - partsDrag(spec, m, 0)) / (cl * cl))]; });
  const winged = parts.filter((p) => p.alphaStallDeg !== undefined && p.clAlpha > 0).sort((x, y) => y.clAlpha - x.clAlpha);
  a.alphaStallDeg = Math.min(45, Math.max(8, winged[0]?.alphaStallDeg ?? 18));
  a.stallBlendDeg = 3;

  const moment = (m: number, alpha: number): number => sum(parts.map((p) => {
    const one = { ...spec, aero: { ...a, parts: [p] } } as AircraftSpec;
    return p.cm0 + (partsLift(one, m, alpha) * (p.armMach ? at(p.armMach, m) : p.armM)) / chordM;
  }));
  const cmSlope = (m: number): number => (moment(m, 2 * DEG) - moment(m, -2 * DEG)) / (4 * DEG);
  a.cm0 = r(moment(0.4, 0));
  a.cmAlphaPerRad = MACHS.map((m) => [m, r(cmSlope(m))]);
  const near = (v: number, fallback: number, lo: number, hi: number): number => (v === 0 ? fallback : Math.min(hi, Math.max(lo, v)));
  a.cmQ = r(near(total(flying, 'Cmq', 0.4) + total(flying, 'Cmad', 0.4), a.cmQ, -40, -1));
  a.cyBetaPerRad = r(near(total(flying, 'Cyb'), a.cyBetaPerRad, -3, -0.1));
  a.clBetaPerRad = r(near(total(flying, 'Clb'), a.clBetaPerRad, -0.4, 0.05));
  a.clP = r(near(total(flying, 'Clp'), a.clP, -1, -0.1));
  a.clR = r(near(total(flying, 'Clr'), a.clR, -0.1, 0.5));
  a.cnR = r(near(total(flying, 'Cnr'), a.cnR, -2, -0.08));
  a.cnP = r(near(total(flying, 'Cnp'), a.cnP, -0.3, 0.3));
  const cnb = total(flying, 'Cnb');
  a.cnBetaPerRad = cnb > 0.01 ? MACHS.map((m) => [m, r(Math.max(0.02, total(flying, 'Cnb', m)))]) : a.cnBetaPerRad;
  if (cnb <= 0.01) notes.push('Its fin numbers do not hold it straight on their own, so our usual ones are used.');

  // ---- Control surfaces ----
  const ailerons = ofKind(/AILERON/);
  const rudders = ofKind(/RUDDER/);
  const pitchers = ofKind(/ELEVATOR|STABILATOR|STABILIZER|TAILERON|ELEVON|CANARD/);
  const deflect = (list: readonly IniSection[], fallback: number): number => {
    const v = list.flatMap((s) => [s.num('MaxDeflection'), s.num('MinDeflection'), s.num('DeflectionAngle')]).filter((x): x is number => x !== undefined).map(Math.abs).filter((x) => x >= 3);
    return v.length > 0 ? Math.min(40, Math.max(...v)) : fallback;
  };
  const c = spec.controls;
  c.aileronLimitDeg = deflect(ailerons, c.aileronLimitDeg);
  c.rudderLimitDeg = deflect(rudders, c.rudderLimitDeg);
  c.elevatorLimitDeg = deflect(pitchers, c.elevatorLimitDeg);
  const strong = (list: readonly IniSection[], key: string): number => sum(list.map((s) => Math.abs(s.num(key) ?? 0)));
  a.clDeltaAPerRad = r(strong(ailerons, 'Cldc') || a.clDeltaAPerRad);
  a.cnDeltaRPerRad = r(-(strong(rudders, 'Cndc') || Math.abs(a.cnDeltaRPerRad)));
  a.cyDeltaRPerRad = r(strong(rudders, 'Cydc') || a.cyDeltaRPerRad);
  a.clDeltaRPerRad = r(strong(rudders, 'Cldc') || a.clDeltaRPerRad);
  // An all-moving tail turns its whole lift into control; an elevator gives its own figure.
  const tail = parts.filter((p) => /stab|tail|elev|canard/i.test(p.name) && !/vert|fin/i.test(p.name) && p.clAlpha > 0);
  const tailPower = (m: number): number => sum(tail.map((p) => Math.abs(p.clAlpha * (p.clAlphaMach ? at(p.clAlphaMach, m) : 1) * (p.armMach ? at(p.armMach, m) : p.armM)) / chordM));
  const given = strong(pitchers, 'Cmdc');
  const cmDe = (m: number): number => given || tailPower(m);
  if (cmDe(0.4) > 0.1) a.cmDeltaEPerRad = MACHS.map((m) => [m, r(-Math.max(0.1, cmDe(m)))]);

  // ---- Flaps, wheels ----
  const flaps = ofKind(/FLAP|HIGHLIFT/);
  const lift = strong(flaps, 'CLiftdc') || strong(flaps, 'CLdc');
  if (lift > 0) {
    const angle = Math.min(60, Math.max(10, ...flaps.map((s) => Math.abs(s.num('Setting[2].Angle') ?? s.num('Setting[1].Angle') ?? s.num('DeflectionAngle') ?? 30)))) * DEG;
    const dCl = Math.min(1.4, lift * angle);
    const dCd = Math.min(0.12, strong(flaps, 'CDdc') * angle);
    a.flaps = [['UP', 0], ['HALF', 0.55], ['FULL', 1]].map(([name, k]) => ({ name: name as string, dCl: r(dCl * (k as number)), dCd: r(dCd * (k as number)), kInduced: 0.08, dCm: r(-0.06 * (k as number)), thrustLoss: 0 }));
  }
  const cdGear = strong(ofKind(/LANDINGGEAR/), 'DragArea') / areaM2 || strong(ofKind(/LANDINGGEAR/), 'CDdc');
  if (cdGear > 0) a.cdGear = r(Math.min(0.06, cdGear));

  // ---- Engine ----
  const p = spec.propulsion;
  p.engineCount = engineCount;
  const spots = engines.slice(0, engineCount).map((e) => place(e.nums('ThrustPosition').length === 3 ? e.nums('ThrustPosition') : [cg[0] ?? 0, cg[1] ?? 0, cg[2] ?? 0]));
  p.lateralOffsetM = r(engineCount === 1 ? 0 : Math.max(...spots.map((s) => Math.abs(s.right))), 2);
  p.dryThrustSeaLevelN = Math.round(dryN * scaleN);
  p.reheatThrustSeaLevelN = Math.round(wetN * scaleN);
  const flat: Table = [[0, 1], [3, 1]];
  const dryMach = engine.table('DryMach') ?? flat;
  p.sf2Thrust = {
    altitudeM: engine.table('Altitude') ?? [[0, 1], [3000, 0.73], [6000, 0.52], [9000, 0.36], [12000, 0.23], [15000, 0.14], [20000, 0.05]],
    dryMach, wetMach: engine.table('WetMach') ?? dryMach,
  };
  const perHour = 1 / (3600 * G);
  const tsfc0 = engine.num('TSFCM0');
  const tsfc1 = engine.num('TSFCM1');
  if (tsfc0 && tsfc0 > 0.1) {
    p.sfcDry = r(tsfc0 * perHour, 9);
    p.sfcMachFactor = tsfc1 && tsfc1 > 0.1 ? [[0, 1], [1, r(tsfc1 / tsfc0)]] : [[0, 1], [2, 1.3]];
  }
  const tsfcWet = engine.num('AfterburnerTSFC');
  p.sfcReheat = hasReheat ? (tsfcWet && tsfcWet > 0.1 ? r(tsfcWet * perHour, 9) : p.sfcReheat) : p.sfcDry;

  // ---- Limits ----
  const fc = src.data.section('FlightControl');
  const machMax = [fc?.num('MaxMach'), fc?.num('MaxMachWet'), fc?.num('MachLimitWet'), fc?.num('MaxMachDry'), fc?.num('MachLimitDry')].find((v) => v !== undefined && v > 0.3) ?? (hasReheat ? 2 : 0.95);
  const speedSl = fc?.num('MaxSpeedSL');
  p.machLimiter = machMax;
  spec.limits.machMax = machMax;
  spec.limits.vmoKias = Math.round(Math.min(900, Math.max(200, (speedSl && speedSl > 60 ? speedSl : Math.min(machMax, 1.15) * 340) / KT)));
  spec.assist.nzMax = Math.min(12, Math.max(2, fc?.num('MaxG') ?? 6));
  spec.assist.nzMin = -Math.min(3, r(spec.assist.nzMax / 2.5, 1));
  spec.assist.alphaLimitDeg = Math.max(6, r(Math.min(25, a.alphaStallDeg - 2), 1));
  // The roll rate the ailerons can really give at a good fighting speed, so the flight computer never asks for more.
  const air = atmosphere(3000);
  const rollRate = (a.clDeltaAPerRad * c.aileronLimitDeg * DEG * 2 * 230) / (Math.abs(a.clP) * spanM) / DEG;
  spec.assist.rollRateMaxDegPerS = Math.round(Math.min(270, Math.max(25, rollRate * 0.85)));

  // ---- Weapon stations, guns, flares ----
  const stations: StationSpec[] = [];
  const bySf2Id = new Map<string, StationSpec>();
  const group = new Map<number, StationSpec[]>();
  for (const s of ofKind(/WEAPONSTATION/)) {
    const pos = s.nums('AttachmentPosition');
    const maxKg = s.num('LoadLimit') ?? 0;
    if (pos.length !== 3 || maxKg <= 0) continue;
    const classes = (s.text('AllowedWeaponClass') ?? '').toUpperCase();
    const inside = /INTERNAL/i.test(s.text('StationType') ?? '');
    const rail = !inside && classes !== '' && classes.split(',').every((x) => /^(IRM|AHM|SAHM|EP|RCN)?$/.test(x.trim())) && maxKg < 200;
    const n = s.num('StationID') ?? stations.length + 1;
    let id = `station-${n}`;
    while (stations.some((x) => x.id === id)) id += 'x';
    const pylon = s.text('PylonMass') ? s.num('PylonMass')! : 0;
    const st: StationSpec = {
      id, name: tidyName(s.name), kind: inside ? 'bay' : rail ? 'wingtip' : 'pylon', posM: tuple(place(pos)), maxKg,
      pylonMassKg: inside ? 0 : Math.max(0, pylon), pylonDragAreaM2: inside ? 0 : r((s.num('PylonDragArea') ?? (pylon > 0 ? 0.025 : 0.006)), 3), ...(!inside && !rail && maxKg >= 900 ? { merMaxCount: 6 } : {}),
    };
    stations.push(st);
    bySf2Id.set(String(n), st);
    const g = s.num('StationGroupID') ?? n;
    group.set(g, [...(group.get(g) ?? []), st]);
  }
  if (stations.length > 0) {
    spec.stations = stations;
    spec.loadouts = loadoutsFrom(src.loadout, bySf2Id, stations, weapons, notes);
  } else notes.push('It has no weapon stations in its files, so it gets our usual pylons and weapons.');

  const guns = ofKind(/(FIXED|INTERNAL)?GUN$/).filter((g) => g.has('GunTypeName'));
  const md = src.data.section('MissionData');
  const roleWord = (md?.text('AircraftRole') ?? src.main.section('AircraftData')?.text('PrimaryRoles') ?? '').toUpperCase();
  const category = /TRANSPORT|CARGO/.test(roleWord)
    ? 'transport'
    : /BOMBER/.test(roleWord)
      ? (machMax > 1.2 ? 'supersonic-bomber' : 'bomber')
      : /ATTACK|STRIKE/.test(roleWord)
        ? 'strike'
        : 'fighter';
  spec.role = {
    category,
    carrierBased: /^true$/i.test(md?.text('CarrierBased') ?? ''),
  };
  const ds = src.data.section('DetectSystem');
  const radarRangeKm = ds?.num('MaxVisibleDistance') ?? ds?.num('RadarMaxRange') ?? 0;
  spec.avionics = {
    hasRwr: ofKind(/RADARWARNING|RWR|AVIONICS|ECM/).length > 0 || /^true$/i.test(ds?.text('HasRWR') ?? ''),
    crewCount: ofKind(/PILOTCOCKPIT/).length > 1 ? 2 : 1,
    cockpitId: 'standard',
    gun: guns.length > 0 ? gunFrom(guns) : null,
    ...(radarRangeKm > 5
      ? {
          radar: {
            name: ds?.text('RadarName') ?? `${spec.name} Radar`,
            rwrSymbol: 'SF',
            refRangeM: Math.round(radarRangeKm * 750),
            maxRangeM: Math.round(radarRangeKm * 1000),
            fovDeg: ds?.num('RadarAzimuthLimit') ?? 55,
            elFovDeg: ds?.num('RadarElevationLimit') ?? 30,
            lookDownClutterDb: 16,
            trackSnrDb: 5.5,
            notchMs: 26,
            ecmVulnScale: 0.9,
          },
        }
      : {}),
  };

  if (spec.countermeasures) {
    const holders = systems.filter((s) => (s.num('NumChaff') ?? 0) + (s.num('NumFlare') ?? 0) > 0);
    const made = holders.flatMap((s, i) => (['flare', 'chaff'] as const).flatMap((kind) => {
      const count = Math.round(s.num(kind === 'flare' ? 'NumFlare' : 'NumChaff') ?? 0);
      if (count <= 0) return [];
      const pos = s.nums('EjectPosition');
      return [{ id: `${kind}-${i + 1}`, name: tidyName(s.name), kind, cartridge: kind === 'flare' ? 'mju-7' : 'rr-170', count: Math.min(400, count), posM: pos.length === 3 ? tuple(place(pos)) : ([-2, 0, 0.8] as Vec3Tuple), ejectDir: [-0.4, 0, 0.9] as Vec3Tuple, ejectMs: 30 }];
    }));
    if (made.length > 0) spec.countermeasures = { ...spec.countermeasures, dispensers: made };
    else delete spec.countermeasures;
  }

  // ---- Looks ----
  const pilot = ofKind(/PILOTCOCKPIT/)[0]?.nums('Position') ?? [];
  const exits = engines.slice(0, engineCount).map((e) => e.nums('ExhaustPosition'));
  const back = r(nose - lengthM, 2);
  spec.visual = {
    model: `${standIn(spanM, machMax, engineCount)}.procedural`, yawDeg: 0, noseToCgM: r(nose, 2), topAboveCgM: r(top, 2),
    exhaustM: exits.every((e) => e.length === 3) ? exits.map((e) => tuple(place(e))) : spots.map((s) => [back + 0.4, r(s.right, 2), 0.1] as Vec3Tuple),
    exhaustRadiusM: 0.42,
    ...(pilot.length === 3 ? { cockpitEyeM: tuple(place(pilot)) } : {}),
  };

  // ---- Signatures (3D multi-band RCS from SF2 geometry + sweep) ----
  const wingSection = all.find((p) => /wing/i.test(p.name) && !/outer/i.test(p.name));
  const finCount = all.filter((p) => /vertical|fin|rudder/i.test(p.name)).length;
  const leadingSweepDeg = Math.max(0, Math.min(72, Math.round(wingSection?.num('SweepAngle') ?? (machMax >= 1.8 ? 48 : machMax >= 1.1 ? 35 : 18))));
  const isProp = engines.some((e) => /PROP/i.test(e.text('EngineType') ?? ''));
  const shaping: RadarShapingSpec = {
    intake: isProp ? 'turboprop' : machMax >= 2.0 ? 'shock-cone' : category === 'supersonic-bomber' ? 'curved-duct' : 'straight-duct',
    leadingEdgeSweepDeg: leadingSweepDeg,
    canopy: category === 'transport' || category === 'bomber' ? 'framed-bomber' : 'standard',
    fins: finCount >= 2 ? 'twin-upright' : 'single',
    skin: 'metal',
    rotors: isProp ? 'prop' : 'none',
  };
  if (spec.signatures) {
    spec.signatures = {
      ...spec.signatures,
      radar: synthesizeRadarSignature(spec, shaping),
    };
  }

  spec.provenance = [
    { fields: ['role.*', 'aero.*', 'mass.*', 'geometry.*', 'propulsion.*', 'limits.*', 'controls.*', 'assist.*', 'stations.*', 'loadouts.*', 'avionics.*', 'ai.*', 'cockpit.*', 'visual.*'], status: 'estimated', note: 'Read from the Strike Fighters 2 files of this mod.' },
    { fields: ['gear.*', 'signatures.*', 'damage.*', 'countermeasures.*'], status: 'estimated', note: `Scaled to size from our ${base.name}.` },
  ];

  // One last look: it must hold itself up in the air at a normal speed.
  const v = 200;
  const lifted = computeAero(spec, { vAirBody: { x: v * Math.cos(12 * DEG), y: 0, z: v * Math.sin(12 * DEG) }, omegaBody: { x: 0, y: 0, z: 0 }, air, flapPos: 0, gearPos: 0, surfaces: { elevator: 0, aileron: 0, rudder: 0 } });
  if (!Number.isFinite(lifted.cl) || lifted.cl * lifted.qbar * areaM2 < refMassKg * G) throw new Sf2Error('Its wing numbers do not give enough lift to hold it up. Something in its data file is wrong or missing.');
  if (cmSlope(0.6) > 0.4) notes.push('It is naturally unstable; the flight computer has to be on to fly it.');
  return { spec, notes };
}

/** Which of our simple shapes to show, at the mod's own size, until its own model can be read. */
const standIn = (spanM: number, machMax: number, engines: number): string =>
  spanM > 24 ? 'c-141b' : machMax < 1.1 ? 'su-25' : engines > 1 ? 'f-15c' : 'f-16a';

function gunFrom(guns: readonly IniSection[]): AircraftGunSpec {
  const type = guns[0]!.text('GunTypeName')!;
  const calibre = Math.min(57, Math.max(7, Number.parseFloat(/(\d+(?:\.\d+)?)\s*mm/i.exec(type)?.[1] ?? '20')));
  const rounds = Math.max(1, Math.round(sum(guns.map((g) => g.num('MaxAmmo') ?? 0))));
  const vulcan = /M61|GSH-?6|GAU/i.test(type);
  return {
    name: tidyName(type), caliberMm: calibre, maxRounds: rounds, muzzleMs: calibre < 25 ? 1000 : 800,
    stepS: vulcan ? 0.04 : 0.05, roundsPerBurst: vulcan ? 4 : Math.min(4, Math.max(1, guns.length)), damage: Math.max(5, Math.round(28 * (calibre / 20) ** 2.2)),
  };
}

const TITLES: Record<string, string> = {
  airtoair: 'Air to air', airtoairlongrange: 'Air to air, long range', attack: 'Ground attack', strike: 'Strike', sead: 'Against missile sites', antiship: 'Against ships', recon: 'Reconnaissance', training: 'Training', fac: 'Forward air control',
};

/** The loads in <name>_LOADOUT.INI, with each SF2 weapon swapped for the nearest one we have. */
function loadoutsFrom(ini: Ini | undefined, bySf2Id: ReadonlyMap<string, StationSpec>, stations: readonly StationSpec[], weapons: ReadonlyMap<string, WeaponSpec>, notes: string[]): LoadoutSpec[] {
  const out: LoadoutSpec[] = [];
  const unknown = new Set<string>();
  for (const s of ini?.all() ?? []) {
    const stores: LoadoutStoreEntry[] = [];
    for (let i = 1; i <= 40; i++) {
      const name = [`Loadout[${String(i).padStart(2, '0')}].WeaponType`, `Loadout[${i}].WeaponType`].map((k) => s.text(k)).find(Boolean);
      if (!name) continue;
      const qty = Math.max(1, Math.round([`Loadout[${String(i).padStart(2, '0')}].Quantity`, `Loadout[${i}].Quantity`].map((k) => s.num(k)).find((q) => q !== undefined) ?? 1));
      if (/tank/i.test(name)) continue;
      const st = bySf2Id.get(String(i));
      const id = ourWeapon(name);
      const w = id ? weapons.get(id) : undefined;
      if (!w) unknown.add(name);
      if (!st || !w || !w.carriage.stations.includes(st.kind) || w.physical.massKg > st.maxKg) continue;
      const count = Math.min(qty, maxRackCountFor(st, w));
      stores.push({ station: st.id, weapon: w.id, ...(count > 1 ? { count } : {}) });
    }
    if (stores.length === 0) continue;
    const key = s.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || `load-${out.length + 1}`;
    out.push({ id: key, name: TITLES[key.replace(/-/g, '')] ?? tidyName(s.name), blurb: 'From the mod, with the nearest weapons in this game.', stores });
  }
  if (unknown.size > 0) notes.push(`These weapons are not in the game yet and were left off: ${[...unknown].slice(0, 8).join(', ')}${unknown.size > 8 ? ' and more' : ''}.`);
  if (out.length === 0) {
    const pair = stations.filter((st) => st.kind !== 'bay' && st.maxKg >= 86 && st.maxKg < 400 && st.posM[1] !== 0).slice(0, 4);
    if (pair.length > 0) out.push({ id: 'heat-seekers', name: 'Heat-seekers', blurb: 'Heat-seeking missiles.', stores: pair.map((st) => ({ station: st.id, weapon: 'aim-9l' })) });
  }
  out.push({ id: 'clean', name: 'Clean', blurb: 'Nothing carried.', stores: [] });
  return out;
}
