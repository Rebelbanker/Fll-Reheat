import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { collectCampaignSortieReport } from '../src/app/debriefCollector';
import { SovietRamp } from '../src/app/sovietRamp';
import { buildCampaignAtmospherePlan } from '../src/campaign/atmospherePlan';
import {
  DEV_CAMPAIGN_STAGES,
  NORTH_ROUTE,
  SOUTH_ROUTE,
  buildTheaterAto,
  createCampaignAtStage,
  frontPosition,
  newCampaign,
  resolveCampaignTurn,
  AIRHEAD_TYPES,
  sovietAlertPairs,
  spawnCampaignRampAircraft,
  spawnCampaignWorldTargets,
} from '../src/campaign/engine';
import { parseAirfield } from '../src/data/airfieldLoader';
import { groundContent } from '../src/data/ground';
import { aircraftById } from '../src/data/aircraft';
import { Engagement, flatWorld, startAirborne, targetDataFromAircraft } from '../src/sim';
import { FileBlobSource } from '../src/world/blobs';
import { loadWorld } from '../src/world/loadWorld';

const groundTypes = groundContent().types;
const allAirfields = readdirSync('./content/airfields')
  .filter((f) => f.endsWith('.json'))
  .map((f) => parseAirfield(JSON.parse(readFileSync(`./content/airfields/${f}`, 'utf8')), f));

describe('Campaign World Placement, Manifests, Steaming, Sieges, 3h ATO & Fatigue', () => {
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
        const ramp = spawnCampaignRampAircraft(ato, allAirfields, { types: groundTypes, groundAt });
        for (const r of ramp) {
          expect(groundAt(r.pos.x, r.pos.y), `${st.id} ramp aircraft ${r.uid} wet`).toBeGreaterThanOrEqual(0.5);
        }
      }
    },
  );

  it('5. 3h Theater ATO strictly conserves Soviet OOB and destroying spawned ramp aircraft deducts from sovietAir', () => {
    const c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const ato = buildTheaterAto(c);
    expect(ato.natoFlights.length).toBeGreaterThan(0);
    expect(ato.sovietFlights.length).toBeGreaterThan(0);
    expect(ato.sovietRampAircraft.length).toBeGreaterThan(0);

    // Airborne + alert + parked is what the campaign has: exactly so for the types that live in Iceland, so that none is nowhere.
    const qraCountByType = new Map<string, number>();
    for (const { aircraftId } of sovietAlertPairs(c)) qraCountByType.set(aircraftId, (qraCountByType.get(aircraftId) ?? 0) + 2);
    const rampCountByType = new Map<string, number>();
    for (const r of ato.sovietRampAircraft) {
      rampCountByType.set(r.aircraftId, (rampCountByType.get(r.aircraftId) ?? 0) + 1);
    }
    for (const [id, entry] of Object.entries(c.sovietAir)) {
      const totalAllocated = (ato.airborneSovietBudgets[id] ?? 0) + (qraCountByType.get(id) ?? 0) + (rampCountByType.get(id) ?? 0);
      expect(totalAllocated, `Over-allocated ${id}`).toBeLessThanOrEqual(entry!.available);
      if (AIRHEAD_TYPES.some((t) => t === id)) expect(totalAllocated, `Missing ${id}`).toBe(entry!.available);
    }

    // Spawn ramp targets and destroy a parked MiG-31 + Il-76MD -> debrief & turnResolver permanently deduct them
    const rampTargets = spawnCampaignRampAircraft(ato, allAirfields, { types: groundTypes, groundAt: () => 25 });
    const mig31Target = rampTargets.find((t) => t.qraAircraftId === 'mig-31');
    const il76Target = rampTargets.find((t) => t.qraAircraftId === 'il-76md');
    expect(mig31Target).toBeDefined();
    expect(il76Target).toBeDefined();
    mig31Target!.destroyed = true;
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
    expect(report.destroyedAirIds).toContain('mig-31');
    expect(report.destroyedAirIds).toContain('il-76md');

    const mig31Before = c.sovietAir['mig-31'].available;
    const il76Before = c.sovietAir['il-76md'].available;
    const afterRampStrike = resolveCampaignTurn(c, report);
    expect(afterRampStrike.sovietAir['mig-31'].available).toBe(mig31Before - 1);
    expect(afterRampStrike.sovietAir['il-76md'].available).toBe(il76Before - 1);
  });

  it('6. During a flight every Soviet jet in Iceland is up or parked: landing parks it, a new flight takes one off the ramp', () => {
    const c = createCampaignAtStage('stage-3-beachhead', 'normal', 1986);
    const player = startAirborne(aircraftById('tsr2'), flatWorld(), { x: 0, y: 0, altitudeMslM: 500, headingRad: 0, speedMs: 200, fuelKg: 5000 }).state;
    const eng = new Engagement({ env: { los: null, air: null, sunDir: { x: 0, y: 0, z: 1 } }, player, playerSignatures: null, playerStoresRcsM2: 0, stores: [], groundAt: () => 25 });
    const ramp = new SovietRamp(eng, allAirfields, { types: groundTypes, groundAt: () => 25 });
    const data = targetDataFromAircraft(aircraftById('mig-31'), 400, 'FOXTROT 1');
    const field = allAirfields.find((a) => a.id === 'BIEG')!;
    const jet = eng.addTarget(data, { px: field.x, py: field.y, headingRad: 0, legM: 9000, turnRadiusM: 4000, z: 5000, right: true }, 0, 'red', { rtbAirfieldId: 'BIEG' });
    const parked = () => eng.strike.ground.filter((g) => g.qraAircraftId === 'mig-31');
    const have = c.sovietAir['mig-31']!.available;
    ramp.fill(c, buildTheaterAto(c));
    expect(parked().length + 1).toBe(have);
    eng.leave(jet);
    ramp.watch(100, player.pos);
    expect(parked().length).toBe(have);
    // One bombed on the ground is not replaced while the flight lasts.
    parked()[0]!.destroyed = true;
    ramp.sync(c, player.pos);
    expect(parked().length).toBe(have);
    // The war elsewhere loses one: it goes from the ramp, out of sight.
    c.sovietAir['mig-31']!.available -= 1;
    ramp.sync(c, player.pos);
    expect(parked().length).toBe(have - 1);
  });
});
