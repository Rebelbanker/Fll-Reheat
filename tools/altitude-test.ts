// Altitude test flights for the TSR-2 model. Headless: flies the real Simulation in flat, calm air.
// Run with:  npx tsx tools/altitude-test.ts [--json out.json]
//
// What it measures
//   1. ENGINE MAP    thrust per engine (full spool) against Mach at several heights, next to the physical ram pressure ratio
//                    ((1 + 0.2 M^2)^3.5 times an intake recovery), so the model's implied intake recovery can be read off.
//   2. LEVEL SPEED   hands-off altitude hold at full reheat and at dry (military) power: the settled Mach at each height.
//                    Dry is the "supercruise" test.
//   3. ACCELERATION  M0.9 to M2.0 at 11 km, full reheat: time, fuel, distance.
//   4. SUSTAINED     hold M2.0 at 50,000 ft: thrust, fuel flow, and how long the fuel lasts (the real limit is about 45 min of heat).
import { readFileSync, writeFileSync } from 'node:fs';
import { parseAircraft } from '../src/data/aircraftLoader';
import { Simulation, atmosphere, calibratedAirspeed, flatRunwayWorld, neutralInput, run, type ControlInput, type RunwaySpec, type AircraftSpec } from '../src/sim';
import { newEngine, stepEngine, computeEngineOutput } from '../src/sim/engine';

const root = new URL('..', import.meta.url).pathname;
export const spec: AircraftSpec = parseAircraft(JSON.parse(readFileSync(root + 'content/aircraft/tsr2/aircraft.json', 'utf8')));
// These scans fly past the 800 kt indicated structural limit on purpose, to see what the engines and the drag allow, so the airframe is not
// allowed to break up here. (The limit and the breakup are tested in tests/structure.test.ts.)
spec.limits.overstress.failTimeS = Infinity;
spec.assist.overspeedBandKt = 0; // no assist throttle limiter either: this tool measures what the airframe and engines can do
const airfield = JSON.parse(readFileSync(root + 'content/airfields/bikf.json', 'utf8'));
const runway: RunwaySpec = { id: airfield.runways[0].id, widthM: airfield.runways[0].widthM, ends: airfield.runways[0].ends };

const KT = 0.514444;
const FT = 0.3048;
const LBF = 4.44822;
const kt = (ms: number) => ms / KT;
const ft = (m: number) => m / FT;

/** Isentropic total-to-static pressure ratio at Mach m. */
const ramRatio = (m: number) => Math.pow(1 + 0.2 * m * m, 3.5);
/** MIL-E-5008B intake total-pressure recovery: 1 below Mach 1, falling with Mach above. */
const milRecovery = (m: number) => (m <= 1 ? 1 : m < 5 ? 1 - 0.075 * Math.pow(m - 1, 1.35) : 800 / (m ** 4 + 935));

// ---------------------------------------------------------------- 1. engine map
export function engineThrustN(altM: number, mach: number, reheat: boolean): number {
  const e = newEngine();
  e.n = 1;
  e.reheat = reheat ? 1 : 0;
  computeEngineOutput(spec, e, atmosphere(altM), mach, 0);
  return e.thrustN;
}

export function engineMap(alts: number[], machs: number[]) {
  const rows: Array<Record<string, number>> = [];
  for (const h of alts) {
    const a = atmosphere(h);
    for (const m of machs) {
      const dry = engineThrustN(h, m, false);
      const wet = engineThrustN(h, m, true);
      const pt = a.delta * ramRatio(m); // total pressure ratio at the engine face, perfect intake
      rows.push({
        altM: h, mach: m, delta: a.delta, ptRatio: pt, milRecovery: milRecovery(m),
        dryKN: (dry * 2) / 1000, reheatKN: (wet * 2) / 1000,
        // thrust per unit of total pressure at the engine face, normalised to sea-level static: the quantity a real engine keeps roughly constant
        dryPerPt: dry / (spec.propulsion.dryThrustSeaLevelN * pt),
        reheatPerPt: wet / (spec.propulsion.reheatThrustSeaLevelN * pt),
      });
    }
  }
  return rows;
}

