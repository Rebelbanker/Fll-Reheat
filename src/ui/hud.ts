import { DEG, overspeedWarning, type AircraftSpec, type SimState } from '../sim';
import { formatKey } from '../input/keymap';
import { sf2Keymap } from '../input/sf2Keymap';

// On-screen readouts, in the units pilots use (knots, feet, feet per minute). Plain DOM plus one small canvas for the
// attitude indicator, so it works on any browser and is easy to restyle.

const KT = 0.514444;
const FT = 0.3048;

export interface HudExtras {
  fps: number;
  simRate: number;
  paused: boolean;
  demo: boolean;
  cameraMode: string;
  warp: number;
  buildId: string;
  /** Name of the weather, shown in the corner line. */
  weather?: string;
  /** What is wrong with the aircraft after damage (build D1), most urgent first. */
  damage?: string[];
}

export class Hud {
  private el: Record<string, HTMLElement> = {};
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private last = 0;
  private toastUntil = 0;
  /** Key names for on-screen hints, read from the key map so they always match the real keys. */
  private k = (action: string): string => sf2Keymap.labelFor(action);

  constructor(private root: HTMLElement, private spec: AircraftSpec) {
    root.innerHTML = `
      <div class="panel left">
        <div class="row big"><span class="label">IAS</span><span id="h-ias">0</span><span class="unit">kt</span></div>
        <div class="row"><span class="label">MACH</span><span id="h-mach">0.00</span></div>
        <div class="row"><span class="label">TAS</span><span id="h-tas">0</span><span class="unit">kt</span></div>
        <div class="row"><span class="label">G</span><span id="h-g">1.0</span></div>
        <div class="row"><span class="label">AOA</span><span id="h-aoa">0.0</span><span class="unit">°</span></div>
      </div>
      <div class="panel right">
        <div class="row big"><span class="label">ALT</span><span id="h-alt">0</span><span class="unit">ft</span></div>
        <div class="row"><span class="label">AGL</span><span id="h-agl">0</span><span class="unit">ft</span></div>
        <div class="row"><span class="label">V/S</span><span id="h-vs">0</span><span class="unit">fpm</span></div>
        <div class="row"><span class="label">HDG</span><span id="h-hdg">000</span><span class="unit">°</span></div>
        <div class="row"><span class="label">WIND</span><span id="h-wind">calm</span><span class="unit">kt</span></div>
        <div class="row"><span class="label">H/X</span><span id="h-hx">0 / 0</span><span class="unit">kt</span></div>
        <div class="row"><span class="label">FUEL</span><span id="h-fuel">0</span><span class="unit">kg</span></div>
      </div>
      <canvas id="h-adi" width="260" height="260"></canvas>
      <div class="panel bottom">
        <div class="thr"><div class="thr-bar"><div id="h-thr-fill"></div><div class="mark mil"></div><div class="mark rh"></div></div><div id="h-thr-text">THR 0%</div></div>
        <div class="flags">
          <span id="h-gear" class="flag">GEAR</span>
          <span id="h-flap" class="flag">FLAP</span>
          <span id="h-brk" class="flag">BRAKE</span>
          <span id="h-ast" class="flag">ASSIST</span>
          <span id="h-ab" class="flag">REHEAT</span>
        </div>
      </div>
      <div id="h-warn"></div>
      <div id="h-banner"></div>
      <div id="h-toast"></div>
      <div id="h-corner"></div>
      <div id="h-help" class="help" hidden></div>`;
    for (const id of ['ias', 'mach', 'tas', 'g', 'aoa', 'alt', 'agl', 'vs', 'hdg', 'wind', 'hx', 'fuel', 'thr-fill', 'thr-text', 'gear', 'flap', 'brk', 'ast', 'ab', 'warn', 'banner', 'toast', 'corner', 'help']) {
      this.el[id] = root.querySelector('#h-' + id) as HTMLElement;
    }
    this.canvas = root.querySelector('#h-adi') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.el.help!.innerHTML = this.helpHtml();
  }

