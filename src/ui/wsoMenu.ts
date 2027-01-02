import type { AwacsRequest, WingmanOrder, WsoOrder, WsoProfile } from '../sim';
import type { VoiceTrafficMode } from './crewComms';

// The command menu, as in Strike Fighters 2: Tab shows a plain list in the corner, a number picks who to talk to, a second number gives the order,
// and the menu is gone. 0 goes back; Tab or Escape closes it. The mouse works too, and so does the thumb hat of a stick.

export type TowerRequest = 'landing' | 'wind';

export interface CommandMenuActions {
  wso(order: WsoOrder): void;
  sayLeg(): void;
  wingman(order: WingmanOrder): void;
  awacs(req: AwacsRequest): void;
  tower(req: TowerRequest): void;
  toggleSilence(): void;
  cycleVoices(): void;
}

export interface CommandMenuState {
  radarMode: string;
  /** Null: nobody is flying with us. */
  wingman: { callsign: string; order: WingmanOrder } | null;
  controller: string;
  judy: boolean;
  silence: boolean;
  voiceMode: VoiceTrafficMode;
}

interface Item {
  label: string;
  /** What he is doing already. */
  on?: boolean;
  /** Cannot be chosen now. */
  off?: boolean;
  page?: Page;
  run?: () => void;
  /** The menu stays open, to show the new setting. */
  stays?: boolean;
}

type Page = 'main' | 'wingman' | 'crew' | 'awacs' | 'tower';

/** The lines of a page; line 1 is key 1. */
export function commandMenuPage(page: Page, s: CommandMenuState, act: CommandMenuActions, profile: WsoProfile): { title: string; items: Item[] } {
  const wing = (label: string, order: WingmanOrder): Item => ({ label, on: s.wingman?.order === order, run: () => act.wingman(order) });
  const crew = (label: string, order: WsoOrder, on = false): Item => ({ label, on, run: () => act.wso(order) });
  const awacs = (label: string, req: AwacsRequest, on = false): Item => ({ label, on, run: () => act.awacs(req) });
  const alone = profile.callsign === 'GCI';
  switch (page) {
    case 'wingman':
      return { title: s.wingman?.callsign ?? 'Wingman', items: [
        wing('Attack my target', 'attack-target'),
        ...(profile.primaryRole === 'intercept' ? [wing('Engage fighters', 'engage-air')] : []),
        wing('Cover me', 'cover-me'),
        wing('Rejoin', 'rejoin'),
        wing('Fly the route and attack', 'fly-route'),
        wing('Go home', 'rtb'),
      ] };
    case 'crew':
      return { title: alone ? 'Radar' : 'Navigator', items: [
        ...(alone ? [] : [{ label: 'Say heading and speed', run: act.sayLeg }]),
        crew('Next ground target', 'nextGroundTarget'),
        crew('Nearest missile site', 'acquireThreat'),
        crew('Lock nearest fighter', 'lockBandit'),
        crew('Radar: aircraft', 'radarAir', s.radarMode === 'TWS' || s.radarMode === 'STT'),
        crew('Radar: ships', 'radarSea', s.radarMode === 'SEA'),
        crew('Radar: vehicles', 'radarGround', s.radarMode === 'GMTI'),
        crew('Report systems', 'status'),
      ] };
    case 'awacs':
      return { title: s.controller, items: [
        awacs('Nearest enemy', 'bogeyDope'),
        awacs('Whole picture', 'picture'),
        awacs('Who is my target?', 'declare'),
        awacs('Way home', 'vectorHome'),
        awacs('Stop routine calls', 'judy', s.judy),
      ] };
    case 'tower':
      return { title: 'Tower', items: [
        { label: 'Request landing', run: () => act.tower('landing') },
        { label: 'Wind and runway', run: () => act.tower('wind') },
      ] };
    default:
      return { title: 'Radio', items: [
        { label: s.wingman?.callsign ?? 'Wingman: none', off: !s.wingman, page: 'wingman' },
        { label: alone ? 'Radar' : 'Navigator', page: 'crew' },
        { label: `${s.controller} (radar controller)`, page: 'awacs' },
        { label: 'Tower', page: 'tower' },
        { label: `Radio silence: ${s.silence ? 'on' : 'off'}`, run: act.toggleSilence, stays: true },
        { label: `Voices: ${s.voiceMode === 'all' ? 'all' : s.voiceMode === 'essential' ? 'essential only' : 'off'}`, run: act.cycleVoices, stays: true },
      ] };
  }
}

