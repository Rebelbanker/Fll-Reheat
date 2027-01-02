import { frontCrossings } from './bridges';
import { frontPosition, routeProgressPctNear } from './state';
import { campaignTempoById } from './theater';
import { seaFront, airFront, frontDef, theaterPackById } from './theaterPacks';
import type { AirfieldStatus, CampaignState, ComingBattery, GroundFormation, GroundFront, PersistentUnit } from './types';

// Where and when Soviet missile batteries stand. A battery is flown or shipped in, driven to its site and set up, and every step takes time.
// Sites are at airfields the Soviets hold and beside road the column has already passed, never level with it or ahead: out there it has only
// the vehicles that drive and fire with it. A battery that is up stays where it is until it is destroyed or the front comes back over it.

/** From the opening of the airfield to a battery that can shoot: load a second lift, fly about six hours in an An-22, unload and set up. */
const AIRLIFT_H = 6;
/** The transports have fuel and paratroops to bring as well, so the next battery comes a day later. */
const NEXT_AIRLIFT_H = 24;
/** Batteries flown in, over the whole war. */
const AIRLIFTS = 2;
const UNLOAD_H = 3;
const SETUP_H = 2;
/** A launcher convoy on a gravel road in March, with halts. */
const DRIVE_KMH = 20;
/** How far behind the head of the column the nearest site may be. */
export const SITE_BEHIND_M = 25_000;
const SITE_SPACING_M = 45_000;
/** A day's drive at the most: the farthest from its port or airfield a roadside site may be. */
const SITE_DRIVE_M = 160_000;

const clockOf = (c: CampaignState): number => campaignTempoById(c.campaignTempo).sovietClockScale;
const inHours = (c: CampaignState, h: number): number => c.elapsedHours + Math.max(1, Math.round(h * clockOf(c)));
const isMissileUnit = (u: PersistentUnit): boolean => u.typeId.startsWith('sa-') && !u.typeId.startsWith('sa-13');
const liveBattery = (f: GroundFormation): boolean => f.faction === 'soviet' && f.kind === 'sam-battery' && f.units.some((u) => !u.destroyed && isMissileUnit(u));

const SPOTS: ReadonlyArray<readonly [number, number]> = [[0, 0], [-110, 80], [95, 120], [-60, -140], [210, -90], [150, 30], [-190, -40], [40, 215]];
/** Vehicles of a battery spread over a few hundred metres. */
export const batteryUnits = (prefix: string, typeIds: ReadonlyArray<string>, firstSpot = 0): PersistentUnit[] => typeIds.map((typeId, i) => {
  const [dx, dy] = SPOTS[(firstSpot + i) % SPOTS.length]!;
  return { uid: `${prefix}-${i + 1}`, typeId, dx, dy, headingDeg: 270, destroyed: false };
});

const routeLengthM = (f: GroundFront): number => {
  let m = 0;
  for (let i = 1; i < f.route.length; i++) m += Math.hypot(f.route[i]!.x - f.route[i - 1]!.x, f.route[i]!.y - f.route[i - 1]!.y);
  return m;
};

/** The airhead's battery with the airlift that follows the opening of the field. */
export function orderAirlift(c: CampaignState, af: AirfieldStatus): void {
  if (af.id !== theaterPackById(c.packId).airheadBase || c.batteriesFlown !== undefined) return;
  c.batteriesFlown = 0;
  (c.batteriesComing ??= []).push({ id: 'air-1', by: 'air', frontId: airFront(theaterPackById(c.packId)), from: af.id, dueHour: inHours(c, AIRLIFT_H) });
}

/** A supply ship has put its battery on the quay. */
export function landShippedBattery(c: CampaignState, shipUid: string): void {
  (c.batteriesComing ??= []).push({ id: `sea-${shipUid}`, by: 'sea', frontId: seaFront(theaterPackById(c.packId)), from: theaterPackById(c.packId).beachheadBase, dueHour: inHours(c, UNLOAD_H) });
}

interface Site { x: number; y: number; name: string; driveM: number; airfieldId?: string; routePct?: number }

/** The next place worth a battery: a held airfield without one, else the crossing or town nearest the front that the column has left well behind
 * and that can be reached in a day's drive. */
export function chooseSite(c: CampaignState, frontId: string, coming: ReadonlyArray<ComingBattery> = []): Site | null {
  const front = c.fronts.find((f) => f.id === frontId);
  if (!front) return null;
  const pack = theaterPackById(c.packId);
  const lengthM = Math.max(1, routeLengthM(front));
  const taken = [...c.formations.filter(liveBattery), ...coming.flatMap((b) => (b.site ? [b.site] : []))];
  const free = (x: number, y: number, m: number): boolean => taken.every((t) => Math.hypot(t.x - x, t.y - y) > m);
  const driveTo = (pct: number): number => (Math.max(0, pct) / 100) * lengthM;

  for (const af of c.airfields) {
    if (af.owner !== 'soviet' || (pack.fronts.find((f) => f.base === af.id && f.bySea)?.id ?? airFront(pack)) !== frontId || !free(af.x, af.y, 12_000)) continue;
    const own = af.id === (frontDef(c, frontId).base);
    return { x: af.x - 1_800, y: af.y + 1_600, name: af.id, driveM: own ? 5_000 : driveTo(routeProgressPctNear(front.route, af.x, af.y)), airfieldId: af.id };
  }
  const lastPct = front.progressPct - (SITE_BEHIND_M / lengthM) * 100;
  const places = [
    ...frontCrossings(c, frontId).map((x) => ({ pct: x.startPct, name: `${x.site.river} bridge` })),
    ...(!theaterPackById(c.packId).isIceland ? front.route.map((p) => ({ pct: routeProgressPctNear(front.route, p.x, p.y), name: p.name })) : []),
  ].filter((p) => p.pct > 0 && p.pct <= lastPct && driveTo(p.pct) <= SITE_DRIVE_M).sort((a, b) => b.pct - a.pct);
  for (const p of places) {
    const at = frontPosition({ ...front, progressPct: p.pct });
    if (free(at.x, at.y, SITE_SPACING_M)) return { x: at.x + 500, y: at.y + 700, name: p.name, driveM: driveTo(p.pct), routePct: p.pct };
  }
  return null;
}

