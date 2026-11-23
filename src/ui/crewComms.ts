import type { WsoCallout, WsoProfile } from '../sim';
import type { Sound } from './sound';

// Cockpit ICS (Intercom) crew communication overlay + helmet voice synthesis for the AI WSO / RIO.
// Delivers realistic audio callouts (Web Audio mic-squelch click + Web Speech API voice matched to RAF en-GB or USN en-US)
// paired with a crisp top-center tactical subtitle popup so the pilot never has to read menus mid-fight.

interface ActiveLine {
  el: HTMLDivElement;
  expiresAt: number;
}

const PREFERRED_VOICES: Record<'en-GB' | 'en-US', readonly string[]> = {
  'en-GB': ['Daniel', 'Arthur', 'Oliver', 'Google UK English Male', 'George', 'Ryan'],
  'en-US': ['Alex', 'Aaron', 'Fred', 'Google US English', 'Tom', 'Guy', 'Evan'],
};

export class CrewComms {
  readonly root: HTMLDivElement;
  private lines: ActiveLine[] = [];
  private voice: SpeechSynthesisVoice | null = null;
  private pendingSpeech: WsoCallout[] = [];
  private speaking = false;
  private unlocked = false;

  constructor(
    private readonly profile: WsoProfile,
    private readonly sound: Sound,
    private readonly audioEnabled: boolean,
    parent: HTMLElement = document.body,
  ) {
    this.root = document.createElement('div');
    this.root.style.cssText =
      'position:fixed;top:52px;left:50%;transform:translateX(-50%);z-index:17;pointer-events:none;display:flex;flex-direction:column;align-items:center;gap:6px;max-width:min(680px,90vw);';
    parent.append(this.root);

    if (audioEnabled && typeof window !== 'undefined' && 'speechSynthesis' in window) {
      const unlock = () => { this.unlocked = true; };
      window.addEventListener('keydown', unlock, { once: true });
      window.addEventListener('pointerdown', unlock, { once: true });
      this.pickVoice();
      window.speechSynthesis.addEventListener?.('voiceschanged', () => this.pickVoice());
    }
  }

  private pickVoice(): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const all = window.speechSynthesis.getVoices();
    if (!all || all.length === 0) return;
    const want = this.profile.accent;
    const preferred = PREFERRED_VOICES[want];
    for (const name of preferred) {
      const hit = all.find((v) => v.name.includes(name) && v.lang.toLowerCase().startsWith(want.slice(0, 2).toLowerCase()));
      if (hit) {
        this.voice = hit;
        return;
      }
    }
    this.voice =
      all.find((v) => v.lang.toLowerCase() === want.toLowerCase()) ??
      all.find((v) => v.lang.toLowerCase().startsWith('en')) ??
      all[0] ??
      null;
  }

  /** Emit a WSO/RIO callout: shows the crew intercom text popup and speaks it over the helmet headset. */
  emit(callout: WsoCallout, nowMs = performance.now()): void {
    this.showPopup(callout, nowMs);
    if (!this.audioEnabled) return;
    this.sound.intercom(callout.priority === 'urgent');
    this.enqueueSpeech(callout);
  }

  private showPopup(callout: WsoCallout, nowMs: number): void {
    const urgent = callout.priority === 'urgent';
    const el = document.createElement('div');
    el.style.cssText = [
      'display:flex;align-items:center;gap:8px;padding:6px 14px;border-radius:6px;',
      'font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:13px;font-weight:600;letter-spacing:0.03em;',
      'box-shadow:0 6px 20px rgba(0,0,0,0.55);backdrop-filter:blur(4px);transition:opacity 0.25s ease;',
      urgent
        ? 'background:rgba(36,10,8,0.90);border:1px solid rgba(255,112,72,0.85);color:#ffe4d6;'
        : 'background:rgba(6,16,12,0.86);border:1px solid rgba(105,240,138,0.55);color:#dffce5;',
    ].join('');

    const tag = document.createElement('span');
    tag.textContent = `▸ ${callout.callsign}`;
    tag.style.cssText = urgent
      ? 'color:#ff7b54;font-weight:800;white-space:nowrap;'
      : 'color:#6ef08d;font-weight:800;white-space:nowrap;';

    const body = document.createElement('span');
    body.textContent = callout.text;
    el.append(tag, body);

    this.root.append(el);
    this.lines.push({ el, expiresAt: nowMs + (urgent ? 6000 : 4600) });

    // Keep at most 2 active popup banners stacked so the windscreen stays clear.
    while (this.lines.length > 2) {
      const old = this.lines.shift();
      old?.el.remove();
    }
  }

  private enqueueSpeech(callout: WsoCallout): void {
    if (!this.unlocked || typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    const synth = window.speechSynthesis;
    if (callout.priority === 'urgent') {
      // Urgent threats (SAM launch, Check six, Gimbal limit) cut straight through routine chatter!
      this.pendingSpeech.length = 0;
      synth.cancel();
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

  private speakNow(callout: WsoCallout): void {
    if (typeof window === 'undefined' || !('speechSynthesis' in window) || typeof SpeechSynthesisUtterance === 'undefined') return;
    try {
      const u = new SpeechSynthesisUtterance(callout.spoken);
      u.lang = this.profile.accent;
      if (this.voice) u.voice = this.voice;
      u.rate = callout.priority === 'urgent' ? 1.18 : 1.08;
      u.pitch = callout.priority === 'urgent' ? 1.02 : 0.94;
      u.volume = callout.priority === 'urgent' ? 0.95 : 0.82;
      this.speaking = true;
      u.onend = () => {
        this.speaking = false;
        this.flushSpeech();
      };
      u.onerror = () => {
        this.speaking = false;
        this.flushSpeech();
      };
      window.speechSynthesis.speak(u);
    } catch {
      this.speaking = false;
    }
  }

  /** Expire faded popup banners (call once per animation frame). */
  update(nowMs: number): void {
    for (let i = this.lines.length - 1; i >= 0; i--) {
      const item = this.lines[i]!;
      const left = item.expiresAt - nowMs;
      if (left <= 0) {
        item.el.remove();
        this.lines.splice(i, 1);
      } else if (left < 350) {
        item.el.style.opacity = String(Math.max(0, left / 350));
      }
    }
  }

  /** Pause/clear queued speech when pausing or restarting a flight. */
  clear(): void {
    this.pendingSpeech.length = 0;
    this.speaking = false;
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch {}
    }
    for (const item of this.lines) item.el.remove();
    this.lines.length = 0;
  }
}
