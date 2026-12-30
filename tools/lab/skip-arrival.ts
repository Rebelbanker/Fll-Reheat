// Where Shift+N puts the TSR-2 in every mission of every campaign stage, over the real ground, and what happens in the first two minutes.
//   npx vite-node tools/lab/skip-arrival.ts            the skip as the game makes it
//   STAGE=stage-3 ...                                only the stages whose id starts like that (run several at once)
//   START=1 npx vite-node tools/lab/skip-arrival.ts    the "In-Flight Near Objective" start instead of the skip
//   OLD=1 npx vite-node tools/lab/skip-arrival.ts      the old arrival (at the initial point, at 1,400 m or 3,200 m), for comparison
import { createCampaignAtStage, DEV_CAMPAIGN_STAGES } from '../../src/campaign/presets';
import { generateMissions, spawnCampaignWorldTargets } from '../../src/campaign/engine';
import { dispatchBomberCommand } from '../../src/app/bomberCommands';
import { resolveAirStartPlace } from '../../src/app/worldSetup';
import { LOW_ARRIVAL_MS, lowArrivalAltitudeM, missileReach } from '../../src/mission/skipArrival';
import { aircraftById, aircraftLibrary } from '../../src/data/aircraft';
import { fitFor } from '../../src/data/countermeasures';
import { groundContent } from '../../src/data/ground';
import { weaponLibrary } from '../../src/data/weapons';
import {
  CruiseAutopilot, Engagement, PLAYER, PathHold, SAM_CATALOG, SIM_DT, TerrainFollower, WeatherSystem, buildCampaignAirTraffic, loadoutEffect,
  makeTerrainWorld, neutralInput, startAirborne, trimThrottle, weatherField, weatherPreset, type Simulation,
} from '../../src/sim';
import { FileBlobSource } from '../../src/world/blobs';
import { loadWorld } from '../../src/world/loadWorld';
import { WorldLosTerrain } from '../../src/world/losTerrain';

const OLD = process.env.OLD === '1';
const FLY_S = Number(process.env.FLY ?? 120);
const spec = aircraftById('tsr2');
const weapons = weaponLibrary();
const lib = aircraftLibrary();

