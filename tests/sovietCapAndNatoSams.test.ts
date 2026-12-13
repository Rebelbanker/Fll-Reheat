import { describe, expect, it } from 'vitest';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  computeSovietCapZones, createCampaignAtStage, generateMissions, newCampaign,
  resolveCampaignTurn, spawnCampaignWorldTargets,
} from '../src/campaign/engine';
import {
  Engagement, SIM_DT, buildCampaignAirTraffic, flatWorld, neutralInput, startAirborne,
  targetDataFromAircraft, trimThrottle,
  type BattleEnvironment,
} from '../src/sim';

const FLAT_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

describe('Progressive Soviet CAP Ring & Western NATO Airfield SAM Defences', () => {
  const tsr2 = aircraftById('tsr2');
  const weapons = weaponLibrary();
  const world = flatWorld();
  const groundTypes = groundContent().types;

  it('1. At campaign start and early amphibious phase, Soviet CAP is ONLY tight Yak-38M over Kiev & the task force', () => {
    // Turn 1 Peacetime offshore shadowing
    const t1 = newCampaign('normal', 1986);
    const z1 = computeSovietCapZones(t1);
    expect(z1.length).toBe(1);
    expect(z1[0]!.tier).toBe('carrier');
    expect(z1[0]!.aircraftLabel).toContain('Yak-38');
    expect(z1[0]!.radiusM).toBeLessThanOrEqual(30_000); // Tight ~15 NM right over carrier!
    const kpug1 = t1.taskForces.find((t) => t.role === 'carrier')!;
    expect(Math.hypot(z1[0]!.x - kpug1.x, z1[0]!.y - kpug1.y)).toBeLessThan(5_000);

    // Turn 2 Hot breach (Egilsstaðir just 'seized' — VTA only, no land fighters yet!)
    const t2 = resolveCampaignTurn(t1, {
      missionId: 't1-recon',
      kind: 'RECON',
      destroyedUids: [],
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });
    const z2 = computeSovietCapZones(t2);
    expect(z2.length).toBe(1);
    expect(z2[0]!.tier).toBe('carrier');
    expect(z2[0]!.radiusM).toBeLessThanOrEqual(35_000); // Tight ~18 NM over Kiev & anchored naval task force!

    // 3D Yak-38M spawns hug the carrier/task force tightly (no wandering inland!)
    const kpug2 = t2.taskForces.find((t) => t.role === 'carrier')!;
    const flights2 = buildCampaignAirTraffic({
      phase: t2.phase,
      turn: t2.turn,
      hostilitiesOpen: true,
      objectivePos: { x: kpug2.x, y: kpug2.y },
      eastContested: true,
      kievAlive: true,
      fleetPos: { x: kpug2.x, y: kpug2.y },
      sovietAirheadPos: { x: 381_899, y: 169_465 },
      sovietAirheadStage: 'seized',
      sovietCapZones: z2,
      aircraftLookup: (id) => { try { return aircraftById(id); } catch { return undefined; } },
    });
    const forgers = flights2.filter((f) => f.data.id === 'yak-38');
    expect(forgers.length).toBe(2);
    expect(forgers[0]!.track.legM).toBeLessThanOrEqual(14_000);
    expect(Math.hypot(forgers[0]!.track.px - z2[0]!.x, forgers[0]!.track.py - z2[0]!.y)).toBeLessThan(6_000);
    // No MiG-23/MiG-29/Su-27 yet!
    expect(flights2.some((f) => f.data.id === 'mig-23mld' || f.data.id === 'mig-29' || f.data.id === 'su-27s')).toBe(false);
  });

  it('2. Soviet CAP ring expands and shifts forward safely as airheads & fronts advance, always respecting live Western NATO I-HAWK belts, and shrinks when airheads are cratered', () => {
    // Stage 'supplying' (MiG-23MLD Ferry CAP)
    const cSupply = createCampaignAtStage('stage-2-hot-bieg', 'normal', 77);
    const biegSupply = cSupply.airfields.find((a) => a.id === 'BIEG')!;
    biegSupply.airheadStage = 'supplying';
    cSupply.sovietAir['mig-23mld'].available = 4;
    const zSupply = computeSovietCapZones(cSupply);
    expect(zSupply.some((z) => z.tier === 'carrier')).toBe(true);
    expect(zSupply.some((z) => z.tier === 'ferry')).toBe(true);
    expect(zSupply.some((z) => z.tier === 'forward')).toBe(false);

    // Stage 'fighter-ops' early front (10%) vs advanced front (60%) — CAP moves progressively westward!
    const cEarly = createCampaignAtStage('stage-3-beachhead', 'normal', 77);
    const biegEarly = cEarly.airfields.find((a) => a.id === 'BIEG')!;
    biegEarly.owner = 'soviet'; biegEarly.operational = true; biegEarly.airheadStage = 'fighter-ops';
    for (const f of cEarly.fronts) { f.active = true; f.progressPct = 10; }
    const zEarly = computeSovietCapZones(cEarly);
    const fwdEarly = zEarly.find((z) => z.tier === 'forward')!;
    expect(fwdEarly).toBeDefined();

    const cLate = createCampaignAtStage('stage-3-beachhead', 'normal', 77);
    const biegLate = cLate.airfields.find((a) => a.id === 'BIEG')!;
    biegLate.owner = 'soviet'; biegLate.operational = true; biegLate.airheadStage = 'fighter-ops';
    for (const f of cLate.fronts) { f.active = true; f.progressPct = 60; }
    const zLate = computeSovietCapZones(cLate);
    const fwdLate = zLate.find((z) => z.tier === 'forward')!;
    expect(fwdLate).toBeDefined();
    // Forward CAP ring shifted measurably west as the Soviet front moved inland!
    expect(fwdLate.x).toBeLessThan(fwdEarly.x - 30_000);
    expect(fwdLate.radiusM).toBeGreaterThan(fwdEarly.radiusM);

    // Even at extreme front advance (92%), Soviet CAP orbits stay safely clear of live Reykjavík/Keflavík MIM-23 I-HAWK SAM rings!
    const cExtreme = createCampaignAtStage('stage-4-akureyri', 'normal', 77);
    for (const f of cExtreme.fronts) { f.active = true; f.progressPct = 92; }
    const zExtreme = computeSovietCapZones(cExtreme);
    const natoHawks = cExtreme.formations.filter(
      (fm) => fm.faction === 'nato' && fm.kind === 'sam-battery' && fm.units.some((u) => !u.destroyed && u.typeId === 'ihawk-launcher'),
    );
    expect(natoHawks.length).toBeGreaterThanOrEqual(3); // BIKF, BIRK, BIIS!
    for (const cap of zExtreme.filter((z) => z.tier !== 'carrier')) {
      for (const hawk of natoHawks) {
        expect(Math.hypot(cap.x - hawk.x, cap.y - hawk.y)).toBeGreaterThanOrEqual(55_000);
      }
    }

    // Cratering BIEG & BIHN + sinking Kiev removes all Soviet CAP rings!
    for (const af of cLate.airfields) {
      if (af.owner === 'soviet') { af.operational = false; af.airheadStage = 'cratered'; }
    }
    const kpug = cLate.taskForces.find((t) => t.role === 'carrier')!;
    for (const s of kpug.ships) if (s.typeId === 'ship-kiev') s.destroyed = true;
    expect(computeSovietCapZones(cLate).length).toBe(0);
  });

  it('3. Deploys NATO MIM-23 I-HAWK, Rapier & M163 VADS around Western airfields (never tasked as player SEAD targets) and actively shoots down intruding Soviet bombers', () => {
    const c = createCampaignAtStage('stage-2-hot-bieg', 'normal', 42);
    const natoSams = c.formations.filter((f) => f.faction === 'nato' && f.kind === 'sam-battery');
    const coveredAirfields = new Set(natoSams.map((f) => f.airfieldId));
    expect(coveredAirfields.has('BIKF')).toBe(true);
    expect(coveredAirfields.has('BIRK')).toBe(true);
    expect(coveredAirfields.has('BIIS')).toBe(true);
    expect(coveredAirfields.has('BIAR')).toBe(true);

    // Keflavík & Reykjavík have MIM-23B I-HAWK + AN/MPQ-50 Radar + Rapier + M163 VADS
    const bikfSam = natoSams.find((f) => f.airfieldId === 'BIKF')!;
    expect(bikfSam.units.some((u) => u.typeId === 'ihawk-launcher')).toBe(true);
    expect(bikfSam.units.some((u) => u.typeId === 'ihawk-radar')).toBe(true);
    expect(bikfSam.units.some((u) => u.typeId === 'rapier-launcher')).toBe(true);
    expect(bikfSam.units.some((u) => u.typeId === 'm163-vads')).toBe(true);

    // NATO SAMs are NEVER offered as player SEAD missions!
    const missions = generateMissions(c);
    expect(missions.some((m) => natoSams.some((ns) => m.focusId === ns.id))).toBe(false);

    // Spawn campaign world targets and verify live Keflavík MIM-23B I-HAWK locks & shoots down an intruding Soviet Tu-22M3 Backfire
    // while NEVER locking or warning the friendly TSR-2 player right beside it!
    const worldUnits = spawnCampaignWorldTargets(c, () => 0, groundTypes);
    const bikfHawkUnits = worldUnits.filter((g) => g.uid.startsWith('nato-bikf-'));
    expect(bikfHawkUnits.length).toBeGreaterThanOrEqual(6);
    expect(bikfHawkUnits.every((g) => g.type.faction === 'nato')).toBe(true);

    const opts = { x: 2_000, y: 2_000, altitudeMslM: 2_500, headingRad: Math.PI / 2, speedMs: 250, fuelKg: 7000 };
    const thr = trimThrottle(tsr2, world, opts);
    const sim = startAirborne(tsr2, world, { ...opts, throttle: thr });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: sim.state,
      playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: 0,
      stores: [],
      groundAt: () => 0,
      playerAircraftId: 'tsr2',
      hostileWeapons: weapons,
      hostilitiesOpen: true,
      seed: 99,
    });
    eng.samDefense.enabled = true;
    eng.samDefense.holdFire = false;
    eng.strike.addGround(bikfHawkUnits);

    // Add a Soviet Tu-22M3 Backfire bomber intruding 14 km east of Keflavík at 3,500 m (well inside 40 km I-HAWK ring!)
    const backfire = eng.addTarget(
      targetDataFromAircraft(aircraftById('tu-22m3'), 340, 'BACKFIRE 1'),
      { px: 19_000, py: -5_500, headingRad: -Math.PI / 2, legM: 40_000, turnRadiusM: 5_000, z: 3_500, right: true },
      18_000,
      'red',
    );

    let hawkLaunched = false;
    let playerRwrSawNatoSam = false;
    for (let i = 0; i < Math.round(45 / SIM_DT); i++) {
      sim.step({ ...neutralInput(), throttle: thr, gearDown: false, flapSetting: 0, assist: true });
      eng.syncPlayer(sim.state, 0);
      eng.step(SIM_DT);
      if (eng.samDefense.friendlyMissiles.length > 0) hawkLaunched = true;
      if (eng.rwr.threats.some((th) => th.id.startsWith('nato-'))) playerRwrSawNatoSam = true;
      if (backfire.down || backfire.fall || backfire.damage?.destroyed) break;
    }

    expect(hawkLaunched).toBe(true);
    expect(playerRwrSawNatoSam).toBe(false);
    // Friendly player untouched, hostile Soviet Backfire shot down by Keflavík MIM-23B I-HAWK!
    expect(eng.samDefense.missiles.length).toBe(0);
    expect(Boolean(backfire.down || backfire.fall || backfire.damage?.destroyed)).toBe(true);
  });
});
