import { Box3, type Mesh } from 'three';
import { describe, expect, it } from 'vitest';
import {
  EAST_COAST_X_M, ENVELOPE_200NM_X_M, activeSovietAirhead, frontPosition, generateMissions, isKievAlive,
  newCampaign, resolveCampaignTurn, spawnCampaignWorldTargets,
} from '../src/campaign/engine';
import { buildBriefingDossier } from '../src/campaign/narrative';
import { aircraftById, aircraftLibrary } from '../src/data/aircraft';
import { groundContent } from '../src/data/ground';
import { weaponLibrary } from '../src/data/weapons';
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

describe('Strictly 1986 Soviet Northern Fleet Specs & Placeholder 3D Models', () => {
  const groundTypes = new Map(groundContent().types.map((t) => [t.id, t]));

  it('includes all 14 authentic 1986 Northern Fleet vessels, excludes Pacific-only Ivan Rogov, and models accurate AA armaments', () => {
    expect(ALL_1986_NORTHERN_FLEET_SHIP_IDS).toHaveLength(14);
    expect(groundTypes.has('ship-ivan-rogov')).toBe(false);
    expect(SOVIET_VESSEL_SPECS['ship-kiev']!.aaArmament.primarySam!.minAltM).toBe(100);
    expect(SOVIET_VESSEL_SPECS['ship-kresta2']!.aaArmament.primarySam!.minAltM).toBe(100);
    expect(SOVIET_VESSEL_SPECS['ship-kashin']!.aaArmament.primarySam!.minAltM).toBe(100);
    expect(SOVIET_VESSEL_SPECS['ship-kirov']!.aaArmament.primarySam!.channels).toBe(6);
    expect(SOVIET_VESSEL_SPECS['ship-sverdlov']!.aaArmament.primarySam).toBeNull();
    expect(SOVIET_VESSEL_SPECS['ship-udaloy']!.aaArmament.primarySam).toBeNull(); // authentic 1986 empty SA-N-9 silos

    for (const id of ALL_1986_NORTHERN_FLEET_SHIP_IDS) {
      const t = groundTypes.get(id);
      expect(t, `missing 1986 ship type ${id}`).toBeDefined();
      const spec = SOVIET_VESSEL_SPECS[id]!;
      expect(spec.northernFleetHulls.length).toBeGreaterThanOrEqual(1);
      const mesh = makeDetailedShipMesh(t!);
      expect(mesh, `null mesh for ${id}`).not.toBeNull();
      expect(countMeshes(mesh!), `too few meshes for ${id}`).toBeGreaterThan(4);
      const box = new Box3().setFromObject(mesh!);
      expect(box.max.z - box.min.z, `${id} hull length too small`).toBeGreaterThan(50);
    }
  });
});

