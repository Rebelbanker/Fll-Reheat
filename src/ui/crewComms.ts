import type { WsoCallout, WsoProfile } from '../sim';
import type { Sound } from './sound';

// Cockpit 4-Channel Radio & ICS Intercom System with Nationality-Matched Accents.
// Matches each 1986 NATO unit & future SF2 expansion-pack callsign to its real national voice locale:
//   - Royal Air Force (TSR-2 WSO, VULCAN 2, BANSHEE 1, SWORD 1, LIGHTNING 1, ASCOT, Rapier): British (en-GB)
//   - USAF / USN / USMC (F-4J RIO, MAGIC 01 AWACS, LOKI GCI, BIKF NAS Keflavik ATC, EAGLE 1, DEVIL 1, TRIDENT, REACH): American (en-US)
//   - Icelandic Civil/Regional Airfields (BIRK Reykjavik, BIAR Akureyri, BIEG, BIHN, BIIS, BIVM): European/Icelandic English (en-IE / en-GB)
//   - Extensible to RAAF (en-AU) & RCAF (en-CA) for future licensed SF2 expansion packs.

interface ActiveLine {
  el: HTMLDivElement;
  txDot: HTMLSpanElement;
  expiresAt: number;
}

export interface CommsLogEntry {
  timeS: number;
  callsign: string;
  channel: RadioChannel;
  serviceTag: string;
  text: string;
  urgent: boolean;
}

export type RadioChannel = 'ics' | 'flight' | 'awacs' | 'atc';

export type VoiceNationality = 'uk-raf' | 'us-nato' | 'iceland-atc' | 'au-raaf' | 'ca-rcaf';

export interface NationalityVoiceMeta {
  nationality: VoiceNationality;
  lang: 'en-GB' | 'en-US' | 'en-IE' | 'en-AU' | 'en-CA';
  serviceTag: string;
}

const VOICE_POOLS: Record<'en-GB' | 'en-US' | 'en-IE' | 'en-AU' | 'en-CA', readonly string[]> = {
  'en-GB': ['Daniel', 'Arthur', 'Oliver', 'Google UK English Male', 'George', 'Ryan', 'Martha', 'Serena', 'Kate', 'Google UK English Female'],
  'en-US': ['Alex', 'Aaron', 'Tom', 'Fred', 'Google US English', 'Samantha', 'Victoria', 'Reed', 'Guy', 'Evan', 'Nicky'],
  'en-IE': ['Moira', 'Emily', 'Connor', 'Daniel', 'Arthur'],
  'en-AU': ['Karen', 'Lee', 'Gordon', 'Catherine'],
  'en-CA': ['Liam', 'Clara', 'Alex', 'Samantha'],
};

export type VoiceTrafficMode = 'all' | 'essential' | 'muted';

const VOICE_MODE_STORAGE_KEY = 'sf2-voice-traffic-mode';

export function loadVoiceTrafficMode(): VoiceTrafficMode {
  try {
    const raw = typeof localStorage !== 'undefined' ? localStorage.getItem(VOICE_MODE_STORAGE_KEY) : null;
    if (raw === 'all' || raw === 'essential' || raw === 'muted') return raw;
  } catch {}
  return 'all';
}

export function saveVoiceTrafficMode(mode: VoiceTrafficMode): void {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(VOICE_MODE_STORAGE_KEY, mode);
  } catch {}
}

export function voiceTrafficLabel(mode: VoiceTrafficMode): string {
  return mode === 'all' ? 'VOICE: ALL' : mode === 'essential' ? 'VOICE: ESSENTIAL ONLY' : 'VOICE: MUTED';
}

/** Classify any callsign onto its authentic 1986 radio/intercom channel for distinct squelch & HUD styling. */
export function classifyCallsignChannel(cs: string): RadioChannel {
  const u = cs.trim().toUpperCase();
  if (u === 'WSO' || u === 'RIO' || u === 'GCI') return 'ics';
  if (u === 'MAGIC 01' || u === 'LOKI') return 'awacs';
  if (u.endsWith('TWR') || u.endsWith('APP') || u.endsWith('SAM')) return 'atc';
  return 'flight';
}

