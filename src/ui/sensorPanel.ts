import {
  DRONE_ID, GROUND_HEAT_ID, PLAYER_ID, RADAR_ID, SEEKER_ID, angleBetween, aspectAngles, normalize, qRotate, qRotateInv, rcsAt, sub, type Battlespace, type SensorUnit,
} from '../sim';

// The text beside the sensor check's lines (W0, Alt+S): what each sensor is doing and why, in plain words. The formatting is a pure function
// so it can be tested; the panel element itself is a plain <pre> in the HUD.

const MODE_WORDS: Record<string, string> = { search: 'SEARCHING', tracking: 'TRACKING', memory: 'MEMORY', lost: 'LOST', decoyed: 'DECOYED' };

const REASONS: Record<string, string> = {
  terrain: 'hidden by the ground',
  horizon: 'below the horizon (Earth curve)',
  cloud: 'in cloud',
  notch: 'in the ground echo (crossing, low)',
  range: 'out of range',
  aspect: 'no heat it can see from this side',
  'weak signal': 'signal too weak',
  'outside view': 'outside its patch of sky',
  'gimbal limit': 'past its turning limit',
  sun: 'pulled onto the sun',
  flare: 'pulled onto a flare',
  chaff: 'pulled onto the chaff',
  doppler: 'told apart by its Doppler shift',
  'range gate': 'outside its range gate',
  'back on target': 'back on you (the decoy dropped away)',
  'decoy faded': 'decoy faded',
  locked: 'locked',
  reacquired: 'regained',
  'reacquired by chance': 'regained',
  searching: 'point the nose at the drone',
};

const reasonWords = (r: string): string => {
  const m = /^memory ran out \((.*)\)$/.exec(r);
  if (m) return `memory ran out (${REASONS[m[1]!] ?? m[1]})`;
  return REASONS[r] ?? r;
};

const km = (m: number) => `${(m / 1000).toFixed(1)} km`;
const side = (azDeg: number) => (azDeg < 30 ? 'nose-on' : azDeg < 75 ? 'front quarter' : azDeg < 105 ? 'side-on' : azDeg < 150 ? 'rear quarter' : 'tail-on');

/** While searching, say what stops it locking: what blocks the target, a weak signal, or (a seeker on the nose) where to point. */
function searchReason(u: SensorUnit): string {
  const o = u.last?.obs;
  if (o?.blocked) return reasonWords(o.blocked);
  if (o && o.snr < u.spec.acquireSnr) return u.kind === 'heat' && !u.hostId ? 'signal too weak (it needs to see your hot tailpipe: fly away from it)' : 'signal too weak';
  return u.hostId ? 'point the nose at the drone' : 'looking';
}

function stateLine(u: SensorUnit): string {
  const s = u.state;
  const mode = MODE_WORDS[s.mode] ?? s.mode;
  const why = s.mode === 'tracking' && s.reason !== 'reacquired' ? '' : ` - ${s.mode === 'search' ? searchReason(u) : reasonWords(s.reason)}`;
  const t = s.mode === 'memory' ? ` (${s.modeTimeS.toFixed(1)} s)` : '';
  return `  ${mode}${t}${why}`;
}

/** The panel's lines for a sensor check battlespace. */
export function sensorPanelLines(b: Battlespace): string[] {
  const out = ['SENSOR CHECK (Shift+S to hide)'];
  const me = b.entity(PLAYER_ID);
  const radar = b.sensors.find((s) => s.id === RADAR_ID);
  if (radar && me && radar.fixedPos) {
    out.push('Test radar at Keflavik (X band, 10 m mast) -> you');
    out.push(stateLine(radar));
    const d = radar.last;
    const toRadar = normalize(sub(radar.fixedPos, me.pos));
    const body = qRotateInv(me.q, toRadar);
    const sig = me.signatures?.radar;
    const parts = [km(d?.obs.rangeM ?? 0)];
    if (sig) {
      const rcs = rcsAt(sig, 'x', body, { gearDown: me.gearDown, storesM2: me.storesRcsM2 });
      parts.push(`you look ${rcs < 10 ? rcs.toFixed(1) : rcs.toFixed(0)} m2 (${side(aspectAngles(body).azDeg)})`);
    }
    if (d?.trans && d.trans.rainDb + d.trans.cloudDb > 0.05) parts.push(`weather -${(2 * (d.trans.rainDb + d.trans.cloudDb)).toFixed(1)} dB`);
    if (d?.los) parts.push(d.los.clear ? `clears the ground by ${Math.max(0, d.los.minClearanceM).toFixed(0)} m` : `blocked ${km(d.los.blockedAtM)} out`);
    out.push(`  ${parts.join(' | ')}`);
  }
  const heat = b.sensors.find((s) => s.id === GROUND_HEAT_ID);
  if (heat && me && heat.fixedPos) {
    out.push('Ground heat-seeker at Keflavik (rear-aspect, no flare rejection) -> you');
    out.push(stateLine(heat));
    const d = heat.last;
    const parts = [km(d?.obs.rangeM ?? 0), `signal ${(d?.obs.snr ?? 0).toFixed(1)}`];
    const away = qRotateInv(me.q, normalize(sub(heat.fixedPos, me.pos)));
    parts.push(`it sees you ${side(aspectAngles(away).azDeg)}`);
    if (heat.sunInView) parts.push('sun in view');
    out.push(`  ${parts.join(' | ')}`);
  }
  const seeker = b.sensors.find((s) => s.id === SEEKER_ID);
  const drone = b.entity(DRONE_ID);
  if (seeker && me && drone) {
    out.push(`${seeker.spec.kind === 'ir' ? 'Test heat-seeker (AIM-9L numbers)' : 'Test seeker'} on your nose -> drone`);
    out.push(stateLine(seeker));
    const d = seeker.last;
    const rel0 = sub(drone.pos, me.pos);
    // Searching: how far the drone is from the nose (the seeker only sees a few degrees around it). Tracking: how far the seeker head has turned.
    const off = seeker.state.mode === 'search'
      ? `drone ${((angleBetween(qRotate(me.q, { x: 1, y: 0, z: 0 }), normalize(rel0)) * 180) / Math.PI).toFixed(0)} deg off the nose`
      : `head ${seeker.state.offBoresightDeg.toFixed(0)} deg off the nose`;
    const parts = [km(d?.obs.rangeM ?? 0), `signal ${(d?.obs.snr ?? 0).toFixed(1)}`, off];
    if (d?.trans && d.trans.cloudPathM > 0) parts.push(`${d.trans.cloudPathM.toFixed(0)} m of cloud`);
    if (seeker.sunInView) parts.push('sun in view');
    out.push(`  ${parts.join(' | ')}`);
    const brg = ((Math.atan2(rel0.x, rel0.y) * 180) / Math.PI + 360) % 360;
    out.push(`Drone: bearing ${brg.toFixed(0).padStart(3, '0')}, ${Math.round(drone.pos.z * 3.28084).toLocaleString('en-US')} ft`);
  }
  return out;
}
