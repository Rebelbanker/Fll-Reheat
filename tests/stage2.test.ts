import { describe, expect, it } from 'vitest';
import { collectCampaignSortieReport } from '../src/app/debriefCollector';
import { buildStrikePackage, generateMissions, natoAirLiveCounts, newCampaign, resolveCampaignTurn, type CampaignState, type SortieReport } from '../src/campaign/engine';
import { createCampaignAtStage } from '../src/campaign/presets';
import { buildCampaignAtmospherePlan } from '../src/campaign/atmospherePlan';
import { buildBriefingDossier } from '../src/campaign/narrative';
import { airfields } from '../src/data/airfields';
import { aircraftById } from '../src/data/aircraft';
import { buildCampaignAirTraffic, type AiFlightSpawn } from '../src/sim';

// Stage 2 of the AI overhaul: who flies before and after NATO relief, Soviet pairs, and losses that stay lost.

const traffic = (extra: Partial<Parameters<typeof buildCampaignAirTraffic>[0]> = {}): AiFlightSpawn[] => buildCampaignAirTraffic({
  phase: 2,
  turn: 5,
  hostilitiesOpen: true,
  objectivePos: { x: 380_000, y: 60_000 },
  playerPos: { x: 0, y: 0 },
  eastContested: true,
  kievAlive: true,
  fleetPos: { x: 400_000, y: 30_000 },
  sovietAirheadPos: { x: 381_000, y: 169_000 },
  sovietAirheadStage: 'fighter-ops',
  biarSovietFighterOps: true,
  aircraftLookup: (id) => aircraftById(id),
  ...extra,
});
const ids = (f: AiFlightSpawn[]) => f.map((x) => x.data.id);
const count = (f: AiFlightSpawn[], id: string) => ids(f).filter((x) => x === id).length;

const allAirfields = airfields();

const quiet: SortieReport = {
  missionId: 't', kind: 'RECON', destroyedUids: [], reconConfirmed: false, playerCrashed: false, landedAtAirfield: 'BIKF', airKills: 0,
};

describe('NATO air traffic before and after relief', () => {
  it('has no F-15C and no F-4J before relief, and Lightnings flying the patrol', () => {
    const f = traffic();
    expect(count(f, 'f-15c')).toBe(0);
    expect(count(f, 'f-4j')).toBe(0);
    expect(f.some((x) => x.role === 'Standing CAP')).toBe(true);
    expect(count(f, 'e-3a')).toBe(1);
    expect(count(f, 'p-3c')).toBe(1);
    // The P-3 is scenery: well to the west of Keflavík.
    expect(f.find((x) => x.data.id === 'p-3c')!.track.px).toBeLessThan(-100_000);
  });

  it('brings a pair of F-15Cs with relief, in place of the Lightning patrol, and never an F-4J patrol', () => {
    const f = traffic({ natoReliefArrived: true });
    expect(count(f, 'f-15c')).toBe(2);
    expect(count(f, 'f-4j')).toBe(0);
    expect(f.some((x) => x.role === 'Standing CAP')).toBe(false);
  });

  it('gives the Lightnings that are left to the escort first, then the Bear alert, then the patrol', () => {
    const escort = [{ role: 'escort' as const, aircraftId: 'lightning-f6', callsign: 'SWORD 1-2', cruiseKt: 480, altM: 7000, count: 2 }];
    const three = traffic({ natoAir: { 'lightning-f6': 3 }, packageFlights: escort }).filter((x) => x.data.id === 'lightning-f6');
    expect(three.filter((x) => x.escortPlayer)).toHaveLength(2);
    expect(three.map((x) => x.role).filter((r) => r.startsWith('QRA'))).toHaveLength(1);
    expect(three).toHaveLength(3);
    expect(count(traffic({ natoAir: { 'lightning-f6': 0 }, packageFlights: escort }), 'lightning-f6')).toBe(0);
  });

  it('does not fly an AWACS or a transport that has been lost', () => {
    const f = traffic({ natoAir: { 'e-3a': 0, 'c-141b': 0, 'c-130h': 1, 'vc10-c1': 1 } });
    expect(count(f, 'e-3a')).toBe(0);
    expect(count(f, 'c-141b')).toBe(0);
    expect(count(f, 'c-130h')).toBe(1);
  });

  it('sends Soviet fighters out in pairs, and a lone one only when that is all there is', () => {
    const f = traffic();
    for (const type of ['yak-38', 'mig-29', 'su-27s', 'mig-31']) expect(count(f, type)).toBe(2);
    expect(count(traffic({ sovietAirheadStage: 'supplying' }), 'mig-23mld')).toBe(2);
    expect(count(traffic({ sovietAir: { 'mig-29': 1 } }), 'mig-29')).toBe(1);
  });
});