/** True for Royal Air Force callsigns that speak with a British RAF (`en-GB`) accent on UHF. */
export function isRafFlightCallsign(cs: string): boolean {
  const u = cs.trim().toUpperCase();
  return u.startsWith('VULCAN')
    || u.startsWith('BANSHEE')
    || u.startsWith('SWORD')
    || u.startsWith('LIGHTNING')
    || u.startsWith('ASCOT')
    || u.startsWith('DAGGER')
    || u.startsWith('HARRIER')
    || u.startsWith('JAGUAR')
    || u.startsWith('BUCCANEER')
    || u.startsWith('NIMROD')
    || u.startsWith('SHARK');
}

/**
 * Determine the exact military nationality & BCP-47 voice locale for any callsign + message.
 * Respects 1986 Iceland historical force structure (RAF UK strike/escort, USAF/USN Keflavik/AWACS/GCI,
 * Icelandic regional towers) and future SF2 expansion-pack callsigns.
 */
export function resolveCallsignNationality(
  cs: string,
  profileAccent: 'en-GB' | 'en-US' = 'en-GB',
  textHint = '',
): NationalityVoiceMeta {
  const u = cs.trim().toUpperCase();

  // 1. Backseat ICS (WSO on RAF TSR-2 = en-GB; RIO on USMC/USN F-4J = en-US; RAF GCI on Lightning = en-GB)
  if (u === 'WSO' || u === 'RIO' || u === 'GCI') {
    if (u === 'RIO' || profileAccent === 'en-US') {
      return { nationality: 'us-nato', lang: 'en-US', serviceTag: 'USN' };
    }
    return { nationality: 'uk-raf', lang: 'en-GB', serviceTag: 'RAF' };
  }

  // 2. AWACS & Ground GCI (960th AWACS Detachment MAGIC 01 & 932nd AC&W Sq Rockville LOKI — both USAF)
  if (u === 'MAGIC 01' || u === 'LOKI') {
    return { nationality: 'us-nato', lang: 'en-US', serviceTag: 'USAF' };
  }

  // 3. Airfield ATC & Point-Defense SAM batteries
  if (u.endsWith('TWR') || u.endsWith('APP')) {
    // NAS Keflavik (BIKF) is a US Navy air station; all other BI** fields are Icelandic civil/regional towers
    if (u.startsWith('BIKF') || u.startsWith('KEFLAVIK')) {
      return { nationality: 'us-nato', lang: 'en-US', serviceTag: 'USN' };
    }
    if (u.startsWith('BI')) {
      return { nationality: 'iceland-atc', lang: 'en-IE', serviceTag: 'ISL' };
    }
    return profileAccent === 'en-GB'
      ? { nationality: 'uk-raf', lang: 'en-GB', serviceTag: 'RAF' }
      : { nationality: 'us-nato', lang: 'en-US', serviceTag: 'USAF' };
  }
  if (u.endsWith('SAM')) {
    if (/rapier/i.test(textHint)) {
      return { nationality: 'uk-raf', lang: 'en-GB', serviceTag: 'RAF' };
    }
    return { nationality: 'us-nato', lang: 'en-US', serviceTag: 'US' };
  }

  // 4. Flight & Package Callsigns by Nationality
  if (isRafFlightCallsign(u)) {
    return { nationality: 'uk-raf', lang: 'en-GB', serviceTag: 'RAF' };
  }
  if (u.startsWith('AUSSIE') || u.startsWith('KOALA') || u.startsWith('BOOMER')) {
    return { nationality: 'au-raaf', lang: 'en-AU', serviceTag: 'RAAF' };
  }
  if (u.startsWith('MAPLE') || u.startsWith('CANFORCE') || u.startsWith('MOOSE')) {
    return { nationality: 'ca-rcaf', lang: 'en-CA', serviceTag: 'RCAF' };
  }
  if (
    u.startsWith('EAGLE') || u.startsWith('REACH') || u.startsWith('WEASEL') || u.startsWith('VIPER')
  ) {
    return { nationality: 'us-nato', lang: 'en-US', serviceTag: 'USAF' };
  }
  if (u.startsWith('DEVIL') || u.startsWith('TRIDENT') || u.startsWith('TOMCAT') || u.startsWith('HORNET')) {
    return { nationality: 'us-nato', lang: 'en-US', serviceTag: 'USN' };
  }

  return profileAccent === 'en-GB'
    ? { nationality: 'uk-raf', lang: 'en-GB', serviceTag: 'RAF' }
    : { nationality: 'us-nato', lang: 'en-US', serviceTag: 'US' };
}

