import type { CameraMode } from '../render/cameras';

// Quick-Access Camera HUD Bar (no picture-in-picture):
// Compact bottom-center frosted pill bar showing the active camera view, subject telemetry
// (e.g. "SHIP · KIROV-CLASS · 8.4 NM", "FLY-BY · 420 KT", "PAVEWAY II · 1,200 FT"),
// one-click external/cockpit view buttons, and Prev/Next cycling buttons when inspecting
// other aircraft or naval/ground targets.

export type CameraBarAction =
  | 'cockpit'
  | 'chase'
  | 'rear'
  | 'orbit'
  | 'flyby'
  | 'aircraftNext'
  | 'aircraftPrev'
  | 'groundNext'
  | 'groundPrev'
  | 'action'
  | 'enlarged'
  | 'weapon'
  | 'tower';

export interface CameraBarState {
  visible: boolean;
  activeId: 'cockpit' | 'chase' | 'rear' | 'orbit' | 'flyby' | 'aircraft' | 'ground' | 'action' | 'enlarged' | 'weapon' | 'tower';
  subjectLine: string;
  canCycle: boolean;
  hasWeapon: boolean;
  hasTarget: boolean;
  cockpitLocked: boolean;
}

interface PillDef {
  id: CameraBarState['activeId'];
  label: string;
  keyHint: string;
  action: CameraBarAction;
}

const PILLS: ReadonlyArray<PillDef> = [
  { id: 'cockpit', label: 'PIT', keyHint: '1', action: 'cockpit' },
  { id: 'chase', label: 'CHASE', keyHint: '4', action: 'chase' },
  { id: 'rear', label: 'REAR', keyHint: '⇧F5', action: 'rear' },
  { id: 'orbit', label: 'ORBIT', keyHint: '5', action: 'orbit' },
  { id: 'flyby', label: 'FLY-BY', keyHint: 'F10', action: 'flyby' },
  { id: 'aircraft', label: 'AIRCRAFT', keyHint: 'F6', action: 'aircraftNext' },
  { id: 'ground', label: 'SHIPS/TGT', keyHint: 'F7', action: 'groundNext' },
  { id: 'action', label: 'LOS', keyHint: '⇧F8', action: 'action' },
  { id: 'enlarged', label: 'TGT ZOOM', keyHint: 'F8', action: 'enlarged' },
  { id: 'weapon', label: 'WPN', keyHint: '6', action: 'weapon' },
  { id: 'tower', label: 'TOWER', keyHint: 'L', action: 'tower' },
];

export class CameraHudBar {
  readonly root: HTMLElement;
  private readonly subjectEl: HTMLElement;
  private readonly cycleWrap: HTMLElement;
  private readonly buttons = new Map<CameraBarState['activeId'], HTMLButtonElement>();
  private lastKey = '';
  private activeKind: CameraBarState['activeId'] = 'cockpit';

  constructor(private readonly onAction: (action: CameraBarAction) => void) {
    this.root = document.createElement('div');
    this.root.id = 'camera-bar';
    this.root.className = 'camera-bar';
    this.root.hidden = true;

    const topRow = document.createElement('div');
    topRow.className = 'camera-bar-top';

    this.subjectEl = document.createElement('span');
    this.subjectEl.className = 'camera-bar-subject';
    topRow.appendChild(this.subjectEl);

    this.cycleWrap = document.createElement('span');
    this.cycleWrap.className = 'camera-bar-cycle';
    const prevBtn = document.createElement('button');
    prevBtn.type = 'button';
    prevBtn.className = 'cam-cycle-btn';
    prevBtn.textContent = '◀ Prev';
    prevBtn.title = 'Previous subject';
    prevBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onAction(this.activeKind === 'ground' ? 'groundPrev' : 'aircraftPrev');
    });
    const nextBtn = document.createElement('button');
    nextBtn.type = 'button';
    nextBtn.className = 'cam-cycle-btn';
    nextBtn.textContent = 'Next ▶';
    nextBtn.title = 'Next subject';
    nextBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      this.onAction(this.activeKind === 'ground' ? 'groundNext' : 'aircraftNext');
    });
    this.cycleWrap.append(prevBtn, nextBtn);
    topRow.appendChild(this.cycleWrap);

    const pillsRow = document.createElement('div');
    pillsRow.className = 'camera-bar-pills';
    for (const def of PILLS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cam-pill';
      btn.innerHTML = `${def.label}<kbd>${def.keyHint}</kbd>`;
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.onAction(def.action);
      });
      this.buttons.set(def.id, btn);
      pillsRow.appendChild(btn);
    }

    this.root.append(topRow, pillsRow);
    document.body.appendChild(this.root);
  }

  update(state: CameraBarState): void {
    this.root.hidden = !state.visible || state.cockpitLocked;
    if (this.root.hidden) return;
    this.activeKind = state.activeId;
    const key = `${state.activeId}|${state.subjectLine}|${state.canCycle}|${state.hasWeapon}|${state.hasTarget}`;
    if (key === this.lastKey) return;
    this.lastKey = key;

    this.subjectEl.textContent = state.subjectLine;
    this.cycleWrap.hidden = !state.canCycle;

    for (const [id, btn] of this.buttons) {
      btn.classList.toggle('active', id === state.activeId);
      const dim = (id === 'weapon' && !state.hasWeapon) || ((id === 'action' || id === 'enlarged') && !state.hasTarget);
      btn.classList.toggle('dim', dim);
    }
  }

  dispose(): void {
    this.root.remove();
  }
}

export function cameraModeToBarId(mode: CameraMode, weaponActive: boolean, enlargedTarget: boolean): CameraBarState['activeId'] {
  if (weaponActive) return 'weapon';
  if (mode === 'action') return enlargedTarget ? 'enlarged' : 'action';
  return mode;
}
