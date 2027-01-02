import { describe, expect, it } from 'vitest';
import {
  Engagement, GroundWarSystem, Rng, SIM_DT, Strike, attitudeFromEuler, flatWorld, forecastImpact, resolveLoadout, pickLoadout,
  startAirborne, stepBomb, targetDataFromAircraft, type BombState, type CarriedStore, type CombatEvent, type GroundTarget, type StrikeEvent, type StrikePlayer,
} from '../src/sim';
import { routeCombatEvent, type CombatEventRouterContext } from '../src/app/combatEventRouter';
import { SortieLog } from '../src/mission/debrief';
import { weaponLibrary } from '../src/data/weapons';
import { aircraftById } from '../src/data/aircraft';
import { fitFor } from '../src/data/countermeasures';
import { groundContent } from '../src/data/ground';
import { loadSpec } from './helpers';

// Build W1: bombs fall, fuzes arm, bursts hurt ground targets, and the bomber's switches work.

const spec = loadSpec();
const weapons = weaponLibrary();
const mc = weapons.get('mc-1000')!;
const still = () => ({ x: 0, y: 0, z: 0 });

describe('bomb flight', () => {
  it('the pipper forecast agrees with flying the bomb', () => {
    const ground = (x: number, y: number) => 20 + 0.01 * y;
    const f = forecastImpact(mc, { x: 0, y: 0, z: 400 }, { x: 0, y: 200, z: -10 }, ground, still)!;
    expect(f).not.toBeNull();
    const st: BombState = { pos: { x: 0, y: 0, z: 400 }, vel: { x: 0, y: 200, z: -10 }, age: 0 };
    while (st.pos.z > ground(st.pos.x, st.pos.y)) stepBomb(st, mc, 0.01, still());
    expect(Math.abs(f.pos.y - st.pos.y)).toBeLessThan(6);
    expect(Math.abs(f.pos.z - ground(f.pos.x, f.pos.y))).toBeLessThan(1e-6);
    expect(f.timeS).toBeGreaterThan(6);
    // Air drag holds it back a little; the retarded bomb much more.
    expect(f.pos.y).toBeLessThan(200 * f.timeS - 20);
    const retarded = forecastImpact(weapons.get('mc-1000-ret')!, { x: 0, y: 0, z: 400 }, { x: 0, y: 200, z: -10 }, ground, still)!;
    expect(retarded.pos.y).toBeLessThan(0.75 * f.pos.y);
    expect(forecastImpact(mc, { x: 0, y: 0, z: 100000 }, { x: 0, y: 0, z: 0 }, () => 0, still, 0, 0.5, 20)).toBeNull();
  });
});

/** A strike system with a loadout on a flat world, and the events it raises. */
function setup(loadoutId: string, groundHeightM = 0) {
  const stores: CarriedStore[] = [...resolveLoadout(pickLoadout(spec, loadoutId)!, spec.stations!, weapons)];
  const events: StrikeEvent[] = [];
  const world = flatWorld(groundHeightM);
  const strike = new Strike({
    stores: () => stores,
    removeStore: (c) => { stores.splice(stores.indexOf(c), 1); },
    emit: (e) => events.push(e),
    groundAt: world.groundHeight,
    windAt: still,
    rng: new Rng(5),
  });
  strike.autoSelect();
  const player: StrikePlayer = { pos: { x: 0, y: 0, z: groundHeightM + 200 }, vel: { x: 0, y: 230, z: 0 }, q: attitudeFromEuler(0, 0, 0), omega: { x: 0, y: 0, z: 0 }, weightOnWheels: false };
  const run = (seconds: number, onStep?: (t: number) => void) => {
    for (let t = 0; t < seconds; t += 0.01) {
      player.pos.y += player.vel.y * 0.01;
      strike.step(0.01, player);
      onStep?.(t);
    }
  };
  return { strike, stores, events, player, run };
}