  /** The key list shown with H: every key the sim already acts on, read from the Strike Fighters 2 key map. */
  private helpHtml(): string {
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const cells = sf2Keymap.implemented.map((c) => `<td>${esc(c.keys.map(formatKey).join(' / '))}</td><td>${esc(c.name)}</td>`);
    const rows: string[] = [];
    for (let i = 0; i < cells.length; i += 2) rows.push(`<tr>${cells[i]}${cells[i + 1] ?? '<td></td><td></td>'}</tr>`);
    const k = this.k;
    return `
      <h2>BAC TSR-2 · Keflavik · Strike Fighters 2 keys</h2>
      <table>${rows.join('')}</table>
      <p><b>To take off:</b> release the parking brake (${k('parkingBrake')}), press ${k('throttleReheat')} for full reheat, keep the nose wheel straight with ${k('rudderLeft')} and ${k('rudderRight')}, pull gently (the ${k('pitchUp')} arrow) at about 140 knots, then raise the gear (${k('gearToggle')}) and retract the flaps (${k('flapsRetract')}) once you are climbing.</p>
      <p><b>Views:</b> ${k('viewCockpit')} cockpit, ${k('viewCockpitWide')} wide cockpit, ${k('viewCockpitNarrow')} close on the HUD, ${k('viewChase')} chase, ${k('viewOrbit')} orbit, ${k('viewTower')} tower. In the cockpit, drag the mouse to look around (wheel to zoom, double-click to reset), click the buttons round a display to change its page, click the gear lever to raise or lower the gear; the Numpad keys snap your head left, right, back and down.</p>
      <p><b>Terrain following:</b> once the gear and flaps are up and you are above 250 knots, press ${k('tfrToggle')} (or the TFR switch on the left console, or the TFR button on a display's TFR page) and the TSR-2 flies the pitch axis itself, rising over ridges and dropping into valleys at the clearance you set (${k('tfrClearance')}: 200, 500 or 1000 ft) with the ride you set (${k('tfrRide')}: soft, medium, hard). You keep the roll, the rudder and the throttle, so you steer. Moving the pitch stick switches it off; if it sees ground it cannot clear it shows FLY UP and pulls hard.</p>
      <p><b>Highway in the sky:</b> within 20 km of a runway end, when you are flying towards it, the head-up display draws a tunnel of boxes that stands on the runway threshold and climbs a 3 degree glide slope straight out along the centre line. It is fixed to the runway: the boxes stay where they are and you fly to them. The runway itself is outlined at the foot of the tunnel, and the tunnel narrows to its width. Put the flight path marker through the next box and keep it there, and you will arrive over the threshold lined up and at the right height, in cloud or at night. If you are off to one side or high or low, the tunnel is off to that side or below you, the brightest box is the one to head for, and an arrow at the edge of the glass points to it when it is out of sight. The top right shows the airfield and runway, the range and how far off you are (LOC, GS). It works at every runway in Iceland, not just Keflavik, and it is plain geometry: the game has no ILS or other radio aid, so nothing needs tuning. It is only drawn roughly lined up with a runway and with the wheels off the ground, and a short strip only offers it closer in (a 500 m gravel strip from about 7 km). ${k('hitsToggle')} turns it on or off.</p>
      <p><b>Bombing:</b> ${k('weaponAgNext')} picks the bombs (the HUD then shows a pipper: where a bomb released now would land), ${k('targetGroundNext')} picks a ground target (${k('targetGroundClosest')} the nearest) and boxes it, ${k('masterArm')} arms or safes the master arm, ${k('bayDoors')} opens or shuts the bomb bay doors (they also open by themselves for a drop), ${k('fuzeToggle')} swaps instant and delay fuzes, ${k('rippleNext')} and ${k('rippleIntervalNext')} set how many bombs leave per press and how far apart, ${k('fireWeapon')} drops, and ${k('jettisonStores')} lets everything go safe. Bombs arm a few seconds after release (3 seconds for the plain bomb, which needs about 50 m of fall; dropped lower it is a dud). The retarded bombs open a tail brake and arm sooner, so they are the ones for very low level. The weapons range is on the lava field about 9 km south of Keflavik (the white and red circle). A bomb that goes off under you will break the jet up.</p>
      <p><b>Damage:</b> the Tu-95 Bear has a tail gunner. From behind, inside about 60 degrees of its tail and within a mile or so, you will be shot at: come in from the side or from above and below. Hits damage particular parts of the TSR-2: a hurt engine loses power, a holed tank leaks fuel, hydraulics slow the controls, a hurt wing rolls you, and fire spreads until something goes. The words are on the head-up display, most urgent first (FIRE, ENGINE OUT, HYD, FUEL LEAK, WING DAMAGE). A burning jet is usually lost within a minute or so. The Bear and the targets on the range show their damage too: grey smoke, black smoke, flames, and a fireball when they go.</p>
      <p>Mouse outside the cockpit: drag to move the camera, wheel to zoom, double-click to reset it. The other Strike Fighters 2 keys (guns, radar, air-to-ground radar and padlock targeting, the radio menu) are mapped but not built yet; pressing one shows a short message. On a Mac, Alt is the Option key and the F-keys need fn.</p>
      <p>${k('help')} closes this window.</p>`;
  }

