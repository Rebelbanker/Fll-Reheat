import { describe, expect, it } from 'vitest';
import { generateMissions, newCampaign, resolveCampaignTurn, spawnCampaignWorldTargets } from '../src/campaign/engine';
import { groundContent } from '../src/data/ground';
import { findPrimaryObjectiveTarget, reconOverflightRadiusM, resolveNextWaypoint } from '../src/mission/waypoints';

const HOME = { id: 'BIKF', name: 'Keflavik', x: -886, y: 1 };
const flat = () => 0;

describe('Strike Fighters 2 easy-mode next-waypoint indicator', () => {
  const groundTypes = groundContent().types;

  it('points to the Soviet flagship (Murmansk) on Turn 1 until overflight completes, then switches to Home Airfield (BIKF)', () => {
    const cmp = newCampaign('cadet', 1986);
    const mission = generateMissions(cmp)[0]!;
    expect(mission.kind).toBe('RECON');
    const worldTargets = spawnCampaignWorldTargets(cmp, flat, groundTypes);

    const flagship = findPrimaryObjectiveTarget(mission, worldTargets);
    expect(flagship).not.toBeNull();
    expect(flagship!.uid).toBe('okp-murmansk');

    // Before overflight: waypoint points straight to the Soviet flagship.
    const before = resolveNextWaypoint({
      playerPos: { x: flagship!.pos.x - 27_000, y: flagship!.pos.y, z: 2500 },
      homeAirfield: HOME,
      groundAt: flat,
      mission,
      hostilitiesOpen: false,
      reconConfirmed: false,
      groundTargets: worldTargets,
      airTargets: [],
      designatedAirId: null,
      hasAgOrdnance: false,
      rangeEnabled: false,
    });
    expect(before.kind).toBe('flagship');
    expect(before.objectiveComplete).toBe(false);
    expect(before.label).toContain('SOVIET FLAGSHIP');
    expect(before.label).toContain('Murmansk');
    expect(before.pos.x).toBe(flagship!.pos.x);
    expect(before.pos.y).toBe(flagship!.pos.y);

    // Turn 1 peacetime overflight requires actually flying over the flagship (not instant trigger at 15 NM IP).
    const rad = reconOverflightRadiusM(false, 'SEA');
    expect(rad.visualM).toBeLessThan(5_000);
    expect(rad.radarM).toBeLessThan(5_000);

    // Once overflight completes: waypoint automatically switches to Home Airfield (RTB BIKF).
    const after = resolveNextWaypoint({
      playerPos: { x: flagship!.pos.x, y: flagship!.pos.y, z: 1200 },
      homeAirfield: HOME,
      groundAt: flat,
      mission,
      hostilitiesOpen: false,
      reconConfirmed: true,
      groundTargets: worldTargets,
      airTargets: [],
      designatedAirId: null,
      hasAgOrdnance: false,
      rangeEnabled: false,
    });
    expect(after.kind).toBe('home');
    expect(after.objectiveComplete).toBe(true);
    expect(after.label).toContain('BIKF');
    expect(after.pos.x).toBe(HOME.x);
    expect(after.pos.y).toBe(HOME.y);
  });

  it('points to the Kirov flagship on Anti-Ship strike and advances to RTB once objective targets are destroyed or Winchester after hits', () => {
    let cmp = newCampaign('normal', 1986);
    const m1 = generateMissions(cmp)[0]!;
    cmp = resolveCampaignTurn(cmp, {
      missionId: m1.id, kind: 'RECON', destroyedUids: [], reconConfirmed: true,
      playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
    });
    const m2s = generateMissions(cmp);
    const kugMission = m2s.find((m) => m.kind === 'ANTI-SHIP' && m.focusId === 'tf-kug')!;
    expect(kugMission).toBeDefined();

    const worldTargets = spawnCampaignWorldTargets(cmp, flat, groundTypes);
    const wp1 = resolveNextWaypoint({
      playerPos: { x: kugMission.ipX, y: kugMission.ipY, z: 2000 },
      homeAirfield: HOME,
      groundAt: flat,
      mission: kugMission,
      hostilitiesOpen: true,
      reconConfirmed: false,
      groundTargets: worldTargets,
      airTargets: [],
      designatedAirId: null,
      hasAgOrdnance: true,
      rangeEnabled: false,
    });
    expect(wp1.kind).toBe('flagship');
    expect(wp1.label).toContain('Kirov');

    // Sink Kirov and expend remaining Sea Eagles -> waypoint advances to RTB BIKF.
    const kirov = worldTargets.find((g) => g.uid === 'kug-kirov')!;
    kirov.destroyed = true;
    const wpDone = resolveNextWaypoint({
      playerPos: { x: kugMission.targetX, y: kugMission.targetY, z: 1500 },
      homeAirfield: HOME,
      groundAt: flat,
      mission: kugMission,
      hostilitiesOpen: true,
      reconConfirmed: false,
      groundTargets: worldTargets,
      airTargets: [],
      designatedAirId: null,
      hasAgOrdnance: false,
      rangeEnabled: false,
    });
    expect(wpDone.kind).toBe('home');
    expect(wpDone.objectiveComplete).toBe(true);
    expect(wpDone.label).toContain('BIKF');
  });
});
