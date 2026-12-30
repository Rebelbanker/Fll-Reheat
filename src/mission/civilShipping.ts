import {
  K_OPTICAL, Rng, isCivilShip, length, lineOfSight, sub, type GroundTarget, type GroundTargetType, type LosTerrain, type Vec3,
} from '../sim';

// Trawlers and coasters going about their business round Iceland. NATO's radar sees them as unidentified ships; somebody has to go and look. The
// crew's computers never pick one as a target by themselves (isCivilShip in the sim), but the pilot can, and a sunk one spoils the mission.
// Before the shooting starts they are all round the island. After the landings only one side still has any.

export type CoastSide = 'east' | 'west';

/** The side of Iceland where civilian ships still sail once the Soviets have landed. Change this one word to move them. */
export const CIVIL_SIDE_IN_WAR: CoastSide = 'west';

/** Waters they work in: map metres from Keflavik, how far they spread, and how many of each. */
interface Waters { name: string; side: CoastSide; x: number; y: number; spreadM: number; trawlers: number; coasters: number }

export const CIVIL_WATERS: ReadonlyArray<Waters> = [
  { name: 'Faxaflói', side: 'west', x: -14_000, y: 46_000, spreadM: 9_000, trawlers: 2, coasters: 1 },
  { name: 'Reykjanes', side: 'west', x: -49_000, y: -43_000, spreadM: 12_000, trawlers: 1, coasters: 1 },
  { name: 'Selvogsbanki', side: 'west', x: 64_000, y: -68_000, spreadM: 12_000, trawlers: 2, coasters: 0 },
  { name: 'Hornafjörður', side: 'east', x: 400_000, y: -14_000, spreadM: 12_000, trawlers: 2, coasters: 0 },
  { name: 'Hvalbakur', side: 'east', x: 470_000, y: 62_000, spreadM: 14_000, trawlers: 2, coasters: 1 },
  { name: 'Seyðisfjörður', side: 'east', x: 482_000, y: 146_000, spreadM: 14_000, trawlers: 2, coasters: 1 },
];

const TRAWLER_NAMES = ['Trawler Haförn', 'Trawler Sæbjörg', 'Trawler Hafdís', 'Trawler Fanney', 'Trawler Súlan', 'Trawler Sigurbára', 'Trawler Gullfaxi', 'Trawler Kristrún', 'Trawler Jökull', 'Trawler Ásbjörg', 'Trawler Draupnir'];
const COASTER_NAMES = ['Coaster Langá', 'Coaster Hvítá', 'Coaster Selá', 'Coaster Laxá'];

export const UNIDENTIFIED = 'Unidentified ship';
/** They keep this far from any warship (m). */
const CLEAR_OF_WARSHIPS_M = 15_000;
/** Open water they need ahead of them (m). */
const SEA_ROOM_M = 15_000;
/** How close the crew has to be to tell what a ship is, by eye and with the camera pod (m). */
export const IDENTIFY_EYE_M = 9_000;
export const IDENTIFY_POD_M = 22_000;

export interface CivilShippingInput {
  types: ReadonlyArray<GroundTargetType>;
  /** Have the Soviets landed? */
  war: boolean;
  side?: CoastSide;
  warships: ReadonlyArray<{ x: number; y: number }>;
  seed: number;
  groundAt(x: number, y: number): number;
}

/** The civilian ships at sea for one sortie. The same seed gives the same ships. */
export function spawnCivilShips(o: CivilShippingInput): GroundTarget[] {
  const rng = new Rng(o.seed);
  const side = o.side ?? CIVIL_SIDE_IN_WAR;
  const out: GroundTarget[] = [];
  const count = { 'civ-trawler': 0, 'civ-coaster': 0 };
  for (const w of CIVIL_WATERS) {
    if (o.war && w.side !== side) continue;
    const ids = [...Array<'civ-trawler'>(w.trawlers).fill('civ-trawler'), ...Array<'civ-coaster'>(w.coasters).fill('civ-coaster')];
    for (const id of ids) {
      const type = o.types.find((t) => t.id === id);
      const spot = type && openWater(w, o, out, rng);
      if (!type || !spot) continue;
      const names = id === 'civ-trawler' ? TRAWLER_NAMES : COASTER_NAMES;
      const n = count[id]++;
      out.push({
        uid: `${id}-${n + 1}`,
        type: { ...type, name: UNIDENTIFIED },
        trueName: names[n % names.length]!,
        pos: { x: spot.x, y: spot.y, z: 0 },
        headingRad: spot.headingRad,
        speedMs: id === 'civ-trawler' ? 2.1 : 5.7,
        damage: 0,
        destroyed: false,
      });
    }
  }
  return out;
}