  /** In the cockpit the HUD and the displays carry the numbers, so the overlay panels step aside (messages stay). */
  setCockpit(on: boolean): void {
    if (this.root.classList.contains('cockpit') !== on) this.root.classList.toggle('cockpit', on);
  }

  toggleHelp(): void {
    this.el.help!.hidden = !this.el.help!.hidden;
  }

  /** Show a short message in the middle of the screen for a couple of seconds. `now` is the frame time in ms. */
  flash(text: string, now: number, ms = 2200): void {
    this.el.toast!.textContent = text;
    this.toastUntil = now + ms;
  }

  update(s: SimState, ex: HudExtras, now: number): void {
    this.drawAdi(s);
    if (now - this.last < 66) return; // text readouts at about 15 Hz
    this.last = now;
    if (this.toastUntil && now > this.toastUntil) {
      this.el.toast!.textContent = '';
      this.toastUntil = 0;
    }
    const d = s.data;
    const set = (id: string, v: string) => {
      const e = this.el[id]!;
      if (e.textContent !== v) e.textContent = v;
    };
    set('ias', (d.cas / KT).toFixed(0));
    set('mach', d.mach.toFixed(2));
    set('tas', (d.tas / KT).toFixed(0));
    set('g', d.nz.toFixed(1));
    set('aoa', d.cas < 20 * KT ? '--' : (d.alpha / DEG).toFixed(1)); // an angle of attack means nothing at a walking pace (a tailwind on the ramp would read about 180)
    set('alt', (d.altitudeMsl / FT).toFixed(0));
    set('agl', Math.max(0, d.altitudeAgl / FT - 11).toFixed(0)); // CG is about 11 ft above the ground on the wheels
    set('vs', (Math.round((d.verticalSpeed / FT) * 60 / 10) * 10).toFixed(0));
    set('hdg', String(Math.round(((d.heading / DEG) + 360) % 360)).padStart(3, '0'));
    // The wind at the aircraft: the compass bearing it blows from and its speed, then the part against the nose (head) and across it (X, from the right or left).
    const wx = d.wind.x;
    const wy = d.wind.y;
    const wspd = Math.hypot(wx, wy) / KT;
    if (wspd < 0.5) {
      set('wind', 'calm');
      set('hx', '0 / 0');
    } else {
      const from = (Math.atan2(wx, wy) / DEG + 180 + 360) % 360;
      set('wind', String(Math.round(from) % 360).padStart(3, '0') + '/' + wspd.toFixed(0));
      const hdg = d.heading;
      const head = -(wx * Math.sin(hdg) + wy * Math.cos(hdg)) / KT;
      const fromRight = -(wx * Math.cos(hdg) - wy * Math.sin(hdg)) / KT;
      set('hx', (head >= 0 ? '' : 'T') + Math.abs(head).toFixed(0) + ' / ' + Math.abs(fromRight).toFixed(0) + (Math.abs(fromRight) < 0.5 ? '' : fromRight > 0 ? 'R' : 'L'));
    }
    set('fuel', s.fuelKg.toFixed(0));
    const lever = s.lastInput.throttle;
    (this.el['thr-fill'] as HTMLElement).style.width = (lever * 100).toFixed(0) + '%';
    set('thr-text', 'THR ' + (lever * 100).toFixed(0) + '%');
    const flag = (id: string, on: boolean, text: string, warn = false) => {
      const e = this.el[id]!;
      e.textContent = text;
      e.className = 'flag' + (on ? ' on' : '') + (warn ? ' warn' : '');
    };
    const gearMoving = s.gearPos > 0.01 && s.gearPos < 0.99;
    flag('gear', s.gearPos > 0.5, gearMoving ? 'GEAR ↔' : s.gearPos > 0.5 ? 'GEAR DOWN' : 'GEAR UP', gearMoving);
    const flapName = this.spec.aero.flaps[Math.round(s.flapPos)]?.name ?? '';
    flag('flap', s.flapPos > 0.05, 'FLAP ' + flapName);
    flag('brk', s.lastInput.parkingBrake || s.lastInput.brake > 0.1, s.lastInput.parkingBrake ? 'PARK BRAKE' : 'BRAKE');
    flag('ast', s.lastInput.assist, s.lastInput.assist ? 'ASSIST ON' : 'ASSIST OFF', !s.lastInput.assist);
    flag('ab', s.engines.some((e) => e.reheat > 0.05), 'REHEAT');

    const warns: string[] = [];
    if (!d.weightOnWheels) {
      if (d.alpha / DEG > this.spec.aero.alphaStallDeg * 0.85) warns.push('STALL');
      if (s.gearPos < 0.5 && d.altitudeAgl < 300 && d.cas < 130) warns.push('GEAR');
      if (d.verticalSpeed < -12 && d.altitudeAgl < 250) warns.push('PULL UP');
    }
    if (s.lastInput.assist && s.lastInput.throttle > s.throttleLimit + 0.01) warns.push('SPEED LIMITER');
    if (overspeedWarning(s, this.spec)) warns.push(s.overstress > 0.02 ? `OVERSPEED  AIRFRAME ${Math.round(s.overstress * 100)}% USED` : 'OVERSPEED');
    if (s.heatSoak >= 1) warns.push('HEAT LIMIT');
    else if (s.heatSoak > 0.5 && s.heatMinutesLeft !== null) warns.push(`HEAT ${Math.ceil(s.heatMinutesLeft)} MIN`);
    if (ex.damage) warns.unshift(...ex.damage);
    set('warn', warns.join('   '));

    const parked = s.lastInput.parkingBrake && d.groundSpeed < 1;
    const k = this.k;
    const banner = s.crashed ? `CRASHED — ${s.crashed}  ·  press ${k('restart')} to restart`
      : ex.paused ? `PAUSED  ·  ${k('pause')} to resume`
      : ex.demo ? 'DEMO take-off  ·  press any flight key to take over'
      : parked ? `Click the view first.  ${k('parkingBrake')} = release parking brake  ·  ${k('throttleReheat')} = full reheat  ·  ${k('help')} = all controls` : '';
    set('banner', banner);
    this.el.banner!.className = s.crashed ? 'crash' : '';
    set('corner', `${ex.weather ? ex.weather + '  ·  ' : ''}${ex.cameraMode} cam  ·  ${ex.fps.toFixed(0)} fps  ·  sim ${ex.simRate.toFixed(1)}×${ex.warp !== 1 ? '  ·  warp ' + ex.warp : ''}  ·  ${ex.buildId}  ·  ${k('help')} = help`);
  }