/**
 * Normalize raw military brevity text into natural, human-sounding cockpit TTS speech
 * so Web Speech never reads robotic letter-strings like "14 N M", "T F R", "B I K F", or "S A - 1 0".
 */
export function polishRadioSpeech(raw: string): string {
  return raw
    .replace(/\bBIKF\b/g, 'Keflavik')
    .replace(/\bBIRK\b/g, 'Reykjavik')
    .replace(/\bBIEG\b/g, 'Egilsstadir')
    .replace(/\bBIAR\b/g, 'Akureyri')
    .replace(/\bBIHN\b/g, 'Hofn')
    .replace(/\bSA-N-6\b/g, 'S A N six')
    .replace(/\bSA-N-4\b/g, 'S A N four')
    .replace(/\bSA-N-3\b/g, 'S A N three')
    .replace(/\bSA-10\b/g, 'S A ten')
    .replace(/\bSA-11\b/g, 'S A eleven')
    .replace(/\bSA-6\b/g, 'S A six')
    .replace(/\bSA-8\b/g, 'S A eight')
    .replace(/\bMiG-29\b/g, 'Mig twenty-nine')
    .replace(/\bMiG-23\b/g, 'Mig twenty-three')
    .replace(/\bMiG-31\b/g, 'Mig thirty-one')
    .replace(/\bSu-27S?\b/g, 'Flanker')
    .replace(/\bSu-24\b/g, 'Fencer')
    .replace(/\bTu-95\w*/g, 'Bear')
    .replace(/\bTu-22M3?\b/g, 'Backfire')
    .replace(/\bTu-16\w*/g, 'Badger')
    .replace(/\bYak-38M?\b/g, 'Forger')
    .replace(/\bAIM-9L\b/g, 'Sidewinder')
    .replace(/\bAIM-7M?\b/g, 'Sparrow')
    .replace(/\bAGM-65D?\b/g, 'Maverick')
    .replace(/\bR-27R?\b/g, 'Alamo')
    .replace(/\bR-24R?\b/g, 'Apex')
    .replace(/\bR-33\b/g, 'Amos')
    .replace(/\bR-73\b/g, 'Archer')
    .replace(/\bR-60M?\b/g, 'Aphid')
    .replace(/\bBL755\b/g, 'cluster bombs')
    .replace(/\bKirov\b/g, 'Kee-rov')
    .replace(/\bALARM\b/g, 'Alarm')
    .replace(/\bSEAD\b/g, 'seed')
    .replace(/\bTOT\b/g, 'time on target')
    .replace(/\bSAMs\b/g, 'Sams')
    .replace(/\bSAM\b/g, 'Sam')
    .replace(/\bTFR\b/g, 'terrain following')
    .replace(/\bRTB\b/g, 'return to base')
    .replace(/\bAAA\b/g, 'triple A')
    .replace(/\bECM\b/g, 'E C M')
    .replace(/\bRWR\b/g, 'R W R')
    .replace(/\bSTT\b/g, 'single target track')
    .replace(/\bTWS\b/g, 'track while scan')
    .replace(/\bGMTI\b/g, 'ground search')
    .replace(/\bLGB\b/g, 'laser guided bomb')
    .replace(/\bTIALD\b/g, 'tye-ald')
    .replace(/\bQRA\b/g, 'Q R A')
    .replace(/\bEMCON\b/g, 'emissions silent')
    .replace(/\bCAP\b/g, 'cap')
    .replace(/\bIP\b/g, 'I P')
    .replace(/\bNM\b/g, 'miles')
    .replace(/\bkt\b/gi, 'knots')
    .replace(/\bft\b/gi, 'feet')
    .replace(/[·—–]/g, ', ')
    .replace(/\s{2,}/g, ' ')
    .trim();
}

