import { DEG, heatWarningText, overspeedWarning, type AircraftSpec, type SimState } from '../sim';
import { slowWarning, spinWarning } from '../cockpit/avionics';
import { formatKey } from '../input/keymap';
import { sf2Keymap } from '../input/sf2Keymap';

// On-screen readouts, in the units pilots use (knots, feet, feet per minute). Plain DOM plus one small canvas for the
// attitude indicator, so it works on any browser and is easy to restyle.

const KT = 0.514444;
const FT = 0.3048;

export type HudFlashKind = 'action' | 'bda' | 'damage' | 'nav' | 'weather' | 'prompt';

/** Auto-classify legacy 3-argument hud.flash() messages into non-clobbering UI lanes. */
export function classifyFlashKind(text: string): HudFlashKind {
  if (/(?:^|\b)(SAM!|MISSILE!|HIT:|SAM IMPACT|MORTALLY DAMAGED|OWN BOMB|GUNS!|TAIL GUNNER|DUD:|BAY JAM|INOP|LIGHTNING STRIKE|CAPTURED|IS DOWN|SHOT DOWN|LOST:)/i.test(text)) {
    return 'damage';
  }
  if (/(?:^|\b)(DIRECT HIT|DIRECT ON|DESTROYED|SUNK|IS CUT|DAMAGED|SHACK|BURST|DEFEATED|MISSED:|GOING HOME|HIT THE (GROUND|SEA)|CIVILIAN SHIP)/i.test(text)) {
    return 'bda';
  }
  if (/(?:^|\b)(HAIL:|STORM:|ICE |ICING)/i.test(text)) {
    return 'weather';
  }
  if (/(?:^|\b)(CALL FOR HELP|OBJECTIVE COMPLETE|PRESS SHIFT\+N|PRESS W TO|SORTIE COMPLETE|FEET WET)/i.test(text)) {
    return 'prompt';
  }
  if (/(?:^|\b)(WP \d|SKIP|WAYPOINT|PILOT TOUCHDOWN|EJECTION|TIME COMPRESSION)/i.test(text)) {
    return 'nav';
  }
  return 'action';
}

interface FeedItem {
  el: HTMLDivElement;
  text: string;
  createdAt: number;
  expiresAt: number;
}

function renderPromptWithKeys(el: HTMLElement, text: string): void {
  const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  const html = esc(text).replace(/\b(Shift\+[A-Za-z0-9?]+|Press [A-Z](?:\+[A-Z])?|\[[^\]]+\])\b/g, (m) => `<kbd>${m}</kbd>`);
  el.innerHTML = html;
}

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
  /** Active autopilot badge ('AP HDG/ALT', 'AP LVL', or ''). */
  autopilot?: string;
}

