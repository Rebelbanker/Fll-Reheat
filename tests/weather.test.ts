// Weather: the cloud field, the wind (mean, with height, with gusts), rain and sun shadows, and what the wind does to the aircraft.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  CLOUD_TEX_SIZE, DEG, SIM_DT, WEATHER_PRESETS, WeatherSystem, blendWeather, cloudDensity, cloudNoiseSample, cloudOpticalDepth, cloudThickness,
  cloudTop, emptyLayer, flatRunwayWorld, generateWeatherMap, layerNoise, makeCloudNoise, makeTakeoffPilot, makeTerrainWorld, meanWindAt, nextWeatherId, rainThreshold,
  runwayCoords, runwayFrame, sampleWeatherMap, startOnRunway, turbulenceUnit, weatherPreset, windFavouredDirection, windSpeedAt, windVector, Simulation, neutralInput,
  type CloudLayer, type World,
} from '../src/sim';
import { loadSpec, loadWorld, runway } from './helpers';

const noise = makeCloudNoise();
const spec = loadSpec();
const rw = runwayFrame(runway);
const SUN = { x: -0.55, y: -0.72, z: 0.42 }; // east, north, up (the game's low south-west sun)

const layerWith = (o: Partial<CloudLayer>): CloudLayer => ({ ...emptyLayer(), ...o });

describe('cloud noise picture', () => {
  it('is the same bytes every time, 256 x 256 x 4', () => {
    const again = makeCloudNoise();
    expect(noise.length).toBe(CLOUD_TEX_SIZE * CLOUD_TEX_SIZE * 4);
    expect(again).toEqual(noise);
  });

  it('spreads every channel evenly from 0 to 255 (so thresholds mean shares of the picture)', () => {
    for (let c = 0; c < 4; c++) {
      let sum = 0;
      let low = 0;
      for (let k = c; k < noise.length; k += 4) {
        sum += noise[k]!;
        if (noise[k]! < 64) low++;
      }
      const n = noise.length / 4;
      expect(sum / n).toBeGreaterThan(125);
      expect(sum / n).toBeLessThan(130);
      expect(low / n).toBeGreaterThan(0.24);
      expect(low / n).toBeLessThan(0.26);
    }
  });

  it('repeats seamlessly: one whole picture further on gives the same value', () => {
    for (const [u, v] of [[0.13, 0.77], [0.99, 0.01], [0.5, 0.5]] as const) {
      for (let c = 0; c < 4; c++) {
        expect(cloudNoiseSample(noise, u + 1, v, c)).toBeCloseTo(cloudNoiseSample(noise, u, v + 3, c), 9);
        expect(cloudNoiseSample(noise, u, v, c)).toBeCloseTo(cloudNoiseSample(noise, u - 2, v, c), 9);
      }
    }
  });

  it('reads the texel itself at a texel centre', () => {
    const i = 40;
    const j = 200;
    const expected = noise[(j * CLOUD_TEX_SIZE + i) * 4 + 1]! / 255;
    expect(cloudNoiseSample(noise, (i + 0.5) / CLOUD_TEX_SIZE, (j + 0.5) / CLOUD_TEX_SIZE, 1)).toBeCloseTo(expected, 6);
  });
});

