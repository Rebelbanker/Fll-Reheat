import { describe, expect, it } from 'vitest';
import {
  advanceCampaignStandDown,
  buildStrategicForecast,
  buildStrikePackage,
  computeFrontAdvanceRate,
  createCampaignAtStage,
  generateMissions,
  newCampaign,
  resolveCampaignTurn,
  spawnCampaignWorldTargets,
} from '../src/campaign/engine';
import { groundContent } from '../src/data/ground';
import { buildWaypointRoute } from '../src/mission/waypoints';

const HOME = { id: 'BIKF', name: 'Keflavik', x: -886, y: 1 };
const flat = () => 0;

describe('Strategic Situation Forecast & Frontline-vs-Relief Race', () => {
  it('forecasts Turn 1 peacetime posture without mutating input state', () => {
    const c = newCampaign('normal', 1986);
    const snap = buildStrategicForecast(c);
    expect(snap.theaterPosture).toBe('PEACETIME');
    expect(snap.reliefRace.verdict).toBe('peacetime');
    expect(snap.fronts).toHaveLength(2);
    expect(snap.fronts.every((f) => !f.active && f.threatLevel === 'inactive')).toBe(true);
    expect(snap.upcomingClocks.some((ck) => ck.hoursRemaining === 12)).toBe(true);
    expect(snap.recommendedPriorities[0]?.missionKind).toBe('RECON');
    expect(c.squadron.maintenanceQueue).toBeDefined();
  });

  it('matches computeFrontAdvanceRate exactly with resolveCampaignTurn ground push', () => {
    let c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const north = c.fronts.find((f) => f.id === 'north')!;
    const south = c.fronts.find((f) => f.id === 'south')!;
    const prevNorth = north.progressPct;
    const prevSouth = south.progressPct;
    const predNorth = computeFrontAdvanceRate(c, north, 0);
    const predSouth = computeFrontAdvanceRate(c, south, 0);

    const m = generateMissions(c)[0]!;
    c = resolveCampaignTurn(c, {
      missionId: m.id,
      kind: m.kind,
      destroyedUids: [],
      reconConfirmed: false,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });

    expect(c.fronts.find((f) => f.id === 'north')!.progressPct - prevNorth).toBe(predNorth.pushPct);
    expect(c.fronts.find((f) => f.id === 'south')!.progressPct - prevSouth).toBe(predSouth.pushPct);
  });

  it('detects losing Relief Race, halted fronts, maintenance queue, and low-ordnance depot alerts', () => {
    const c = createCampaignAtStage('stage-5-last-stand', 'normal', 42);
    c.natoReliefEtaHour = c.elapsedHours + 24;
    c.ordnanceDepot!.seaEagle = 2;
    c.ordnanceDepot!.alarm = 0;
    c.squadron.maintenanceQueue = [
      { id: 'maint-test', callsign: 'VULCAN-2', readyAtHour: c.elapsedHours + 6, reason: '45% battle damage — HAS structural repair' },
    ];

    const snap = buildStrategicForecast(c);
    expect(snap.theaterPosture).toBe('CRITICAL');
    expect(snap.reliefRace.verdict).toBe('losing');
    expect(snap.reliefRace.marginHours).toBeLessThan(0);
    expect(snap.squadron.airframesInMaintenance).toBe(1);
    expect(snap.squadron.lowOrdnanceAlerts.some((a) => a.includes('Sea Eagle: LOW (2 left)'))).toBe(true);
    expect(snap.squadron.lowOrdnanceAlerts.some((a) => a.includes('BAe ALARM: DEPLETED (0 left)'))).toBe(true);
    expect(snap.upcomingClocks.some((ck) => ck.label.includes('VULCAN-2'))).toBe(true);

    // Chronological order check
    for (let i = 1; i < snap.upcomingClocks.length; i++) {
      expect(snap.upcomingClocks[i]!.hoursRemaining).toBeGreaterThanOrEqual(snap.upcomingClocks[i - 1]!.hoursRemaining);
    }

    // Halting all spearhead units switches verdict to safe
    for (const fm of c.formations) {
      if (fm.kind === 'armour-column') {
        for (const u of fm.units) u.destroyed = true;
      }
    }
    const haltedSnap = buildStrategicForecast(c);
    expect(haltedSnap.fronts.every((f) => f.threatLevel === 'halted')).toBe(true);
    expect(haltedSnap.reliefRace.verdict).toBe('safe');
  });
});

