import { wsoProfileFor, type AwacsRequest, type ControllerSource, type WingmanOrder, type WsoOrder, type WsoProfile } from '../sim';
import { voiceTrafficLabel, type VoiceTrafficMode } from './crewComms';

// Tab tactical radio & intercom menu:
//  - Page 1 (WSO & Wingman): [1]-[6] AI WSO / RIO requests, [7]-[9] AI Wingman flight orders, [0] AWACS / GCI Radio
//  - Page 2 (AWACS / GCI — MAGIC 01 or LOKI): [1] Bogey Dope (BRAA), [2] Picture (Bullseye), [3] Declare,
//    [4] Vector Home Plate, [5] Judy toggle, [0] Back to WSO & Wingman.

export interface WsoMenuItem {
  key: string;
  label: string;
  order?: WsoOrder;
  wingmanOrder?: WingmanOrder;
  awacsRequest?: AwacsRequest;
  switchPage?: 'crew' | 'awacs';
  badge?: (s: WsoMenuLiveState) => string | null;
}

export interface WsoMenuLiveState {
  radarMode: string;
  ecmOn: boolean;
  wingmanCallsign?: string;
  wingmanOrder?: WingmanOrder;
  awacsController?: ControllerSource;
  awacsJudy?: boolean;
  voiceMode?: VoiceTrafficMode;
}

function crewItemsForProfile(p: WsoProfile, wingmanCallsign?: string): WsoMenuItem[] {
  const wm = wingmanCallsign ?? 'Wingman';
  const wmItems: WsoMenuItem[] = p.primaryRole === 'intercept'
    ? [
        { key: '7', label: `${wm}: Fly briefed route / Strike`, wingmanOrder: 'fly-route', badge: (s) => (s.wingmanOrder === 'fly-route' ? 'ROUTE' : null) },
        { key: '8', label: `${wm}: Engage air threats`, wingmanOrder: 'engage-air', badge: (s) => (s.wingmanOrder === 'engage-air' ? 'CAP' : null) },
        { key: '9', label: `${wm}: Cover me / Rejoin`, wingmanOrder: 'cover-me', badge: (s) => (s.wingmanOrder === 'cover-me' || s.wingmanOrder === 'rejoin' ? 'FORM' : null) },
        { key: 'R', label: `${wm}: RTB & Land at base`, wingmanOrder: 'rtb', badge: (s) => (s.wingmanOrder === 'rtb' ? 'RTB' : null) },
        { key: '0', label: 'AWACS / GCI Radio (MAGIC 01 / LOKI) ▸', switchPage: 'awacs', badge: (s) => s.awacsController ?? 'LOKI' },
      ]
    : [
        { key: '7', label: `${wm}: Fly briefed route & strike`, wingmanOrder: 'fly-route', badge: (s) => (s.wingmanOrder === 'fly-route' ? 'ROUTE' : null) },
        { key: '8', label: `${wm}: Attack my target`, wingmanOrder: 'attack-target', badge: (s) => (s.wingmanOrder === 'attack-target' ? 'ENGAGE' : null) },
        { key: '9', label: `${wm}: Cover me / Rejoin`, wingmanOrder: 'cover-me', badge: (s) => (s.wingmanOrder === 'cover-me' || s.wingmanOrder === 'rejoin' ? 'FORM' : null) },
        { key: 'R', label: `${wm}: RTB & Land at base`, wingmanOrder: 'rtb', badge: (s) => (s.wingmanOrder === 'rtb' ? 'RTB' : null) },
        { key: '0', label: 'AWACS / GCI Radio (MAGIC 01 / LOKI) ▸', switchPage: 'awacs', badge: (s) => s.awacsController ?? 'LOKI' },
      ];
  if (p.primaryRole === 'intercept') {
    return [
      { key: '1', label: `Lock nearest bandit (${p.radarName} STT)`, order: 'lockBandit' },
      { key: '2', label: 'Cycle air contact', order: 'cycleBandit' },
      { key: '3', label: 'Target nearest SAM / radar threat', order: 'acquireThreat' },
      { key: '4', label: `${p.radarName}: Air-to-Air (TWS)`, order: 'radarAir', badge: (s) => (s.radarMode === 'TWS' || s.radarMode === 'STT' ? s.radarMode : null) },
      { key: '5', label: `${p.radarName}: Sea Search (SEA)`, order: 'radarSea', badge: (s) => (s.radarMode === 'SEA' ? 'SEA' : null) },
      { key: '6', label: `${p.callsign} systems & threat report`, order: 'status' },
      ...wmItems,
    ];
  }
  return [
    { key: '1', label: 'Target nearest SAM / radar threat', order: 'acquireThreat' },
    { key: '2', label: `Lock nearest bandit (${p.radarName} STT)`, order: 'lockBandit' },
    { key: '3', label: `Shift to next strike target (${p.tialdLabel})`, order: 'nextGroundTarget' },
    { key: '4', label: `${p.radarName}: Air-to-Air (TWS)`, order: 'radarAir', badge: (s) => (s.radarMode === 'TWS' || s.radarMode === 'STT' ? s.radarMode : null) },
    { key: '5', label: `${p.radarName}: Sea Search (SEA)`, order: 'radarSea', badge: (s) => (s.radarMode === 'SEA' ? 'SEA' : null) },
    { key: '6', label: `${p.radarName}: Ground Search (GMTI)`, order: 'radarGround', badge: (s) => (s.radarMode === 'GMTI' ? 'GMTI' : null) },
    ...wmItems,
  ];
}