const stillHeld = (c: CampaignState, b: ComingBattery): boolean => (b.site?.airfieldId
  ? c.airfields.some((a) => a.id === b.site!.airfieldId && a.owner === 'soviet')
  : c.fronts.some((f) => f.id === b.frontId && f.progressPct >= (b.site?.routePct ?? 0)));

/** Bring batteries in, send them to their sites and set them up. Runs once a turn, after the ships have moved. */
export function stepBatteries(c: CampaignState, events: string[]): void {
  const pack = theaterPackById(c.packId);

  // The front has come back over a roadside battery.
  for (const f of c.formations) {
    if (f.siteRoutePct === undefined || !liveBattery(f)) continue;
    const front = c.fronts.find((x) => x.id === f.frontId);
    if (front && front.progressPct < f.siteRoutePct) {
      for (const u of f.units) u.destroyed = true;
      events.push(`${f.name} has been overrun by NATO troops.`);
    }
  }

  const waiting: ComingBattery[] = [];
  for (const b of c.batteriesComing ?? []) {
    const base = c.airfields.find((a) => a.id === b.from);
    if (!b.site) {
      if (base?.owner !== 'soviet') {
        // A battery on the quay is lost with the port; one still at home waits for a field to fly to.
        if (b.by === 'air') waiting.push({ ...b, dueHour: inHours(c, AIRLIFT_H) });
        continue;
      }
      if (b.by === 'air') {
        const lift = (c.sovietAir['an-22']?.available ?? 0) + (c.sovietAir['il-76md']?.available ?? 0);
        if (lift < 2) continue;
        if (!base.operational) { waiting.push({ ...b, dueHour: inHours(c, AIRLIFT_H) }); continue; }
      }
    }
    if (c.elapsedHours < b.dueHour) { waiting.push(b); continue; }

    if (b.by === 'air' && !b.site) {
      const flown = (c.batteriesFlown ?? 0) + 1;
      c.batteriesFlown = flown;
      if (flown < AIRLIFTS) waiting.push({ id: `air-${flown + 1}`, by: 'air', frontId: b.frontId, from: b.from, dueHour: inHours(c, NEXT_AIRLIFT_H) });
      if (flown === 1) {
        landAirheadSams(c);
        events.push(`MISSILES AT ${b.from}: transports have flown in launchers and a warning radar, and locals see them set up near the runway.`);
        continue;
      }
      b.by = 'sea'; // On the ground now: no longer at the mercy of the airfield.
    }
    if (!b.site) {
      const site = chooseSite(c, b.frontId, [...waiting, ...(c.batteriesComing ?? [])]);
      if (!site) { waiting.push(b); continue; }
      const next = { ...b, site: { x: site.x, y: site.y, name: site.name, ...(site.airfieldId ? { airfieldId: site.airfieldId } : { routePct: site.routePct! }) }, dueHour: inHours(c, site.driveM / 1000 / DRIVE_KMH + SETUP_H) };
      waiting.push(next);
      continue;
    }
    if (!stillHeld(c, b)) { waiting.push({ ...b, site: undefined }); continue; }
    const { site } = b;
    c.formations.push({
      id: `sam-${b.id}`,
      name: site.airfieldId ? `Airfield Missile Battery (${site.name})` : `Roadside Missile Battery (${site.name})`,
      faction: 'soviet',
      kind: 'sam-battery',
      frontId: b.frontId,
      ...(site.airfieldId ? { airfieldId: site.airfieldId } : { siteRoutePct: site.routePct }),
      x: site.x,
      y: site.y,
      units: batteryUnits(`sam-${b.id}`, pack.sams.followOn),
    });
    events.push(`NEW MISSILE BATTERY: locals report launchers setting up ${site.airfieldId ? `at ${site.name}` : `by the ${site.name}, behind the column`}.`);
  }
  c.batteriesComing = waiting;
}

/** Put the airlifted missiles of the airhead's battery in place. */
export function landAirheadSams(c: CampaignState): void {
  const battery = c.formations.find((f) => f.id === 'vdv-bieg-sam');
  if (battery && !battery.units.some(isMissileUnit)) battery.units.push(...batteryUnits('vdv-sam', theaterPackById(c.packId).sams.airlifted, battery.units.length)); // beside what is already there
}
