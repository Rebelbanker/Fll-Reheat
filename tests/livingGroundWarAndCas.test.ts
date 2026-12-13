import { describe, expect, it } from 'vitest';
import { collectCampaignSortieReport } from '../src/app/debriefCollector';
import { aircraftById } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import {
  NORTH_ROUTE,
  SOUTH_ROUTE,
  computeFrontAdvanceRate,
  createCampaignAtStage,
  ensureCampaignAccounting,
  ensureSovietSupplyConvoys,
  frontPosition,
  newCampaign,
  resolveCampaignTurn,
  spawnCampaignWorldTargets,
  spawnNatoReliefFormations,
  type SortieReport,
} from '../src/campaign/engine';
import {
  Engagement,
  GroundWarSystem,
  Rng,
  SIM_DT,
  buildCampaignAirTraffic,
  createAiCasState,
  flatWorld,
  loadoutEffect,
  routeAdvanceBearing,
  routeProgressFraction,
  startAirborne,
  stepAiCas,
  targetDataFromAircraft,
  type BattleEnvironment,
  type CombatEvent,
} from '../src/sim';

const FLAT_ENV: BattleEnvironment = {
  los: null,
  air: null,
  sunDir: { x: 0.4, y: 0.5, z: 0.75 },
};

const flatSeaAt = (_x: number, _y: number): number => 0;
const flatLandAt = (_x: number, _y: number): number => 15;

function makeEmptyReport(destroyedUids: string[] = []): SortieReport {
  return {
    missionId: 'test-sortie',
    kind: 'GROUND-ATTACK',
    destroyedUids,
    reconConfirmed: false,
    playerCrashed: false,
    landedAtAirfield: 'BIKF',
    airKills: 0,
  };
}