/** Pick a voice strictly matching exact BCP-47 locale (e.g. 'en-GB' vs 'en-US') first, skipping excluded voices when possible. */
function pickLocaleVoice(
  all: ReadonlyArray<SpeechSynthesisVoice>,
  locale: 'en-GB' | 'en-US' | 'en-IE' | 'en-AU' | 'en-CA',
  exclude: ReadonlyArray<SpeechSynthesisVoice | null> = [],
): SpeechSynthesisVoice | null {
  const locLower = locale.toLowerCase();
  const excluded = new Set(exclude.filter((v): v is SpeechSynthesisVoice => v !== null));
  const exactPool = all.filter((v) => v.lang.toLowerCase().replace('_', '-').startsWith(locLower));
  const prefs = VOICE_POOLS[locale];

  // 1. Preferred voice name strictly inside exact locale, excluding already-assigned voices
  for (const name of prefs) {
    const hit = exactPool.find((v) => v.name.includes(name) && !excluded.has(v));
    if (hit) return hit;
  }
  // 2. Any voice strictly inside exact locale, excluding already-assigned voices
  const anyDistinct = exactPool.find((v) => !excluded.has(v));
  if (anyDistinct) return anyDistinct;
  // 3. Preferred voice name inside exact locale (allow reuse if OS only has 1 voice for that locale!)
  for (const name of prefs) {
    const hit = exactPool.find((v) => v.name.includes(name));
    if (hit) return hit;
  }
  if (exactPool.length > 0) return exactPool[0]!;

  // 4. For Icelandic regional ATC (en-IE), fall back cleanly to en-GB before generic en
  if (locale === 'en-IE') {
    return pickLocaleVoice(all, 'en-GB', exclude);
  }
  return all.find((v) => v.lang.toLowerCase().startsWith('en') && !excluded.has(v))
    ?? all.find((v) => v.lang.toLowerCase().startsWith('en'))
    ?? all[0]
    ?? null;
}

export class CrewComms {
  readonly root: HTMLDivElement;
  private lines: ActiveLine[] = [];
  private ukPrimaryVoice: SpeechSynthesisVoice | null = null;
  private ukSecondaryVoice: SpeechSynthesisVoice | null = null;
  private usPrimaryVoice: SpeechSynthesisVoice | null = null;
  private usControllerVoice: SpeechSynthesisVoice | null = null;
  private icelandAtcVoice: SpeechSynthesisVoice | null = null;
  private auVoice: SpeechSynthesisVoice | null = null;
  private caVoice: SpeechSynthesisVoice | null = null;
  private pendingSpeech: WsoCallout[] = [];
  private speaking = false;
  private speechWatchdog: number | null = null;
  private unlocked = false;
  private lastSquelchMs = -1000;
  private recentTexts = new Map<string, number>();
  private history: CommsLogEntry[] = [];
  private topOffsetPx = 46;
  getSimTimeS?: () => number;
  onLogEntry?: (entry: CommsLogEntry) => void;
  voiceMode: VoiceTrafficMode = loadVoiceTrafficMode();

  constructor(
    private readonly profile: WsoProfile,
    private readonly sound: Sound,
    private readonly audioEnabled: boolean,
    parent: HTMLElement = document.body,
  ) {
    this.root = document.createElement('div');
    this.root.style.cssText =
      'position:fixed;top:46px;left:50%;transform:translateX(-50%);z-index:17;pointer-events:none;display:flex;flex-direction:column;align-items:center;gap:6px;max-width:min(700px,92vw);';
    parent.append(this.root);

    if (audioEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const ua = (navigator as Navigator & { userActivation?: { hasBeenActive?: boolean } }).userActivation;
      if (ua?.hasBeenActive) this.unlocked = true;
      const unlock = () => { this.unlocked = true; };
      window.addEventListener('keydown', unlock, { once: true });
      window.addEventListener('pointerdown', unlock, { once: true });
      this.pickVoices();
      window.speechSynthesis.addEventListener?.('voiceschanged', () => this.pickVoices());
    }
  }

  /** Adjust top clearance dynamically so CrewComms never overlaps the merged top Nav/TOT bar. */
  setTopOffset(px: number): void {
    const next = Math.max(12, Math.round(px));
    if (next !== this.topOffsetPx) {
      this.topOffsetPx = next;
      this.root.style.top = `${next}px`;
    }
  }

  /** Recent radio/intercom transmissions (oldest first, capped at 24). */
  getHistory(): ReadonlyArray<CommsLogEntry> {
    return this.history;
  }

  private pickVoices(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const all = window.speechSynthesis.getVoices();
    if (!all || all.length === 0) return;

    // Strictly separate national accent pools so RAF always gets en-GB, US always gets en-US, etc.!
    this.ukPrimaryVoice = pickLocaleVoice(all, 'en-GB');
    this.ukSecondaryVoice = pickLocaleVoice(all, 'en-GB', [this.ukPrimaryVoice]);
    this.usPrimaryVoice = pickLocaleVoice(all, 'en-US');
    this.usControllerVoice = pickLocaleVoice(all, 'en-US', [this.usPrimaryVoice]);
    this.icelandAtcVoice = pickLocaleVoice(all, 'en-IE', [this.ukPrimaryVoice, this.ukSecondaryVoice]);
    this.auVoice = pickLocaleVoice(all, 'en-AU');
    this.caVoice = pickLocaleVoice(all, 'en-CA');
  }