// ---------------------------------------------------------------- flight helpers
/** Fuel held through every test so the mass stays at a mid-mission value (about 32 t) however long reheat runs. */
export const TEST_FUEL_KG = 7000;
/** "Sea level" is flown at 30 m: the flat test world is at 0 m, so a start at 0 m is a start on the ground. */
const lowAlt = (h: number) => Math.max(h, 30);

export function makeSim(altM: number, mach: number, throttle: number, fuelKg = TEST_FUEL_KG): Simulation {
  const world = flatRunwayWorld(runway, 0);
  const alt = lowAlt(altM);
  const a = atmosphere(alt);
  const sim = new Simulation(spec, world, { pos: { x: 0, y: -50000, z: alt }, heading: 0, speed: mach * a.soundSpeed, throttle, gearDown: false, flapSetting: 0 });
  sim.state.fuelKg = fuelKg;
  return sim;
}

/** Altitude-hold stick: a PD loop on height error and climb rate, gentle enough for thin air. */
export function holdAltitude(altM: number, throttle: number) {
  return (s: Simulation): ControlInput => {
    const i = neutralInput();
    i.throttle = throttle;
    i.gearDown = false;
    const err = altM - s.state.pos.z;
    i.pitch = Math.max(-0.5, Math.min(0.5, err * 0.004 - s.state.vel.z * 0.03));
    return i;
  };
}

/** Mach at which the indicated airspeed is `kias` at this height (standard day). */
export function machAtKias(altM: number, kias: number): number {
  const p = atmosphere(altM).pressure;
  let lo = 0.3;
  let hi = 4;
  for (let i = 0; i < 50; i++) {
    const m = 0.5 * (lo + hi);
    if (calibratedAirspeed(m, p) / KT < kias) lo = m;
    else hi = m;
  }
  return 0.5 * (lo + hi);
}

export interface Settled { altM: number; power: string; mach: number; tasKt: number; casKt: number; altErrM: number; thrustKN: number; fuelFlowKgS: number; fuelKg: number; massKg: number; alphaDeg: number; seconds: number; converged: boolean }

export function settle(altM: number, throttle: number, startMach: number, maxS = 1200): Settled {
  altM = lowAlt(altM);
  const sim = makeSim(altM, startMach, throttle);
  const ctl = holdAltitude(altM, throttle);
  let last = sim.state.data.mach;
  let converged = false;
  for (let t = 0; t < maxS; t += 30) {
    sim.state.fuelKg = TEST_FUEL_KG;
    run(sim, 30, ctl);
    if (sim.state.crashed) break;
    const m = sim.state.data.mach;
    if (t > 0 && Math.abs(m - last) < 0.002) { converged = true; break; }
    last = m;
  }
  const d = sim.state.data;
  return {
    altM, power: throttle >= 0.99 ? 'reheat' : 'dry', mach: d.mach, tasKt: kt(d.tas ?? d.mach * atmosphere(sim.state.pos.z).soundSpeed), casKt: kt(d.cas),
    altErrM: sim.state.pos.z - altM, thrustKN: d.thrustN / 1000, fuelFlowKgS: d.fuelFlowKgS, fuelKg: sim.state.fuelKg, massKg: d.massKg, alphaDeg: (d.alpha * 180) / Math.PI, seconds: sim.state.time, converged,
  };
}

// ---------------------------------------------------------------- 3. acceleration
export function accelerate(altM: number, fromMach: number, toMach: number, maxS = 900) {
  const sim = makeSim(altM, fromMach, 1, 10150);
  const ctl = holdAltitude(altM, 1);
  const f0 = sim.state.fuelKg;
  const y0 = sim.state.pos.y;
  let reached = -1;
  const trace: Array<[number, number]> = [];
  for (let t = 0; t < maxS; t += 5) {
    run(sim, 5, ctl);
    if (sim.state.crashed) break;
    trace.push([sim.state.time, sim.state.data.mach]);
    if (sim.state.data.mach >= toMach) { reached = sim.state.time; break; }
  }
  return { reachedS: reached, finalMach: sim.state.data.mach, fuelUsedKg: f0 - sim.state.fuelKg, distKm: (sim.state.pos.y - y0) / 1000, altM: sim.state.pos.z, trace };
}