describe('cloud layers', () => {
  const share = (cover: number, puff: number) => {
    const l = layerWith({ cover, puff, cellM: 20000 });
    let hit = 0;
    const n = 4000;
    for (let i = 0; i < n; i++) {
      const x = (i % 63) * 2917 + 11;
      const y = Math.floor(i / 63) * 3331 + 7;
      if (cloudThickness(l, layerNoise(l, noise, x, y)) > 0.15) hit++;
    }
    return hit / n;
  };

  it('covers about as much of the sky as it says', () => {
    for (const puff of [0, 1]) {
      expect(share(0, puff)).toBe(0); // a layer set to no cover has no cloud at all
      for (const cover of [0.25, 0.5, 0.75]) expect(Math.abs(share(cover, puff) - cover)).toBeLessThan(0.1);
      expect(share(1, puff)).toBeGreaterThan(0.97);
    }
  });

  it('has a flat base, rounded cumulus tops and a deck of even thickness for layer cloud', () => {
    const cumulus = layerWith({ puff: 1 });
    const stratus = layerWith({ puff: 0 });
    expect(cloudDensity(cumulus, 0.6, 0)).toBe(0);
    expect(cloudDensity(cumulus, 0.6, 0.3)).toBeGreaterThan(0.9);
    expect(cloudDensity(cumulus, 0.6, 0.85)).toBeLessThan(0.05);
    // A thin column of cumulus is low; a thin column of stratus is already a good part of the slab.
    expect(cloudTop(cumulus, 0.2)).toBeLessThan(cloudTop(stratus, 0.2));
    expect(cloudTop(stratus, 1)).toBe(1);
  });

  it('dims light more the thicker and denser it is, and not at all where there is no cloud', () => {
    const l = layerWith({ thicknessM: 800, density: 0.8 });
    expect(cloudOpticalDepth(l, 0)).toBe(0);
    expect(cloudOpticalDepth(l, 0.5)).toBeLessThan(cloudOpticalDepth(l, 1));
    expect(cloudOpticalDepth({ ...l, density: 0.2 }, 1)).toBeLessThan(cloudOpticalDepth(l, 1));
    expect(cloudOpticalDepth(l, 1)).toBeGreaterThan(3);
  });

  it('stretches cirrus along its alignment direction', () => {
    const l = layerWith({ streak: 1, cellM: 40000, alignRad: 0 });
    // Along the streaks (east here) the noise changes slowly; across them (north) it changes quickly.
    let along = 0;
    let across = 0;
    for (let i = 0; i < 200; i++) {
      const x = i * 1733;
      const y = i * 977;
      const n0 = layerNoise(l, noise, x, y);
      along += Math.abs(layerNoise(l, noise, x + 2000, y) - n0);
      across += Math.abs(layerNoise(l, noise, x, y + 2000) - n0);
    }
    expect(across).toBeGreaterThan(2 * along);
  });
});

