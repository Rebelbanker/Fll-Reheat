import type { TutorialShown } from '../mission/flightTutorial';

// The flying lesson on the screen: one small card at the left with what to do now, the key to press, and two buttons (skip this step, turn it off).
// Also remembers whether the player wants it: on until he has been through it once or turned it off. The H menu turns it back on.

const KEY = 'sf2-flight-tutorial';

export function tutorialWanted(): boolean {
  try { return localStorage.getItem(KEY) !== 'off'; } catch { return true; }
}

export function setTutorialWanted(on: boolean): void {
  try { localStorage.setItem(KEY, on ? 'on' : 'off'); } catch { /* private mode: this flight only */ }
}

/** Splits "press {gearToggle} now" into words and keys. */
export function splitKeys(text: string): Array<{ word: string } | { action: string }> {
  return text.split(/(\{\w+\})/).filter((t) => t !== '').map((t) => (t.startsWith('{') ? { action: t.slice(1, -1) } : { word: t }));
}

const LOOK = { left: '◀ Look left', right: 'Look right ▶', up: '▲ Look up', down: '▼ Look down' } as const;

export class TutorialStrip {
  private readonly root = document.createElement('div');
  private readonly head = document.createElement('span');
  private readonly body = document.createElement('p');
  private readonly look = document.createElement('div');
  private shown = '';

  constructor(parent: HTMLElement, private readonly keyName: (action: string) => string, on: { skip: () => void; off: () => void }) {
    this.root.id = 'tutorial';
    this.root.hidden = true;
    this.root.setAttribute('role', 'status');
    const bar = document.createElement('div');
    bar.className = 'tut-bar';
    const button = (label: string, act: () => void): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      // The keys must keep flying the aircraft: a button that keeps the focus would swallow the space bar.
      b.addEventListener('click', () => { b.blur(); act(); });
      return b;
    };
    bar.append(this.head, button('Skip step', on.skip), button('Turn off', on.off));
    this.look.className = 'tut-look';
    this.root.append(bar, this.body, this.look);
    parent.append(this.root);
  }

  render(s: TutorialShown | null, look: keyof typeof LOOK | null): void {
    const key = s ? `${s.id}|${s.ticked}|${s.text}|${look}` : '';
    if (key === this.shown) return;
    this.shown = key;
    this.root.hidden = s === null;
    if (!s) return;
    this.root.classList.toggle('ticked', s.ticked);
    this.head.textContent = s.ticked ? '✓ Good' : `Navigator · ${s.step} of ${s.of}`;
    this.body.replaceChildren(...splitKeys(s.text).map((t) => {
      if ('word' in t) return document.createTextNode(t.word);
      const k = document.createElement('kbd');
      k.textContent = this.keyName(t.action);
      return k;
    }));
    this.look.textContent = look && !s.ticked ? LOOK[look] : '';
  }

  dispose(): void { this.root.remove(); }
}

/** The switch for it on the Controls page of the H menu. */
export function createTutorialSwitch(isOn: () => boolean, set: (on: boolean) => void): HTMLElement {
  const label = document.createElement('label');
  label.className = 'tut-switch';
  const box = document.createElement('input');
  box.type = 'checkbox';
  box.checked = isOn();
  box.addEventListener('change', () => { set(box.checked); box.blur(); });
  label.append(box, ' Navigator talks me through this flight (take-off, low flying, landing)');
  return label;
}