// ---------------------------------------------------------------- 4. sustained Mach hold
/** Hold a Mach number and an altitude with the throttle (a PI loop on Mach) and report the thrust and fuel flow needed. */
export function sustain(altM: number, targetMach: number, seconds = 600) {
  const a = atmosphere(altM);
  const sim = makeSim(altM, targetMach, 0.9);
  let integ = 0.9;
  const ctl = (s: Simulation): ControlInput => {
    const i = neutralInput();
    i.gearDown = false;
    const err = targetMach - s.state.data.mach;
    integ = Math.max(0, Math.min(1, integ + err * 0.002));
    i.throttle = Math.max(0, Math.min(1, integ + err * 0.5));
    const herr = altM - s.state.pos.z;
    i.pitch = Math.max(-0.5, Math.min(0.5, herr * 0.004 - s.state.vel.z * 0.03));
    return i;
  };
  let used = 0;
  let lever = 0;
  for (let t = 0; t < seconds; t += 10) {
    sim.state.fuelKg = TEST_FUEL_KG;
    run(sim, 10, ctl);
    used += TEST_FUEL_KG - sim.state.fuelKg;
    lever = integ;
  }
  const d = sim.state.data;
  return {
    altM, targetMach, mach: d.mach, lever, thrustKN: d.thrustN / 1000, fuelFlowKgS: d.fuelFlowKgS,
    fuelUsedKg: used, fuelPerHourKg: (used / seconds) * 3600, heldAltErrM: sim.state.pos.z - altM, soundSpeed: a.soundSpeed,
  };
}

// ---------------------------------------------------------------- 5. thrust against drag
/**
 * Thrust and drag at one height and Mach, measured in the sim: fly 3 s with the altitude hold and the throttle at `throttle`, read the
 * acceleration along the flight path, and take drag = thrust - mass x acceleration. Also gives specific excess power Ps = (T - D) V / W.
 */
export function thrustDrag(altM: number, mach: number, throttle: number) {
  altM = lowAlt(altM);
  const sim = makeSim(altM, mach, throttle);
  const ctl = holdAltitude(altM, throttle);
  run(sim, 4, ctl); // let the engines spool and the hold settle
  const v0 = Math.hypot(sim.state.vel.x, sim.state.vel.y, sim.state.vel.z);
  const t0 = sim.state.time;
  run(sim, 2, ctl);
  const v1 = Math.hypot(sim.state.vel.x, sim.state.vel.y, sim.state.vel.z);
  const d = sim.state.data;
  const a = (v1 - v0) / (sim.state.time - t0);
  const m = d.massKg;
  const thrust = d.thrustN;
  const drag = thrust - m * a;
  return { altM, mach, throttle, thrustKN: thrust / 1000, dragKN: drag / 1000, accel: a, psMs: ((thrust - drag) * v1) / (m * 9.80665), clnz: d.nz, alphaDeg: (d.alpha * 180) / Math.PI, massKg: m, ldRatio: (m * 9.80665) / drag };
}