describe('wind', () => {
  it('blows towards the right side of the compass', () => {
    const west = windVector(10, 270);
    expect(west.east).toBeCloseTo(10, 6);
    expect(Math.abs(west.north)).toBeLessThan(1e-9);
    const north = windVector(10, 0);
    expect(north.north).toBeCloseTo(-10, 6);
  });

  it('gets stronger with height to the jet stream, then eases off', () => {
    const w = weatherPreset('showers')!;
    expect(windSpeedAt(w, 10)).toBeCloseTo(w.windMs, 6);
    expect(windSpeedAt(w, 300)).toBeGreaterThan(w.windMs);
    expect(windSpeedAt(w, 900)).toBeGreaterThan(windSpeedAt(w, 300));
    expect(windSpeedAt(w, 9000)).toBeCloseTo(w.upperWindMs, 3);
    expect(windSpeedAt(w, 16000)).toBeLessThan(windSpeedAt(w, 9000));
  });

  it('turns clockwise with height', () => {
    const w = weatherPreset('showers')!;
    const low = meanWindAt(w, 20).fromDeg;
    const high = meanWindAt(w, 1500).fromDeg;
    expect((high - low + 360) % 360).toBeGreaterThan(10);
    expect((high - low + 360) % 360).toBeLessThan(60);
  });

  it('has gusts with about unit strength, no net push, and no jumps from one moment to the next', () => {
    const n = 4000;
    let sx = 0;
    let sxx = 0;
    let sz = 0;
    let szz = 0;
    let worstStep = 0;
    for (let i = 0; i < n; i++) {
      const t = i * 0.37;
      const u = turbulenceUnit(i * 211, i * 97 - 5000, 500 + (i % 17) * 40, t, 8, 3);
      sx += u.x;
      sxx += u.x * u.x;
      sz += u.z;
      szz += u.z * u.z;
      const v = turbulenceUnit(i * 211, i * 97 - 5000, 500 + (i % 17) * 40, t + SIM_DT, 8, 3);
      worstStep = Math.max(worstStep, Math.abs(v.x - u.x), Math.abs(v.z - u.z));
    }
    expect(Math.abs(sx / n)).toBeLessThan(0.3);
    expect(Math.abs(sz / n)).toBeLessThan(0.3);
    expect(Math.sqrt(sxx / n)).toBeGreaterThan(0.6);
    expect(Math.sqrt(sxx / n)).toBeLessThan(1.5);
    expect(Math.sqrt(szz / n)).toBeGreaterThan(0.6);
    expect(Math.sqrt(szz / n)).toBeLessThan(1.5);
    expect(worstStep).toBeLessThan(0.05);
  });

  it('is rougher and slower over land close to the ground than over the sea, and rougher in a gale than in a breeze', () => {
    const rms = (id: string, ground: { aglM: number; land: boolean }, z: number) => {
      const sys = new WeatherSystem(weatherPreset(id)!);
      let sum = 0;
      let mean = 0;
      const n = 800;
      for (let i = 0; i < n; i++) {
        const w = sys.windAt(i * 130, i * 71, z, i * 0.9, ground);
        const m = sys.meanWind(z);
        sum += (w.x - m.east) ** 2 + (w.y - m.north) ** 2;
        mean += Math.hypot(w.x, w.y);
      }
      return { rms: Math.sqrt(sum / n), mean: mean / n };
    };
    const sea = rms('showers', { aglM: 30, land: false }, 40);
    const land = rms('showers', { aglM: 30, land: true }, 40);
    expect(land.mean).toBeLessThan(sea.mean);
    expect(land.rms).toBeGreaterThan(sea.rms * 1.2);
    expect(rms('storm', { aglM: 500, land: false }, 500).rms).toBeGreaterThan(rms('clear', { aglM: 500, land: false }, 500).rms * 2);
  });

  it('gives the same gust to the same place and time', () => {
    const sys = new WeatherSystem(weatherPreset('rain')!);
    const a = sys.windAt(1200, -800, 600, 31.4, { aglM: 500, land: true });
    const b = sys.windAt(1200, -800, 600, 31.4, { aglM: 500, land: true });
    expect(a).toEqual(b);
  });
});

