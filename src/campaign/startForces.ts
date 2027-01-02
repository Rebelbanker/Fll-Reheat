import type { CampaignDate } from './calendar';
import { FLEET_IDS, type TaskForceFile } from './campaignFile';
import type { TheaterPackDescriptor } from './theaterPacks';
import type {
  AirfieldStatus, GroundFormation, NatoAirInventory, NavalTaskForce, PilotRecord, SovietAirInventory, SovietAirTypeId,
} from './types';

// Both sides as they stand on the first day, out of a campaign's `forces`.

/** The day the clock starts when nobody says otherwise. */
export const DEFAULT_START: CampaignDate = { year: 1986, month: 3, day: 14 };

const KEEP_CREWS = 8;
const WANTED_CREWS = 6;

export function natoAirOf(pack: TheaterPackDescriptor): NatoAirInventory {
  const entries = Object.entries(pack.forces.natoAir).map(([id, { name, count: n }]) => [id, { name, initial: n, available: n, lost: 0 }]);
  return Object.fromEntries(entries) as NatoAirInventory;
}

/** The Soviet aircraft by type. Those of the captured airfields come later, so they start at none. */
export function sovietAirOf(pack: TheaterPackDescriptor): SovietAirInventory {
  const entries = Object.entries(pack.forces.sovietAir).map(([id, { label, group, base, count: n }]) => (
    [id, { id: id as SovietAirTypeId, label, group, base, committed: n, available: n, lost: 0 }]));
  return Object.fromEntries(entries) as SovietAirInventory;
}

export function natoSamsOf(pack: TheaterPackDescriptor): GroundFormation[] {
  return pack.forces.natoSams.map((s) => ({
    id: s.id, name: s.name, faction: 'nato', kind: 'sam-battery', frontId: s.front, airfieldId: s.airfield, x: s.x, y: s.y,
    units: s.units.map((u) => ({ uid: u.uid, typeId: u.type, hullName: u.name, dx: u.at[0], dy: u.at[1], headingDeg: u.headingDeg, destroyed: false })),
  }));
}

export function airfieldsOf(pack: TheaterPackDescriptor): AirfieldStatus[] {
  return Object.entries(pack.forces.airfields).map(([id, { name, x, y }]) => ({
    id, name, x, y, owner: 'nato', operational: true, airheadStage: 'none', stageNextHour: null, repairCompleteHour: null, siegeHoursLeft: null, siegeAttackerFront: null,
  }));
}

/** Landing ships, missile ships, the third group, then any others. */
function fleetOrder(fleet: TheaterPackDescriptor['forces']['fleet']): Array<[string, TaskForceFile]> {
  const place = (id: string): number => { const i = (FLEET_IDS as readonly string[]).indexOf(id); return i < 0 ? FLEET_IDS.length : i; };
  return Object.entries(fleet).sort(([a], [b]) => place(a) - place(b));
}

/** The heading of a ship on its way in. */
export const headingIn = (pack: TheaterPackDescriptor): number => (pack.seaSide === 'east' ? 270 : 0);

export function taskForcesOf(pack: TheaterPackDescriptor): NavalTaskForce[] {
  return fleetOrder(pack.forces.fleet).map(([id, f]) => {
    return {
      id, name: f.name, role: f.role, x: f.start[0], y: f.start[1], destX: f.station[0], destY: f.station[1], speedKt: f.speedKt,
      spotted: false, anchored: false, landed: false, offloadWaves: 0, nextOffloadHour: null,
      ships: f.ships.map((s) => ({
        uid: s.uid, typeId: s.type, hullName: s.name, dx: s.at[0], dy: s.at[1], headingDeg: headingIn(pack), destroyed: false,
        ...(s.cargo ? { embarkedUnits: s.cargo.map((u) => ({ uid: u.uid, typeId: u.type, ...(u.label ? { label: u.label } : {}), wave: u.wave })), offloadedUnitsCount: 0 } : {}),
      })),
    };
  });
}

/** The squadron's crews. */
export function createInitialPilotRoster(pack?: TheaterPackDescriptor): PilotRecord[] {
  const flight = pack?.forces.strikePackage.roles.strike.callsignPrefix ?? 'VULCAN';
  const crew = (n: number, rank: string, name: string): PilotRecord => ({
    id: `p-${n}`, callsign: `${flight} ${n}`, rank, name, ...(n === 1 ? { isPlayer: true } : {}), status: 'active', sorties: 0, airKills: 0, navalKills: 0, groundKills: 0, medals: [],
  });
  return [
    crew(1, 'Sqn Ldr', 'A. Vance (YOU)'), crew(2, 'Flt Lt', 'G. Alistair (Wingman)'), crew(3, 'Flt Lt', 'R. Callaghan'),
    crew(4, 'Fg Off', 'M. Hargreaves'), crew(5, 'Sqn Ldr', 'D. MacLeod'), crew(6, 'Flt Lt', 'C. Pemberton'),
  ];
}

/** The crews who came through the campaign before this one, with its medal, made up to six with new ones. */
export function rosterAfter(pack: TheaterPackDescriptor, prev?: { status?: string; squadron?: { roster?: PilotRecord[] } } | null): PilotRecord[] {
  const fresh = createInitialPilotRoster(pack);
  const flight = pack.forces.strikePackage.roles.strike.callsignPrefix;
  const before = prev?.squadron?.roster;
  const medal = pack.follows?.medal;
  // Whoever left the other campaign half way starts here with new crews.
  if (!medal || !before || before.length === 0 || prev?.status === 'active') return fresh;
  const crews = before
    .filter((p) => p.status === 'active')
    .slice(0, KEEP_CREWS)
    .map((p) => ({ ...p, callsign: p.callsign.replace(/^\S+/, flight), medals: p.medals.includes(medal) ? [...p.medals] : [...p.medals, medal] }));
  if (!crews.some((p) => p.isPlayer)) crews.unshift({ ...fresh[0]!, medals: [medal] });
  const taken = new Set(crews.map((p) => p.id));
  for (const p of fresh) {
    if (crews.length < WANTED_CREWS && !taken.has(p.id)) crews.push(p);
  }
  return crews;
}