  private drawAdi(s: SimState): void {
    const ctx = this.ctx;
    const w = this.canvas.width;
    const cx = w / 2;
    const r = w / 2 - 6;
    const d = s.data;
    const pxPerDeg = r / 28;
    ctx.clearRect(0, 0, w, w);
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cx, r, 0, Math.PI * 2);
    ctx.clip();
    ctx.translate(cx, cx);
    ctx.rotate(-d.roll);
    ctx.translate(0, d.pitch / DEG * pxPerDeg);
    ctx.fillStyle = 'rgba(70,120,180,0.55)';
    ctx.fillRect(-w, -w * 2, w * 2, w * 2);
    ctx.fillStyle = 'rgba(100,78,50,0.62)';
    ctx.fillRect(-w, 0, w * 2, w * 2);
    ctx.strokeStyle = '#fff';
    ctx.fillStyle = '#fff';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-w, 0);
    ctx.lineTo(w, 0);
    ctx.stroke();
    ctx.lineWidth = 1.4;
    ctx.font = '11px monospace';
    ctx.textAlign = 'center';
    for (let p = -90; p <= 90; p += 5) {
      if (p === 0) continue;
      const y = -p * pxPerDeg;
      const len = p % 10 === 0 ? 38 : 18;
      ctx.beginPath();
      ctx.moveTo(-len, y);
      ctx.lineTo(len, y);
      ctx.stroke();
      if (p % 10 === 0) {
        ctx.fillText(String(Math.abs(p)), -len - 14, y + 4);
        ctx.fillText(String(Math.abs(p)), len + 14, y + 4);
      }
    }
    ctx.restore();

    // Roll scale and pointer.
    ctx.save();
    ctx.translate(cx, cx);
    ctx.strokeStyle = 'rgba(255,255,255,0.85)';
    ctx.lineWidth = 2;
    for (const a of [-60, -45, -30, -20, -10, 0, 10, 20, 30, 45, 60]) {
      const ar = (a * Math.PI) / 180;
      const l = a % 30 === 0 ? 12 : 7;
      ctx.beginPath();
      ctx.moveTo(Math.sin(ar) * r, -Math.cos(ar) * r);
      ctx.lineTo(Math.sin(ar) * (r - l), -Math.cos(ar) * (r - l));
      ctx.stroke();
    }
    ctx.rotate(-d.roll);
    ctx.fillStyle = '#ffd24a';
    ctx.beginPath();
    ctx.moveTo(0, -r + 2);
    ctx.lineTo(-7, -r + 16);
    ctx.lineTo(7, -r + 16);
    ctx.closePath();
    ctx.fill();
    ctx.restore();

    // Fixed aircraft symbol and the flight path marker (where the aircraft is actually going).
    ctx.save();
    ctx.translate(cx, cx);
    ctx.strokeStyle = '#ffd24a';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(-46, 0); ctx.lineTo(-16, 0); ctx.lineTo(-16, 8);
    ctx.moveTo(46, 0); ctx.lineTo(16, 0); ctx.lineTo(16, 8);
    ctx.stroke();
    if (d.groundSpeed > 15 || !d.weightOnWheels) {
      // Where the aircraft is actually heading, relative to where its nose points.
      const y = Math.max(-r, Math.min(r, ((d.pitch - d.gamma) / DEG) * pxPerDeg));
      ctx.rotate(-d.roll);
      ctx.strokeStyle = '#7dff9a';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, y, 7, 0, Math.PI * 2);
      ctx.moveTo(-7, y); ctx.lineTo(-17, y);
      ctx.moveTo(7, y); ctx.lineTo(17, y);
      ctx.moveTo(0, y - 7); ctx.lineTo(0, y - 15);
      ctx.stroke();
    }
    ctx.restore();

    ctx.strokeStyle = 'rgba(255,255,255,0.5)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(cx, cx, r, 0, Math.PI * 2);
    ctx.stroke();
  }
}