describe('the weather system', () => {
  it('has a valid set of presets that match the sea defaults of the earlier build', () => {
    expect(WEATHER_PRESETS.length).toBeGreaterThanOrEqual(5);
    for (const w of WEATHER_PRESETS) {
      expect(w.layers.length).toBe(3);
      expect(w.windMs).toBeGreaterThan(0);
      for (const l of w.layers) {
        expect(l.cover).toBeGreaterThanOrEqual(0);
        expect(l.cover).toBeLessThanOrEqual(1);
        expect(l.thicknessM).toBeGreaterThan(0);
      }
      // Layers are stacked low to high without overlapping.
      expect(w.layers[0]!.baseM + w.layers[0]!.thicknessM).toBeLessThan(w.layers[1]!.baseM);
      expect(w.layers[1]!.baseM + w.layers[1]!.thicknessM).toBeLessThan(w.layers[2]!.baseM);
    }
    const showers = weatherPreset('showers')!;
    expect(showers.windMs).toBeCloseTo(12.5, 6); // Beaufort 6
    expect(showers.windFromDeg).toBe(250);
    expect(weatherPreset('nope')).toBeNull();
  });

  it('steps through every preset and comes back round', () => {
    let id = WEATHER_PRESETS[0]!.id;
    const seen = new Set<string>();
    for (let i = 0; i < WEATHER_PRESETS.length; i++) {
      seen.add(id);
      id = nextWeatherId(id);
    }
    expect(seen.size).toBe(WEATHER_PRESETS.length);
    expect(id).toBe(WEATHER_PRESETS[0]!.id);
  });

  it('carries each layer along with the wind at its height', () => {
    const sys = new WeatherSystem(weatherPreset('showers')!);
    const east0 = sys.drift[0]![0];
    const north0 = sys.drift[0]![1];
    for (let i = 0; i < 600; i++) sys.advance(1);
    const w = meanWindAt(sys.state, sys.state.layers[0]!.baseM + sys.state.layers[0]!.thicknessM / 2);
    expect(sys.drift[0]![0] - east0).toBeCloseTo(w.east * 600, 3);
    expect(sys.drift[0]![1] - north0).toBeCloseTo(w.north * 600, 3);
    // Higher cloud moves faster than low cloud (the wind is stronger up there).
    const high = Math.hypot(sys.drift[2]![0] - 6000, sys.drift[2]![1] - 4000);
    const low = Math.hypot(sys.drift[0]![0] - 6000, sys.drift[0]![1] - 4000);
    expect(high).toBeGreaterThan(low);
  });

  it('changes weather gradually, taking the short way round the compass', () => {
    const a = weatherPreset('clear')!;
    const b = weatherPreset('storm')!;
    const mid = blendWeather(a, b, 0.5);
    expect(mid.windMs).toBeCloseTo((a.windMs + b.windMs) / 2, 6);
    const x = { ...a, windFromDeg: 350 };
    const y = { ...a, windFromDeg: 10 };
    expect(blendWeather(x, y, 0.5).windFromDeg).toBeCloseTo(0, 6);

    const sys = new WeatherSystem(a);
    sys.setTarget(b, 8);
    expect(sys.changing).toBe(true);
    sys.advance(4);
    expect(sys.state.windMs).toBeGreaterThan(a.windMs);
    expect(sys.state.windMs).toBeLessThan(b.windMs);
    sys.advance(5);
    expect(sys.changing).toBe(false);
    expect(sys.state.windMs).toBeCloseTo(b.windMs, 6);
    expect(sys.state.id).toBe('storm');
  });

  it('rains only where rain cloud is overhead, and only below its top', () => {
    const dry = new WeatherSystem(weatherPreset('clear')!);
    expect(dry.rainAt(500, 500, 100)).toBe(0);

    const showers = new WeatherSystem(weatherPreset('showers')!);
    let wet = 0;
    const n = 3000;
    for (let i = 0; i < n; i++) if (showers.rainAt((i % 55) * 1900, Math.floor(i / 55) * 2100, 150) > 0.05) wet++;
    expect(wet / n).toBeGreaterThan(0.05);
    expect(wet / n).toBeLessThan(0.4);
    // Nothing falls from above the cloud tops.
    for (let i = 0; i < 200; i++) expect(showers.rainAt(i * 997, i * 619, 5000)).toBe(0);

    // A solid sheet of rain cloud rains nearly everywhere.
    const front = new WeatherSystem(weatherPreset('rain')!);
    let frontWet = 0;
    for (let i = 0; i < n; i++) if (front.rainAt((i % 55) * 1900, Math.floor(i / 55) * 2100, 150) > 0.05) frontWet++;
    expect(frontWet / n).toBeGreaterThan(0.85);
    expect(rainThreshold(layerWith({ cover: 1 }))).toBeLessThan(0);
    expect(rainThreshold(layerWith({ cover: 0.5 }))).toBeGreaterThan(0.5);
  });

  it('shadows the ground under thick cloud and leaves clear sky sunlit', () => {
    const clear = new WeatherSystem(weatherPreset('clear')!);
    expect(clear.sunTransmission(0, 0, 50, SUN)).toBeGreaterThan(0.9);
    const front = new WeatherSystem(weatherPreset('rain')!);
    expect(front.sunTransmission(0, 0, 50, SUN)).toBeLessThan(0.05);
    // Broken cumulus: some spots in sun, some in shadow.
    const fair = new WeatherSystem(weatherPreset('fair')!);
    let sun = 0;
    let shade = 0;
    for (let i = 0; i < 2000; i++) {
      const t = fair.sunTransmission((i % 45) * 1500, Math.floor(i / 45) * 1700, 30, SUN);
      if (t > 0.9) sun++;
      if (t < 0.3) shade++;
    }
    expect(sun).toBeGreaterThan(300);
    expect(shade).toBeGreaterThan(150);
  });

  it('reports how closed the sky is, and the cloud the aircraft is inside', () => {
    expect(new WeatherSystem(weatherPreset('clear')!).overcast()).toBeLessThan(0.1);
    expect(new WeatherSystem(weatherPreset('rain')!).overcast()).toBeGreaterThan(0.9);
    const sys = new WeatherSystem(weatherPreset('rain')!);
    const l = sys.state.layers[0]!;
    expect(sys.cloudDensityAt(100, 100, l.baseM - 50)).toBe(0);
    expect(sys.cloudDensityAt(100, 100, l.baseM + 0.4 * l.thicknessM)).toBeGreaterThan(0.5);
    expect(sys.cloudDensityAt(100, 100, l.baseM + l.thicknessM + 300)).toBe(0);
  });
});