const AWACS_ITEMS: WsoMenuItem[] = [
  { key: '1', label: 'Request Bogey Dope (BRAA to closest threat)', awacsRequest: 'bogeyDope' },
  { key: '2', label: 'Request Picture (Bullseye air overview)', awacsRequest: 'picture' },
  { key: '3', label: 'Declare designated / locked air contact', awacsRequest: 'declare' },
  { key: '4', label: 'Request Vector to Home Plate', awacsRequest: 'vectorHome' },
  { key: '5', label: 'Call "Judy" (hold / resume routine calls)', awacsRequest: 'judy', badge: (s) => (s.awacsJudy ? 'JUDY' : null) },
  { key: '0', label: '◂ Back to WSO & Wingman', switchPage: 'crew' },
];

export class WsoMenu {
  readonly root: HTMLDivElement;
  visible = false;
  private page: 'crew' | 'awacs' = 'crew';
  private readonly crewItems: WsoMenuItem[];
  private readonly crewWrap: HTMLDivElement;
  private readonly awacsWrap: HTMLDivElement;
  private readonly tabCrewBtn: HTMLButtonElement;
  private readonly tabAwacsBtn: HTMLButtonElement;
  private readonly voiceToggleBtn: HTMLButtonElement;
  private readonly awacsHeader: HTMLDivElement;
  private buttons: Array<{ item: WsoMenuItem; el: HTMLButtonElement; badgeEl: HTMLSpanElement }> = [];