  /** Cycle or set the voice traffic filter ('all' -> 'essential' -> 'muted'). Persists across sessions. */
  setVoiceMode(mode: VoiceTrafficMode): void {
    this.voiceMode = mode;
    saveVoiceTrafficMode(mode);
    if (mode !== 'all') {
      this.pendingSpeech.length = 0;
      if (mode === 'muted' && typeof window !== 'undefined' && 'speechSynthesis' in window) {
        try { window.speechSynthesis.cancel(); } catch {}
        this.clearWatchdog();
        this.speaking = false;
      }
    }
  }

  cycleVoiceMode(): VoiceTrafficMode {
    const next: VoiceTrafficMode = this.voiceMode === 'all' ? 'essential' : this.voiceMode === 'essential' ? 'muted' : 'all';
    this.setVoiceMode(next);
    return next;
  }

  /** Emit a WSO/RIO, Wingman, Package, AWACS/GCI, ATC, or NATO tactical callout respecting Voice Traffic filter. */
  emit(callout: WsoCallout, nowMs = performance.now()): void {
    const cat = callout.category ?? (callout.priority === 'urgent' ? 'critical' : 'tactical');
    const isUnnecessary = cat === 'chatter' || cat === 'atc';

    if (this.voiceMode !== 'all' && isUnnecessary) return;

    const dedupKey = `${callout.callsign}:${callout.text}`;
    const prevAt = this.recentTexts.get(dedupKey);
    if (prevAt !== undefined && nowMs - prevAt < 3000) return;
    this.recentTexts.set(dedupKey, nowMs);
    if (this.recentTexts.size > 48) {
      for (const [k, ts] of this.recentTexts) if (nowMs - ts > 8000) this.recentTexts.delete(k);
    }

    this.showPopup(callout, nowMs);
    const ch = classifyCallsignChannel(callout.callsign);
    const nat = resolveCallsignNationality(callout.callsign, this.profile.accent, callout.text);
    const entry: CommsLogEntry = {
      timeS: this.getSimTimeS?.() ?? 0,
      callsign: callout.callsign,
      channel: ch,
      serviceTag: nat.serviceTag,
      text: callout.text,
      urgent: callout.priority === 'urgent',
    };
    this.history.push(entry);
    if (this.history.length > 24) this.history.shift();
    this.onLogEntry?.(entry);

    if (!this.audioEnabled) return;

    if (this.voiceMode === 'muted') {
      if (callout.priority === 'urgent') this.playSquelch('ics', true, nowMs);
      return;
    }

    if (this.voiceMode === 'essential' && callout.priority !== 'urgent' && cat !== 'critical') {
      return;
    }

    this.playSquelch(ch, callout.priority === 'urgent', nowMs);
    this.enqueueSpeech(callout);
  }

  /** Say something on the intercom without a line of text, for words that already stand elsewhere on the screen. Silent unless all voices are on. */
  speakOnly(callsign: string, spoken: string, nowMs: number): void {
    if (!this.audioEnabled || this.voiceMode !== 'all') return;
    const callout: WsoCallout = { callsign, text: '', spoken, priority: 'normal' };
    this.playSquelch(classifyCallsignChannel(callsign), false, nowMs);
    this.enqueueSpeech(callout);
  }

  private playSquelch(ch: RadioChannel, urgent: boolean, nowMs: number): void {
    if (!urgent && nowMs - this.lastSquelchMs < 240) return;
    this.lastSquelchMs = nowMs;
    if (ch === 'ics') this.sound.intercom(urgent);
    else this.sound.radioSquelch(urgent, false);
  }