describe('Operation Northern Watch — 1986 Cold War Overflight, Surprise Invasion & Airfield Gating', () => {
  const groundTypes = groundContent().types;
  const flatGround = () => 0;

  it('starts Turn 1 in peacetime shadowing posture (hostilitiesOpen=false) with 3 Northern Fleet detachments ~185-200 NM east', () => {
    const c = newCampaign('normal', 1986);
    expect(c.turn).toBe(1);
    expect(c.hostilitiesOpen).toBe(false);
    expect(c.taskForces).toHaveLength(3); // DESO+OKP, KUG, KPUG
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
    expect(spawned.length).toBe(c.taskForces.reduce((a, tf) => a + tf.ships.length, 0));
    expect(spawned.every((g) => g.type.kind === 'ship')).toBe(true);
  });

  it('flips to Surprise Invasion on Turn 2, activates BIEG airhead, lets TSR-2 destroy BIEG to ground Soviet fighters, and reaches Victory', () => {
    let c = newCampaign('normal', 1986);
    const m1 = generateMissions(c)[0]!;

    // Turn 1: Peaceful Cold War shadowing overflight confirms loaded decks -> fleet does NOT turn around!
    c = resolveCampaignTurn(c, {
      missionId: m1.id, kind: 'RECON', destroyedUids: [], reconConfirmed: true,
      playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
    });
    expect(c.turn).toBe(2);
    expect(c.hostilitiesOpen).toBe(true);
    expect(activeSovietAirhead(c)?.id).toBe('BIEG');
    expect(c.lastDebrief?.outcome).toBe('SUCCESS');

    // Turn 2: Top priority mission is AIRFIELD-STRIKE on BIEG + Anti-Ship + SEAD + Ground Attack
    const m2s = generateMissions(c);
    expect(m2s[0]!.kind).toBe('AIRFIELD-STRIKE');
    expect(m2s.some((m) => m.kind === 'ANTI-SHIP')).toBe(true);
    expect(m2s.some((m) => m.kind === 'SEAD')).toBe(true);

    // Player craters BIEG runway -> Soviet airhead neutralized (grounds MiG-29/Su-27/Su-25)!
    c = resolveCampaignTurn(c, {
      missionId: m2s[0]!.id, kind: 'AIRFIELD-STRIKE',
      destroyedUids: ['airhead-bieg-rwy', 'airhead-bieg-pol'],
      reconConfirmed: false, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
    });
    expect(c.turn).toBe(3);
    expect(c.score.airfieldsDisabled).toBe(1);
    expect(activeSovietAirhead(c)).toBeNull();
    expect(generateMissions(c).some((m) => m.kind === 'AIRFIELD-STRIKE')).toBe(false);

    // Turn 3: Sink all 5 Alligator & Ropucha LSTs + destroy all Soviet ground units -> Victory!
    const lstUids = c.taskForces.find((t) => t.id === 'tf-deso')!.ships
      .filter((s) => s.typeId === 'ship-alligator' || s.typeId === 'ship-ropucha')
      .map((s) => s.uid);
    const groundUids = c.formations.filter((f) => f.kind !== 'airfield').flatMap((f) => f.units.map((u) => u.uid));
    c = resolveCampaignTurn(c, {
      missionId: generateMissions(c)[0]!.id, kind: 'ANTI-SHIP',
      destroyedUids: [...lstUids, ...groundUids],
      reconConfirmed: false, playerCrashed: false, landedAtAirfield: 'BIAR', airKills: 0,
    });
    expect(c.turn).toBe(4);
    expect(c.status).toBe('victory');
  });

  it('lands 61st Naval Infantry & MMP Ro-Ro reinforcements if LSTs survive, opens BIHN airhead, and detects defeat at Keflavik', () => {
    let c = newCampaign('ace', 42);
    for (let t = 0; t < 18 && c.status === 'active'; t++) {
      const m = generateMissions(c)[0]!;
      c = resolveCampaignTurn(c, {
        missionId: m.id, kind: m.kind, destroyedUids: [], reconConfirmed: false,
        playerCrashed: false, landedAtAirfield: null, airKills: 0,
      });
    }
    expect(c.taskForces.find((t) => t.id === 'tf-deso')!.landed).toBe(true);
    expect(c.airfields.find((a) => a.id === 'BIHN')!.owner).toBe('soviet');
    const northPos = frontPosition(c.fronts.find((f) => f.id === 'north')!);
    expect(northPos.x).toBeLessThan(380_000);
    expect(c.status).toBe('defeat');
  });
});