describe('the wind and the aircraft', () => {
  it('takes off into the wind', () => {
    // Runway 10/28 (heading about 90 degrees from end 0).
    const west = windFavouredDirection(runway, 250, 12.5);
    expect(west.reverse).toBe(true);
    expect(west.headwindMs).toBeGreaterThan(10);
    expect(Math.abs(west.crosswindMs)).toBeLessThan(6.5);
    const east = windFavouredDirection(runway, 80, 10);
    expect(east.reverse).toBe(false);
    expect(east.headwindMs).toBeGreaterThan(9);
    // A wind from the south is a crosswind from the right when heading east.
    const south = windFavouredDirection(runway, rw.heading / DEG + 90, 8);
    expect(south.crosswindMs).toBeCloseTo(8, 3);
    expect(south.headwindMs).toBeCloseTo(0, 3);
  });

  const withWind = (w: { x: number; y: number; z: number }): World => ({ ...loadWorld(), wind: w });
  const roll = (world: World, reverse: boolean) => {
    const sim = startOnRunway(spec, world, runway, { reverse });
    const { controller, log } = makeTakeoffPilot(runway, { reverse });
    for (let i = 0; i < 60 / SIM_DT && !sim.state.crashed; i++) sim.step(controller(sim));
    return { sim, log };
  };

  it('shortens the take-off roll into a headwind and lengthens it with a tailwind', () => {
    const calm = roll(withWind({ x: 0, y: 0, z: 0 }), false).log;
    // The runway points east (heading about 90), so a wind towards the west is a headwind.
    const head = roll(withWind({ x: -10, y: 0, z: 0 }), false).log;
    const tail = roll(withWind({ x: 10, y: 0, z: 0 }), false).log;
    expect(calm.liftoffDistanceM).not.toBeNull();
    // About 10 m/s of a 72 m/s lift-off speed: roughly a fifth shorter into it, a fifth to a quarter longer with it at the back.
    expect(head.liftoffDistanceM!).toBeLessThan(calm.liftoffDistanceM! * 0.85);
    expect(tail.liftoffDistanceM!).toBeGreaterThan(calm.liftoffDistanceM! * 1.18);
    // It leaves the ground at the same speed through the air whatever the wind does (the pilot rotates on airspeed, which is what lift depends on).
    expect(Math.abs(head.liftoffSpeedMs! - calm.liftoffSpeedMs!)).toBeLessThan(1.5);
    expect(Math.abs(tail.liftoffSpeedMs! - calm.liftoffSpeedMs!)).toBeLessThan(1.5);
  });

  it('crabs into a crosswind and holds its track over the ground, as a real aircraft does', () => {
    const fly = (wind: { x: number; y: number; z: number }) => {
      const world: World = { ...flatRunwayWorld(runway, 0), wind };
      const sim = new Simulation(spec, world, { pos: { x: 0, y: -60000, z: 3000 }, heading: 0, speed: 200, throttle: 0.6, gearDown: false, flapSetting: 0 });
      for (let i = 0; i < 50 / SIM_DT; i++) sim.step({ ...neutralInput(), throttle: 0.6, gearDown: false, flapSetting: 0, assist: true });
      return sim.state;
    };
    const still = fly({ x: 0, y: 0, z: 0 });
    const blown = fly({ x: 15, y: 0, z: 0 });
    // Wind from the west (blowing east): the nose points a little west of the track so the air meets it head on.
    let crab = blown.data.heading - still.data.heading;
    while (crab > Math.PI) crab -= 2 * Math.PI;
    while (crab < -Math.PI) crab += 2 * Math.PI;
    const airspeed = Math.hypot(blown.vel.x - 15, blown.vel.y);
    expect(-crab).toBeGreaterThan(Math.atan(15 / airspeed) * 0.85);
    expect(-crab).toBeLessThan(Math.atan(15 / airspeed) * 1.15);
    // The ground track barely moves sideways: the air carries it, the crab cancels it.
    expect(Math.abs(blown.vel.x)).toBeLessThan(3);
    expect(Math.abs(blown.pos.x - still.pos.x)).toBeLessThan(150);
  });

  it('is pushed along by the wind when its heading is not corrected (a glider has no engine to crab with)', () => {
    // No thrust, no assist, slow: the air mass carries the aircraft sideways at the wind speed, whatever it does through the air.
    const drift = (wind: { x: number; y: number; z: number }) => {
      const world: World = { ...flatRunwayWorld(runway, 0), wind };
      const sim = new Simulation(spec, world, { pos: { x: 0, y: -60000, z: 9000 }, heading: 0, speed: 170, throttle: 0.4, gearDown: false, flapSetting: 0 });
      // Start already moving with the air (ground velocity = air velocity + wind), so the only difference between the runs is the wind itself.
      sim.state.vel.x += wind.x;
      for (let i = 0; i < 20 / SIM_DT; i++) sim.step({ ...neutralInput(), throttle: 0.4, gearDown: false, flapSetting: 0, assist: true });
      return sim.state.pos;
    };
    const still = drift({ x: 0, y: 0, z: 0 });
    const blown = drift({ x: 15, y: 0, z: 0 });
    expect(blown.x - still.x).toBeGreaterThan(15 * 20 * 0.7);
    expect(blown.x - still.x).toBeLessThan(15 * 20 * 1.3);
  });

  it('reports the wind at the aircraft, and flies and takes off in gusty weather without trouble', () => {
    const weather = new WeatherSystem(weatherPreset('storm')!);
    const base = loadWorld();
    const gusty = makeTerrainWorld({ heightAt: (x, y) => base.groundHeight(x, y) }, runway, (x, y, z, t, g) => weather.windAt(x, y, z, t, g));
    expect(gusty.windAt).toBeDefined();
    const dir = windFavouredDirection(runway, weather.state.windFromDeg, weather.state.windMs);
    const run = () => {
      const sim = startOnRunway(spec, gusty, runway, { reverse: dir.reverse });
      const { controller, log } = makeTakeoffPilot(runway, { reverse: dir.reverse });
      for (let i = 0; i < 70 / SIM_DT && !sim.state.crashed; i++) sim.step(controller(sim));
      return { sim, log };
    };
    const a = run();
    expect(a.sim.state.crashed).toBeNull();
    expect(a.log.liftoffDistanceM).not.toBeNull();
    expect(Number.isFinite(a.sim.state.pos.x) && Number.isFinite(a.sim.state.data.alpha)).toBe(true);
    expect(a.sim.state.data.altitudeAgl).toBeGreaterThan(100);
    // The wind it reports is the weather's wind (a gale from the west-south-west).
    expect(Math.hypot(a.sim.state.data.wind.x, a.sim.state.data.wind.y)).toBeGreaterThan(10);
    // Same weather, same flight.
    const b = run();
    expect(b.sim.state.pos).toEqual(a.sim.state.pos);
    const along = runwayCoords(rw, a.sim.state.pos.x, a.sim.state.pos.y);
    expect(Number.isFinite(along.along)).toBe(true);
  });
});