describe('Phase 4 — Living Ground War, Shuttles, Relief Defense & Active AI CAS', () => {
  const groundTypes = groundContent().types;
  const weapons = weaponLibrary();
  const flatGroundWorld = flatWorld(0);

  it('enforces ADR-011 pre-relief and spawns persistent east-facing NATO blocking companies post-relief', () => {
    const pre = newCampaign('normal', 101);
    expect(pre.natoReliefArrived).toBe(false);
    expect(pre.formations.some((f) => f.id.startsWith('nato-relief-'))).toBe(false);

    // Explicitly calling spawnNatoReliefFormations before relief must be a no-op
    spawnNatoReliefFormations(pre, false);
    expect(pre.formations.some((f) => f.id.startsWith('nato-relief-'))).toBe(false);

    // Advance past T+48h relief trigger via turn resolution (+3h -> 50 >= 48)
    let post = createCampaignAtStage('stage-4-akureyri', 'normal', 102);
    expect(post.natoReliefArrived).toBe(false);
    post.elapsedHours = 47;
    post.natoReliefEtaHour = 48;
    post = resolveCampaignTurn(post, makeEmptyReport());

    expect(post.natoReliefArrived).toBe(true);
    const northScreen = post.formations.find((f) => f.id === 'nato-relief-north');
    const southScreen = post.formations.find((f) => f.id === 'nato-relief-south');
    expect(northScreen).toBeDefined();
    expect(southScreen).toBeDefined();
    expect(northScreen?.faction).toBe('nato');
    expect(southScreen?.faction).toBe('nato');
    expect(northScreen?.units.filter((u) => !u.destroyed).length).toBeGreaterThan(0);

    // World targets spawn ahead of Soviet fronts facing opposite Soviet Route 1 advance bearing
    const spawned = spawnCampaignWorldTargets(post, flatLandAt, groundTypes);
    const natoIds = new Set(northScreen!.units.map((u) => u.uid));
    const natoUnits = spawned.filter((g) => natoIds.has(g.uid) && g.type.faction === 'nato');
    expect(natoUnits.length).toBeGreaterThan(0);
    const routeDir = routeAdvanceBearing(northScreen!.x, northScreen!.y, NORTH_ROUTE);
    expect(natoUnits.every((u) => Math.cos(u.headingRad - routeDir.headingRad) < -0.95)).toBe(true);

    const northFront = post.fronts.find((f) => f.id === 'north')!;
    const frontPos = frontPosition(northFront);
    const avgDist = natoUnits.reduce((s, u) => s + Math.hypot(u.pos.x - frontPos.x, u.pos.y - frontPos.y), 0) / natoUnits.length;
    expect(avgDist).toBeLessThan(15_000);

    // Persistent attrition on NATO relief formation updates front.natoStrength
    const prevNatoStr = northFront.natoStrength;
    const keepCount = Math.max(1, Math.floor(northScreen!.units.length * 0.25));
    for (let i = keepCount; i < northScreen!.units.length; i++) {
      northScreen!.units[i]!.destroyed = true;
    }
    post = resolveCampaignTurn(post, makeEmptyReport());
    expect(post.fronts.find((f) => f.id === 'north')!.natoStrength).toBeLessThan(prevNatoStr);
  });

  it('halts Soviet columns inside 3,200 m of NATO armor and resolves unit-vs-unit direct/artillery fire & Tucha smoke', () => {
    const c = createCampaignAtStage('stage-5-last-stand', 'normal', 202);
    c.natoReliefArrived = true;
    ensureCampaignAccounting(c);

    const sovCol = c.formations.find((f) => f.faction === 'soviet' && f.kind === 'armour-column' && f.frontId === 'north');
    const natoCol = c.formations.find((f) => f.id === 'nato-relief-north');
    expect(sovCol).toBeDefined();
    expect(natoCol).toBeDefined();

    // Ensure NATO company sits ~1,500 m west of Soviet column
    natoCol!.x = sovCol!.x - 1_500;
    natoCol!.y = sovCol!.y;
    const groundTargets = spawnCampaignWorldTargets(c, flatLandAt, groundTypes);
    const sovIds = new Set(sovCol!.units.map((u) => u.uid));
    const natoIds = new Set(natoCol!.units.map((u) => u.uid));
    const sovUnits = groundTargets.filter((g) => sovIds.has(g.uid));
    const natoUnits = groundTargets.filter((g) => natoIds.has(g.uid));
    expect(sovUnits.length).toBeGreaterThan(0);
    expect(natoUnits.length).toBeGreaterThan(0);

    // Pull opposing pairs within ~1,650 m so direct fire, Tucha smoke, and artillery engage cleanly
    const anchor = { ...sovUnits[0]!.pos };
    for (let i = 0; i < natoUnits.length; i++) {
      natoUnits[i]!.pos.x = anchor.x - 1_650 - (i % 3) * 80;
      natoUnits[i]!.pos.y = anchor.y + (Math.floor(i / 3) - 1) * 70;
      natoUnits[i]!.pos.z = 15;
    }
    const sovStartPos = sovUnits.map((u) => ({ x: u.pos.x, y: u.pos.y }));

    const war = new GroundWarSystem({
      zones: [],
      routes: { north: NORTH_ROUTE, south: SOUTH_ROUTE },
      hostilitiesOpen: true,
      seed: 44,
    });

    let sawTracers = false;
    let sawMuzzleFlash = false;
    let sawKillEvent = false;
    for (let step = 0; step < 900; step++) {
      war.step(0.1, groundTargets, anchor, flatLandAt);
      if (war.tracers.length > 0) sawTracers = true;
      if (war.bursts.some((b) => b.kind === 'muzzle-flash')) sawMuzzleFlash = true;
      const evts = war.drainEvents();
      if (evts.some((e) => e.kind === 'groundBattleKill')) sawKillEvent = true;
    }

    // Halted under 3,200 m frontline engagement (no march progress while NATO screen holds)
    expect(
      sovUnits.every((u, idx) => u.destroyed || Math.hypot(u.pos.x - sovStartPos[idx]!.x, u.pos.y - sovStartPos[idx]!.y) < 1),
    ).toBe(true);
    expect(sawTracers).toBe(true);
    expect(sawMuzzleFlash).toBe(true);
    // Smoke deployed on defending armoured vehicles and real persistent damage/kills dealt
    expect(
      groundTargets.some(
        (g) => (g.smokeRemainingS ?? 0) > 0 || g.smokeCharges === 0,
      ),
    ).toBe(true);
    expect(groundTargets.some((g) => g.destroyed || g.damage > 0.15)).toBe(true);
    expect(sawKillEvent).toBe(true);
  });

  it('spawns Route 1 Soviet logistics shuttles, oscillates along dry Route 1, and applies -20% advance + 6h reconstitution on wipeout', () => {
    let c = createCampaignAtStage('stage-3-beachhead', 'normal', 303);
    const southFront = c.fronts.find((f) => f.id === 'south')!;
    southFront.progressPct = 18;
    ensureSovietSupplyConvoys(c);

    const convoy = c.formations.find((f) => f.id === 'sov-supply-south');
    expect(convoy).toBeDefined();
    expect(convoy?.kind).toBe('logistics');
    expect(convoy?.units.filter((u) => !u.destroyed).length).toBeGreaterThan(0);

    // Baseline un-interdicted rate vs interdicted rate
    const baseRate = computeFrontAdvanceRate(c, southFront);
    expect(baseRate.factors).not.toContain('supply-interdicted');

    // Spawn world targets and check oscillating supplyShuttle movement
    const targets = spawnCampaignWorldTargets(c, flatLandAt, groundTypes);
    const convoyIds = new Set(convoy!.units.map((u) => u.uid));
    const trucks = targets.filter((g) => convoyIds.has(g.uid));
    expect(trucks.length).toBeGreaterThan(0);
    expect(trucks.every((t) => Boolean(t.supplyShuttle))).toBe(true);

    const startPositions = trucks.map((t) => ({ x: t.pos.x, y: t.pos.y, dir: t.supplyShuttle!.direction }));
    const war = new GroundWarSystem({
      zones: [],
      routes: {
        north: [{ name: 'N1', x: 200_000, y: 120_000 }, { name: 'N2', x: 180_000, y: 120_000 }],
        south: SOUTH_ROUTE,
      },
      hostilitiesOpen: true,
      seed: 55,
    });

    for (let i = 0; i < 600; i++) {
      war.step(0.1, trucks, trucks[0]!.pos, flatLandAt);
    }

    const moved = trucks.some((t, idx) => Math.hypot(t.pos.x - startPositions[idx]!.x, t.pos.y - startPositions[idx]!.y) > 250);
    expect(moved).toBe(true);

    // Verify corridor reversal when reaching maxPct boundary along Route 1
    const lead = trucks[0]!;
    const curPct = routeProgressFraction(lead.pos.x, lead.pos.y, SOUTH_ROUTE) * 100;
    for (const u of trucks) {
      u.supplyShuttle!.minPct = Math.max(0.5, curPct - 1);
      u.supplyShuttle!.maxPct = curPct + 0.08;
      u.supplyShuttle!.direction = 1;
      u.supplyShuttle!.waitRemainingS = 0;
    }
    let sawReversal = false;
    for (let i = 0; i < 1200; i++) {
      war.step(0.1, trucks, lead.pos, flatLandAt);
      if (trucks.some((t) => t.supplyShuttle!.direction === -1)) {
        sawReversal = true;
        break;
      }
    }
    expect(sawReversal).toBe(true);

    // Wipe out convoy in turn report -> -20% advance penalty & true +6h post-sortie (2-turn) reconstitution timer
    const hourBefore = c.elapsedHours;
    c = resolveCampaignTurn(c, makeEmptyReport(trucks.map((t) => t.uid)));

    const postConvoy = c.formations.find((f) => f.id === 'sov-supply-south')!;
    expect(postConvoy.units.filter((u) => !u.destroyed).length).toBe(0);
    // Elapsed hours advanced +3h on the turn + 6h reconstitution delay = hourBefore + 9
    expect(postConvoy.reconstituteAtHour).toBeCloseTo(hourBefore + 9, 5);

    const interdictedRate = computeFrontAdvanceRate(c, c.fronts.find((f) => f.id === 'south')!);
    expect(interdictedRate.factors).toContain('supply-interdicted');
    expect(interdictedRate.modifiers.some((m) => m.includes('-20%'))).toBe(true);
    expect(interdictedRate.marchKmPerTurn).toBeLessThan(baseRate.marchKmPerTurn);

    // Remains interdicted across the next 3h cycle (hourBefore + 6 < reconstituteAtHour), then reconstitutes on the 2nd turn
    c = resolveCampaignTurn(c, makeEmptyReport());
    expect(c.formations.find((f) => f.id === 'sov-supply-south')!.units.filter((u) => !u.destroyed).length).toBe(0);
    c = resolveCampaignTurn(c, makeEmptyReport());
    expect(c.formations.find((f) => f.id === 'sov-supply-south')!.units.filter((u) => !u.destroyed).length).toBeGreaterThan(0);
  });

  it('spawns Desant Aist LCAC & Ondatra LCM ship-to-shore shuttles oscillating between ships and Hornafjordur beach', () => {
    const c = createCampaignAtStage('stage-3-beachhead', 'normal', 404);
    const deso = c.taskForces.find((tf) => tf.id === 'tf-deso')!;
    expect(deso).toBeDefined();
    expect(deso.anchored).toBe(true);

    const targets = spawnCampaignWorldTargets(c, flatSeaAt, groundTypes);
    const aists = targets.filter((g) => g.uid.startsWith('deso-aist-'));
    const ondatras = targets.filter((g) => g.uid.startsWith('deso-ondatra-'));
    expect(aists.length).toBeGreaterThan(0);
    expect(ondatras.length).toBeGreaterThan(0);
    expect(aists[0]!.amphibShuttle?.speedMs).toBeCloseTo(22, 1);
    expect(ondatras[0]!.amphibShuttle?.speedMs).toBeCloseTo(7.5, 1);

    const shuttles = [...aists, ...ondatras];
    const initialAnchored = shuttles.map((s) => Boolean(s.anchored));
    const initialPos = shuttles.map((s) => ({ x: s.pos.x, y: s.pos.y }));

    const war = new GroundWarSystem({
      zones: [],
      routes: { north: [], south: [] },
      hostilitiesOpen: true,
      seed: 77,
    });

    let sawUnderway = false;
    let sawReAnchored = false;
    for (let i = 0; i < 4000; i++) {
      war.step(0.25, shuttles, shuttles[0]!.pos, flatSeaAt);
      if (shuttles.some((s) => s.anchored === false)) sawUnderway = true;
      if (shuttles.some((s, idx) => s.anchored === true && initialAnchored[idx] === false)) sawReAnchored = true;
    }

    expect(sawUnderway).toBe(true);
    expect(sawReAnchored).toBe(true);
    expect(shuttles.some((s, idx) => Math.hypot(s.pos.x - initialPos[idx]!.x, s.pos.y - initialPos[idx]!.y) > 400)).toBe(true);
  });

  it('drives Soviet Su-25 / Mi-24V and post-relief NATO Tornado GR.1 CAS flights through ingress, attack-run & persistent ground kills', () => {
    const commonOpts = {
      phase: 3,
      eastContested: true,
      kievAlive: true,
      fleetPos: { x: 400_000, y: 0 },
      sovietAirheadPos: { x: 350_000, y: 80_000 },
      sovietAirheadStage: 'fighter-ops' as const,
      hostilitiesOpen: true,
      objectivePos: { x: 200_000, y: 0 },
      aircraftLookup: (id: string) => aircraftById(id),
    };

    // 1. ADR-011 check on campaign traffic manifest
    const preTraffic = buildCampaignAirTraffic({ ...commonOpts, natoReliefArrived: false });
    expect(preTraffic.some((f) => f.data.id === 'tornado-gr1')).toBe(false);
    expect(preTraffic.some((f) => f.data.id === 'su-25' && f.casRole === 'fixed-wing')).toBe(true);
    expect(preTraffic.some((f) => f.data.id === 'mi-24v' && f.casRole === 'gunship')).toBe(true);

    const postTraffic = buildCampaignAirTraffic({ ...commonOpts, natoReliefArrived: true });
    const daggers = postTraffic.filter((f) => f.data.id === 'tornado-gr1');
    expect(daggers.length).toBe(2);
    expect(daggers.every((d) => d.casRole === 'fixed-wing')).toBe(true);

    // 2. Unit-level CAS state machine test (Tornado GR.1 vs Soviet T-80BV)
    const rng = new Rng(909);
    const cStage5 = createCampaignAtStage('stage-5-last-stand', 'normal', 909);
    const worldUnits = spawnCampaignWorldTargets(cStage5, flatLandAt, groundTypes);
    const sovTank = worldUnits.find((g) => g.type.faction === 'soviet' && !g.destroyed && g.type.kind === 'armour')!;
    expect(sovTank).toBeDefined();

    const casState = createAiCasState('fixed-wing', 'tornado-gr1', 0.2);
    const phasesSeen = new Set<string>([casState.phase]);
    let pos = { x: sovTank.pos.x - 8_500, y: sovTank.pos.y - 2_000, z: 420 };
    let vel = { x: 195, y: 0, z: 0 };
    let attackReport = undefined;

    for (let i = 0; i < 900; i++) {
      const res = stepAiCas(
        casState,
        { pos, vel },
        {
          team: 'blue',
          anchorPos: sovTank.pos,
          ground: [sovTank],
          dt: 0.1,
          groundAt: flatLandAt,
          rng,
          hostilitiesOpen: true,
        },
      );
      phasesSeen.add(casState.phase);
      pos = res.pos;
      vel = res.vel;
      if (res.attack) {
        attackReport = res.attack;
        break;
      }
    }

    expect(phasesSeen.has('ingress')).toBe(true);
    expect(phasesSeen.has('attack-run')).toBe(true);
    expect(attackReport).toBeDefined();
    expect(attackReport!.damageAdded).toBeGreaterThan(0);
    expect(casState.passesLeft).toBe(3);

    // 3. Full Engagement integration test with Soviet Su-25 attacking NATO M109
    cStage5.natoReliefArrived = true;
    ensureCampaignAccounting(cStage5);
    const reliefUnits = spawnCampaignWorldTargets(cStage5, flatLandAt, groundTypes);
    const natoUnit = reliefUnits.find((g) => g.type.faction === 'nato' && !g.destroyed)!;
    expect(natoUnit).toBeDefined();
    natoUnit.pos = { x: 50_000, y: 50_000, z: 15 };
    natoUnit.damage = 0.75;

    const playerSpec = aircraftById('tsr2');
    const { effect } = loadoutEffect(playerSpec, 'clean', weapons);
    const su25Spec = aircraftById('su-25');
    const playerSim = startAirborne(playerSpec, flatGroundWorld, {
      x: -120_000,
      y: -120_000,
      altitudeMslM: 3_000,
      headingRad: 0,
      speedMs: 220,
      fuelKg: 9_000,
      stores: effect,
    });
    const eng = new Engagement({
      env: FLAT_ENV,
      player: playerSim.state,
      playerSignatures: playerSpec.signatures ?? null,
      playerStoresRcsM2: effect.rcsM2,
      stores: effect.stores,
      groundAt: flatLandAt,
      playerAircraftId: 'tsr2',
      hostilitiesOpen: true,
      seed: 123,
    });
    eng.strike.addGround([natoUnit]);

    const su25Target = eng.addTarget(
      targetDataFromAircraft(su25Spec, 320, 'FROGFOOT 1'),
      { px: natoUnit.pos.x - 4_500, py: natoUnit.pos.y, headingRad: Math.PI / 2, legM: 8_000, turnRadiusM: 2_200, z: 520, right: true },
      0,
      'red',
      { casRole: 'fixed-wing' },
    );
    expect(su25Target.cas).not.toBeNull();

    const events: CombatEvent[] = [];
    for (let i = 0; i < 6_000; i++) {
      eng.step(SIM_DT);
      events.push(...eng.events.splice(0));
      if (events.some((e) => e.kind === 'aiCasAttack')) break;
    }

    const casAttack = events.find((e) => e.kind === 'aiCasAttack');
    expect(casAttack).toBeDefined();
    if (casAttack && casAttack.kind === 'aiCasAttack') {
      expect(casAttack.team).toBe('red');
      expect(casAttack.targetUid).toBe(natoUnit.uid);
    }
    expect(su25Target.cas!.passesLeft).toBeLessThan(4);
    expect(natoUnit.destroyed || natoUnit.damage > 0.75).toBe(true);
  }, 15_000);

  it('separates AI CAS/ground kills from player score, re-aligns Route 1 dx/dy offsets on move, and names post-relief Allied air losses', () => {
    // 1. Allied CAS kill attribution sets killedBy = 'allied' -> persists in campaign without inflating player score or grading FAILED -> SUCCESS
    let c = createCampaignAtStage('stage-5-last-stand', 'normal', 707);
    c.natoReliefArrived = true;
    ensureCampaignAccounting(c);
    const groundTargets = spawnCampaignWorldTargets(c, flatLandAt, groundTypes);
    const sovTank = groundTargets.find((g) => g.type.faction === 'soviet' && !g.destroyed && g.type.kind === 'armour')!;
    expect(sovTank).toBeDefined();
    sovTank.damage = 0.85;

    const rng = new Rng(808);
    const tornadoCas = createAiCasState('fixed-wing', 'tornado-gr1', 0.05);
    let pos = { x: sovTank.pos.x - 4_500, y: sovTank.pos.y, z: 420 };
    let vel = { x: 195, y: 0, z: 0 };
    for (let i = 0; i < 400; i++) {
      const res = stepAiCas(tornadoCas, { pos, vel }, {
        team: 'blue',
        anchorPos: sovTank.pos,
        ground: [sovTank],
        dt: 0.1,
        groundAt: flatLandAt,
        rng,
        hostilitiesOpen: true,
      });
      pos = res.pos;
      vel = res.vel;
      if (sovTank.destroyed) break;
    }
    expect(sovTank.destroyed).toBe(true);
    expect(sovTank.killedBy).toBe('allied');

    const playerSpec = aircraftById('tsr2');
    const { effect } = loadoutEffect(playerSpec, 'clean', weapons);
    const playerSim = startAirborne(playerSpec, flatGroundWorld, {
      x: 0, y: 0, altitudeMslM: 2_000, headingRad: 0, speedMs: 220, fuelKg: 8_000, stores: effect,
    });
    const report = collectCampaignSortieReport({
      mission: { id: 'ai-bda-check', kind: 'GROUND-ATTACK', secondaryTarget: null },
      simState: playerSim.state,
      endReason: 'landed',
      landedAtOverride: 'BIKF',
      capturedAtAirfield: null,
      evacuationCompleted: false,
      reconConfirmed: false,
      airKillsCount: 0,
      groundTargets: [sovTank],
      airTargets: [],
      initialStores: [],
      remainingStores: [],
      friendlyLandingFields: [{ id: 'BIKF', name: 'Keflavik', x: -886, y: 1 }],
    });
    expect(report.destroyedUids).toContain(sovTank.uid);
    expect(report.aiDestroyedUids).toContain(sovTank.uid);

    const vehiclesBefore = c.score.vehiclesDestroyed;
    const prevSovCol = c.formations.find((f) => f.units.some((u) => u.uid === sovTank.uid))!;
    c = resolveCampaignTurn(c, { ...report, destroyedBlueAirIds: ['tornado-gr1', 'f-15c'] });

    // Unit persists destroyed in theater, but did NOT inflate player score or fake a sortie SUCCESS!
    expect(c.formations.find((f) => f.id === prevSovCol.id)!.units.find((u) => u.uid === sovTank.uid)!.destroyed).toBe(true);
    expect(c.score.vehiclesDestroyed).toBe(vehiclesBefore);
    expect(c.lastDebrief?.destroyedCount).toBe(0);
    expect(c.lastDebrief?.outcome).toBe('FAILED');
    expect(c.lastDebrief?.theaterEvents.some((e) => e.includes('ALLIED GROUND / CAS BDA'))).toBe(true);
    expect(c.lastDebrief?.theaterEvents.some((e) => e.includes('RAF Tornado GR.1'))).toBe(true);
    expect(c.lastDebrief?.theaterEvents.some((e) => e.includes('USAF F-15C Eagle'))).toBe(true);

    // 2. Route 1 dx/dy curve re-alignment when fronts advance
    const southFront = c.fronts.find((f) => f.id === 'south')!;
    const oldPct = southFront.progressPct;
    southFront.progressPct = Math.max(18, Math.min(82, oldPct - 25));
    spawnNatoReliefFormations(c, false);
    ensureSovietSupplyConvoys(c);
    const natoSouth = c.formations.find((f) => f.id === 'nato-relief-south')!;
    const supSouth = c.formations.find((f) => f.id === 'sov-supply-south')!;
    const oldNatoLast = { dx: natoSouth.units[natoSouth.units.length - 1]!.dx, dy: natoSouth.units[natoSouth.units.length - 1]!.dy };
    const oldSupLast = { dx: supSouth.units[supSouth.units.length - 1]!.dx, dy: supSouth.units[supSouth.units.length - 1]!.dy };

    southFront.progressPct = Math.min(92, southFront.progressPct + 18);
    spawnNatoReliefFormations(c, false);
    ensureSovietSupplyConvoys(c);
    const newNatoLast = natoSouth.units[natoSouth.units.length - 1]!;
    const newSupLast = supSouth.units[supSouth.units.length - 1]!;
    expect(newNatoLast.dx !== oldNatoLast.dx || newNatoLast.dy !== oldNatoLast.dy).toBe(true);
    expect(newSupLast.dx !== oldSupLast.dx || newSupLast.dy !== oldSupLast.dy).toBe(true);
  });
});