describe('Live Firing Naval/Ground SAMs, Turn 1 Hold-Fire & Airfield-Gated AI Airspace', () => {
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

    // 1. Turn 1 Peacetime Shadowing (holdFire=true) -> ZERO launches even right over Kresta II!
    const samPeace = new SamDefenseDirector();
    samPeace.enabled = true;
    samPeace.holdFire = true;
    let peaceLaunches = 0;
    for (let i = 0; i < 800; i++) {
      for (const e of samPeace.step(0.01, i * 0.01, playerHigh, [kresta], [], env, () => 0, new Rng(1))) {
        if (e.kind === 'samLaunch') peaceLaunches++;
      }
    }
    expect(peaceLaunches).toBe(0);

    // 2. Active war against Kresta II at 2500 m -> SA-N-3 Goblet fires!
    const samWar = new SamDefenseDirector();
    samWar.enabled = true;
    let highLaunches = 0;
    for (let i = 0; i < 800; i++) {
      for (const e of samWar.step(0.01, i * 0.01, playerHigh, [kresta], [], env, () => 0, new Rng(2))) {
        if (e.kind === 'samLaunch') highLaunches++;
      }
    }
    expect(highLaunches).toBeGreaterThanOrEqual(1);

    // 3. TSR-2 TFR sea-skimming at 60 m AGL (under SA-N-3's authentic 100 m floor) -> ZERO launches!
    const samLow = new SamDefenseDirector();
    samLow.enabled = true;
    const playerSkim = { ...playerHigh, pos: { x: -14_000, y: 0, z: 60 } };
    let skimLaunches = 0;
    for (let i = 0; i < 800; i++) {
      for (const e of samLow.step(0.01, i * 0.01, playerSkim, [kresta], [], env, () => 0, new Rng(3))) {
        if (e.kind === 'samLaunch') skimLaunches++;
      }
    }
    expect(skimLaunches).toBe(0);

    // 4. Sverdlov (Murmansk) & 1986 Udaloy have ZERO radar SAMs!
    const samNoSam = new SamDefenseDirector();
    samNoSam.enabled = true;
    let noSamLaunches = 0;
    for (let i = 0; i < 800; i++) {
      for (const e of samNoSam.step(0.01, i * 0.01, playerHigh, [murmansk, udaloy], [], env, () => 0, new Rng(4))) {
        if (e.kind === 'samLaunch') noSamLaunches++;
      }
    }
    expect(noSamLaunches).toBe(0);
  });

  it('strictly airfield-gates Soviet tactical fighters (Yak-38/Tu-95 offshore; MiG-29/Su-27/Su-25 ONLY while East Iceland airhead is operational)', () => {
    const lib = aircraftLibrary();

    // Phase 1 Offshore (no Soviet airfield yet): Yak-38 off Kiev + Tu-95, ZERO MiG-29 / Su-27S / Su-25!
    const phase1 = buildCampaignAirTraffic({
      phase: 1, hostilitiesOpen: false, objectivePos: { x: 788_000, y: 154_000 }, eastContested: false,
      kievAlive: true, fleetPos: { x: 804_000, y: 66_000 }, sovietAirheadPos: null,
      aircraftLookup: (id) => lib.get(id),
    });
    const p1Ids = new Set(phase1.map((f) => f.data.id));
    expect(p1Ids.has('yak-38')).toBe(true);
    expect(p1Ids.has('ka-27')).toBe(true);
    expect(p1Ids.has('tu-95')).toBe(true);
    expect(p1Ids.has('lightning-f6')).toBe(true);
    expect(p1Ids.has('c-141b')).toBe(true);
    expect(p1Ids.has('mig-29')).toBe(false);
    expect(p1Ids.has('su-27s')).toBe(false);
    expect(p1Ids.has('su-25')).toBe(false);

    // Phase 2 with operational BIEG Soviet airhead: MiG-29, Su-27S, Su-25, Mi-24V + Tu-22M3 + Tu-16K + Il-76MD!
    const phase2 = buildCampaignAirTraffic({
      phase: 2, hostilitiesOpen: true, objectivePos: { x: 382_000, y: 169_000 }, eastContested: true,
      kievAlive: true, fleetPos: { x: 650_000, y: 110_000 }, sovietAirheadPos: { x: 381_899, y: 169_465 },
      aircraftLookup: (id) => lib.get(id),
    });
    const p2Ids = new Set(phase2.map((f) => f.data.id));
    for (const id of ['mig-29', 'su-27s', 'su-25', 'mi-24v', 'tu-22m3', 'tu-16k', 'il-76md', 'yak-38', 'lightning-f6', 'f-15c']) {
      expect(p2Ids.has(id), `missing Phase 2 airhead aircraft ${id}`).toBe(true);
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
    for (const fl of phase2) eng.addTarget(fl.data, fl.track, fl.s0, fl.team);
    expect(eng.candidates().every((t) => t.team === 'red')).toBe(true);
  });

  it('builds dynamic Mission Briefing narratives from uncertain peacetime recon through failure/luck, Evacuation Watch, Victory, and Defeat', () => {
    // 1. Day 1 Turn 1: Uncertain Soviet intentions & peacetime shadowing
    let c = newCampaign('normal', 1986);
    const d1 = buildBriefingDossier(c, generateMissions(c)[0]!);
    expect(d1.roeBadge).toContain('WEAPONS HOLD');
    expect(d1.chapterTitle).toContain('Uncertain Intentions');
    expect(d1.waypoints).toHaveLength(4);

    // 2. Unsuccessful Turn 1 recon -> Soviets gain tactical surprise (-14 NATO readiness) & Chapter II surprise invasion!
    c = resolveCampaignTurn(c, {
      missionId: generateMissions(c)[0]!.id, kind: 'RECON', destroyedUids: [], reconConfirmed: false,
      playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
    });
    expect(c.consecutiveFailures).toBe(1);
    expect(c.lastDebrief?.narrativeDispatch).toContain('did not turn north');
    const d2 = buildBriefingDossier(c, generateMissions(c)[0]!);
    expect(d2.roeBadge).toContain('WEAPONS FREE');
    expect(d2.chapterTitle).toContain('They Did Not Turn Around');
    expect(d2.luckBanner).toBeTruthy();

    // 3. Critical Evacuation Contingency when front >= 75%
    c.turn = 8;
    c.phase = 3;
    c.fronts[0]!.progressPct = 82;
    const dCrit = buildBriefingDossier(c, generateMissions(c)[0]!);
    expect(dCrit.roeTone).toBe('critical');
    expect(dCrit.roeBadge).toContain('EVACUATION WATCH');

    // 4. Victory epilogue briefing
    const cWin = { ...c, status: 'victory' as const, statusReason: 'Northern Fleet withdrew.' };
    const dWin = buildBriefingDossier(cWin, generateMissions(cWin)[0]!);
    expect(dWin.roeTone).toBe('green');
    expect(dWin.chapterTitle).toContain('GIUK Line Held');

    // 5. Defeat / Evacuation of Iceland epilogue briefing
    const cLoss = { ...c, status: 'defeat' as const, statusReason: 'Keflavík overrun.' };
    const dLoss = buildBriefingDossier(cLoss, generateMissions(cLoss)[0]!);
    expect(dLoss.roeTone).toBe('critical');
    expect(dLoss.chapterTitle).toContain('Evacuation of Iceland');
  });
});
