// "What hit you, from where": one record for each missile, shell burst or bomb that damaged the player's jet, for the debrief.
import { dot, length, normalize, qRotate, scale, type Quat, type Vec3 } from '../vec';

export type BlowKind = 'aam' | 'sam' | 'gun' | 'aaa' | 'bomb';

export interface PlayerBlow {
  /** When it first struck, s. */
  time: number;
  kind: BlowKind;
  /** The missile or gun. */
  weapon: string;
  /** Who fired it, if known. */
  from: string | null;
  /** Clock position (12 is the nose) and height it came from, seen from the aeroplane. */
  clock: number;
  vertical: 'high' | 'level' | 'low';
  /** How far away it was fired from, metres, if known (missiles). */
  launchRangeM: number | null;
  /** Missiles: how far from the aeroplane the warhead went off. */
  missM: number | null;
  direct: boolean;
  parts: string[];
  destroyed: string[];
  fire: boolean;
  /** Missiles: seconds between the crew first knowing of it and the hit; null if they never knew. */
  warnedS: number | null;
  /** Separate strikes merged into this record (a burst of cannon fire hits many times). */
  strikes: number;
}

/** Clock position and height of a direction (world axes, pointing from the aeroplane towards where it came from). */
export function clockAndHeight(q: Quat, fromDir: Vec3): { clock: number; vertical: 'high' | 'level' | 'low' } {
  const d = length(fromDir) > 1e-6 ? normalize(fromDir) : { x: 0, y: 0, z: 0 };
  const nose = qRotate(q, { x: 1, y: 0, z: 0 });
  const flat = { x: nose.x, y: nose.y, z: 0 };
  const f = length(flat) > 1e-6 ? normalize(flat) : { x: 0, y: 1, z: 0 };
  // Right of the heading, with z up.
  const right = { x: f.y, y: -f.x, z: 0 };
  const angle = Math.atan2(dot(d, right), dot(d, f));
  const hour = ((Math.round(angle / (Math.PI / 6)) % 12) + 12) % 12;
  const elev = Math.asin(Math.max(-1, Math.min(1, d.z)));
  const lim = (15 * Math.PI) / 180;
  return { clock: hour === 0 ? 12 : hour, vertical: elev > lim ? 'high' : elev < -lim ? 'low' : 'level' };
}

/** Direction something came from, given its velocity relative to the aeroplane. */
export const cameFrom = (relativeVel: Vec3): Vec3 => scale(relativeVel, -1);

const KIND_WORDS: Record<BlowKind, string> = { aam: 'missile', sam: 'surface-to-air missile', gun: 'cannon fire', aaa: 'anti-aircraft fire', bomb: 'blast' };

/** Add a record, folding repeated strikes from the same gun within a few seconds into one. */
export function addBlow(blows: PlayerBlow[], b: PlayerBlow): void {
  const prev = [...blows].reverse().find((p) => p.kind === b.kind && p.weapon === b.weapon && p.from === b.from);
  if (prev && (b.kind === 'gun' || b.kind === 'aaa') && b.time - prev.time <= 4) {
    prev.strikes += 1;
    prev.parts = [...new Set([...prev.parts, ...b.parts])];
    prev.destroyed = [...new Set([...prev.destroyed, ...b.destroyed])];
    prev.fire ||= b.fire;
    return;
  }
  blows.push(b);
}

/** One plain sentence for the debrief. */
export function describeBlow(b: PlayerBlow): string {
  const what = b.kind === 'gun' || b.kind === 'aaa' ? `${KIND_WORDS[b.kind]} (${b.weapon})` : b.kind === 'bomb' ? `blast from a ${b.weapon}` : b.weapon;
  const who = b.from ? ` from ${b.from}` : '';
  const where = `, ${b.clock} o'clock ${b.vertical}`;
  const range = b.launchRangeM !== null ? `, fired at ${(b.launchRangeM / 1852).toFixed(1)} nm` : '';
  const burst = b.direct && (b.kind === 'aam' || b.kind === 'sam') ? ' Direct hit.' : b.missM !== null ? ` Burst ${Math.max(1, Math.round(b.missM))} m away.` : '';
  const lost = b.destroyed.length ? ` Destroyed: ${b.destroyed.slice(0, 4).join(', ')}.` : '';
  const hurt = b.parts.filter((p) => !b.destroyed.includes(p));
  const damaged = hurt.length ? ` Damaged: ${hurt.slice(0, 4).join(', ')}.` : '';
  const fire = b.fire ? ' Fire.' : '';
  const warning = b.kind === 'aam' || b.kind === 'sam'
    ? b.warnedS === null ? ' No warning.' : ` Warned ${Math.round(b.warnedS)} s before.`
    : '';
  return `${what}${who}${where}${range}.${burst}${damaged}${lost}${fire}${warning}`;
}