describe('losses that stay lost', () => {
  it('starts with ten Lightnings and one E-3, and takes what is shot down out of them for good', () => {
    let c: CampaignState = newCampaign('normal', 7);
    expect(natoAirLiveCounts(c)).toMatchObject({ 'lightning-f6': 10, 'e-3a': 1 });
    c = resolveCampaignTurn(c, { ...quiet, destroyedBlueAirIds: ['lightning-f6', 'lightning-f6', 'c-130h'] });
    for (let i = 0; i < 6; i++) c = resolveCampaignTurn(c, quiet);
    expect(natoAirLiveCounts(c)['lightning-f6']).toBe(8);
    expect(natoAirLiveCounts(c)['c-130h']).toBe(3);
  });

  it('lists no escort in the strike package once the Lightnings are gone', () => {
    const c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const mission = generateMissions(c)[0]!;
    expect(buildStrikePackage(c, mission).flights.some((f) => f.role === 'escort')).toBe(true);
    c.natoAir!['lightning-f6'].available = 0;
    expect(buildStrikePackage(c, mission).flights.some((f) => f.role === 'escort')).toBe(false);
  });

  it('costs an airframe and a crew when the wingman is shot down, and a replacement crew arrives later', () => {
    // A campaign still in peacetime, so that a dozen idle turns cannot end it in defeat.
    const start = newCampaign('normal', 7);
    const frames = start.squadron.airframesAvailable;
    const crews = () => c.squadron.roster!.filter((p) => !p.isPlayer && p.status === 'active').length;
    let c = resolveCampaignTurn(start, { ...quiet, wingmanLost: true });
    expect(c.squadron.airframesLost).toBe(start.squadron.airframesLost + 1);
    // The ferry may bring one back in the same turn, so the count is at most what it was.
    expect(c.squadron.airframesAvailable).toBeLessThanOrEqual(frames);
    expect(c.squadron.roster!.find((p) => p.callsign === 'VULCAN 2')!.status).toBe('mia');
    expect(crews()).toBe(4);
    for (let i = 0; i < 12; i++) c = resolveCampaignTurn(c, quiet);
    expect(crews()).toBe(5);
  });

  it('never loses a wingman by chance when none was shot down', () => {
    let c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    for (let i = 0; i < 12; i++) c = resolveCampaignTurn(c, { ...quiet, playerCrashed: true, landedAtAirfield: null });
    expect(c.squadron.roster!.filter((p) => p.status === 'mia')).toHaveLength(0);
  });

  it('reports kills by who did them, and keeps the wingman out of the other friendly losses', () => {
    const air = (id: string, team: 'red' | 'blue', type: string, creditedTo: string | null) => ({ id, team, data: { id: type }, down: true, creditedTo }) as never;
    const report = collectCampaignSortieReport({
      mission: { id: 't', kind: 'ANTI-SHIP' },
      simState: { crashed: null, pos: { x: 0, y: 0, z: 0 }, data: { weightOnWheels: false } as never },
      endReason: 'debrief' as never,
      capturedAtAirfield: null,
      evacuationCompleted: false,
      reconConfirmed: false,
      airKillsCount: 1,
      groundTargets: [],
      airTargets: [
        air('a', 'red', 'mig-29', 'me'), air('b', 'red', 'mig-29', 'wingman'), air('c', 'red', 'yak-38', 'lightning-f6-1'), air('d', 'red', 'yak-38', null),
        air('wingman', 'blue', 'tsr2', 'x'), air('e', 'blue', 'lightning-f6', 'x'),
      ],
      initialStores: [],
      remainingStores: [],
      friendlyLandingFields: [],
      wingmanKills: 1,
      wingmanAlive: false,
    });
    expect(report.airKills).toBe(1);
    expect(report.wingmanAirKills).toBe(1);
    expect(report.destroyedAirIds).toHaveLength(4);
    expect(report.destroyedBlueAirIds).toEqual(['lightning-f6']);
    expect(report.wingmanLost).toBe(true);
  });
});

describe('what the player is told and shown', () => {
  const rampIds = (c: CampaignState): string[] => buildCampaignAtmospherePlan(c, allAirfields).airbases.find((a) => a.airfieldId === 'BIKF')!.aircraft.map((a) => a.aircraftId);

  it('parks no F-15C or F-4J at Keflavik before relief at any stage, and no Lightning once they are gone', () => {
    for (const stage of ['stage-1-200nm', 'stage-2-hot-bieg', 'stage-3-beachhead'] as const) {
      const c = createCampaignAtStage(stage);
      expect(rampIds(c).filter((id) => id === 'f-15c' || id === 'f-4j')).toEqual([]);
      c.natoAir!['lightning-f6'].available = 0;
      expect(rampIds(c)).not.toContain('lightning-f6');
    }
  });

  it('briefs the Lightning count, and mentions F-15Cs only once relief is in', () => {
    const c = createCampaignAtStage('stage-3-beachhead');
    c.natoAir!['lightning-f6'].available = 7;
    const support = () => buildBriefingDossier(c, generateMissions(c)[0]!).friendlySupport.join('\n');
    expect(support()).toContain('7 of 10 left');
    expect(support()).not.toContain('F-15C');
    c.natoReliefArrived = true;
    expect(support()).toContain('F-15C');
  });
});