function openWater(w: Waters, o: CivilShippingInput, others: ReadonlyArray<GroundTarget>, rng: Rng): { x: number; y: number; headingRad: number } | null {
  for (let i = 0; i < 40; i++) {
    const x = w.x + (rng.next() * 2 - 1) * w.spreadM;
    const y = w.y + (rng.next() * 2 - 1) * w.spreadM;
    const headingRad = rng.next() * Math.PI * 2;
    if (o.warships.some((s) => Math.hypot(s.x - x, s.y - y) < CLEAR_OF_WARSHIPS_M)) continue;
    if (others.some((s) => Math.hypot(s.pos.x - x, s.pos.y - y) < 2_500)) continue;
    let clear = true;
    for (let d = 0; d <= SEA_ROOM_M && clear; d += 500) clear = o.groundAt(x + Math.sin(headingRad) * d, y + Math.cos(headingRad) * d) <= 0;
    if (clear) return { x, y, headingRad };
  }
  return null;
}

/** Say what a ship really is from now on. */
export function identify(g: GroundTarget): void {
  if (!g.trueName) return;
  g.type = { ...g.type, name: g.trueName };
  g.trueName = undefined;
}

export interface WatchScene {
  ground: ReadonlyArray<GroundTarget>;
  eye: Vec3;
  los: LosTerrain | null;
  /** 1 by day, less in the dark. */
  daylight: number;
  /** The ship the pilot has picked, if any, and whether a camera pod is looking at it. */
  designatedUid: string | null;
  hasPod: boolean;
  /** A weapon for ships or ground is armed and ready. */
  armed: boolean;
}

/** Looks out for civilian ships about once a second, and gives the navigator something to say when it matters. */
export class CivilShipWatch {
  private warned = new Set<string>();
  private known = new Set<string>();
  private sunk = new Set<string>();
  private introduced = false;

  look(s: WatchScene): { said: string[]; identified: string[] } {
    const said: string[] = [];
    const identified: string[] = [];
    for (const g of s.ground) {
      if (!isCivilShip(g)) continue;
      const picked = g.uid === s.designatedUid;
      if (g.destroyed) {
        if (this.sunk.has(g.uid)) continue;
        this.sunk.add(g.uid);
        identify(g);
        identified.push(g.uid);
        said.push(`That was the ${shipName(g)}. A civilian ship.`);
        continue;
      }
      if (g.trueName && this.canTell(g, s, picked)) {
        identify(g);
        this.known.add(g.uid);
        identified.push(g.uid);
        if (picked || !this.introduced) {
          said.push(`That is the ${shipName(g)}, a civilian. Leave them be.`);
          this.introduced = true;
        }
      } else if (picked && s.armed && !this.warned.has(g.uid)) {
        this.warned.add(g.uid);
        said.push(g.trueName ? 'We do not know that ship. Get closer and look before you shoot.' : `Hold fire, that is the ${shipName(g)}.`);
      }
    }
    return { said, identified };
  }

  private canTell(g: GroundTarget, s: WatchScene, picked: boolean): boolean {
    const mid = { x: g.pos.x, y: g.pos.y, z: g.pos.z + g.type.sizeM[2] * 0.5 };
    const reach = Math.max(IDENTIFY_EYE_M * s.daylight, picked && s.hasPod ? IDENTIFY_POD_M : 0);
    if (length(sub(mid, s.eye)) > reach) return false;
    return !s.los || lineOfSight(s.los, s.eye, mid, { k: K_OPTICAL, stepM: 200 }).clear;
  }
}

const shipName = (g: GroundTarget): string => g.type.name.replace(/^(\w)/, (c) => c.toLowerCase());
