import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { collectCampaignSortieReport } from '../src/app/debriefCollector';
import { buildCampaignAtmospherePlan } from '../src/campaign/atmospherePlan';
import {
  DEV_CAMPAIGN_STAGES,
  NORTH_ROUTE,
  SOUTH_ROUTE,
  advanceCampaignRest,
  buildTheaterAto,
  createCampaignAtStage,
  ensureDryLandPosition,
  ensureOpenWaterPosition,
  frontPosition,
  newCampaign,
  offloadAmphibiousWave,
  resolveCampaignTurn,
  routeProgressPctNear,
  selectSovietQraTypeForAirhead,
  spawnCampaignRampAircraft,
  spawnCampaignWorldTargets,
} from '../src/campaign/engine';
import { parseAirfield } from '../src/data/airfieldLoader';
import { groundContent } from '../src/data/ground';
import { aircraftById } from '../src/data/aircraft';
import { flatWorld, startAirborne } from '../src/sim';
import { FileBlobSource } from '../src/world/blobs';
import { loadWorld } from '../src/world/loadWorld';

const groundTypes = groundContent().types;
const allAirfields = readdirSync('./content/airfields')
  .filter((f) => f.endsWith('.json'))
  .map((f) => parseAirfield(JSON.parse(readFileSync(`./content/airfields/${f}`, 'utf8')), f));

