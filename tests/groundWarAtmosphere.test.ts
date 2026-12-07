import { describe, expect, it } from 'vitest';
import {
  buildCampaignAtmospherePlan,
  buildFreeFlightAtmospherePlan,
  isClearOfAirfieldRunways,
} from '../src/campaign/atmospherePlan';
import {
  createCampaignAtStage,
  DEV_CAMPAIGN_STAGES,
  spawnCampaignWorldTargets,
} from '../src/campaign/engine';
import { airfields } from '../src/data/airfields';
import { groundContent } from '../src/data/ground';
import { GroundWarSystem } from '../src/sim';

const allAirfields = airfields();
const allGroundTypes = groundContent().types;
const flatLandAt = (x: number, _y: number) => (x > 365_000 && _y < 48_000 ? 0 : 45);

describe('Stage-Appropriate Airbase & Living Ground War Atmosphere', () => {
  it('keeps every placed aircraft and base prop safely clear of EVERY runway across all 7 campaign stages', () => {
    for (const preset of DEV_CAMPAIGN_STAGES) {
      const c = createCampaignAtStage(preset.id);
      const plan = buildCampaignAtmospherePlan(c, allAirfields);
      expect(plan.airbases.length).toBeGreaterThanOrEqual(6);

      for (const ab of plan.airbases) {
        const geom = allAirfields.find((a) => a.id === ab.airfieldId)!;
        expect(geom).toBeDefined();
        for (const ac of ab.aircraft) {
          expect(
            isClearOfAirfieldRunways(geom.runways, ac.x, ac.y, 95),
            `${preset.id} ${ab.airfieldId} aircraft ${ac.aircraftId} encroached on runway`,
          ).toBe(true);
        }
        for (const pr of ab.props) {
          if (pr.kind === 'runway-crater') continue;
          expect(
            isClearOfAirfieldRunways(geom.runways, pr.x, pr.y, 65),
            `${preset.id} ${ab.airfieldId} prop ${pr.kind} encroached on runway`,
          ).toBe(true);
        }
      }
    }
  });

  it('keeps Stage 1 (200 NM Peacetime Weapons Hold) completely calm with peacetime NATO readiness at Keflavík', () => {
    const c = createCampaignAtStage('stage-1-200nm');
    const plan = buildCampaignAtmospherePlan(c, allAirfields);
    expect(plan.hostilitiesOpen).toBe(false);
    expect(plan.battleZones).toHaveLength(0);

    const bikf = plan.airbases.find((a) => a.airfieldId === 'BIKF')!;
    expect(bikf.beaconMode).toBe('peacetime');
    expect(bikf.aircraft.some((a) => a.aircraftId === 'tsr2')).toBe(true);
    // The F-15Cs only arrive with NATO relief; the E-3A and P-3C work from Greenland and are not parked here.
    expect(bikf.aircraft.some((a) => ['f-15c', 'f-4j', 'e-3a', 'p-3c'].includes(a.aircraftId))).toBe(false);
    const relieved = buildCampaignAtmospherePlan({ ...c, natoReliefArrived: true }, allAirfields).airbases.find((a) => a.airfieldId === 'BIKF')!;
    expect(relieved.aircraft.some((a) => a.aircraftId === 'f-15c')).toBe(true);
    expect(bikf.aircraft.some((a) => a.aircraftId === 'lightning-f6')).toBe(true);
    expect(bikf.props.some((p) => p.kind === 'alert-strobe')).toBe(false);

    const freePlan = buildFreeFlightAtmospherePlan(allAirfields);
    expect(freePlan.battleZones).toHaveLength(0);
    expect(freePlan.airbases.find((a) => a.airfieldId === 'BIKF')?.beaconMode).toBe('peacetime');
  });

  it('escalates Stage 2 (HOT + BIEG seized) with surge airlift, VDV airhead, Murmansk bombardment, and unopposed Route 1 advance', () => {
    const c = createCampaignAtStage('stage-2-hot-bieg');
    const plan = buildCampaignAtmospherePlan(c, allAirfields);

    const bikf = plan.airbases.find((a) => a.airfieldId === 'BIKF')!;
    expect(bikf.beaconMode).toBe('wartime-surge');
    expect(bikf.aircraft.some((a) => a.aircraftId === 'c-141b')).toBe(true);
    expect(bikf.props.some((p) => p.kind === 'alert-strobe')).toBe(true);
    expect(bikf.props.some((p) => p.kind === 'nato-sam')).toBe(true);

    const bieg = plan.airbases.find((a) => a.airfieldId === 'BIEG')!;
    expect(bieg.owner).toBe('soviet');
    expect(bieg.airheadStage).toBe('seized');
    expect(bieg.aircraft.some((a) => a.aircraftId === 'il-76md')).toBe(true);

    expect(plan.battleZones.some((z) => z.id === 'murmansk-shore-bombardment')).toBe(true);
    const northFront = plan.battleZones.find((z) => z.id === 'front-north')!;
    expect(northFront.kind).toBe('frontline-unopposed');
    expect(northFront.twoSided).toBe(false);
  });

  it('reflects Soviet airhead staging (fighter-ops vs cratered) and T+48h NATO Marine two-sided frontline battles', () => {
    const c3 = createCampaignAtStage('stage-3-beachhead');
    const p3 = buildCampaignAtmospherePlan(c3, allAirfields);
    const bieg3 = p3.airbases.find((a) => a.airfieldId === 'BIEG')!;
    expect(bieg3.airheadStage).toBe('fighter-ops');
    expect(bieg3.aircraft.some((a) => a.aircraftId === 'su-27s')).toBe(true);
    expect(bieg3.aircraft.some((a) => a.aircraftId === 'mig-29')).toBe(true);
    expect(p3.battleZones.some((z) => z.id === 'bihn-beachhead')).toBe(true);

    // Crater BIEG and enable T+48h NATO Marine relief
    c3.airfields.find((a) => a.id === 'BIEG')!.airheadStage = 'cratered';
    c3.airfields.find((a) => a.id === 'BIEG')!.operational = false;
    c3.natoReliefArrived = true;
    for (const f of c3.fronts) f.natoStrength = 35;

    const pCrater = buildCampaignAtmospherePlan(c3, allAirfields);
    const biegCrater = pCrater.airbases.find((a) => a.airfieldId === 'BIEG')!;
    expect(biegCrater.beaconMode).toBe('cratered-blackout');
    expect(biegCrater.props.some((p) => p.kind === 'runway-crater')).toBe(true);
    expect(biegCrater.props.some((p) => p.kind === 'repair-truck')).toBe(true);
    expect(biegCrater.aircraft.every((a) => a.damaged)).toBe(true);
    expect(pCrater.battleZones.some((z) => z.id === 'cratered-bieg')).toBe(true);

    const southFront = pCrater.battleZones.find((z) => z.id === 'front-south')!;
    expect(southFront.kind).toBe('frontline-battle');
    expect(southFront.twoSided).toBe(true);
    expect(pCrater.battleZones.some((z) => z.id === 'nato-hellisheidi-line')).toBe(true);

    // Stage 4 Akureyri fighter-ops deploys MiG-31 Foxhound
    const c4 = createCampaignAtStage('stage-4-akureyri');
    c4.airfields.find((a) => a.id === 'BIAR')!.airheadStage = 'fighter-ops';
    const p4 = buildCampaignAtmospherePlan(c4, allAirfields);
    expect(p4.airbases.find((a) => a.airfieldId === 'BIAR')?.aircraft.some((a) => a.aircraftId === 'mig-31')).toBe(true);
    expect(p4.airbases.find((a) => a.airfieldId === 'BIKF')?.beaconMode).toBe('crisis-alert');
  });

  it('builds Stage 6 Evacuation (burning Reykjavík visible from Keflavík) and Stage 7 Victory calm stand-down', () => {
    const c6 = createCampaignAtStage('stage-6-evac');
    const p6 = buildCampaignAtmospherePlan(c6, allAirfields);
    expect(p6.airbases.find((a) => a.airfieldId === 'BIKF')?.beaconMode).toBe('evacuation');
    const cityFires = p6.battleZones.filter((z) => z.kind === 'burning-city');
    expect(cityFires.length).toBeGreaterThanOrEqual(4);
    expect(cityFires.every((z) => z.visibleRangeM >= 70_000)).toBe(true);
    expect(p6.battleZones.some((z) => z.id === 'keflavik-evac-burn-pit')).toBe(true);

    const c7 = createCampaignAtStage('stage-7-victory');
    const p7 = buildCampaignAtmospherePlan(c7, allAirfields);
    expect(p7.airbases.find((a) => a.airfieldId === 'BIKF')?.beaconMode).toBe('peacetime');
    expect(p7.battleZones.every((z) => z.kind === 'aftermath' && z.tracerRateHz === 0 && z.artilleryRateHz === 0)).toBe(true);
  });

  it('advances mobile Route 1 convoys & underway ships in real time, halts destroyed/anchored units, and simulates two-sided firefights', () => {
    const c = createCampaignAtStage('stage-3-beachhead');
    c.natoReliefArrived = true;
    for (const f of c.fronts) f.natoStrength = 30;
    const plan = buildCampaignAtmospherePlan(c, allAirfields);
    const targets = spawnCampaignWorldTargets(c, flatLandAt, allGroundTypes);

    const mobileTank = targets.find((t) => t.mobile && !t.destroyed)!;
    const anchoredShip = targets.find((t) => t.type.kind === 'ship' && t.anchored)!;
    const underwayShip = targets.find((t) => t.type.kind === 'ship' && !t.anchored)!;
    expect(mobileTank).toBeDefined();
    expect(anchoredShip).toBeDefined();
    expect(underwayShip).toBeDefined();

    const startTankX = mobileTank.pos.x;
    const startTankY = mobileTank.pos.y;
    const startAnchoredX = anchoredShip.pos.x;
    const startUnderwayX = underwayShip.pos.x;

    const gw = new GroundWarSystem({
      zones: plan.battleZones,
      routes: plan.routes,
      hostilitiesOpen: true,
      seed: 42,
    });

    const southZone = plan.battleZones.find((z) => z.id === 'front-south')!;
    let sawSoviet = false;
    let sawNato = false;
    let sawArtillery = false;
    for (let i = 0; i < 600; i++) {
      gw.step(0.05, targets, { x: southZone.x, y: southZone.y, z: 400 }, () => (i === -1 ? 0 : 40));
      for (const tr of gw.tracers) {
        if (tr.faction === 'soviet') sawSoviet = true;
        if (tr.faction === 'nato') sawNato = true;
      }
      if (gw.bursts.length > 0) sawArtillery = true;
    }

    // Convoy rolled along Route 1 while anchored ship stayed put
    expect(Math.hypot(mobileTank.pos.x - startTankX, mobileTank.pos.y - startTankY)).toBeGreaterThan(200);
    expect(anchoredShip.pos.x).toBe(startAnchoredX);
    // Destroyed convoy unit immediately halts
    mobileTank.destroyed = true;
    const deadX = mobileTank.pos.x;
    gw.step(1.0, targets, { x: southZone.x, y: southZone.y, z: 400 }, () => 40);
    expect(mobileTank.pos.x).toBe(deadX);

    // Underway ship steams over sea (groundAt === 0)
    gw.step(2.0, [underwayShip], { x: underwayShip.pos.x, y: underwayShip.pos.y, z: 400 }, () => 0);
    expect(underwayShip.pos.x).not.toBe(startUnderwayX);

    // Two-sided NATO relief frontline produced both Soviet and NATO tracers + artillery bursts
    expect(sawSoviet).toBe(true);
    expect(sawNato).toBe(true);
    expect(sawArtillery).toBe(true);
  });
});