  constructor(
    private readonly onOrder: (order: WsoOrder) => void,
    parent: HTMLElement = document.body,
    profile: WsoProfile = wsoProfileFor('tsr2'),
    private readonly getLiveState?: () => WsoMenuLiveState,
    private readonly onWingmanOrder?: (order: WingmanOrder) => void,
    wingmanCallsign?: string,
    private readonly onAwacsRequest?: (req: AwacsRequest) => void,
    private readonly onCycleVoiceMode?: () => VoiceTrafficMode,
  ) {
    this.crewItems = crewItemsForProfile(profile, wingmanCallsign);
    this.root = document.createElement('div');
    this.root.style.cssText =
      'position:fixed;top:64px;left:18px;z-index:18;display:none;min-width:365px;background:rgba(8,16,24,0.92);border:1px solid rgba(125,255,142,0.45);border-radius:8px;padding:10px 12px;color:#d6f5dc;font-family:ui-monospace,SFMono-Regular,Menlo,monospace;font-size:12px;box-shadow:0 12px 30px rgba(0,0,0,0.55);';

    // Top clickable page switcher tabs (WSO & Wingman | AWACS / GCI)
    const tabBar = document.createElement('div');
    tabBar.style.cssText = 'display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:7px;padding-bottom:6px;border-bottom:1px solid rgba(255,255,255,0.14);';
    const tabsLeft = document.createElement('div');
    tabsLeft.style.cssText = 'display:flex;gap:5px;';
    const makeTab = (label: string, target: 'crew' | 'awacs'): HTMLButtonElement => {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = label;
      b.style.cssText = 'all:unset;cursor:pointer;padding:2px 7px;border-radius:4px;font-size:10.5px;font-weight:700;letter-spacing:0.06em;';
      b.addEventListener('click', (e) => { e.stopPropagation(); this.setPage(target); });
      return b;
    };
    this.tabCrewBtn = makeTab(`${profile.callsign} & WINGMAN`, 'crew');
    this.tabAwacsBtn = makeTab('AWACS / GCI [0]', 'awacs');
    tabsLeft.append(this.tabCrewBtn, this.tabAwacsBtn);
    const rightControls = document.createElement('div');
    rightControls.style.cssText = 'display:flex;align-items:center;gap:6px;';
    this.voiceToggleBtn = document.createElement('button');
    this.voiceToggleBtn.type = 'button';
    this.voiceToggleBtn.title = 'Toggle unnecessary voice traffic (All / Essential Only / Muted)';
    this.voiceToggleBtn.textContent = 'VOICE: ALL';
    this.voiceToggleBtn.style.cssText =
      'all:unset;cursor:pointer;padding:2px 6px;border-radius:4px;font-size:9.5px;font-weight:700;letter-spacing:0.05em;background:rgba(125,255,142,0.16);color:#9dffaa;border:1px solid rgba(125,255,142,0.35);';
    this.voiceToggleBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      if (this.onCycleVoiceMode) {
        this.onCycleVoiceMode();
        this.refresh();
      }
    });
    const closeHint = document.createElement('span');
    closeHint.style.cssText = 'opacity:0.6;font-size:10.5px;';
    closeHint.textContent = 'Tab / Esc';
    rightControls.append(this.voiceToggleBtn, closeHint);
    tabBar.append(tabsLeft, rightControls);
    this.root.append(tabBar);

    this.crewWrap = document.createElement('div');
    let addedWmDiv = false;
    let addedAwacsDiv = false;
    for (const item of this.crewItems) {
      if (item.wingmanOrder && !addedWmDiv) {
        addedWmDiv = true;
        const div = document.createElement('div');
        div.style.cssText = 'margin:6px 0 4px;padding-top:5px;border-top:1px solid rgba(124,196,255,0.28);font-size:10.5px;letter-spacing:0.12em;color:#7cc4ff;font-weight:700;';
        div.textContent = 'FLIGHT RADIO · WINGMAN';
        this.crewWrap.append(div);
      } else if (item.switchPage === 'awacs' && !addedAwacsDiv) {
        addedAwacsDiv = true;
        const div = document.createElement('div');
        div.style.cssText = 'margin:6px 0 4px;padding-top:5px;border-top:1px solid rgba(102,204,255,0.28);font-size:10.5px;letter-spacing:0.12em;color:#66ccff;font-weight:700;';
        div.textContent = 'UHF TACTICAL CONTROL · NATO IADS';
        this.crewWrap.append(div);
      }
      this.crewWrap.append(this.makeRow(item));
    }

    this.awacsWrap = document.createElement('div');
    this.awacsWrap.style.display = 'none';
    this.awacsHeader = document.createElement('div');
    this.awacsHeader.style.cssText = 'margin-bottom:6px;padding:4px 7px;border-radius:4px;background:rgba(102,204,255,0.12);border:1px solid rgba(102,204,255,0.35);font-size:11px;font-weight:700;color:#8ee0ff;letter-spacing:0.06em;';
    this.awacsHeader.textContent = '◈ CONTROLLING STATION: MAGIC 01 (E-3A AWACS)';
    this.awacsWrap.append(this.awacsHeader);
    for (const item of AWACS_ITEMS) {
      this.awacsWrap.append(this.makeRow(item));
    }

    this.root.append(this.crewWrap, this.awacsWrap);
    parent.append(this.root);
    this.setPage('crew');
  }

  private makeRow(item: WsoMenuItem): HTMLButtonElement {
    const isBlue = Boolean(item.wingmanOrder || item.awacsRequest || item.switchPage);
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.style.cssText =
      `all:unset;display:flex;justify-content:space-between;align-items:center;gap:10px;width:100%;box-sizing:border-box;padding:4px 6px;border-radius:4px;cursor:pointer;color:${isBlue ? '#d8f0ff' : '#e0f7e5'};`;
    const lbl = document.createElement('span');
    lbl.textContent = `[${item.key}] ${item.label}`;
    const badge = document.createElement('span');
    badge.style.cssText = 'font-size:10px;font-weight:700;padding:1px 5px;border-radius:3px;background:rgba(125,255,142,0.16);color:#9dffaa;display:none;';
    btn.append(lbl, badge);
    btn.addEventListener('mouseenter', () => { btn.style.background = isBlue ? 'rgba(102,204,255,0.18)' : 'rgba(125,255,142,0.16)'; });
    btn.addEventListener('mouseleave', () => { btn.style.background = 'transparent'; });
    btn.addEventListener('click', () => this.dispatch(item));
    this.buttons.push({ item, el: btn, badgeEl: badge });
    return btn;
  }

  private setPage(p: 'crew' | 'awacs'): void {
    this.page = p;
    this.crewWrap.style.display = p === 'crew' ? 'block' : 'none';
    this.awacsWrap.style.display = p === 'awacs' ? 'block' : 'none';
    this.root.style.borderColor = p === 'awacs' ? 'rgba(102,204,255,0.55)' : 'rgba(125,255,142,0.45)';
    this.tabCrewBtn.style.background = p === 'crew' ? 'rgba(125,255,142,0.22)' : 'transparent';
    this.tabCrewBtn.style.color = p === 'crew' ? '#8fff9f' : '#8fa996';
    this.tabAwacsBtn.style.background = p === 'awacs' ? 'rgba(102,204,255,0.22)' : 'transparent';
    this.tabAwacsBtn.style.color = p === 'awacs' ? '#8ee0ff' : '#8fa5b5';
    this.refresh();
  }

  private dispatch(item: WsoMenuItem): void {
    if (item.switchPage) {
      this.setPage(item.switchPage);
      return;
    }
    this.hide();
    if (item.order) this.onOrder(item.order);
    else if (item.wingmanOrder) this.onWingmanOrder?.(item.wingmanOrder);
    else if (item.awacsRequest) this.onAwacsRequest?.(item.awacsRequest);
  }

  refresh(): void {
    if (!this.getLiveState) return;
    const st = this.getLiveState();
    const ctrl = st.awacsController ?? 'LOKI';
    const vm = st.voiceMode ?? 'all';
    this.voiceToggleBtn.textContent = voiceTrafficLabel(vm);
    this.voiceToggleBtn.style.color = vm === 'all' ? '#9dffaa' : vm === 'essential' ? '#ffd24a' : '#ff9a8a';
    this.voiceToggleBtn.style.borderColor = vm === 'all' ? 'rgba(125,255,142,0.38)' : vm === 'essential' ? 'rgba(255,210,74,0.48)' : 'rgba(255,120,100,0.45)';
    this.voiceToggleBtn.style.background = vm === 'all' ? 'rgba(125,255,142,0.15)' : vm === 'essential' ? 'rgba(255,210,74,0.14)' : 'rgba(255,100,90,0.14)';
    this.awacsHeader.textContent = ctrl === 'MAGIC 01'
      ? '◈ UHF CONTROL: MAGIC 01 (E-3A SENTRY AWACS · 6 RPM)'
      : '◈ UHF CONTROL: LOKI (ROCKVILLE H-1 / STOKKSNES H-3 GCI)';
    for (const { item, badgeEl } of this.buttons) {
      const txt = item.badge?.(st) ?? null;
      if (txt) {
        badgeEl.textContent = txt;
        badgeEl.style.display = 'inline-block';
        badgeEl.style.color = txt === 'MAGIC 01' || txt === 'LOKI' || txt === 'JUDY'
          ? '#8ee0ff'
          : txt === 'RTB'
            ? '#ffd24a'
            : txt === 'STT' || txt === 'TWS'
              ? '#7dff8e'
              : '#b7d4be';
        badgeEl.style.background = txt === 'MAGIC 01' || txt === 'LOKI' || txt === 'JUDY'
          ? 'rgba(102,204,255,0.18)'
          : txt === 'RTB'
            ? 'rgba(255,210,74,0.18)'
            : 'rgba(125,255,142,0.16)';
      } else {
        badgeEl.style.display = 'none';
      }
    }
  }

  toggle(): boolean {
    this.visible = !this.visible;
    if (this.visible) {
      this.setPage('crew');
      this.refresh();
    }
    this.root.style.display = this.visible ? 'block' : 'none';
    return this.visible;
  }

  hide(): void {
    this.visible = false;
    this.root.style.display = 'none';
  }

  /** Handle keys 0-9 and R while the radio menu is open. Returns true if consumed. */
  handleKey(code: string): boolean {
    if (!this.visible) return false;
    if (code === 'Escape' || code === 'Tab') {
      this.hide();
      return true;
    }
    const m = /^Digit([0-9])$/.exec(code);
    const keyChar = m ? m[1]! : code === 'KeyR' ? 'R' : null;
    if (!keyChar) return false;
    const activeList = this.page === 'crew' ? this.crewItems : AWACS_ITEMS;
    const item = activeList.find((x) => x.key === keyChar);
    if (!item) return false;
    this.dispatch(item);
    return true;
  }
}
