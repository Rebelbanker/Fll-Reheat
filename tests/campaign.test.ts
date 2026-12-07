import { Box3, type Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import {
  DEV_CAMPAIGN_STAGES, EAST_COAST_X_M, ENVELOPE_200NM_X_M, LANDING_SHIP_IDS,
  activeSovietAirhead, activeSovietFighterAirhead, createCampaignAtStage, formatCampaignClock,
  friendlyNatoAirfields, frontPosition, generateMissions, isKievAlive, newCampaign,
  resolveCampaignTurn, spawnCampaignWorldTargets,
} from '../src/campaign/engine';
import { buildBriefingDossier } from '../src/campaign/narrative';
import { aircraftById, aircraftLibrary } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
import { createLandingTracker, stepLandingCompletion } from '../src/mission/landing';
import { resolveNextWaypoint } from '../src/mission/waypoints';
import { makeDetailedGroundMesh } from '../src/render/models/groundMeshes';
import { makeDetailedShipMesh } from '../src/render/models/shipMeshes';
import {
  ALL_1986_NORTHERN_FLEET_SHIP_IDS, Engagement, Rng, SOVIET_VESSEL_SPECS, SamDefenseDirector,
  buildCampaignAirTraffic, flatWorld, loadoutEffect, startAirborne, weatherField, weatherPreset,
  WeatherSystem, type GroundTarget,
} from '../src/sim';

function countMeshes(root: { traverse: (cb: (o: unknown) => void) => void }): number {
  let n = 0;
  root.traverse((o) => { if ((o as Mesh).isMesh) n++; });
  return n;
}

describe('Strictly 1986 Soviet Northern Fleet Ships, Landing Craft & Ground Placeholder 3D Models', () => {
  const groundTypes = new Map(groundContent().types.map((t) => [t.id, t]));

  it('includes all 16 authentic 1986 Soviet vessels (including Aist hovercraft & Ondatra LCM) and builds detailed 3D meshes', () => {
    expect(ALL_1986_NORTHERN_FLEET_SHIP_IDS).toHaveLength(16);
    expect(groundTypes.has('ship-ivan-rogov')).toBe(false);
    expect(SOVIET_VESSEL_SPECS['ship-kiev']!.aaArmament.primarySam!.minAltM).toBe(100);
    expect(SOVIET_VESSEL_SPECS['ship-kresta2']!.aaArmament.primarySam!.minAltM).toBe(100);
    expect(SOVIET_VESSEL_SPECS['ship-kashin']!.aaArmament.primarySam!.minAltM).toBe(100);
    expect(SOVIET_VESSEL_SPECS['ship-kirov']!.aaArmament.primarySam!.channels).toBe(6);
    expect(SOVIET_VESSEL_SPECS['ship-sverdlov']!.aaArmament.primarySam).toBeNull();
    expect(SOVIET_VESSEL_SPECS['ship-udaloy']!.aaArmament.primarySam).toBeNull();

    for (const id of ALL_1986_NORTHERN_FLEET_SHIP_IDS) {
      const t = groundTypes.get(id);
      expect(t, `missing 1986 ship type ${id}`).toBeDefined();
      const spec = SOVIET_VESSEL_SPECS[id]!;
      expect(spec.northernFleetHulls.length).toBeGreaterThanOrEqual(1);
      const mesh = makeDetailedShipMesh(t!);
      expect(mesh, `null mesh for ${id}`).not.toBeNull();
      expect(countMeshes(mesh!), `too few meshes for ${id}`).toBeGreaterThan(4);
      const box = new Box3().setFromObject(mesh!);
      const minLen = id === 'ship-ondatra' ? 18 : id === 'ship-aist' ? 38 : 50;
      expect(box.max.z - box.min.z, `${id} hull length too small`).toBeGreaterThan(minLen);
    }
  });

  it('builds detailed 3D placeholder models for new Soviet Naval Infantry vehicles & troops (pt-76, bm-21, mt-lb, naval-infantry)', () => {
    for (const id of ['pt-76', 'bm-21', 'mt-lb', 'naval-infantry', 't-80bv', 't-72b', 'bmp-2', 'btr-80']) {
      const t = groundTypes.get(id);
      expect(t, `missing Soviet ground target ${id}`).toBeDefined();
      const mesh = makeDetailedGroundMesh(t!);
      expect(mesh, `null mesh for ${id}`).not.toBeNull();
      expect(countMeshes(mesh!), `too few meshes for ${id}`).toBeGreaterThan(3);
    }
  });
});

describe('Operation Northern Watch — 200 NM -> 12 NM & Egilsstaðir HOT -> Reykjavík Campaign', () => {
  const groundTypes = groundContent().types;
  const flatGround = () => 0;

  it('starts Turn 1 at 200 NM offshore (Weapons Hold) with ZERO NATO ground forces and all 6 airfields NATO-controlled', () => {
    const c = newCampaign('normal', 1986);
    expect(c.version).toBe(4);
    expect(c.turn).toBe(1);
    expect(c.elapsedHours).toBe(0);
    expect(c.hostilitiesOpen).toBe(false);
    expect(c.territorialWatersBreached).toBe(false);
    expect(c.fronts.every((f) => f.natoStrength === 0)).toBe(true);
    expect(friendlyNatoAirfields(c)).toHaveLength(6);
    expect(c.taskForces).toHaveLength(3);
    expect(c.taskForces.every((tf) => !tf.anchored)).toBe(true);
    expect(isKievAlive(c)).toBe(true);
    expect(activeSovietAirhead(c)).toBeNull();

    for (const tf of c.taskForces) {
      expect(tf.x).toBeGreaterThan(EAST_COAST_X_M + 175 * 1852);
      expect(tf.x).toBeLessThanOrEqual(ENVELOPE_200NM_X_M);
    }

    const missions = generateMissions(c);
    expect(missions).toHaveLength(1);
    expect(missions[0]!.kind).toBe('RECON');
    expect(missions[0]!.aircraft).toBe('tsr2');

    const spawned = spawnCampaignWorldTargets(c, flatGround, groundTypes);
    const hostileSpawned = spawned.filter((g) => g.type.faction !== 'nato');
    const natoSpawned = spawned.filter((g) => g.type.faction === 'nato');
    expect(hostileSpawned.length).toBe(c.taskForces.reduce((a, tf) => a + tf.ships.length, 0));
    expect(hostileSpawned.every((g) => g.type.kind === 'ship' && !g.anchored)).toBe(true);
    expect(natoSpawned.some((g) => g.type.id === 'ihawk-launcher')).toBe(true);
  });

  it('breaches 12 NM & seizes Egilsstaðir on Turn 2 turning scenario HOT, anchors air-cover vessels, unlocks Anti-Ship first, and tracks clock milestones & runway repair', () => {
    let c = newCampaign('normal', 1986);
    const m1 = generateMissions(c)[0]!;

    // Turn 1 -> Turn 2: +12h steam, 12 NM breached, BIEG seized ('seized' — VTA airlift only, NO MiGs yet!), scenario HOT!
    c = resolveCampaignTurn(c, {
      missionId: m1.id, kind: 'RECON', destroyedUids: [], reconConfirmed: true,
      playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
    });
    expect(c.turn).toBe(2);
    expect(c.elapsedHours).toBe(12);
    expect(c.hostilitiesOpen).toBe(true);
    expect(c.territorialWatersBreached).toBe(true);
    expect(c.squadron.sortieTempo).toBe('surge');
    expect(c.fronts.every((f) => f.natoStrength === 0)).toBe(true);

    // KUG & DESO anchored inside 12 NM providing stationary air cover; Kiev remains underway offshore
    expect(c.taskForces.find((t) => t.id === 'tf-kug')!.anchored).toBe(true);
    expect(c.taskForces.find((t) => t.id === 'tf-deso')!.anchored).toBe(true);
    expect(c.taskForces.find((t) => t.id === 'tf-kpug')!.anchored).toBe(false);

    // BIEG captured at 'seized' stage (no fighters staged yet!)
    expect(activeSovietAirhead(c)?.id).toBe('BIEG');
    expect(activeSovietAirhead(c)?.airheadStage).toBe('seized');
    expect(activeSovietFighterAirhead(c)).toBeNull();

    // Anti-Ship missions are unlocked IMMEDIATELY at top of Turn 2 tasking board!
    const m2s = generateMissions(c);
    expect(m2s[0]!.kind).toBe('ANTI-SHIP');
    expect(m2s.some((m) => m.kind === 'AIRFIELD-STRIKE')).toBe(true);
    expect(m2s.some((m) => m.kind === 'SEAD')).toBe(true);

    // Spawned ships pass anchored=true for KUG/DESO
    const spawned2 = spawnCampaignWorldTargets(c, flatGround, groundTypes);
    expect(spawned2.find((g) => g.uid === 'kug-kirov')?.anchored).toBe(true);
    expect(spawned2.find((g) => g.uid === 'kpug-kiev')?.anchored).toBe(false);

    // Player craters BIEG runway + POL -> disabled with plausible ~15h engineer repair clock!
    const oca = m2s.find((m) => m.kind === 'AIRFIELD-STRIKE')!;
    c = resolveCampaignTurn(c, {
      missionId: oca.id, kind: 'AIRFIELD-STRIKE',
      destroyedUids: ['airhead-bieg-rwy', 'airhead-bieg-pol'],
      reconConfirmed: false, playerCrashed: false, landedAtAirfield: 'BIAR', airKills: 0,
    });
    expect(c.turn).toBe(3);
    expect(c.elapsedHours).toBe(15); // +3h high-tempo surge!
    const biegAfter = c.airfields.find((a) => a.id === 'BIEG')!;
    expect(biegAfter.operational).toBe(false);
    expect(biegAfter.airheadStage).toBe('cratered');
    expect(biegAfter.repairCompleteHour).toBe(27); // 12 + 15h
    expect(c.lastDebrief?.theaterEvents.some((e) => e.includes('SAFE DIVERSION'))).toBe(true);

    // Advance 4 surge turns (+12h -> elapsedHours = 27) -> Soviet engineers plausibly repair BIEG back to 'supplying'!
    for (let i = 0; i < 4; i++) {
      const m = generateMissions(c)[0]!;
      c = resolveCampaignTurn(c, {
        missionId: m.id, kind: m.kind, destroyedUids: [], reconConfirmed: false,
        playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
      });
    }
    expect(c.elapsedHours).toBe(27);
    const biegRepaired = c.airfields.find((a) => a.id === 'BIEG')!;
    expect(biegRepaired.operational).toBe(true);
    expect(biegRepaired.airheadStage).toBe('supplying');

    // Sink all landing craft + destroy all Soviet ground units -> NATO Victory!
    const lstUids = c.taskForces.find((t) => t.id === 'tf-deso')!.ships
      .filter((s) => LANDING_SHIP_IDS.has(s.typeId))
      .map((s) => s.uid);
    const groundUids = c.formations.filter((f) => f.kind !== 'airfield').flatMap((f) => f.units.map((u) => u.uid));
    c = resolveCampaignTurn(c, {
      missionId: generateMissions(c)[0]!.id, kind: 'ANTI-SHIP',
      destroyedUids: [...lstUids, ...groundUids],
      reconConfirmed: false, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
    });
    expect(c.status).toBe('victory');
  });

  it('lands 61st Naval Infantry at Hornafjörður, advances to capture Reykjavík (BIRK), and unlocks final Greenland Evacuation mission', () => {
    let c = newCampaign('ace', 42);
    for (let t = 0; t < 24 && c.status === 'active'; t++) {
      const m = generateMissions(c)[0]!;
      c = resolveCampaignTurn(c, {
        missionId: m.id, kind: m.kind, destroyedUids: [], reconConfirmed: false,
        playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
      });
    }
    expect(c.taskForces.find((t) => t.id === 'tf-deso')!.landed).toBe(true);
    expect(c.airfields.find((a) => a.id === 'BIHN')!.owner).toBe('soviet');
    expect(c.airfields.find((a) => a.id === 'BIRK')!.owner).toBe('soviet');
    expect(c.status).toBe('defeat');

    // Final playable mission is EVACUATION West to Greenland!
    const evacMissions = generateMissions(c);
    expect(evacMissions).toHaveLength(1);
    expect(evacMissions[0]!.kind).toBe('EVACUATION');
    expect(evacMissions[0]!.oneWay).toBe(true);
    expect(evacMissions[0]!.targetX).toBeLessThan(-18_000);

    // Waypoint points West to Greenland
    const wp = resolveNextWaypoint({
      playerPos: { x: 0, y: 0, z: 500 },
      homeAirfield: { id: 'BIKF', name: 'Keflavik', x: -886, y: 1 },
      groundAt: flatGround,
      mission: evacMissions[0]!,
      hostilitiesOpen: true,
      reconConfirmed: false,
      groundTargets: [],
      airTargets: [],
      designatedAirId: null,
      hasAgOrdnance: false,
      rangeEnabled: false,
    });
    expect(wp.label).toContain('GREENLAND');
    expect(wp.pos.x).toBeLessThan(-18_000);

    // Completing evacuation updates evacuationFlown cleanly
    const afterEvac = resolveCampaignTurn(c, {
      missionId: evacMissions[0]!.id,
      kind: 'EVACUATION',
      destroyedUids: [],
      reconConfirmed: false,
      playerCrashed: false,
      landedAtAirfield: 'GREENLAND-BOUND',
      evacuationCompleted: true,
      airKills: 0,
    });
    expect(afterEvac.evacuationFlown).toBe(true);
    expect(afterEvac.lastDebrief?.outcome).toBe('SUCCESS');
  });

  it('builds all 7 Developer Stage-Jump presets cleanly and formats the Zulu campaign clock', () => {
    expect(formatCampaignClock(0).full).toBe('14 MAY 1986 · 06:00Z (T+0h)');
    expect(formatCampaignClock(12).full).toBe('14 MAY 1986 · 18:00Z (T+12h)');
    for (const st of DEV_CAMPAIGN_STAGES) {
      const c = createCampaignAtStage(st.id, 'normal', 1986);
      expect(c.version).toBe(4);
      const ms = generateMissions(c);
      expect(ms.length, `no missions for ${st.id}`).toBeGreaterThanOrEqual(1);
    }
    const evacStage = createCampaignAtStage('stage-6-evac');
    expect(evacStage.status).toBe('defeat');
    expect(generateMissions(evacStage)[0]!.kind).toBe('EVACUATION');
    const akStage = createCampaignAtStage('stage-4-akureyri');
    expect(akStage.airfields.find((a) => a.id === 'BIAR')!.owner).toBe('soviet');
    expect(friendlyNatoAirfields(akStage).map((a) => a.id)).not.toContain('BIAR');
  });

  it('supports emergency friendly diversion landings and detects capture at Soviet-held airfields', () => {
    const friendly = [{ id: 'BIAR', name: 'Akureyri', x: 208_464, y: 193_814 }];
    const hostile = [{ id: 'BIEG', name: 'Egilsstadir', x: 381_899, y: 169_465 }];

    // Emergency diversion (low fuel/damaged) completes cleanly on rollout even without missionProgressed!
    let tr = createLandingTracker(true);
    let completed: string | null = null;
    for (let i = 0; i < 20; i++) {
      const r = stepLandingCompletion(tr, {
        dtS: 0.1, simTimeS: 20, posX: 208_464, posY: 193_814, altitudeAglM: 0,
        groundSpeedMs: 12, weightOnWheels: true, crashed: false,
        missionProgressed: false, diversionEmergency: true,
        friendlyAirfields: friendly, hostileAirfields: hostile,
      });
      tr = r.state;
      if (r.completedAirfield) completed = r.completedAirfield.id;
    }
    expect(completed).toBe('BIAR');

    // Stopping at Soviet-held BIEG triggers capturedAirfield!
    let tr2 = createLandingTracker(true);
    let captured: string | null = null;
    for (let i = 0; i < 25; i++) {
      const r = stepLandingCompletion(tr2, {
        dtS: 0.1, simTimeS: 60, posX: 381_899, posY: 169_465, altitudeAglM: 0,
        groundSpeedMs: 5, weightOnWheels: true, crashed: false,
        missionProgressed: true, friendlyAirfields: friendly, hostileAirfields: hostile,
      });
      tr2 = r.state;
      if (r.capturedAirfield) captured = r.capturedAirfield.id;
    }
    expect(captured).toBe('BIEG');
  });
});

describe('Live Firing Naval/Ground SAMs, Turn 1 Hold-Fire & Staged Airfield-Gated AI Airspace', () => {
  const groundTypes = new Map(groundContent().types.map((t) => [t.id, t]));
  const flatEnv = () => {
    const wx = new WeatherSystem(weatherPreset('clear')!);
    return {
      los: { heightAt: () => 0, postM: 100 },
      air: weatherField(wx),
      sunDir: { x: 0, y: 1, z: 0.5 },
    };
  };

  it('holds fire during Turn 1 shadowing overflight, fires SA-N-3 above 100 m but not at 60 m sea-skimmers, and gives Sverdlov/Udaloy zero SAMs', () => {
    const tsr2 = aircraftById('tsr2');
    const kresta: GroundTarget = { uid: 'k2', type: groundTypes.get('ship-kresta2')!, pos: { x: 0, y: 0, z: 0 }, headingRad: 0, destroyed: false, damage: 0 };
    const murmansk: GroundTarget = { uid: 'sv', type: groundTypes.get('ship-sverdlov')!, pos: { x: 500, y: 0, z: 0 }, headingRad: 0, destroyed: false, damage: 0 };
    const udaloy: GroundTarget = { uid: 'ud', type: groundTypes.get('ship-udaloy')!, pos: { x: -500, y: 0, z: 0 }, headingRad: 0, destroyed: false, damage: 0 };
    const env = flatEnv();

    const playerHigh = {
      id: 'me', pos: { x: -14_000, y: 0, z: 2500 }, vel: { x: 240, y: 0, z: 0 },
      q: { w: 1, x: 0, y: 0, z: 0 }, signatures: tsr2.signatures!, engine: { power: 0.85, reheat: 0 },
      mach: 0.72, seed: 1, gearDown: 0, bayOpen: 0, storesRcsM2: 1.2,
    };

    const samPeace = new SamDefenseDirector();
    samPeace.enabled = true;
    samPeace.holdFire = true;
    let peaceLaunches = 0;
    for (let i = 0; i < 3_500; i++) { // 35 s: past the Kresta's 28 s reaction time
      for (const e of samPeace.step(0.01, i * 0.01, playerHigh, [kresta], [], env, () => 0, new Rng(1))) {
        if (e.kind === 'samLaunch') peaceLaunches++;
      }
    }
    expect(peaceLaunches).toBe(0);

    const samWar = new SamDefenseDirector();
    samWar.enabled = true;
    let highLaunches = 0;
    for (let i = 0; i < 3_500; i++) { // 35 s: past the Kresta's 28 s reaction time
      for (const e of samWar.step(0.01, i * 0.01, playerHigh, [kresta], [], env, () => 0, new Rng(2))) {
        if (e.kind === 'samLaunch') highLaunches++;
      }
    }
    expect(highLaunches).toBeGreaterThanOrEqual(1);

    const samLow = new SamDefenseDirector();
    samLow.enabled = true;
    const playerSkim = { ...playerHigh, pos: { x: -14_000, y: 0, z: 60 } };
    let skimLaunches = 0;
    for (let i = 0; i < 3_500; i++) { // 35 s: past the Kresta's 28 s reaction time
      for (const e of samLow.step(0.01, i * 0.01, playerSkim, [kresta], [], env, () => 0, new Rng(3))) {
        if (e.kind === 'samLaunch') skimLaunches++;
      }
    }
    expect(skimLaunches).toBe(0);

    const samNoSam = new SamDefenseDirector();
    samNoSam.enabled = true;
    let noSamLaunches = 0;
    for (let i = 0; i < 3_500; i++) { // 35 s: past the Kresta's 28 s reaction time
      for (const e of samNoSam.step(0.01, i * 0.01, playerHigh, [murmansk, udaloy], [], env, () => 0, new Rng(4))) {
        if (e.kind === 'samLaunch') noSamLaunches++;
      }
    }
    expect(noSamLaunches).toBe(0);
  });

  it('strictly stages Soviet tactical aviation by airhead clock (seized=VTA only, supplying=Su-25/MiG-23MLD, fighter-ops=Su-27S/MiG-29/MiG-31)', () => {
    const lib = aircraftLibrary();

    // Stage 'seized': VTA Il-76MD & An-22 airlift incoming, ZERO MiGs/Su-27s/Su-25s yet!
    const seized = buildCampaignAirTraffic({
      phase: 2, hostilitiesOpen: true, objectivePos: { x: 382_000, y: 169_000 }, eastContested: true,
      kievAlive: true, fleetPos: { x: 412_000, y: 18_000 }, sovietAirheadPos: { x: 381_899, y: 169_465 },
      sovietAirheadStage: 'seized', aircraftLookup: (id) => lib.get(id),
    });
    const seizedIds = new Set(seized.map((f) => f.data.id));
    expect(seizedIds.has('il-76md')).toBe(true);
    expect(seizedIds.has('an-22')).toBe(true);
    expect(seizedIds.has('yak-38')).toBe(true);
    expect(seizedIds.has('mig-29')).toBe(false);
    expect(seizedIds.has('su-27s')).toBe(false);
    expect(seizedIds.has('su-25')).toBe(false);

    // Stage 'supplying': Su-25, Mi-24V & ferried MiG-23MLD active, still no Su-27S/MiG-29!
    const supplying = buildCampaignAirTraffic({
      phase: 2, hostilitiesOpen: true, objectivePos: { x: 382_000, y: 169_000 }, eastContested: true,
      kievAlive: true, fleetPos: { x: 412_000, y: 18_000 }, sovietAirheadPos: { x: 381_899, y: 169_465 },
      sovietAirheadStage: 'supplying', aircraftLookup: (id) => lib.get(id),
    });
    const supIds = new Set(supplying.map((f) => f.data.id));
    expect(supIds.has('su-25')).toBe(true);
    expect(supIds.has('mig-23mld')).toBe(true);
    expect(supIds.has('mig-29')).toBe(false);

    // Stage 'fighter-ops' with BIAR held: MiG-29, Su-27S, Su-25, Mi-24V & MiG-31 Foxhound!
    const fops = buildCampaignAirTraffic({
      phase: 3, hostilitiesOpen: true, objectivePos: { x: 208_000, y: 193_000 }, eastContested: true,
      kievAlive: true, fleetPos: { x: 404_000, y: 16_000 }, sovietAirheadPos: { x: 381_899, y: 169_465 },
      sovietAirheadStage: 'fighter-ops', biarSovietFighterOps: true, aircraftLookup: (id) => lib.get(id),
    });
    const fopsIds = new Set(fops.map((f) => f.data.id));
    for (const id of ['mig-29', 'su-27s', 'mig-31', 'su-25', 'mi-24v', 'il-76md', 'an-22', 'yak-38']) {
      expect(fopsIds.has(id), `missing fighter-ops aircraft ${id}`).toBe(true);
    }

    // Blue team flights remain protected from player target cycling
    const tsr2 = aircraftById('tsr2');
    const weapons = weaponLibrary();
    const { effect } = loadoutEffect(tsr2, 'bvr-skyflash', weapons);
    const sim = startAirborne(tsr2, flatWorld(), { x: 0, y: 0, altitudeMslM: 3000, headingRad: Math.PI / 2, speedMs: 240, stores: effect });
    const eng = new Engagement({
      env: flatEnv(), player: sim.state, playerSignatures: tsr2.signatures ?? null,
      playerStoresRcsM2: effect.rcsM2, stores: effect.stores, groundAt: () => 0,
    });
    for (const fl of fops) eng.addTarget(fl.data, fl.track, fl.s0, fl.team);
    expect(eng.candidates().every((t) => t.team === 'red')).toBe(true);
  });

  it('builds dynamic Mission Briefing narratives across Turn 1, Turn 2 HOT, Critical Reykjavík, Victory, and Greenland Evacuation', () => {
    let c = newCampaign('normal', 1986);
    const d1 = buildBriefingDossier(c, generateMissions(c)[0]!);
    expect(d1.roeBadge).toContain('WEAPONS HOLD');
    expect(d1.chapterTitle).toContain('200 NM');

    c = resolveCampaignTurn(c, {
      missionId: generateMissions(c)[0]!.id, kind: 'RECON', destroyedUids: [], reconConfirmed: false,
      playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
    });
    const d2 = buildBriefingDossier(c, generateMissions(c)[0]!);
    expect(d2.roeBadge).toContain('ANTI-SHIP');
    expect(d2.chapterTitle).toContain('Egilsstaðir');

    const dEvac = buildBriefingDossier(createCampaignAtStage('stage-6-evac'), generateMissions(createCampaignAtStage('stage-6-evac'))[0]!);
    expect(dEvac.roeTone).toBe('critical');
    expect(dEvac.roeBadge).toContain('GREENLAND');

    const dWin = buildBriefingDossier(createCampaignAtStage('stage-7-victory'), generateMissions(createCampaignAtStage('stage-7-victory'))[0]!);
    expect(dWin.roeTone).toBe('green');
    expect(dWin.chapterTitle).toContain('Reykjavík Saved');
  });
});