// ---------------------------------------------------------------- main
if (process.argv[1]?.endsWith('altitude-test.ts')) {
  const out: Record<string, unknown> = {};
  const alts = [0, 3000, 6000, 9000, 11000, 13000, 15240, 17680];

  console.log('== 1. Engine map (both engines, full spool). kN. "x of ideal" compares thrust/total-pressure with the sea-level-static value ==');
  const map = engineMap([0, 11000, 15240], [0.0, 0.8, 1.0, 1.2, 1.6, 2.0, 2.35]);
  out.engineMap = map;
  for (const r of map) console.log(`h ${String(r.altM).padStart(5)} m  M ${r.mach!.toFixed(2)}  delta ${r.delta!.toFixed(3)}  Pt/P0 ${r.ptRatio!.toFixed(2)}  dry ${r.dryKN!.toFixed(0).padStart(4)} kN  reheat ${r.reheatKN!.toFixed(0).padStart(4)} kN   thrust per Pt: dry ${r.dryPerPt!.toFixed(2)} reheat ${r.reheatPerPt!.toFixed(2)}   (MIL-E-5008B recovery ${r.milRecovery!.toFixed(3)})`);

  console.log('\n== 2. Level speed, hands-off altitude hold ==');
  const level: Settled[] = [];
  for (const h of alts) {
    for (const wet of [true, false]) {
      const a = atmosphere(h);
      const start = wet ? (h >= 9000 ? 1.4 : 1.0) : (h >= 9000 ? 0.9 : 0.85);
      const s = settle(h, wet ? 1 : 0.8, start);
      level.push(s);
      console.log(`${String(h).padStart(5)} m (${ft(h).toFixed(0).padStart(6)} ft) ${s.power.padEnd(6)}  M ${s.mach.toFixed(2)}  TAS ${s.tasKt.toFixed(0).padStart(4)} kt  CAS ${s.casKt.toFixed(0).padStart(4)} kt  held alt err ${s.altErrM.toFixed(0).padStart(5)} m  thrust ${s.thrustKN.toFixed(0).padStart(4)} kN  ff ${(s.fuelFlowKgS * 3600).toFixed(0).padStart(6)} kg/h  alpha ${s.alphaDeg.toFixed(1)}  ${s.converged ? '' : '(not settled)'} a=${a.soundSpeed.toFixed(0)}${s.casKt > spec.limits.vmoKias ? `  OVER ${spec.limits.vmoKias} KIAS: limited to M${machAtKias(h, spec.limits.vmoKias).toFixed(2)}` : ''}`);
    }
  }
  out.level = level;

  console.log('\n== 2b. Thrust against drag, level flight at 32 t (kN; Ps = specific excess power in m/s; negative = cannot hold this speed) ==');
  const td: unknown[] = [];
  for (const h of [30, 6000, 11000, 13000, 15240, 17680]) {
    for (const m of [0.9, 1.2, 1.5, 1.8, 2.0, 2.2, 2.35]) {
      const dry = thrustDrag(h, m, 0.8);
      const wet = thrustDrag(h, m, 1);
      td.push({ dry, wet });
      console.log(`${String(h).padStart(5)} m  M ${m.toFixed(2)}  drag ${wet.dragKN.toFixed(0).padStart(4)} kN (L/D ${wet.ldRatio.toFixed(1)})  dry T ${dry.thrustKN.toFixed(0).padStart(4)} Ps ${dry.psMs.toFixed(0).padStart(5)} m/s   reheat T ${wet.thrustKN.toFixed(0).padStart(4)} Ps ${wet.psMs.toFixed(0).padStart(5)} m/s`);
    }
  }
  out.thrustDrag = td;

  console.log('\n== 3. Acceleration at full reheat, level ==');
  const acc: unknown[] = [];
  for (const [h, m0, m1] of [[11000, 0.9, 2.0], [13000, 1.2, 2.0], [15240, 1.4, 2.0]] as Array<[number, number, number]>) {
    const r = accelerate(h, m0, m1);
    acc.push({ h, m0, m1, ...r, trace: undefined });
    console.log(`${h} m: M${m0} to M${m1}: ${r.reachedS < 0 ? `NOT reached (stuck at M${r.finalMach.toFixed(2)})` : `${r.reachedS.toFixed(0)} s`}, fuel ${r.fuelUsedKg.toFixed(0)} kg, ${r.distKm.toFixed(0)} km`);
  }
  out.accel = acc;

  console.log('\n== 4. Sustained Mach hold (PI on throttle), 10 minutes ==');
  const sus: unknown[] = [];
  for (const [h, m] of [[15240, 2.0], [15240, 1.6], [11000, 1.2], [11000, 1.6], [13000, 2.0]] as Array<[number, number]>) {
    const r = sustain(h, m);
    sus.push(r);
    console.log(`${h} m (${ft(h).toFixed(0)} ft), hold M${m}: got M${r.mach.toFixed(2)}, lever ${r.lever.toFixed(2)} (dry max 0.80, reheat from 0.85), thrust ${r.thrustKN.toFixed(0)} kN, fuel ${r.fuelPerHourKg.toFixed(0)} kg/h (11,500 kg tank = ${((11500 / Math.max(r.fuelPerHourKg, 1)) * 60).toFixed(0)} min), alt err ${r.heldAltErrM.toFixed(0)} m`);
  }
  out.sustain = sus;

  const jsonArg = process.argv.indexOf('--json');
  if (jsonArg > 0 && process.argv[jsonArg + 1]) writeFileSync(process.argv[jsonArg + 1]!, JSON.stringify(out, null, 1));
}
