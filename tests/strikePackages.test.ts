import { describe, expect, it } from 'vitest';
import {
  OPERATION_NORTHERN_WATCH_DOCTRINE,
  buildStrikePackage,
  getPackageDoctrine,
  newCampaign,
  recomputePackageTot,
  registerPackageDoctrine,
  generateMissions,
  type ScenarioPackageDoctrine,
} from '../src/campaign/engine';
import { StrikePackageDirector, Strike, type GroundTarget, type GroundTargetType } from '../src/sim';
import { SamDefenseDirector } from '../src/sim/combat/samSite';
import { Rng } from '../src/sim/battle/rng';

describe('Pluggable Scenario Strike Packages (RAF Iceland 1986 & Future SF2 Packs)', () => {
  it('uses strictly RAF TSR-2 (Strike & ALARM SEAD) and RAF BAC Lightning F.6 (Escort) for Operation Northern Watch', () => {
    const camp = newCampaign('normal', 42);
    camp.hostilitiesOpen = true;
    camp.turn = 2;
    const missions = generateMissions(camp);
    const strikeMission = missions.find((m) => m.kind === 'ANTI-SHIP' || m.kind === 'AIRFIELD-STRIKE' || m.kind === 'GROUND-ATTACK') ?? missions[0]!;

    const pkg = buildStrikePackage(camp, strikeMission, { startAtIp: false, outboundNm: 260 });
    expect(pkg.packId).toBe('iceland-1986-raf');

    const sead = pkg.flights.find((f) => f.role === 'sead');
    const escort = pkg.flights.find((f) => f.role === 'escort');
    const player = pkg.flights.find((f) => f.isPlayer);

    expect(sead).toBeTruthy();
    expect(sead!.aircraftId).toBe('tsr2');
    expect(sead!.loadoutId).toBe('sead-alarm');
    expect(sead!.totOffsetS).toBeLessThan(0); // Arrives ahead of Strike TOT!

    expect(escort).toBeTruthy();
    expect(escort!.aircraftId).toBe('lightning-f6');
    expect(escort!.totOffsetS).toBeLessThan(0);

    expect(player).toBeTruthy();
    expect(player!.aircraftId).toBe('tsr2');
    expect(player!.totOffsetS).toBe(0);

    // Recalculating TOT when waypoints change shifts all flights together while preserving offsets
    const shorter = recomputePackageTot(pkg, 140, false);
    expect(shorter.strikeTotS).toBeLessThan(pkg.strikeTotS);
    expect(shorter.flights.find((f) => f.role === 'sead')!.totS).toBeLessThan(shorter.strikeTotS);
  });

  it('supports registering future SF2 expansion-pack doctrines without code changes', () => {
    const customPack: ScenarioPackageDoctrine = {
      packId: 'sf2-europe-1986-nato',
      packName: 'SF2 Europe 1986 Expansion',
      factionName: 'NATO 2ATAF / 4ATAF',
      description: 'Future third-party SF2 expansion pack example.',
      roles: {
        strike: { aircraftId: 'tornado-gr1', aircraftLabel: 'Tornado GR.1', loadoutId: 'strike-lgb', loadoutLabel: 'JP233 / Paveway', callsignPrefix: 'TORNADO', cruiseKt: 490, cruiseAltFt: 250, totOffsetS: 0, aircraftCount: 2 },
        sead: { aircraftId: 'f-4j', aircraftLabel: 'F-4G Wild Weasel', loadoutId: 'sead-alarm', loadoutLabel: '4× HARM', callsignPrefix: 'WEASEL', cruiseKt: 470, cruiseAltFt: 1000, totOffsetS: -90, aircraftCount: 2 },
        escort: { aircraftId: 'f-15c', aircraftLabel: 'F-15C Eagle', loadoutId: 'bvr-skyflash', loadoutLabel: '4× AIM-7M + 4× AIM-9M', callsignPrefix: 'EAGLE', cruiseKt: 480, cruiseAltFt: 25_000, totOffsetS: -60, aircraftCount: 2 },
      },
    };
    registerPackageDoctrine(customPack);
    expect(getPackageDoctrine('sf2-europe-1986-nato').packName).toBe('SF2 Europe 1986 Expansion');

    const camp = newCampaign('normal', 99);
    camp.hostilitiesOpen = true;
    const missions = generateMissions(camp);
    const pkg = buildStrikePackage(camp, missions[0]!, { packId: 'sf2-europe-1986-nato', outboundNm: 200 });
    expect(pkg.flights.find((f) => f.role === 'sead')!.aircraftId).toBe('f-4j');
    expect(pkg.flights.find((f) => f.role === 'escort')!.aircraftId).toBe('f-15c');
    expect(OPERATION_NORTHERN_WATCH_DOCTRINE.roles.sead.aircraftId).toBe('tsr2');
  });
});