describe('the bomber switchboard', () => {
  it('refuses to release with the master arm safe, on the ground, or with nothing picked', () => {
    const a = setup('strike-full');
    a.strike.toggleMaster();
    expect(a.strike.pickle(a.player).message).toMatch(/SAFE/);
    const b = setup('strike-full');
    b.player.weightOnWheels = true;
    expect(b.strike.pickle(b.player).message).toMatch(/Weight on wheels/);
    const c = setup('sidewinders');
    expect(c.strike.pickle(c.player).message).toMatch(/No bomb selected/);
  });

  it('a bomb from a safe height bursts on the ground where the pipper said, and the burst is reported with its score', () => {
    const { strike, events, player, run } = setup('strike-full', 0);
    const world = flatWorld(0);
    // A bombing circle exactly where the pipper falls.
    player.pos.z = 600;
    const f = strike.ccip(player)!;
    const types = groundContent().types;
    strike.addGround([{ uid: 'circle-1', type: types.find((t) => t.id === 'circle')!, pos: { x: f.pos.x, y: f.pos.y + 30, z: 0 }, headingRad: 0, damage: 0, destroyed: false }]);
    strike.pickle(player);
    run(14);
    const burst = events.find((e) => e.kind === 'bombBurst') as Extract<StrikeEvent, { kind: 'bombBurst' }>;
    expect(burst).toBeTruthy();
    expect(burst.score).not.toBeNull();
    // The jet flew on while the bomb fell, so the bomb lands where the pipper said it would (it was computed at release).
    expect(Math.abs(burst.pos.y - f.pos.y - 0)).toBeLessThan(60);
    expect(burst.score!.distM).toBeLessThan(90);
    expect(world.groundHeight(0, 0)).toBe(0);
  });

  it('a Sea Eagle that sinks a ship is reported as a kill and one hit, and the next one as a hit on the wreck', () => {
    const { strike, events, player } = setup('strike-full');
    const eagle = weapons.get('sea-eagle')!;
    strike.addGround([{ uid: 'krivak', type: groundContent().types.find((t) => t.id === 'ship-krivak')!, pos: { x: 0, y: 9000, z: 0 }, headingRad: 0, damage: 0, destroyed: false }]);
    const log = new SortieLog('TSR-2', 'x', 'y', 1000);
    let shown = '';
    const quiet = new Proxy({}, { get: () => () => undefined });
    const strikeOnce = (): string => {
      strike.burstWarhead({ x: 0, y: 9000, z: 5 }, eagle.name, eagle.warhead!, true, player);
      for (const e of events.splice(0)) routeCombatEvent(e, { nowMs: 0, simState: { time: 1, pos: player.pos }, eng: { strike }, sound: quiet, hud: { flash: (t: string) => { shown = t; } }, sortieLog: log } as unknown as CombatEventRouterContext);
      return shown;
    };
    expect(strikeOnce()).toMatch(/Krivak.* destroyed/);
    expect(strikeOnce()).toMatch(/already sunk/);
    const done = log.finalize(1, 1000, 'manual', false);
    expect([done.playerNavalKills, done.weaponHits]).toEqual([1, 1]);
  });

  it('a ship under way moves once per step, at its own speed', () => {
    const { strike, player } = setup('strike-full');
    const at = (uid: string, id: string, speedMs?: number): GroundTarget => ({ uid, type: groundContent().types.find((t) => t.id === id)!, pos: { x: 0, y: 9000, z: 0 }, headingRad: 0, damage: 0, destroyed: false, speedMs });
    strike.addGround([at('kirov', 'ship-kirov'), at('boat', 'civ-trawler', 2.1)]);
    const war = new GroundWarSystem({ zones: [], routes: { north: [], south: [] }, hostilitiesOpen: true, seed: 1 });
    for (let i = 0; i < 100; i++) { strike.step(0.1, player); war.step(0.1, strike.ground, player.pos, () => 0); }
    expect(strike.ground.map((g) => Math.round(g.pos.y - 9000))).toEqual([120, 21]);
  });

  it('allied TSR-2 CAS drops physical BL755 bombs that fall ballistically and destroy a Soviet ground target', () => {
    const world = flatWorld(0);
    const sim = startAirborne(spec, world, { x: 0, y: -40_000, altitudeMslM: 1_500, headingRad: 0, speedMs: 240, fuelKg: 8_000 });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } },
      player: sim.state,
      playerSignatures: spec.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: spec.id,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 11,
    });
    const bmp = groundContent().types.find((t) => t.id === 'bmp-2')!;
    const target: GroundTarget = { uid: 'cas-tgt-1', type: bmp, pos: { x: 0, y: 8_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    eng.strike.addGround([target]);
    const casJet = eng.addTarget(
      targetDataFromAircraft(spec, 447, 'DAGGER 1'),
      { px: 0, py: 8_000, headingRad: 0, legM: 12_000, turnRadiusM: 4_000, z: 300, right: true },
      0,
      'blue',
      { casRole: 'fixed-wing' },
    );

    let casRelease: Extract<CombatEvent, { kind: 'aiCasAttack' }> | undefined;
    let bombsAtRelease = 0;
    let damageAtRelease = -1;
    const bursts: Array<Extract<CombatEvent, { kind: 'bombBurst' }>> = [];
    const duds: Array<Extract<CombatEvent, { kind: 'bombDud' }>> = [];
    const kills: Array<Extract<CombatEvent, { kind: 'groundKill' }>> = [];

    for (let i = 0; i < Math.round(45 / SIM_DT); i++) {
      eng.step(SIM_DT);
      for (const e of eng.events.splice(0)) {
        if (e.kind === 'aiCasAttack' && !casRelease) {
          casRelease = e;
          bombsAtRelease = eng.strike.bombs.length;
          damageAtRelease = target.damage;
        } else if (e.kind === 'bombBurst') bursts.push(e);
        else if (e.kind === 'bombDud') duds.push(e);
        else if (e.kind === 'groundKill') kills.push(e);
      }
      if (target.destroyed && eng.strike.bombs.length === 0) break;
    }

    expect(casRelease).toBeDefined();
    expect(casRelease!.physicalOrdnance).toBe(true);
    expect(casRelease!.damageAdded).toBe(0);
    expect(casRelease!.destroyedNow).toBe(false);
    expect(bombsAtRelease).toBeGreaterThanOrEqual(2);
    expect(damageAtRelease).toBe(0);
    expect(duds.length).toBe(0);
    expect(bursts.some((b) => b.byId === casJet.id)).toBe(true);
    expect(target.destroyed).toBe(true);
    expect(target.killedBy).toBe('allied');
    expect(kills.some((k) => k.uid === target.uid && k.byId === casJet.id)).toBe(true);
  });

  it('AI BANSHEE SEAD launches physical lofting BAe ALARM missiles that suppress or destroy Soviet radars', () => {
    const world = flatWorld(0);
    const sim = startAirborne(spec, world, { x: -40_000, y: -40_000, altitudeMslM: 1_500, headingRad: 0, speedMs: 240, fuelKg: 8_000 });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } },
      player: sim.state,
      playerSignatures: spec.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: spec.id,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 19,
    });
    eng.samDefense.enabled = true;
    const types = groundContent().types;
    const tel: GroundTarget = { uid: 'sead-tel', type: types.find((t) => t.id === 'sa-6-tel')!, pos: { x: 0, y: 40_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    const rdr: GroundTarget = { uid: 'sead-rdr', type: types.find((t) => t.id === 'sa-6-radar')!, pos: { x: 90, y: 40_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    eng.strike.addGround([tel, rdr]);

    const seadJet = eng.addTarget(
      targetDataFromAircraft(spec, 440, 'BANSHEE 1'),
      { px: 0, py: 0, headingRad: 0, legM: 40_000, turnRadiusM: 4_000, z: 320, right: true },
      20_000,
      'blue',
      { seadOrder: { targetPos: { x: 0, y: 40_000 }, homePos: { x: -40_000, y: -40_000 }, alarms: 2, cruiseMs: 235, ingressAglM: 320 } },
    );

    let alarmLaunched = false;
    let instantDamageAtLaunch = -1;
    let seadBursts = false;
    let seadKilledAllied = false;
    let everSuppressed = false;

    for (let i = 0; i < Math.round(95 / SIM_DT); i++) {
      eng.step(SIM_DT);
      if (!alarmLaunched && eng.missiles.some((m) => m.weapon.id === 'alarm' && m.shooterId === seadJet.id)) {
        alarmLaunched = true;
        instantDamageAtLaunch = rdr.damage + tel.damage;
      }
      for (const e of eng.events.splice(0)) {
        if (e.kind === 'bombBurst' && e.byId === seadJet.id) seadBursts = true;
        if (e.kind === 'groundKill' && e.byId === seadJet.id) seadKilledAllied = true;
      }
      const suppressed = eng.samDefense.isSuppressed(tel.uid, eng.time) || eng.samDefense.isSuppressed(rdr.uid, eng.time);
      if (suppressed) everSuppressed = true;
      if (alarmLaunched && everSuppressed && (rdr.destroyed || tel.destroyed || seadBursts)) break;
    }

    expect(alarmLaunched).toBe(true);
    expect(instantDamageAtLaunch).toBe(0);
    expect(everSuppressed || seadBursts || rdr.destroyed || tel.destroyed).toBe(true);
    if (rdr.destroyed) expect(rdr.killedBy).toBe('allied');
    if (tel.destroyed) expect(tel.killedBy).toBe('allied');
    if (seadKilledAllied) expect(rdr.destroyed || tel.destroyed).toBe(true);
  });

  it('Soviet Su-25 CAS fires physical ballistic S-8 rockets and 30mm shells to destroy NATO ground units', () => {
    const world = flatWorld(0);
    const sim = startAirborne(spec, world, { x: 0, y: -40_000, altitudeMslM: 1_500, headingRad: 0, speedMs: 240, fuelKg: 8_000 });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } },
      player: sim.state,
      playerSignatures: spec.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: spec.id,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 23,
    });
    const lavType = groundContent().types.find((t) => t.id === 'lav-25')!;
    const natoUnit: GroundTarget = { uid: 'cas-nato-1', type: lavType, pos: { x: 0, y: 8_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    eng.strike.addGround([natoUnit]);
    const su25 = aircraftById('su-25');
    const frogfoot = eng.addTarget(
      targetDataFromAircraft(su25, 300, 'FROGFOOT 1'),
      { px: 0, py: 8_000, headingRad: 0, legM: 12_000, turnRadiusM: 4_000, z: 520, right: true },
      0,
      'red',
      { casRole: 'fixed-wing' },
    );

    let casEvent: Extract<CombatEvent, { kind: 'aiCasAttack' }> | undefined;
    let sawPhysicalShells = false;
    let damageAtAnnouncement = -1;

    for (let i = 0; i < Math.round(55 / SIM_DT); i++) {
      eng.step(SIM_DT);
      if (eng.shells.some((sh) => sh.by === frogfoot.id && (Boolean(sh.rocketWarhead) || Boolean(sh.groundDmg)))) {
        sawPhysicalShells = true;
      }
      for (const e of eng.events.splice(0)) {
        if (e.kind === 'aiCasAttack' && !casEvent) {
          casEvent = e;
          damageAtAnnouncement = natoUnit.damage;
        }
      }
      if (natoUnit.destroyed && eng.shells.length === 0) break;
    }

    expect(casEvent).toBeDefined();
    expect(casEvent!.physicalOrdnance).toBe(true);
    expect(casEvent!.damageAdded).toBe(0);
    expect(damageAtAnnouncement).toBe(0);
    expect(sawPhysicalShells).toBe(true);
    expect(natoUnit.damage).toBeGreaterThan(0);
    if (natoUnit.destroyed) expect(natoUnit.killedBy).toBe('soviet');
  });

  it('CAS is sensor-gated when bounced by fighters and aborts passes on heavy damage', () => {
    const world = flatWorld(0);
    const su25 = aircraftById('su-25');
    const f15 = aircraftById('f-15c');
    const lavType = groundContent().types.find((t) => t.id === 'lav-25')!;

    const makeScenario = (sunZ: number) => {
      const sim = startAirborne(spec, world, { x: 0, y: -60_000, altitudeMslM: 1_500, headingRad: 0, speedMs: 240, fuelKg: 8_000 });
      const eng = new Engagement({
        env: { los: null, air: null, sunDir: { x: 0, y: 0.5, z: sunZ } },
        player: sim.state,
        playerSignatures: spec.signatures ?? null,
        playerStoresRcsM2: 0,
        stores: [],
        groundAt: () => 0,
        playerAircraftId: spec.id,
        hostileWeapons: weapons,
        hostilitiesOpen: true,
        seed: 31,
      });
      eng.strike.addGround([{ uid: 'cas-nato', type: lavType, pos: { x: 0, y: 12_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false }]);
      const cas = eng.addTarget(
        targetDataFromAircraft(su25, 300, 'FROGFOOT 1', fitFor(su25.countermeasures, 'su-25')),
        { px: 0, py: 4_000, headingRad: 0, legM: 12_000, turnRadiusM: 4_000, z: 520, right: true },
        6_000,
        'red',
        { casRole: 'fixed-wing' },
      );
      const eagle = eng.addTarget(
        targetDataFromAircraft(f15, 420, 'EAGLE 1'),
        { px: 4_500, py: 4_000, headingRad: -Math.PI / 2, legM: 24_000, turnRadiusM: 4_000, z: 1_400, right: true },
        12_000,
        'blue',
      );
      return { eng, cas, eagle };
    };

    // Daylight close fighter bounce -> Su-25 enters evade and deploys flares
    const day = makeScenario(0.5);
    let evadedByDay = false;
    let flareDeployed = false;
    for (let i = 0; i < Math.round(6 / SIM_DT); i++) {
      day.eng.step(SIM_DT);
      if (day.cas.cas?.phase === 'evade') evadedByDay = true;
      if (day.eng.b.decoys.some((d) => d.kind === 'flare')) flareDeployed = true;
      if (evadedByDay && flareDeployed) break;
    }
    expect(evadedByDay).toBe(true);
    expect(flareDeployed).toBe(true);

    // Darkness with attacker radar off -> Su-25 does not omnisciently evade at ~4-6 km
    const night = makeScenario(-0.5);
    night.eagle.fighterAi = null;
    night.eagle.fighterRole = true;
    for (let i = 0; i < Math.round(3 / SIM_DT); i++) {
      night.eng.step(SIM_DT);
    }
    expect(night.cas.cas?.phase).not.toBe('evade');

    // Heavy damage (>= 35% HP lost across fuselage/fuel/one engine without crippling wings or both engines) aborts remaining CAS passes
    const dmgCase = makeScenario(0.5);
    dmgCase.eagle.fighterAi = null;
    dmgCase.eagle.fighterRole = false;
    const casIdx = dmgCase.eng.targets.indexOf(dmgCase.cas);
    for (const partId of ['cockpit', 'fuselage-fwd', 'fuselage-aft', 'tank-main', 'engine-1']) {
      const ps = dmgCase.cas.damage!.parts[partId]!;
      dmgCase.eng.hitTargetPart(casIdx, partId, ps.maxHp * 0.85, false, false, dmgCase.eagle.id);
    }
    dmgCase.eng.step(SIM_DT);
    expect(dmgCase.cas.cas?.passesLeft).toBe(0);
    expect(dmgCase.cas.cas?.phase === 'egress' || dmgCase.cas.cas?.phase === 'evade').toBe(true);
  });

  it('Wild Weasel BANSHEE reacts to SAM lock with ALARM + ECM and Backfire goes supersonic when bounced', () => {
    const world = flatWorld(0);
    const sim = startAirborne(spec, world, { x: -60_000, y: -60_000, altitudeMslM: 1_500, headingRad: 0, speedMs: 240, fuelKg: 8_000 });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0.4, y: 0.4, z: 0.6 } },
      player: sim.state,
      playerSignatures: spec.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: spec.id,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 41,
    });
    eng.samDefense.enabled = true;
    const types = groundContent().types;
    const tel: GroundTarget = { uid: 'ww-tel', type: types.find((t) => t.id === 'sa-6-tel')!, pos: { x: 0, y: 34_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    const rdr: GroundTarget = { uid: 'ww-rdr', type: types.find((t) => t.id === 'sa-6-radar')!, pos: { x: 80, y: 34_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false };
    eng.strike.addGround([tel, rdr]);

    const banshee = eng.addTarget(
      targetDataFromAircraft(spec, 440, 'BANSHEE 1'),
      { px: 0, py: 0, headingRad: 0, legM: 20_000, turnRadiusM: 4_000, z: 320, right: true },
      10_000,
      'blue',
      { seadOrder: { targetPos: { x: 0, y: 90_000 }, homePos: { x: -50_000, y: 0 }, alarms: 2, cruiseMs: 235, ingressAglM: 320 } },
    );

    // Force an active SAM lock on BANSHEE 1 while target corridor (90 km) is still well beyond 46 km
    eng.step(SIM_DT);
    const siteSt = eng.samDefense.sites.get(tel.uid);
    expect(siteSt).toBeDefined();
    siteSt!.locking = true;
    siteSt!.lockedTargetId = banshee.id;

    let spikedAlarm = false;
    let sawEcm = false;
    for (let i = 0; i < Math.round(5 / SIM_DT); i++) {
      siteSt!.locking = true;
      siteSt!.lockedTargetId = banshee.id;
      eng.step(SIM_DT);
      if (eng.missiles.some((m) => m.weapon.id === 'alarm' && m.shooterId === banshee.id)) spikedAlarm = true;
      if ((banshee.entity.ecmDb ?? 0) > 0) sawEcm = true;
      if (spikedAlarm && sawEcm) break;
    }
    expect(banshee.sead?.phase).toBe('engage');
    expect(spikedAlarm).toBe(true);
    expect(sawEcm).toBe(true);

    // Tu-22M3 Backfire bounced by a NATO F-15C inside 15 km lights afterburners and escapes east
    const f15 = aircraftById('f-15c');
    const tu22 = aircraftById('tu-22m3');
    const backfire = eng.addTarget(
      targetDataFromAircraft(tu22, 380, 'BACKFIRE 1'),
      { px: 20_000, py: -20_000, headingRad: 0, legM: 40_000, turnRadiusM: 8_000, z: 7_400, right: true },
      20_000,
      'red',
    );
    const eagle = eng.addTarget(
      targetDataFromAircraft(f15, 420, 'EAGLE 1'),
      { px: 10_000, py: -20_000, headingRad: Math.PI / 2, legM: 24_000, turnRadiusM: 4_000, z: 7_400, right: true },
      12_000,
      'blue',
    );
    eagle.fighterAi = null;
    eagle.fighterRole = true;
    const initialSpd = Math.hypot(backfire.entity.vel.x, backfire.entity.vel.y);
    for (let i = 0; i < Math.round(8 / SIM_DT); i++) {
      eng.step(SIM_DT);
    }
    const finalSpd = Math.hypot(backfire.entity.vel.x, backfire.entity.vel.y);
    expect(backfire.entity.engine.reheat).toBeGreaterThanOrEqual(0.8);
    expect(backfire.entity.vel.x).toBeGreaterThan(0);
    expect(finalSpd).toBeGreaterThan(initialSpd * 1.15);
  });

  it('AI CAS tracks real store stocks and Winchester CAS/SEAD flights hand off to friendly runway arrival', () => {
    const world = flatWorld(0);
    const sim = startAirborne(spec, world, { x: -40_000, y: 0, altitudeMslM: 1_500, headingRad: 0, speedMs: 240, fuelKg: 8_000 });
    const eng = new Engagement({
      env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } },
      player: sim.state,
      playerSignatures: spec.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: spec.id,
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 53,
      runways: [
        {
          airfieldId: 'BIEG',
          name: 'Egilsstadir',
          faction: 'soviet',
          operational: true,
          runway: { id: '04/22', widthM: 45, ends: [{ id: '04', xM: 60_000, yM: 0, elevationM: 0 }, { id: '22', xM: 62_500, yM: 0, elevationM: 0 }] },
        },
        {
          airfieldId: 'BIKF',
          name: 'Keflavik',
          faction: 'nato',
          operational: true,
          runway: { id: '11/29', widthM: 60, ends: [{ id: '11', xM: -50_000, yM: 0, elevationM: 0 }, { id: '29', xM: -47_000, yM: 0, elevationM: 0 }] },
        },
      ],
    });
    const lavType = groundContent().types.find((t) => t.id === 'lav-25')!;
    eng.strike.addGround([{ uid: 'rtb-nato-1', type: lavType, pos: { x: 0, y: 8_000, z: 0 }, headingRad: 0, damage: 0, destroyed: false }]);

    const su25 = aircraftById('su-25');
    const frogfoot = eng.addTarget(
      targetDataFromAircraft(su25, 300, 'FROGFOOT 1'),
      { px: 0, py: 8_000, headingRad: 0, legM: 12_000, turnRadiusM: 4_000, z: 520, right: true },
      0,
      'red',
      { casRole: 'fixed-wing', rtbAirfieldId: 'BIEG' },
    );
    // Custom reduced payload: 2 rockets only, zero cannon rounds -> Winchester immediately after firing 2 rockets
    frogfoot.cas!.rocketsLeft = 2;
    frogfoot.cas!.cannonRoundsLeft = 0;

    const banshee = eng.addTarget(
      targetDataFromAircraft(spec, 440, 'BANSHEE 1'),
      { px: 0, py: 0, headingRad: -Math.PI / 2, legM: 20_000, turnRadiusM: 4_000, z: 320, right: true },
      0,
      'blue',
      {
        rtbAirfieldId: 'BIKF',
        seadOrder: { targetPos: { x: 60_000, y: 0 }, homePos: { x: -48_500, y: 0 }, alarms: 0, cruiseMs: 235, ingressAglM: 320 },
      },
    );
    eng.moveTo(banshee, { x: -35_000, y: 0, z: 320 });
    banshee.sead!.phase = 'egress';

    let rocketsFired = 0;
    let cannonFired = 0;
    const seenShells = new Set<object>();
    for (let i = 0; i < Math.round(65 / SIM_DT); i++) {
      eng.step(SIM_DT);
      for (const sh of eng.shells) {
        if (sh.by === frogfoot.id && !seenShells.has(sh)) {
          seenShells.add(sh);
          if (sh.rocketWarhead) rocketsFired++;
          else if (sh.groundDmg) cannonFired++;
        }
      }
      if (frogfoot.cas?.rtbHandedOff && banshee.sead?.rtbHandedOff) break;
    }

    expect(rocketsFired).toBe(2);
    expect(cannonFired).toBe(0);
    expect(frogfoot.cas?.rocketsLeft).toBe(0);
    expect(frogfoot.cas?.passesLeft).toBe(0);
    expect(frogfoot.cas?.rtbHandedOff).toBe(true);
    expect(frogfoot.baseTraffic?.initialMode).toBe('arrival');
    expect(frogfoot.baseTraffic?.ref.airfieldId).toBe('BIEG');

    expect(banshee.sead?.rtbHandedOff).toBe(true);
    expect(banshee.baseTraffic?.initialMode).toBe('arrival');
    expect(banshee.baseTraffic?.ref.airfieldId).toBe('BIKF');
  });
});