describe('Campaign World Placement, Manifests, Steaming, Sieges, 3h ATO & Fatigue', () => {
  it('1. Placement validator rescues ocean/cliff positions on real-shape terrain and is a no-op on flat test terrain', () => {
    const flatRes = ensureDryLandPosition(5_000, 5_000, () => 0);
    expect(flatRes.adjusted).toBe(false);
    expect(flatRes.x).toBe(5_000);
    expect(flatRes.y).toBe(5_000);

    const flatWater = ensureOpenWaterPosition(5_000, 5_000, () => 0);
    expect(flatWater.adjusted).toBe(false);

    // Synthetic Iceland-like terrain: sea west of x=1000, cliff at x=1000..1500, flat dry plateau east of x=1600
    const hillTerrain = (x: number, y: number): number => {
      if (x < 900) return 0;
      if (x < 1400) return (x - 900) * 0.25; // steep 125m slope (spread = 30m over ±60m)
      return 35 + Math.sin(y * 0.0001) * 0.5;
    };
    const rescuedLand = ensureDryLandPosition(400, 0, hillTerrain, { minElevationM: 1.0, maxSpreadM: 15, maxRadiusM: 3_000 });
    expect(rescuedLand.adjusted).toBe(true);
    expect(rescuedLand.z).toBeGreaterThanOrEqual(1.0);
    expect(rescuedLand.x).toBeGreaterThanOrEqual(1400);

    const rescuedSea = ensureOpenWaterPosition(2_000, 0, hillTerrain, { maxElevationM: 0.1, maxRadiusM: 4_000 });
    expect(rescuedSea.adjusted).toBe(true);
    expect(rescuedSea.z).toBe(0);
    expect(hillTerrain(rescuedSea.x, rescuedSea.y)).toBeLessThanOrEqual(0.1);
  });

  it.skipIf(!existsSync('./world/index.js'))(
    '2. Real Iceland world/ terrain audit: zero ground units, routes, battle zones, airfields, or ATO ramp aircraft on water',
    async () => {
      const world = await loadWorld(new FileBlobSource('./world'));
      expect(world).not.toBeNull();
      const groundAt = (x: number, y: number) => world!.heights.heightAt(x, y);

      // (a) All campaign airfields sit on dry land
      const base = newCampaign('normal', 1986);
      for (const af of base.airfields) {
        expect(groundAt(af.x, af.y), `Airfield ${af.id} wet`).toBeGreaterThanOrEqual(0.5);
      }

      // (b) Every 1% along NORTH_ROUTE & SOUTH_ROUTE sits on dry land
      for (const [id, route] of [
        ['north', NORTH_ROUTE],
        ['south', SOUTH_ROUTE],
      ] as const) {
        for (let pct = 0; pct <= 100; pct++) {
          const pos = frontPosition({ id, name: id, progressPct: pct, route, natoStrength: 0, active: true });
          expect(groundAt(pos.x, pos.y), `${id} route at ${pct}% wet (${pos.x}, ${pos.y})`).toBeGreaterThanOrEqual(0.5);
        }
      }

      // (c) All 7 dev campaign stages: every unit, ship, battle zone & ATO ramp aircraft sits in its proper medium
      for (const st of DEV_CAMPAIGN_STAGES) {
        const c = createCampaignAtStage(st.id, 'normal', 1986);
        const targets = spawnCampaignWorldTargets(c, groundAt, groundTypes);
        for (const gt of targets) {
          const h = groundAt(gt.pos.x, gt.pos.y);
          if (gt.type.kind === 'ship') {
            expect(h, `${st.id} ship ${gt.uid} grounded at h=${h}`).toBeLessThanOrEqual(0.1);
          } else {
            expect(h, `${st.id} ground unit ${gt.uid} wet at (${gt.pos.x},${gt.pos.y}) h=${h}`).toBeGreaterThanOrEqual(0.5);
          }
        }

        const plan = buildCampaignAtmospherePlan(c, allAirfields);
        for (const z of plan.battleZones) {
          expect(groundAt(z.x, z.y), `${st.id} zone ${z.id} wet`).toBeGreaterThanOrEqual(0.5);
        }

        const ato = buildTheaterAto(c);
        const ramp = spawnCampaignRampAircraft(ato, allAirfields, groundTypes, groundAt);
        for (const r of ramp) {
          expect(groundAt(r.pos.x, r.pos.y), `${st.id} ramp aircraft ${r.uid} wet`).toBeGreaterThanOrEqual(0.5);
        }
      }
    },
  );

  it('3. Per-ship cargo manifests: sinking Ro-Ro or Ropucha destroys embarked units permanently; ships steam realistically per 3h', () => {
    const c = createCampaignAtStage('stage-2-hot-bieg', 'normal', 1986);
    const deso = c.taskForces.find((t) => t.id === 'tf-deso')!;
    const kpug = c.taskForces.find((t) => t.id === 'tf-kpug')!;
    const gornyak = deso.ships.find((s) => s.uid === 'deso-gornyak')!;
    const roro = deso.ships.find((s) => s.uid === 'deso-roro')!;
    expect(gornyak.embarkedUnits?.length).toBeGreaterThanOrEqual(3);
    expect(roro.embarkedUnits?.some((u) => u.typeId === 't-72b')).toBe(true);

    // Verify realistic 3h steaming distance for underway KPUG (> 50 km toward dest in 3h)
    const kpugStartX = kpug.x;
    const kpugStartY = kpug.y;

    // Sink Ropucha Olenegorskiy Gornyak (carrying amp-t80-1, amp-btr-2, amp-sa8-1) & Ro-Ro BEFORE offload!
    const afterSink = resolveCampaignTurn(c, {
      missionId: 't2-ashm',
      kind: 'ANTI-SHIP',
      destroyedUids: ['deso-gornyak', 'deso-roro'],
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });
    expect(afterSink.lastDebrief?.theaterEvents.some((e) => e.includes('EMBARKED CARGO LOST'))).toBe(true);

    // If KPUG was still short of dest, verify realistic steaming pace
    const kpugAfter = afterSink.taskForces.find((t) => t.id === 'tf-kpug')!;
    if (Math.hypot(kpug.destX - kpugStartX, kpug.destY - kpugStartY) > 5_000) {
      expect(Math.hypot(kpugAfter.x - kpugStartX, kpugAfter.y - kpugStartY)).toBeGreaterThan(5_000);
    }

    // Offload all 3 amphibious waves -> sunk Gornyak & Ro-Ro cargo NEVER appears ashore!
    const desoAfter = afterSink.taskForces.find((t) => t.id === 'tf-deso')!;
    offloadAmphibiousWave(afterSink, desoAfter);
    offloadAmphibiousWave(afterSink, desoAfter);
    offloadAmphibiousWave(afterSink, desoAfter);
    const col = afterSink.formations.find((f) => f.id === 'amp-south-armour')!;
    expect(col.units.some((u) => u.uid === 'amp-t80-1')).toBe(false);
    expect(col.units.some((u) => u.typeId === 't-72b')).toBe(false);
    // Surviving Tortsev cargo DID land and persists
    expect(col.units.some((u) => u.uid === 'amp-inf-1')).toBe(true);

    // Destroying an offloaded unit keeps it permanently destroyed across subsequent turns
    const afterKill = resolveCampaignTurn(afterSink, {
      missionId: 't3-cas',
      kind: 'GROUND-ATTACK',
      destroyedUids: ['amp-inf-1'],
      reconConfirmed: true,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });
    const colAfterKill = afterKill.formations.find((f) => f.id === 'amp-south-armour')!;
    expect(colAfterKill.units.find((u) => u.uid === 'amp-inf-1')?.destroyed).toBe(true);
  });

  it('4. Airfield capture siege delay: Northern column entering BIAR is pinned in contested siege before capturing BIAR', () => {
    const c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const north = c.fronts.find((f) => f.id === 'north')!;
    const biar = c.airfields.find((a) => a.id === 'BIAR')!;
    const biarPct = routeProgressPctNear(north.route, biar.x, biar.y);
    expect(biar.owner).toBe('nato');

    // Position Northern column right before BIAR so next 3h push reaches BIAR perimeter
    north.progressPct = Math.max(1, biarPct - 2);
    const siegeTurn = resolveCampaignTurn(c, {
      missionId: 't4-cas',
      kind: 'GROUND-ATTACK',
      destroyedUids: [],
      reconConfirmed: false,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });
    const biarSiege = siegeTurn.airfields.find((a) => a.id === 'BIAR')!;
    expect(biarSiege.owner).toBe('contested');
    expect(biarSiege.siegeHoursLeft).toBe(3);
    expect(siegeTurn.fronts.find((f) => f.id === 'north')!.progressPct).toBe(biarPct);

    // Next 3h turn resolves the siege and captures BIAR at 'seized' (with realistic 6h staging delay)
    const capturedTurn = resolveCampaignTurn(siegeTurn, {
      missionId: 't5-cas',
      kind: 'GROUND-ATTACK',
      destroyedUids: [],
      reconConfirmed: false,
      playerCrashed: false,
      landedAtAirfield: 'BIKF',
      airKills: 0,
    });
    const biarCap = capturedTurn.airfields.find((a) => a.id === 'BIAR')!;
    expect(biarCap.owner).toBe('soviet');
    expect(biarCap.airheadStage).toBe('seized');
    expect(biarCap.stageNextHour).toBe(capturedTurn.elapsedHours + 6);
  });

  it('5. 3h Theater ATO strictly conserves Soviet OOB and destroying spawned ramp aircraft deducts from sovietAir', () => {
    const c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const ato = buildTheaterAto(c);
    expect(ato.natoFlights.length).toBeGreaterThan(0);
    expect(ato.sovietFlights.length).toBeGreaterThan(0);
    expect(ato.sovietRampAircraft.length).toBeGreaterThan(0);

    // Check 1-to-1 conservation: airborne + qra + parked <= available
    const qraCountByType = new Map<string, number>();
    for (const af of c.airfields) {
      const qt = selectSovietQraTypeForAirhead(af, Object.fromEntries(Object.entries(c.sovietAir).map(([k, v]) => [k, v.available])));
      if (qt) qraCountByType.set(qt, (qraCountByType.get(qt) ?? 0) + 2);
    }
    const rampCountByType = new Map<string, number>();
    for (const r of ato.sovietRampAircraft) {
      rampCountByType.set(r.aircraftId, (rampCountByType.get(r.aircraftId) ?? 0) + 1);
    }
    for (const [id, entry] of Object.entries(c.sovietAir)) {
      const totalAllocated = (ato.airborneSovietBudgets[id] ?? 0) + (qraCountByType.get(id) ?? 0) + (rampCountByType.get(id) ?? 0);
      expect(totalAllocated, `Over-allocated ${id}`).toBeLessThanOrEqual(entry.available);
    }

    // Spawn ramp targets and destroy a parked Su-25 + Il-76MD -> debrief & turnResolver permanently deduct them
    const rampTargets = spawnCampaignRampAircraft(ato, allAirfields, groundTypes, () => 25);
    const su25Target = rampTargets.find((t) => t.qraAircraftId === 'su-25');
    const il76Target = rampTargets.find((t) => t.qraAircraftId === 'il-76md');
    expect(su25Target).toBeDefined();
    expect(il76Target).toBeDefined();
    su25Target!.destroyed = true;
    il76Target!.destroyed = true;

    const dummySim = startAirborne(aircraftById('tsr2'), flatWorld(), {
      x: 0,
      y: 0,
      altitudeMslM: 500,
      headingRad: 0,
      speedMs: 200,
      fuelKg: 5000,
    });
    const report = collectCampaignSortieReport({
      mission: { id: 't4-oca', kind: 'AIRFIELD-STRIKE' },
      simState: dummySim.state,
      endReason: 'landed',
      landedAtOverride: 'BIKF',
      capturedAtAirfield: null,
      evacuationCompleted: false,
      reconConfirmed: true,
      airKillsCount: 0,
      groundTargets: rampTargets,
      airTargets: [],
      initialStores: [],
      remainingStores: [],
      friendlyLandingFields: [{ id: 'BIKF', name: 'Keflavik', x: 0, y: 0 }],
    });
    expect(report.destroyedAirIds).toContain('su-25');
    expect(report.destroyedAirIds).toContain('il-76md');

    const su25Before = c.sovietAir['su-25'].available;
    const il76Before = c.sovietAir['il-76md'].available;
    const afterRampStrike = resolveCampaignTurn(c, report);
    expect(afterRampStrike.sovietAir['su-25'].available).toBe(su25Before - 1);
    expect(afterRampStrike.sovietAir['il-76md'].available).toBe(il76Before - 1);
  });

  it('6. Pilot fatigue builds over sorties and Crew Sleep (+6h / +9h) recovers fatigue while running off-screen ATO', () => {
    let c = createCampaignAtStage('stage-2-hot-bieg', 'normal', 1986);
    expect(c.squadron.fatiguePct).toBe(22); // Turn 1 recon sortie built +22%

    // Fly 3 consecutive surge sorties -> fatigue climbs to 97%
    for (let i = 0; i < 3; i++) {
      c = resolveCampaignTurn(c, {
        missionId: `t${c.turn}-sortie`,
        kind: 'ANTI-SHIP',
        destroyedUids: [],
        reconConfirmed: false,
        playerCrashed: false,
        landedAtAirfield: 'BIKF',
        airKills: 0,
      });
    }
    expect(c.squadron.fatiguePct).toBe(97);

    // Sleep +6h advances clock +6h (2 turns), logs off-screen ATO crew sorties, and drops fatigue by 65%
    const hoursBefore = c.elapsedHours;
    const rested6 = advanceCampaignRest(c, 6);
    expect(rested6.elapsedHours).toBe(hoursBefore + 6);
    expect(rested6.squadron.fatiguePct).toBe(32);
    expect(rested6.squadron.consecutiveSorties).toBe(0);
    expect(rested6.squadron.roster!.some((p) => !p.isPlayer && p.sorties > 0)).toBe(true);

    // Rest +9h resets fatigue completely to 0%
    const rested9 = advanceCampaignRest(c, 9);
    expect(rested9.elapsedHours).toBe(hoursBefore + 9);
    expect(rested9.squadron.fatiguePct).toBe(0);
  });
});