describe('StrikePackageDirector & SAM Radar EMCON Suppression', () => {
  const sa11Type: GroundTargetType = {
    id: 'sa-11-telar',
    name: 'SA-11 Gadfly TELAR',
    kind: 'sam',
    faction: 'soviet',
    sizeM: [9.3, 3.2, 3.8],
    burns: true,
    armor: 'light',
    hp: 100,
    blastKpa: 40,
    fragHits: 3,
  } as unknown as GroundTargetType;

  it('executes AI TSR-2 ALARM MAGNUM push ahead of TOT and suppresses Soviet SAM radars for the strike window', () => {
    const samDefense = new SamDefenseDirector();
    samDefense.enabled = true;
    const strike = new Strike({
      stores: () => [],
      removeStore: () => {},
      emit: () => {},
      groundAt: () => 50,
      windAt: () => ({ x: 0, y: 0, z: 0 }),
      rng: new Rng(12),
    });
    const sa11A: GroundTarget = { uid: 'sam-a', type: sa11Type, pos: { x: 40_000, y: 0, z: 50 }, headingRad: 0, destroyed: false, damage: 0 };
    const sa11B: GroundTarget = { uid: 'sam-b', type: sa11Type, pos: { x: 42_000, y: 2000, z: 50 }, headingRad: 0, destroyed: false, damage: 0 };
    strike.addGround([sa11A, sa11B]);

    const dir = new StrikePackageDirector({
      packageNumber: 121,
      packName: 'Operation Northern Watch',
      strikeTotS: 140,
      targetName: 'Egilsstaðir SAM Belt',
      targetPos: { x: 40_000, y: 0 },
      hostilitiesOpen: true,
      startAtIp: true,
      seadFlight: { callsign: 'BANSHEE 1-2', aircraftId: 'tsr2', aircraftLabel: 'BAC TSR-2 (SEAD)', totOffsetS: -55, totS: 85 },
      escortFlight: { callsign: 'SWORD 1-2', aircraftId: 'lightning-f6', aircraftLabel: 'BAC Lightning F.6', totOffsetS: -35, totS: 105 },
    });

    const rng = new Rng(12);
    // t = 7s: Lightning escort check-in
    const r1 = dir.step(7, { x: 5000, y: 0, z: 300 }, 240, { samDefense, strike }, rng);
    expect(r1.callouts.some((c) => c.callsign === 'SWORD 1')).toBe(true);
    expect(r1.snapshot.seadSuppressLeftS).toBe(0);

    // t = 15s: BANSHEE 1 pushes IP
    const r2 = dir.step(15, { x: 7000, y: 0, z: 300 }, 240, { samDefense, strike }, rng);
    expect(r2.callouts.some((c) => c.callsign === 'BANSHEE 1' && /pushing IP/i.test(c.text))).toBe(true);

    // t = 30s: BANSHEE 1 fires MAGNUM BAe ALARM volley -> suppresses SA-11 sites!
    const r3 = dir.step(30, { x: 11_000, y: 0, z: 300 }, 240, { samDefense, strike }, rng);
    expect(r3.callouts.some((c) => /MAGNUM/i.test(c.text))).toBe(true);
    expect(r3.seadImpacts.length).toBeGreaterThan(0);
    expect(samDefense.activeSuppressionRemainingS(30)).toBeGreaterThan(90);
    expect(samDefense.isSuppressed('sam-b', 50)).toBe(true);
    expect(r3.snapshot.windowState).toBe('WINDOW OPEN');

    // t = 128s: suppression down to <20s -> BANSHEE 1 warns radars coming back hot!
    const r4 = dir.step(128, { x: 25_000, y: 0, z: 300 }, 240, { samDefense, strike }, rng);
    expect(r4.callouts.some((c) => /coming back hot/i.test(c.text))).toBe(true);
  });
});
