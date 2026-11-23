import { wsoProfileFor, type WsoOrder, type WsoProfile } from '../sim';

// Optional Tab tactical request menu for the AI WSO / RIO.
// All routine backseat duties (ECM, chaff/flares, auto-lase, bomb bay doors, BVR STT lock, target handoff, callouts)
// run automatically — this menu only exposes direct tactical requests when you want to steer the backseater manually.

export interface WsoMenuItem {
  key: string;
  label: string;
  order: WsoOrder;
  badge?: (s: WsoMenuLiveState) => string | null;
}

export interface WsoMenuLiveState {
  radarMode: string;
  ecmOn: boolean;
}

function itemsForProfile(p: WsoProfile): WsoMenuItem[] {
  if (p.primaryRole === 'intercept') {
    return [
      { key: '1', label: `Lock nearest bandit (${p.radarName} STT)`, order: 'lockBandit' },
      { key: '2', label: 'Cycle air contact', order: 'cycleBandit' },
      { key: '3', label: 'Target nearest SAM / radar threat', order: 'acquireThreat' },
      { key: '4', label: `${p.radarName}: Air-to-Air (TWS)`, order: 'radarAir', badge: (s) => (s.radarMode === 'TWS' || s.radarMode === 'STT' ? s.radarMode : null) },
      { key: '5', label: `${p.radarName}: Sea Search (SEA)`, order: 'radarSea', badge: (s) => (s.radarMode === 'SEA' ? 'SEA' : null) },
      { key: '6', label: `${p.radarName}: Ground Search (GMTI)`, order: 'radarGround', badge: (s) => (s.radarMode === 'GMTI' ? 'GMTI' : null) },
      { key: '7', label: `${p.callsign} systems & threat report`, order: 'status' },
    ];
  }
  return [
    { key: '1', label: 'Target nearest SAM / radar threat', order: 'acquireThreat' },
    { key: '2', label: `Lock nearest bandit (${p.radarName} STT)`, order: 'lockBandit' },
    { key: '3', label: `Shift to next strike target (${p.tialdLabel})`, order: 'nextGroundTarget' },
    { key: '4', label: `${p.radarName}: Air-to-Air (TWS)`, order: 'radarAir', badge: (s) => (s.radarMode === 'TWS' || s.radarMode === 'STT' ? s.radarMode : null) },
    { key: '5', label: `${p.radarName}: Sea Search (SEA)`, order: 'radarSea', badge: (s) => (s.radarMode === 'SEA' ? 'SEA' : null) },
    { key: '6', label: `${p.radarName}: Ground Search (GMTI)`, order: 'radarGround', badge: (s) => (s.radarMode === 'GMTI' ? 'GMTI' : null) },
    { key: '7', label: `${p.callsign} systems & threat report`, order: 'status' },
  ];
}

export class WsoMenu {
  readonly root: HTMLDivElement;
  visible = false;
  private items: WsoMenuItem[];
  private buttons: Array<{ item: WsoMenuItem; el: HTMLButtonElement; badgeEl: HTMLSpanElement }> = [];

  constructor(
    private readonly onOrder: (order: WsoOrder) => void,
    parent: HTMLElement = document.body,
    profile: WsoProfile = wsoProfileFor('tsr2'),
    private readonly getLiveState?: () => WsoMenuLiveState,
  ) {
    this.items = itemsForProfile(profile);
    this.root = document.createElement('div');
    this.root.style.cssText =
      'position:fixed;top:64px;left:18px;z-index:18;display:none;min-width:320px;background:rgba(8,16,24,0.90);border:1px solid rgba(125,255,142,0.45);border-radius:8px;padding:10px 12px;color:#d6f5dc;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;box-shadow:0 12px 30px rgba(0,0,0,0.5);';
    const title = document.createElement('div');
    title.style.cssText = 'font-weight:700;letter-spacing:0.06em;color:#7dff8e;margin-bottom:6px;display:flex;justify-content:space-between;gap:12px;';
    title.innerHTML = `<span>${profile.menuTitle}</span><span style="opacity:0.65">Tab / Esc</span>`;
    this.root.append(title);

    for (const item of this.items) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.style.cssText =
        'all:unset;display:flex;justify-content:space-between;align-items:center;gap:10px;width:100%;box-sizing:border-box;padding:4px 6px;border-radius:4px;cursor:pointer;color:#e0f7e5;';
      const lbl = document.createElement('span');
      lbl.textContent = `[${item.key}] ${item.label}`;
      const badge = document.createElement('span');
      badge.style.cssText = 'font-size:10px;font-weight:700;padding:1px 5px;border-radius:3px;background:rgba(125,255,142,0.16);color:#9dffaa;display:none;';
      btn.append(lbl, badge);
      btn.addEventListener('mouseenter', () => { btn.style.background = 'rgba(125,255,142,0.16)'; });
      btn.addEventListener('mouseleave', () => { btn.style.background = 'transparent'; });
      btn.addEventListener('click', () => {
        this.hide();
        this.onOrder(item.order);
      });
      this.root.append(btn);
      this.buttons.push({ item, el: btn, badgeEl: badge });
    }
    parent.append(this.root);
  }

  refresh(): void {
    if (!this.getLiveState) return;
    const st = this.getLiveState();
    for (const { item, badgeEl } of this.buttons) {
      const txt = item.badge?.(st) ?? null;
      if (txt) {
        badgeEl.textContent = txt;
        badgeEl.style.display = 'inline-block';
        badgeEl.style.color = txt === 'STT' || txt === 'TWS' ? '#7dff8e' : '#b7d4be';
      } else {
        badgeEl.style.display = 'none';
      }
    }
  }

  toggle(): boolean {
    this.visible = !this.visible;
    if (this.visible) this.refresh();
    this.root.style.display = this.visible ? 'block' : 'none';
    return this.visible;
  }

  hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  /** Handle number keys 1-7 while the menu is open. Returns true if consumed. */
  handleKey(code: string): boolean {
    if (!this.visible) return false;
    if (code === 'Escape' || code === 'Tab') {
      this.hide();
      return true;
    }
    const m = /^Digit([1-9])$/.exec(code);
    if (!m) return false;
    const idx = Number(m[1]) - 1;
    const item = this.items[idx];
    if (!item) return false;
    this.hide();
    this.onOrder(item.order);
    return true;
  }
}
