// Prints a performance report for the aircraft in content/aircraft/tsr2: ground handling, take-off,
// level top speed, climb. Run with `npm run report`. The numbers here are what the tests assert on.
import { readFileSync } from 'node:fs';
import { parseAircraft } from '../src/data/aircraftLoader';
import { ControlInput, DEG, Simulation, atmosphere, flatRunwayWorld, makeTakeoffPilot, neutralInput, parseDem, makeTerrainWorld, run, startOnRunway, SIM_DT, type RunwaySpec, type AircraftSpec, type World } from '../src/sim';

const root = new URL('..', import.meta.url).pathname;
const specRaw = JSON.parse(readFileSync(root + 'content/aircraft/tsr2/aircraft.json', 'utf8'));
export const spec: AircraftSpec = parseAircraft(specRaw);
const airfield = JSON.parse(readFileSync(root + 'content/airfields/bikf.json', 'utf8'));
export const runway: RunwaySpec = { id: airfield.runways[0].id, widthM: airfield.runways[0].widthM, ends: airfield.runways[0].ends };

export function loadWorld(): World {
  const meta = JSON.parse(readFileSync(root + 'content/terrain/keflavik/meta.json', 'utf8'));
  const buf = readFileSync(root + 'content/terrain/keflavik/height.f32');
  const dem = parseDem(meta, buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
  return makeTerrainWorld(dem, runway);
}

const kt = (ms: number) => ms / 0.514444;
const ft = (m: number) => m / 0.3048;

/** Hold altitude with the stick while flying level at full power; returns the settled Mach. */
export function levelTopSpeed(altitudeM: number, reheat: boolean, startMach = 0.9, maxSeconds = 900): { mach: number; cas: number; alt: number; fuel: number; seconds: number } {
  const world = flatRunwayWorld(runway, 0);
  const a = atmosphere(altitudeM);
  const sim = new Simulation(spec, world, { pos: { x: 0, y: -50000, z: altitudeM }, heading: 0, speed: startMach * a.soundSpeed, throttle: reheat ? 1 : 0.8, gearDown: false, flapSetting: 0 });
  const ctl = (s: Simulation): ControlInput => {
    const i = neutralInput();
    i.throttle = reheat ? 1 : 0.8;
    i.gearDown = false;
    const err = altitudeM - s.state.pos.z;
    i.pitch = Math.max(-0.5, Math.min(0.5, err * 0.004 - s.state.vel.z * 0.03));
    return i;
  };
  // Run in 30 s steps until the speed stops changing (or time runs out).
  let last = sim.state.data.mach;
  for (let t = 0; t < maxSeconds; t += 30) {
    run(sim, 30, ctl);
    const m = sim.state.data.mach;
    if (t > 0 && Math.abs(m - last) < 0.003) break;
    last = m;
  }
  const d = sim.state.data;
  return { mach: d.mach, cas: d.cas, alt: sim.state.pos.z, fuel: sim.state.fuelKg, seconds: sim.state.time };
}

export function takeoffRun(world: World, opts = {}) {
  const sim = startOnRunway(spec, world, runway);
  const { controller, log } = makeTakeoffPilot(runway, opts);
  const samples: string[] = [];
  const n = Math.round(75 / SIM_DT);
  for (let i = 0; i < n && !sim.state.crashed; i++) {
    sim.step(controller(sim));
    if (i % 500 === 0) {
      const d = sim.state.data;
      samples.push(`t=${sim.state.time.toFixed(1)}s cas=${kt(d.cas).toFixed(0)}kt pitch=${(d.pitch / DEG).toFixed(1)} alpha=${(d.alpha / DEG).toFixed(1)} agl=${ft(d.altitudeAgl).toFixed(0)}ft vs=${(d.verticalSpeed * 196.85).toFixed(0)}fpm nz=${d.nz.toFixed(2)} wow=${d.weightOnWheels} gear=${sim.state.gearPos.toFixed(2)} flap=${sim.state.flapPos.toFixed(2)} fuel=${sim.state.fuelKg.toFixed(0)}`);
    }
  }
  return { sim, log, samples };
}

if (process.argv[1]?.endsWith('sim-report.ts')) {
  console.log('== Settle on runway ==');
  const world = loadWorld();
  const parked = startOnRunway(spec, world, runway);
  const pd = parked.state.data;
  console.log(`pitch ${(pd.pitch / DEG).toFixed(2)} deg, speed ${parked.state.vel.x.toFixed(3)},${parked.state.vel.y.toFixed(3)}, nz ${pd.nz.toFixed(3)}, agl(CG) ${pd.altitudeAgl.toFixed(2)} m, gear loads kN: ${parked.state.gear.map((g) => (g.load / 1000).toFixed(0)).join(' ')}`);

  console.log('\n== Take-off, full reheat, TAKEOFF flaps, ISA sea level ==');
  const t = takeoffRun(world);
  console.log(t.samples.join('\n'));
  console.log('log', JSON.stringify(t.log), 'crashed:', t.sim.state.crashed);

  console.log('\n== Level top speed (hands-off altitude hold) ==');
  for (const [h, r, m0] of [[30, true, 0.95], [30, false, 0.95], [5000, true, 1.2], [11000, true, 2.0], [11000, true, 1.2], [11000, false, 0.8], [13000, true, 1.5]] as Array<[number, boolean, number]>) {
    const r2 = levelTopSpeed(h, r, m0);
    console.log(`alt ${h} m, ${r ? 'reheat' : 'dry'}, start M${m0}: Mach ${r2.mach.toFixed(2)}  CAS ${kt(r2.cas).toFixed(0)} kt  alt ${r2.alt.toFixed(0)} m  fuel ${r2.fuel.toFixed(0)}  after ${r2.seconds.toFixed(0)} s`);
  }
}