export class Hud {
  private el: Record<string, HTMLElement> = {};
  private canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private last = 0;
  private chipUntil = 0;
  private promptUntil = 0;
  private feedItems: FeedItem[] = [];
  private cornerTextEl: HTMLSpanElement;
  private cardBtn: HTMLButtonElement;
  /** Optional listener for combat BDA / damage / nav / weather events (fed into Kneeboard Comms & BDA Log). */
  onFeedLog?: (kind: HudFlashKind, text: string) => void;
  /** Optional toggle callback for the 1986 RAF Kneeboard button in the corner bar. */
  onKneeboardToggle?: () => void;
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
          <span id="h-sbrk" class="flag">AIRBRK</span>
          <span id="h-brk" class="flag">BRAKE</span>
          <span id="h-ap" class="flag">AP</span>
          <span id="h-ast" class="flag">ASSIST</span>
          <span id="h-ab" class="flag">REHEAT</span>
        </div>
      </div>
      <div id="h-warn"></div>
      <div id="h-banner"></div>
      <div id="h-chip"></div>
      <div id="h-feed"></div>
      <div id="h-prompt"></div>
      <div id="h-corner"><button id="h-card-btn" type="button" title="Toggle 1986 RAF Kneeboard (Shift+?)">CARD (?)</button><span id="h-corner-text"></span></div>
      <div id="h-help" class="help" hidden></div>`;
    for (const id of ['ias', 'mach', 'tas', 'g', 'aoa', 'alt', 'agl', 'vs', 'hdg', 'wind', 'hx', 'fuel', 'thr-fill', 'thr-text', 'gear', 'flap', 'sbrk', 'brk', 'ap', 'ast', 'ab', 'warn', 'banner', 'chip', 'feed', 'prompt', 'corner', 'help']) {
      this.el[id] = root.querySelector('#h-' + id) as HTMLElement;
    }
    this.cornerTextEl = root.querySelector('#h-corner-text') as HTMLSpanElement;
    this.cardBtn = root.querySelector('#h-card-btn') as HTMLButtonElement;
    this.cardBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onKneeboardToggle?.();
    });
    this.canvas = root.querySelector('#h-adi') as HTMLCanvasElement;
    this.ctx = this.canvas.getContext('2d')!;
    this.el.help!.innerHTML = this.helpHtml();
    const closeBtn = this.el.help!.querySelector<HTMLButtonElement>('#h-help-close');
    const tabs = ['controls', 'joystick', 'settings'] as const;
    for (const which of tabs) {
      this.el.help!.querySelector(`#h-tab-${which}`)?.addEventListener('click', () => {
        for (const t of tabs) {
          const tab = this.el.help!.querySelector(`#h-tab-${t}`);
          tab?.classList.toggle('on', t === which);
          tab?.setAttribute('aria-selected', String(t === which));
          const pane = this.el.help!.querySelector<HTMLElement>(`#h-pane-${t}`);
          if (pane) pane.hidden = t !== which;
        }
      });
    }
    closeBtn?.addEventListener('click', () => { this.onHelpClose(); });
  }

  /** What the Close button does. The app sets it to the same action as the help key, which also ends the pause. */
  onHelpClose: () => void = () => { this.toggleHelp(); };

  /** Attach live graphics & simulator settings panel into the H menu's Settings tab. */
  setSettingsPanel(panelEl: HTMLElement): void {
    const mount = this.el.help?.querySelector('#h-settings-mount');
    if (!mount) return;
    mount.replaceChildren(panelEl);
  }

  /** Attach the joystick setup page into the H menu's Joystick tab. */
  setJoystickPanel(panelEl: HTMLElement): void {
    this.el.help?.querySelector('#h-joystick-mount')?.replaceChildren(panelEl);
  }

  /** Attach the flying lesson's on/off switch above the key list. */
  setTutorialSwitch(el: HTMLElement): void {
    this.el.help?.querySelector('#h-tutorial-mount')?.replaceChildren(el);
  }

  /** Whether the player is looking at the joystick setup page now. */
  isJoystickTabOpen(): boolean {
    return this.isHelpOpen() && this.el.help!.querySelector<HTMLElement>('#h-pane-joystick')?.hidden === false;
  }

  /** The key list shown with H: every key the sim already acts on, read from the Strike Fighters 2 key map. */
  private helpHtml(): string {
    const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
    const cells = sf2Keymap.implemented.map((c) => `<td>${esc(c.keys.map(formatKey).join(' / '))}</td><td>${esc(c.name)}</td>`);
    const rows: string[] = [];
    for (let i = 0; i < cells.length; i += 2) rows.push(`<tr>${cells[i]}${cells[i + 1] ?? '<td></td><td></td>'}</tr>`);
    const k = this.k;
    return `
      <div class="help-bar">
        <h2>${esc(this.spec.name)} · Iceland 1986</h2>
        <div class="help-tabs" role="tablist">
          <button id="h-tab-controls" type="button" class="help-tab on" role="tab" aria-selected="true">Controls</button>
          <button id="h-tab-joystick" type="button" class="help-tab" role="tab" aria-selected="false">Joystick</button>
          <button id="h-tab-settings" type="button" class="help-tab" role="tab" aria-selected="false">Settings &amp; Graphics</button>
        </div>
        <button id="h-help-close" type="button" class="help-close">Close (${k('help')})</button>
      </div>
      <div id="h-pane-controls">
        <div id="h-tutorial-mount"></div>
        <table>${rows.join('')}</table>
        <p><b>Flight, Lights & Autopilot:</b> ${k('throttleReheat')} full reheat (the parking brake lets go by itself), steer with ${k('rudderLeft')}/${k('rudderRight')}, rotate gently (${k('pitchUp')}) ~140 kt, then ${k('gearToggle')} gear & ${k('flapsRetract')} flaps. Use ${k('speedBrake')} for airbrakes, ${k('navLights')} (or the clickable cockpit NAV LTS switch) to cycle exterior nav/strobe/landing lights (Off / Flash / Steady), ${k('waypointNext')}/${k('waypointPrev')} to cycle route waypoints manually, ${k('autopilot')} for cruise heading/altitude hold, ${k('wingLeveler')} for wing leveler, ${k('tfrToggle')} for Terrain Following Radar, and ${k('eject')} to eject. USB joysticks and game controllers work when plugged in; the Joystick tab above sets up axes and buttons.</p>
        <p><b>Views, External Cameras & Padlock:</b> ${k('viewCockpit')} cockpit, ${k('viewCockpitWide')} wide, ${k('viewCockpitNarrow')} gunsight, ${k('viewChase')} chase, ${k('viewRear')} rear nose-on, ${k('viewOrbit')}/${k('viewAircraftPrev')} orbit & cycle wingman/bandit aircraft, ${k('viewGroundNext')}/${k('viewGroundPrev')} cycle Soviet ships & ground targets, ${k('viewFlyby')} fly-by, ${k('viewLosTarget')} target LOS action cam, ${k('viewTargetEnlarged')} target zoom, ${k('viewWeapon')}/${k('viewLosWeapon')} missile & bomb weapon cam, ${k('viewTower')} nearest-airfield tower, ${k('cockpitArt')} HUD-only, and ${k('padlock')} padlock. You can also click any view directly in the bottom Camera Bar.</p>
        <p><b>WSO / RIO, AWACS / GCI, FLIR & Wingman:</b> your AI backseater automatically operates radar, TIALD/FLIR thermal tracking & lasing, ECM (${k('ecmJammer')}), and chaff/flares. Press ${k('radioMenu')} to task your WSO/RIO, AI wingman (VULCAN 2 / DEVIL 2), or press <b>${k('radioMenu')} → 0</b> for NATO AWACS / GCI UHF Radio (<b>MAGIC 01</b> E-3A Sentry / <b>LOKI</b> Rockville GCI: Bogey Dope BRAA, Bullseye Picture, Declare, Vector Home Plate, and Judy).</p>
        <p><b>Weapons:</b> ${k('weaponAaNext')} cycles A/A missiles, ${k('weaponAgNext')} cycles A/G weapons (bombs, Paveway II, Maverick, ALARM, Sea Eagle), ${k('fireWeapon')} fires/drops, and ${k('fireGun')} fires the gun on aircraft that have one (the TSR-2 has none). ${k('targetAirNext')}/${k('targetAirClosest')} air targets, ${k('targetGroundNext')}/${k('targetGroundClosest')} ground/ship targets, ${k('fuzeToggle')} instant/delay fuze, ${k('rippleNext')}/${k('rippleIntervalNext')} ripple, ${k('skipEncounter')} autopilot skip to IP/RTB, ${k('theaterMap')} theater map, ${k('pause')} pause.</p>
        <p>${k('help')} closes this window (the sim is paused while help is open).</p>
      </div>
      <div id="h-pane-joystick" hidden><div id="h-joystick-mount"></div></div>
      <div id="h-pane-settings" hidden>
        <p class="help-settings-note">Adjust graphics fidelity, clouds, shadows, ocean, scenery, foliage density, or re-run the GPU hardware test. Changes apply live; close (${k('help')}) to resume flight.</p>
        <div id="h-settings-mount"></div>
      </div>`;
  }

  /** In the cockpit the HUD and the displays carry the numbers, so the overlay panels step aside (messages stay). */
  setCockpit(on: boolean): void {
    if (this.root.classList.contains('cockpit') !== on) this.root.classList.toggle('cockpit', on);
  }

  /** Full-realism Instruments Only mode: hide all 2D screen panels, ADI, warnings and corner status line. */
  setInstrumentsOnly(on: boolean): void {
    if (this.root.classList.contains('instruments-only') !== on) this.root.classList.toggle('instruments-only', on);
  }

  toggleHelp(): boolean {
    this.el.help!.hidden = !this.el.help!.hidden;
    return !this.el.help!.hidden;
  }

  /** Whether the keyboard help overlay is currently visible. */
  isHelpOpen(): boolean {
    return Boolean(this.el.help && !this.el.help.hidden);
  }

  /** Highlight the corner CARD button while the 1986 RAF Kneeboard drawer is open. */
  setKneeboardOpen(open: boolean): void {
    this.cardBtn.classList.toggle('on', open);
  }

  /** Show a message in its dedicated HUD lane (`action` chip, `bda`/`damage`/`nav`/`weather` feed card, or `prompt` banner). */
  flash(text: string, now: number, ms = 2200, kind?: HudFlashKind): void {
    const lane = kind ?? classifyFlashKind(text);
    if (lane === 'action') {
      this.el.chip!.textContent = text;
      this.el.chip!.style.opacity = '1';
      this.chipUntil = now + Math.min(ms, 2600);
      return;
    }
    if (lane === 'prompt') {
      renderPromptWithKeys(this.el.prompt!, text);
      this.el.prompt!.style.opacity = '1';
      this.promptUntil = now + Math.max(ms, 4500);
      this.onFeedLog?.(lane, text);
      return;
    }
    // Tactical / BDA / Damage / Weather / Nav feed (deduplicate identical recent line within 1.5s)
    if (this.feedItems.some((item) => item.text === text && now - item.createdAt < 1500)) {
      return;
    }
    const card = document.createElement('div');
    card.className = `h-feed-card ${lane}`;
    const tag = document.createElement('span');
    tag.className = 'h-feed-tag';
    tag.textContent = lane === 'bda' ? 'BDA' : lane === 'damage' ? 'DMG' : lane === 'weather' ? 'WX' : 'NAV';
    const body = document.createElement('span');
    body.textContent = text;
    card.append(tag, body);
    this.el.feed!.append(card);
    const dur = Math.max(ms, 4500);
    this.feedItems.push({ el: card, text, createdAt: now, expiresAt: now + dur });
    while (this.feedItems.length > 3) {
      const old = this.feedItems.shift();
      old?.el.remove();
    }
    this.onFeedLog?.(lane, text);
  }

  update(s: SimState, ex: HudExtras, now: number): void {
    this.drawAdi(s);
    if (now - this.last < 66) return; // text readouts at about 15 Hz
    this.last = now;
    if (this.chipUntil) {
      const left = this.chipUntil - now;
      if (left <= 0) {
        this.el.chip!.textContent = '';
        this.chipUntil = 0;
      } else if (left < 240) {
        this.el.chip!.style.opacity = String(Math.max(0, left / 240));
      }
    }
    if (this.promptUntil) {
      const left = this.promptUntil - now;
      if (left <= 0) {
        this.el.prompt!.textContent = '';
        this.promptUntil = 0;
      } else if (left < 300) {
        this.el.prompt!.style.opacity = String(Math.max(0, left / 300));
      }
    }
    for (let i = this.feedItems.length - 1; i >= 0; i--) {
      const item = this.feedItems[i]!;
      const left = item.expiresAt - now;
      if (left <= 0) {
        item.el.remove();
        this.feedItems.splice(i, 1);
      } else if (left < 350) {
        item.el.style.opacity = String(Math.max(0, left / 350));
      }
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
    flag('sbrk', s.speedBrakePos > 0.05, s.speedBrakePos > 0.8 ? 'AIRBRK OUT' : s.speedBrakePos > 0.05 ? 'AIRBRK ↔' : 'AIRBRK', s.speedBrakePos > 0.05);
    flag('brk', s.lastInput.parkingBrake || s.lastInput.brake > 0.1, s.lastInput.parkingBrake ? 'PARK BRAKE' : 'BRAKE');
    flag('ap', Boolean(ex.autopilot), ex.autopilot || 'AP OFF');
    flag('ast', s.lastInput.assist, s.lastInput.assist ? (s.lastInput.fullEnvelope ? 'ASSIST FULL' : 'ASSIST ON') : 'ASSIST OFF', !s.lastInput.assist);
    flag('ab', s.engines.some((e) => e.reheat > 0.05), 'REHEAT');

    const warns: string[] = [];
    if (!d.weightOnWheels) {
      if (spinWarning(s)) warns.push('SPIN: LET GO OF THE STICK');
      else if (d.alpha / DEG > this.spec.aero.alphaStallDeg * 0.85) warns.push('STALL');
      else if (slowWarning(s, this.spec)) warns.push('TOO SLOW');
      if (s.gearPos < 0.5 && d.altitudeAgl < 300 && d.cas < 130) warns.push('GEAR');
      if (d.verticalSpeed < -12 && d.altitudeAgl < 250) warns.push('PULL UP');
    }
    if (d.icingSeverity > 0.12 && !d.antiIceOn) {
      warns.push(d.icingSeverity > 0.45 ? 'AIRFRAME ICE — ACCELERATE OR LOWER FLAPS (BLC)' : 'ICE ACCRETION');
    }
    if (s.lastInput.assist && s.lastInput.throttle > s.throttleLimit + 0.01) warns.push('SPEED LIMITER');
    if (overspeedWarning(s, this.spec)) warns.push('OVERSPEED');
    const heat = heatWarningText(this.spec.propulsion.heatSoak, s.heatSoak, s.heatMinutesLeft, s.heatLimited);
    if (heat) warns.push(heat);
    if (ex.damage) warns.unshift(...ex.damage);
    set('warn', warns.join('   '));

    const parked = s.lastInput.parkingBrake && d.groundSpeed < 1;
    const k = this.k;
    const banner = s.crashed ? `CRASHED — ${s.crashed}  ·  press ${k('endMission')} to end mission`
      : ex.paused ? `PAUSED  ·  ${k('pause')} to resume`
      : ex.demo ? 'DEMO take-off  ·  press any flight key to take over'
      : parked ? `Click the view first.  ${k('throttleReheat')} = full power and go  ·  ${k('throttleUp')} = throttle up slowly  ·  ${k('help')} = all controls` : '';
    set('banner', banner);
    this.el.banner!.className = s.crashed ? 'crash' : '';
    const rwyTag = (d.weightOnWheels || d.altitudeAgl < 300) && d.runwayCondition !== 'dry'
      ? `  ·  RWY ${d.runwayCondition.toUpperCase()}`
      : '';
    const oatTag = `OAT ${d.oatC >= 0 ? '+' : ''}${d.oatC.toFixed(0)}°C`;
    const cornerLine = `${ex.weather ? ex.weather + '  ·  ' : ''}${oatTag}${rwyTag}  ·  ${ex.cameraMode} cam  ·  ${ex.fps.toFixed(0)} fps  ·  sim ${ex.simRate.toFixed(1)}×${ex.warp !== 1 ? '  ·  warp ' + ex.warp : ''}  ·  ${ex.buildId}  ·  ${k('help')} = help`;
    if (this.cornerTextEl.textContent !== cornerLine) this.cornerTextEl.textContent = cornerLine;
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