describe('synoptic weather map', () => {
  it('anchors takeoff to clear weather while placing realistic frontal clouds & rain elsewhere across Iceland', () => {
    const map = generateWeatherMap({ seed: 1986, anchorPreset: 'clear', anchorEastM: 0, anchorNorthM: 0 });
    const atTakeoff = sampleWeatherMap(map, 0, 0);
    expect(atTakeoff.cover).toBeLessThan(0.15);
    expect(atTakeoff.precip).toBeLessThan(0.05);

    const sys = new WeatherSystem(weatherPreset('clear')!, noise, map);
    expect(sys.localOvercastAt(0, 0)).toBeLessThan(0.2);
    expect(sys.rainAt(0, 0, 200)).toBe(0);

    // Flying across the Iceland / GIUK Gap theatre encounters real overcast weather fronts & active rain!
    let maxCover = 0;
    let maxPrecip = 0;
    let maxRain = 0;
    for (let e = 80_000; e <= 650_000; e += 30_000) {
      for (let n = -80_000; n <= 260_000; n += 30_000) {
        const s = sampleWeatherMap(map, e, n);
        if (s.cover > maxCover) maxCover = s.cover;
        if (s.precip > maxPrecip) maxPrecip = s.precip;
        const r = sys.rainAt(e, n, 250);
        if (r > maxRain) maxRain = r;
      }
    }
    expect(maxCover).toBeGreaterThan(0.75);
    expect(maxPrecip).toBeGreaterThan(0.45);
    expect(maxRain).toBeGreaterThan(0.15);
  });

  it('anchors stormy takeoff to heavy weather while leaving clearer pockets downrange', () => {
    const map = generateWeatherMap({ seed: 4242, anchorPreset: 'storm', anchorEastM: 0, anchorNorthM: 0 });
    const atTakeoff = sampleWeatherMap(map, 0, 0);
    expect(atTakeoff.cover).toBeGreaterThan(0.9);
    expect(atTakeoff.precip).toBeGreaterThan(0.8);

    let minCover = 1;
    for (let e = -200_000; e <= 800_000; e += 40_000) {
      for (let n = -200_000; n <= 450_000; n += 40_000) {
        minCover = Math.min(minCover, sampleWeatherMap(map, e, n).cover);
      }
    }
    expect(minCover).toBeLessThan(0.45);
  });
});

describe('the cloud formulas agree with the shader copy', () => {
  // The TSL shared helpers in weatherNodes.ts + cloudShader.ts hold the same numbers; fails if one side drifts.
  const wxNodes = readFileSync(new URL('../src/render/tsl/weatherNodes.ts', import.meta.url), 'utf8');
  const cloudSrc = readFileSync(new URL('../src/render/cloudShader.ts', import.meta.url), 'utf8');
  it('uses the same constants in both places', () => {
    expect(wxNodes).toContain('0.89');
    expect(wxNodes).toContain('float(1.0).sub(th).mul(float(1.0).sub(th))');
    expect(wxNodes).toContain('max(c.sub(0.85), 0.0).mul(0.8)');
    expect(wxNodes).toContain('smoothstep(t, t.add(0.45)');
    expect(cloudSrc).toContain('CLOUD_SIGMA');
  });
});