export class WsoMenu {
  readonly root: HTMLDivElement;
  visible = false;
  private page: Page = 'main';
  private items: Item[] = [];
  /** The line picked with the thumb hat; -1 while the keys are used. */
  private picked = -1;

  constructor(
    private readonly profile: WsoProfile,
    private readonly getState: () => CommandMenuState,
    private readonly act: CommandMenuActions,
    parent: HTMLElement = document.body,
  ) {
    this.root = document.createElement('div');
    this.root.id = 'command-menu';
    this.root.style.cssText =
      'position:fixed;top:64px;left:18px;z-index:18;display:none;min-width:230px;padding:8px 10px;background:rgba(0,0,0,0.72);border-radius:3px;color:#fff;font:600 15px/1.55 system-ui,sans-serif;text-shadow:0 1px 2px #000;';
    parent.append(this.root);
  }

  private show(page: Page): void {
    this.page = page;
    this.refresh();
  }

  /** Draws the page anew: what is set or possible can have changed. */
  refresh(): void {
    const { title, items } = commandMenuPage(this.page, this.getState(), this.act, this.profile);
    this.items = items;
    const head = document.createElement('div');
    head.textContent = title;
    head.style.cssText = 'color:#ffd65c;';
    const last = this.page === 'main' ? 'Close' : 'Back';
    this.root.replaceChildren(head, ...items.map((it, i) => this.row(i, `${i + 1}  ${it.label}`, it)), this.row(items.length, `0  ${last}`, {}));
  }

  private row(i: number, text: string, it: Pick<Item, 'on' | 'off'>): HTMLButtonElement {
    const b = document.createElement('button');
    b.type = 'button';
    b.tabIndex = -1;
    b.textContent = it.on ? `${text}  ✓` : text;
    b.style.cssText = `all:unset;display:block;box-sizing:border-box;width:100%;padding:0 6px;border-radius:2px;cursor:pointer;white-space:pre;opacity:${it.off ? 0.45 : 1};background:${i === this.picked ? 'rgba(255,255,255,0.28)' : 'transparent'};`;
    b.addEventListener('click', () => this.choose(i));
    return b;
  }

  private choose(i: number): void {
    const it = this.items[i];
    if (!it) {
      if (this.page === 'main') this.hide();
      else this.back();
      return;
    }
    if (it.off) return;
    if (it.page) {
      this.picked = Math.min(this.picked, 0);
      this.show(it.page);
    } else if (it.stays) {
      it.run?.();
      this.refresh();
    } else {
      this.hide();
      it.run?.();
    }
  }

  private back(): void {
    this.picked = Math.min(this.picked, 0);
    this.show('main');
  }

  toggle(): boolean {
    if (this.visible) this.hide();
    else {
      this.visible = true;
      this.picked = -1;
      this.show('main');
      this.root.style.display = 'block';
    }
    return this.visible;
  }

  hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  /** The thumb hat: up and down pick a line, right chooses it, left goes back. */
  hat(way: 'up' | 'down' | 'left' | 'right'): void {
    if (!this.visible) return;
    const n = this.items.length + 1;
    if (way === 'right') this.choose(Math.max(0, this.picked));
    else if (way === 'left') this.choose(this.items.length);
    else {
      this.picked = this.picked < 0 ? (way === 'down' ? 0 : n - 1) : (this.picked + (way === 'down' ? 1 : n - 1)) % n;
      this.refresh();
    }
  }

  /** Keys while the menu is open. True: the menu took it. A digit never reaches the throttle from here. */
  handleKey(code: string): boolean {
    if (!this.visible) return false;
    if (code === 'Escape' || code === 'Tab') {
      this.hide();
      return true;
    }
    const digit = /^Digit([0-9])$/.exec(code)?.[1];
    if (digit === undefined) return false;
    this.picked = -1;
    if (digit === '0') this.choose(this.items.length);
    else if (Number(digit) <= this.items.length) this.choose(Number(digit) - 1);
    return true;
  }
}