  private showPopup(callout: WsoCallout, nowMs: number): void {
    const urgent = callout.priority === 'urgent';
    const ch = classifyCallsignChannel(callout.callsign);
    const nat = resolveCallsignNationality(callout.callsign, this.profile.accent, callout.text);
    const el = document.createElement('div');

    let bgStyle: string;
    let tagColor: string;
    let glyph: string;
    let badgeText: string;

    if (urgent) {
      bgStyle = ch === 'awacs'
        ? 'background:rgba(44,18,8,0.93);border:1px solid rgba(255,184,72,0.92);color:#fff2d8;'
        : 'background:rgba(42,10,8,0.92);border:1px solid rgba(255,104,72,0.90);color:#ffe8dc;';
      tagColor = ch === 'awacs' ? '#ffbe4f' : '#ff7b54';
      glyph = '⚠';
      badgeText = `${ch === 'ics' ? 'ICS' : 'UHF'} · ${nat.serviceTag}`;
    } else if (ch === 'awacs') {
      bgStyle = 'background:rgba(7,19,32,0.90);border:1px solid rgba(102,208,255,0.72);color:#e2f5ff;';
      tagColor = '#66d0ff';
      glyph = '◈';
      badgeText = `AWACS · ${nat.serviceTag}`;
    } else if (ch === 'flight') {
      bgStyle = 'background:rgba(16,22,12,0.88);border:1px solid rgba(255,214,92,0.62);color:#fff6dc;';
      tagColor = '#ffd65c';
      glyph = '◇';
      badgeText = `UHF · ${nat.serviceTag}`;
    } else if (ch === 'atc') {
      bgStyle = 'background:rgba(10,18,28,0.86);border:1px solid rgba(146,184,212,0.52);color:#d8e9f5;';
      tagColor = '#9ac4e2';
      glyph = '◎';
      badgeText = `ATC · ${nat.serviceTag}`;
    } else {
      bgStyle = 'background:rgba(6,18,12,0.88);border:1px solid rgba(105,240,138,0.58);color:#dffce5;';
      tagColor = '#6ef08d';
      glyph = '▸';
      badgeText = `ICS · ${nat.serviceTag}`;
    }

    el.style.cssText = [
      'display:flex;align-items:center;gap:8px;padding:6px 13px;border-radius:6px;',
      'font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12.5px;font-weight:600;letter-spacing:0.03em;',
      'box-shadow:0 6px 20px rgba(0,0,0,0.58);backdrop-filter:blur(5px);transition:opacity 0.25s ease;',
      bgStyle,
    ].join('');

    const chPill = document.createElement('span');
    chPill.textContent = badgeText;
    chPill.style.cssText =
      `font-size:9px;font-weight:800;letter-spacing:0.09em;padding:1px 5px;border-radius:3px;border:1px solid ${tagColor}88;color:${tagColor};background:rgba(0,0,0,0.28);white-space:nowrap;`;

    const txDot = document.createElement('span');
    txDot.style.cssText =
      `width:6px;height:6px;border-radius:50%;background:${tagColor};box-shadow:0 0 6px ${tagColor};flex-shrink:0;opacity:0.95;transition:opacity 0.2s;`;

    const tag = document.createElement('span');
    tag.textContent = `${glyph} ${callout.callsign}`;
    tag.style.cssText = `color:${tagColor};font-weight:800;white-space:nowrap;`;

    const body = document.createElement('span');
    body.textContent = callout.text;
    el.append(chPill, txDot, tag, body);

    this.root.append(el);
    const ttl = ch === 'awacs' ? 7200 : urgent ? 6200 : ch === 'flight' ? 5400 : 4600;
    this.lines.push({ el, txDot, expiresAt: nowMs + ttl });

    while (this.lines.length > 2) {
      const old = this.lines.shift();
      old?.el.remove();
    }
  }