describe('Per-Mission & Per-Flight Primary and Secondary Targets', () => {
  it('assigns distinct live primary and secondary targets to every hot mission and every package flight', () => {
    const c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const missions = generateMissions(c);
    expect(missions.length).toBeGreaterThanOrEqual(4);

    for (const m of missions) {
      expect(m.primaryTarget).toBeDefined();
      expect(m.primaryTarget!.name).toBeTruthy();
      expect(m.secondaryTarget).toBeTruthy();
      expect(m.secondaryTarget!.focusId).not.toBe(m.primaryTarget!.focusId);

      const pkg = buildStrikePackage(c, m, { startAtIp: false });
      expect(pkg.flights.length).toBeGreaterThanOrEqual(2);
      for (const fl of pkg.flights) {
        expect(fl.primaryTarget).toBeDefined();
        expect(fl.primaryTarget.name.length).toBeGreaterThan(0);
        expect(fl.secondaryTarget).toBeTruthy();
        expect(fl.secondaryTarget!.name.length).toBeGreaterThan(0);
        if (fl.primaryTarget.focusId && fl.secondaryTarget!.focusId) {
          expect(fl.secondaryTarget!.focusId).not.toBe(fl.primaryTarget.focusId);
        }
      }
    }
  });

  it('adds a cycleable 2ND steerpoint in buildWaypointRoute when mission has a secondaryTarget', () => {
    const c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const m = generateMissions(c).find((x) => x.kind === 'ANTI-SHIP')!;
    const groundTypes = groundContent().types;
    const worldTargets = spawnCampaignWorldTargets(c, flat, groundTypes);

    const route = buildWaypointRoute({
      playerPos: { x: 0, y: 0, z: 1000 },
      homeAirfield: HOME,
      groundAt: flat,
      mission: m,
      hostilitiesOpen: true,
      reconConfirmed: false,
      groundTargets: worldTargets,
      airTargets: [],
      designatedAirId: null,
      hasAgOrdnance: true,
      rangeEnabled: false,
    }, [{ id: 'BIRK', name: 'Reykjavík', x: 32_536, y: 16_257 }]);

    const secWp = route.find((w) => w.code === '2ND');
    expect(secWp).toBeDefined();
    expect(secWp!.label).toContain('2ND TGT');
    expect(route.some((w) => w.code === 'RTB')).toBe(true);
    expect(route.some((w) => w.code === 'ALT')).toBe(true);
  });
});

describe('Squadron Maintenance Queue, Wingman Credit, Ground Partial Damage & Stand-Down', () => {
  it('enqueues battle-damaged aircraft for 6h HAS repair and returns them on schedule', () => {
    let c = createCampaignAtStage('stage-2-hot-bieg', 'normal', 1986);
    c.squadron.nextReplacementHour = c.elapsedHours + 12;
    const startAvail = c.squadron.airframesAvailable;
    const m1 = generateMissions(c)[0]!;

    c = resolveCampaignTurn(c, {
      missionId: m1.id,
      kind: m1.kind,
      destroyedUids: [],
      reconConfirmed: false,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
      playerDamagePct: 48,
      wingmanKills: 3,
      wingmanLost: false,
    });

    expect(c.squadron.airframesAvailable).toBe(startAvail - 1);
    expect(c.squadron.maintenanceQueue).toHaveLength(1);
    const wing = c.squadron.roster!.find((p) => !p.isPlayer)!;
    expect(wing.groundKills + wing.navalKills).toBe(3);
    expect(wing.medals).toContain('DFC');

    // Stand down +3h (1st cycle: repair not complete yet, sortie count does NOT increment)
    const sortiesBeforeStandDown = c.score.sortiesFlown;
    c = advanceCampaignStandDown(c);
    expect(c.score.sortiesFlown).toBe(sortiesBeforeStandDown);
    expect(c.squadron.maintenanceQueue).toHaveLength(1);

    // Stand down +3h (2nd cycle: 6h elapsed -> repaired jet returns to flight line!)
    c = advanceCampaignStandDown(c);
    expect(c.score.sortiesFlown).toBe(sortiesBeforeStandDown);
    expect(c.squadron.maintenanceQueue).toHaveLength(0);
    expect(c.squadron.airframesAvailable).toBe(startAvail);
  });

  it('persists partial ground target damage across turns and spawns it into 3D world', () => {
    let c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const col = c.formations.find((f) => f.kind === 'armour-column')!;
    const unit = col.units[0]!;
    const m = generateMissions(c).find((x) => x.kind === 'GROUND-ATTACK')!;

    c = resolveCampaignTurn(c, {
      missionId: m.id,
      kind: 'GROUND-ATTACK',
      destroyedUids: [],
      damagedUnits: [{ uid: unit.uid, damage: 0.62 }],
      reconConfirmed: false,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
      secondaryTargetFocusId: m.secondaryTarget?.focusId ?? null,
    });

    const updatedUnit = c.formations.find((f) => f.id === col.id)!.units.find((u) => u.uid === unit.uid)!;
    expect(updatedUnit.damage).toBeCloseTo(0.62, 2);

    const spawned = spawnCampaignWorldTargets(c, flat, groundContent().types);
    expect(spawned.find((g) => g.uid === unit.uid)!.damage).toBeCloseTo(0.62, 2);
  });
});
