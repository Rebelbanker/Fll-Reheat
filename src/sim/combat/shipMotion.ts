import { clamp } from '../vec';
import type { GroundTarget } from './groundTargets';

const HOME_RAD = (48 * Math.PI) / 180; // NE toward Murmansk / Kola Peninsula
const SEA_ROOM_M = 260;

/** Cruising speed of an undamaged ship under way, when its target carries no `speedMs` of its own. */
function cruiseMs(id: string): number {
  if (id === 'ship-kirov' || id === 'ship-slava' || id === 'ship-sovremenny' || id === 'ship-udaloy' || id === 'ship-kashin' || id === 'ship-krivak') return 12.0;
  if (id === 'ship-kiev' || id === 'ship-kresta2' || id === 'ship-sverdlov') return 10.5;
  if (id === 'ship-alligator' || id === 'ship-ropucha') return 8.8;
  return 7.8;
}

/** Moves one ship under way. The only place that does, called once per step by GroundWarSystem; landing craft follow their own shuttle there. */
export function moveShip(gt: GroundTarget, dt: number, groundAt: (x: number, y: number) => number): void {
  if (gt.destroyed || gt.type.kind !== 'ship' || gt.anchored || gt.amphibShuttle) return;
  if (gt.withdrawing) {
    const dh = Math.atan2(Math.sin(HOME_RAD - gt.headingRad), Math.cos(HOME_RAD - gt.headingRad));
    gt.headingRad += clamp(dh, -0.035 * dt, 0.035 * dt);
  }
  const speed = (gt.speedMs ?? cruiseMs(gt.type.id)) * Math.max(0.32, 1 - gt.damage * 0.55);
  const sx = Math.sin(gt.headingRad);
  const sy = Math.cos(gt.headingRad);
  const nx = gt.pos.x + sx * speed * dt;
  const ny = gt.pos.y + sy * speed * dt;
  // Keep ships in open sea (never run aground onto coastal terrain).
  if (groundAt(nx + sx * SEA_ROOM_M, ny + sy * SEA_ROOM_M) > 0.1) return;
  gt.pos.x = nx;
  gt.pos.y = ny;
  gt.pos.z = 0;
}