for (const stage of DEV_CAMPAIGN_STAGES) {
  if (!stage.id.startsWith(process.env.STAGE ?? '')) continue;
  const camp = createCampaignAtStage(stage.id, 'normal', 1986);
  for (const m of generateMissions(camp)) {
    if (m.kind === 'EVACUATION') continue;
    const lw = (await loadWorld(new FileBlobSource('./world')))!;
    const groundAt = (x: number, y: number): number => lw.heights.heightAt(x, y);
    const world = makeTerrainWorld(lw.heights, []);
    const home = camp.airfields.find((a) => a.id === m.homeAirfield)!;
    const { effect } = loadoutEffect(spec, m.recommendedLoadout, weapons);
    const fly = (x: number, y: number, alt: number, hdg: number): Simulation => {
      const o = { x, y, altitudeMslM: alt, headingRad: hdg, speedMs: 225, fuelKg: 10_500, stores: effect };
      return startAirborne(spec, world, { ...o, throttle: trimThrottle(spec, world, o) });
    };
    const toTarget = Math.atan2(m.targetX - m.ipX, m.targetY - m.ipY);
    let sim = fly(home.x, home.y, 1500, Math.atan2(m.targetX - home.x, m.targetY - home.y));
    const eng = new Engagement({
      env: { los: new WorldLosTerrain(lw.heights, lw.coarseMax), air: weatherField(new WeatherSystem(weatherPreset('fair')!)), sunDir: { x: 0.4, y: -0.4, z: 0.7 } },
      player: sim.state, playerSignatures: spec.signatures ?? null, playerStoresRcsM2: effect.rcsM2, stores: effect.stores.map((s) => ({ ...s })),
      groundAt, playerCountermeasures: fitFor(spec.countermeasures, 'tsr2'), playerDamage: spec.damage, playerAircraftId: spec.id,
      playerFuelCapacityKg: spec.mass.fuelCapacityKg, hostilitiesOpen: camp.hostilitiesOpen, seed: 1986,
    });
    eng.samDefense.enabled = true;
    eng.samDefense.holdFire = !camp.hostilitiesOpen;
    eng.strike.addGround(spawnCampaignWorldTargets(camp, groundAt, groundContent().types));
    for (const f of buildCampaignAirTraffic({
      phase: camp.phase, turn: camp.turn, hostilitiesOpen: camp.hostilitiesOpen, objectivePos: { x: m.targetX, y: m.targetY }, playerPos: { x: m.ipX, y: m.ipY },
      playerAircraftId: spec.id, eastContested: false, kievAlive: true, fleetPos: { x: m.targetX, y: m.targetY }, sovietAirheadPos: null, packageFlights: [],
      aircraftLookup: (id) => lib.get(id), countermeasureLookup: (ac) => fitFor(ac.countermeasures, ac.id),
    })) eng.addTarget(f.data, f.track, f.s0, f.team, { escortPlayer: f.escortPlayer, weaponIdOverride: f.weaponIdOverride });

    const tfr = new TerrainFollower();
    let input = neutralInput();
    let said = '';
    if (OLD) {
      await lw.streamer.preload(m.ipX, m.ipY, 14_000, 0, 0, 0);
      sim = fly(m.ipX, m.ipY, Math.max(groundAt(m.ipX, m.ipY) + 900, m.kind === 'FIGHTER-SWEEP' ? 7600 : m.kind === 'RECON' || m.kind === 'ANTI-SHIP' ? 3200 : 1400), toTarget);
      input = { ...neutralInput(), throttle: sim.state.lastInput.throttle, assist: true, gearDown: false, flapSetting: 0, parkingBrake: false };
    } else if (process.env.START === '1') {
      const p = resolveAirStartPlace({ start: 'ip', place: 'keflavik', pack: 'iceland-1986' } as never, m, home, true, {
        low: true, groundAt, missiles: camp.hostilitiesOpen ? missileReach(spawnCampaignWorldTargets(camp, groundAt, groundContent().types)) : [],
      })!;
      await lw.streamer.preload(p.x, p.y, 14_000, 0, 0, 0);
      const hdg = (p.headingDeg * Math.PI) / 180;
      const o = { x: p.x, y: p.y, altitudeMslM: lowArrivalAltitudeM(groundAt, p, hdg, true), headingRad: hdg, speedMs: LOW_ARRIVAL_MS, fuelKg: 9_000, stores: effect };
      const throttle = trimThrottle(spec, world, o);
      sim = startAirborne(spec, world, { ...o, throttle });
      input = { ...neutralInput(), throttle, assist: true, gearDown: false, flapSetting: 0, parkingBrake: false };
      tfr.clearanceIdx = 1;
      tfr.setSwitch(true, true);
      said = p.name;
    } else {
      dispatchBomberCommand('skipEncounter', 0, {
        eng, tfr, autopilot: new CruiseAutopilot(), spec, world, weapons, loadoutId: m.recommendedLoadout, missionCapKg: 11_500,
        realism: { targeting: 'normal' } as never, allowAssist: true, activeMission: m, homeAirfield: home, friendlyLandingFields: [home], groundAt,
        getSim: () => sim, setSim: (n) => { sim = n; }, getDemoActive: () => false, setDemoActive: () => {}, getReconConfirmed: () => false, getWingman: () => null,
        adoptControls: (i) => { input = i; }, markAirborne: () => {}, captureAndSnapPose: () => {}, preloadWorldAt: () => {},
        loadGroundAt: async (x, y) => { await lw.streamer.preload(x, y, 14_000, 0, 0, 0); return true; },
        toggleRadioMenu: () => {}, toggleTheaterMap: () => {}, runWsoOrder: () => {}, flash: (t) => { said = t; },
      });
      await new Promise((r) => { setTimeout(r, 1500); });
    }
    const p = { ...sim.state.pos };
    const nearest = (q: { x: number; y: number }): number => Math.min(...eng.strike.ground.filter((g) => !g.destroyed && g.type.faction !== 'nato' && SAM_CATALOG[g.type.id])
      .map((g) => Math.hypot(g.pos.x - q.x, g.pos.y - q.y) - SAM_CATALOG[g.type.id]!.maxRangeM), 1e6) / 1000;
    const startAgl = p.z - Math.max(0, groundAt(p.x, p.y));
    const spare = nearest(p);
    const hold = new PathHold();
    let minAgl = Infinity; let maxAgl = 0; let sumAgl = 0; let minCas = Infinity; let flyups = 0; let firstShot = -1; let shots = 0; let n = 0; let was = '';
    for (let i = 0; i < FLY_S / SIM_DT; i++) {
      if (i % 600 === 0) await lw.streamer.preload(sim.state.pos.x, sim.state.pos.y, 14_000, 0, 0, 0);
      sim.step(hold.step(sim.state, spec, tfr.step(sim.state, spec, groundAt, input, SIM_DT), { climbTaken: tfr.active, bankTaken: tfr.mode === 'flyup' }, SIM_DT));
      if (sim.state.crashed) break;
      const agl = sim.state.pos.z - Math.max(0, groundAt(sim.state.pos.x, sim.state.pos.y));
      minAgl = Math.min(minAgl, agl); maxAgl = Math.max(maxAgl, agl); sumAgl += agl; n++; minCas = Math.min(minCas, sim.state.data.cas / 0.514444);
      if (tfr.mode === 'flyup' && was !== 'flyup') flyups++;
      was = tfr.mode;
      if (i % 6 !== 0) continue;
      eng.syncPlayer(sim.state, effect.rcsM2);
      const before = eng.samDefense.missiles.length;
      eng.step(SIM_DT * 6);
      const now = eng.samDefense.missiles.filter((x) => x.targetId === PLAYER).length;
      if (now > 0 && firstShot < 0) firstShot = i * SIM_DT;
      if (eng.samDefense.missiles.length > before) shots += eng.samDefense.missiles.length - before;
    }
    console.log([stage.id.slice(0, 9), m.kind.padEnd(15), m.title.slice(0, 28).padEnd(28), `home ${(Math.hypot(home.x - m.targetX, home.y - m.targetY) / 1000).toFixed(0)}km`,
      `tgt ${(Math.hypot(p.x - m.targetX, p.y - m.targetY) / 1000).toFixed(0)}km`, `spare ${spare.toFixed(0)}km`, `agl ${startAgl.toFixed(0)}m`,
      `flown min ${minAgl.toFixed(0)} avg ${(sumAgl / n).toFixed(0)} max ${maxAgl.toFixed(0)}`, `cas>=${minCas.toFixed(0)}`, `flyup ${flyups}`,
      `at you first ${firstShot < 0 ? '-' : `${firstShot.toFixed(0)}s`} n${shots}`, sim.state.crashed ? `CRASH ${JSON.stringify(sim.state.crashed)}` : 'ok', said.slice(0, 80)].join(' | '));
  }
}
