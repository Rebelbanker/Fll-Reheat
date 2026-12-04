import { liftFraction, partLevel, type AirframeFx, type DamageSpec, type DamageState } from '../sim';

// The words the pilot sees when the aircraft is hurt (build D1). Pure TypeScript, so it can be tested in Node. What is wrong is read from the
// damage state and the flight effects it makes, the way a real caution panel reads sensors: the most urgent first (fire, then engines, then
// controls and fuel, then the rest).

/** A short upper-case label for a part, for a fire or engine warning: "left Olympus engine" → "L ENGINE". */
function shortName(name: string): string {
  const n = name.toLowerCase();
  const side = /\bleft\b/.test(n) ? 'L ' : /\bright\b/.test(n) ? 'R ' : '';
  if (/engine/.test(n)) return `${side}ENGINE`.trim();
  if (/wing tank/.test(n)) return `${side}WING TANK`.trim();
  if (/tank/.test(n)) return n.replace(/\btank\b/, 'TANK').toUpperCase();
  if (/bomb bay|bay/.test(n)) return 'BAY';
  if (/avionics/.test(n)) return 'AVIONICS BAY';
  return n.toUpperCase();
}

/** The warnings for a damaged aircraft, most urgent first; empty when nothing is wrong. */
export function damageWarnings(spec: DamageSpec | null | undefined, st: DamageState | null | undefined, fx: AirframeFx | null | undefined): string[] {
  if (!spec || !st || st.destroyed) return [];
  const out: string[] = [];
  for (const p of spec.parts) if (partLevel(st, p.id) === 'burning') out.push(`FIRE ${shortName(p.name)}`);
  if (fx) {
    fx.thrust.forEach((t, i) => {
      if (t < 0.05) out.push(`ENGINE ${fx.thrust.length > 1 ? (i === 0 ? 'L' : i === 1 ? 'R' : String(i + 1)) + ' ' : ''}OUT`);
      else if (t < 0.7) out.push(`ENGINE ${fx.thrust.length > 1 ? (i === 0 ? 'L' : i === 1 ? 'R' : String(i + 1)) + ' ' : ''}POWER LOSS`);
    });
  }
  for (const p of spec.parts) if (p.kind === 'hydraulic' && (partLevel(st, p.id) === 'destroyed' || partLevel(st, p.id) === 'heavy')) out.push(p.id.replace('hyd-', 'HYD '));
  if (fx) {
    if (fx.controlRate < 0.6) out.push('CONTROLS SLOW');
    if (Math.min(fx.pitch, fx.roll, fx.yaw) < 0.7) out.push('CONTROLS DAMAGED');
    if (fx.fuelLeakKgS > 0.2) out.push('FUEL LEAK');
    if (liftFraction(fx) < 0.85) out.push('WING DAMAGE');
    if (fx.avionics < 0.6) out.push('AVIONICS');
  }
  if (st.gunInop) out.push('GUN INOP');
  if (st.bayJammed) out.push('BAY JAM');
  if (st.fireControlInop) out.push('WPN BUS');
  if ((st.inopStations?.length ?? 0) > 0) out.push('WPN INOP');
  return [...new Set(out)];
}