  private enqueueSpeech(callout: WsoCallout): void {
    if (!this.unlocked || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const synth = window.speechSynthesis;
    if (callout.priority === 'urgent') {
      this.pendingSpeech.length = 0;
      this.clearWatchdog();
      try { synth.cancel(); } catch {}
      this.speaking = false;
      this.speakNow(callout);
      return;
    }
    if (this.pendingSpeech.length >= 2) this.pendingSpeech.shift();
    this.pendingSpeech.push(callout);
    if (!this.speaking) this.flushSpeech();
  }

  private flushSpeech(): void {
    const next = this.pendingSpeech.shift();
    if (!next) {
      this.speaking = false;
      return;
    }
    this.speakNow(next);
  }

  private clearWatchdog(): void {
    if (this.speechWatchdog !== null && typeof window !== 'undefined') {
      window.clearTimeout(this.speechWatchdog);
      this.speechWatchdog = null;
    }
  }

  private voiceFor(ch: RadioChannel, nat: NationalityVoiceMeta): SpeechSynthesisVoice | null {
    if (nat.nationality === 'uk-raf') {
      return ch === 'ics' ? this.ukPrimaryVoice : (this.ukSecondaryVoice ?? this.ukPrimaryVoice);
    }
    if (nat.nationality === 'us-nato') {
      return ch === 'awacs' || ch === 'atc'
        ? (this.usControllerVoice ?? this.usPrimaryVoice)
        : (this.usPrimaryVoice ?? this.usControllerVoice);
    }
    if (nat.nationality === 'iceland-atc') {
      return this.icelandAtcVoice ?? this.ukSecondaryVoice ?? this.ukPrimaryVoice;
    }
    if (nat.nationality === 'au-raaf') return this.auVoice ?? this.ukSecondaryVoice;
    return this.caVoice ?? this.usPrimaryVoice;
  }

  private speakNow(callout: WsoCallout): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') return;
    try {
      const ch = classifyCallsignChannel(callout.callsign);
      const nat = resolveCallsignNationality(callout.callsign, this.profile.accent, callout.text);
      const spokenText = polishRadioSpeech(callout.spoken || callout.text);
      const u = new SpeechSynthesisUtterance(spokenText);

      const chosenVoice = this.voiceFor(ch, nat);
      u.lang = chosenVoice?.lang || nat.lang;
      if (chosenVoice) u.voice = chosenVoice;

      if (ch === 'ics') {
        u.rate = callout.priority === 'urgent' ? 1.16 : 1.08;
        u.pitch = callout.priority === 'urgent' ? 1.02 : 0.95;
        u.volume = callout.priority === 'urgent' ? 0.96 : 0.84;
      } else if (ch === 'flight') {
        // Slightly different pitch if the OS only installed 1 voice for that nationality so wingman != WSO
        const sharesWithIcs = chosenVoice !== null && chosenVoice === (this.profile.accent === 'en-GB' ? this.ukPrimaryVoice : this.usPrimaryVoice);
        u.rate = callout.priority === 'urgent' ? 1.14 : 1.06;
        u.pitch = sharesWithIcs ? 1.10 : 0.98;
        u.volume = callout.priority === 'urgent' ? 0.94 : 0.84;
      } else {
        u.rate = callout.priority === 'urgent' ? 1.08 : 1.00;
        u.pitch = ch === 'awacs' ? 0.90 : 0.94;
        u.volume = callout.priority === 'urgent' ? 0.95 : 0.85;
      }

      this.speaking = true;
      let finished = false;
      const done = (withTail: boolean) => {
        if (finished) return;
        finished = true;
        this.clearWatchdog();
        if (withTail && ch !== 'ics' && this.audioEnabled) {
          this.sound.radioSquelch(false, true);
        }
        this.speaking = false;
        this.flushSpeech();
      };

      const words = spokenText.split(/\s+/).length;
      const timeoutMs = Math.max(4500, Math.min(14_000, words * 520 + 2000));
      this.clearWatchdog();
      this.speechWatchdog = window.setTimeout(() => done(false), timeoutMs);

      u.onend = () => done(true);
      u.onerror = () => done(false);
      window.speechSynthesis.speak(u);
    } catch {
      this.clearWatchdog();
      this.speaking = false;
    }
  }

  /** Expire faded popup banners (call once per animation frame). */
  update(nowMs: number): void {
    const pulse = 0.45 + 0.55 * (0.5 + 0.5 * Math.sin(nowMs * 0.014));
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const item = this.lines[i]!;
      const left = item.expiresAt - nowMs;
      if (left <= 0) {
        item.el.remove();
        this.lines.splice(i, 1);
      } else {
        const isLast = i === this.lines.length - 1;
        item.txDot.style.opacity = isLast && (this.speaking || left > 2600) ? pulse.toFixed(2) : '0.22';
        if (left < 350) {
          item.el.style.opacity = String(Math.max(0, left / 350));
        }
      }
    }
  }

  /** Clear queued speech & popups when restarting a flight. */
  clear(): void {
    this.pendingSpeech.length = 0;
    this.history.length = 0;
    this.clearWatchdog();
    this.speaking = false;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    for (const item of this.lines) item.el.remove();
    this.lines.length = 0;
  }

  /** Silence in-progress TTS while the sim is paused (keeps visible banner text readable). */
  setPaused(isPaused: boolean): void {
    if (!isPaused) return;
    this.pendingSpeech.length = 0;
    this.clearWatchdog();
    this.speaking = false;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
  }
}
