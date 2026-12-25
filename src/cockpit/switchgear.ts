// Where every switch, knob, button, handle and breaker in the cockpit stands. The ones that work a system are told their position by the game each
// frame (set); the rest are moved by the mouse and simply stay where the pilot leaves them (press). None of those can do any harm: they are part of
// the cockpit, not a checklist (Alex, 2026-12-22). Pure, so the whole panel can be tested without drawing it.

export interface SwitchSpec {
  id: string;
  kind: string;
  label: string;
  states: string[];
  /** Toggles: the lever as the aircraft is handed over, 1 up, 0 centre, -1 down. */
  pos?: number;
  /** Knobs: the pointer's angle for each state, degrees clockwise from straight up. */
  angles?: number[];
  /** Knobs: the pointer's angle in the model. */
  angle?: number;
}

/** Knobs with no marked positions turn through five even steps. */
export const PLAIN_KNOB_ANGLES = [-120, -60, 0, 60, 120] as const;
/** Handles and valves that are safe the way they stand, whatever the model shows. */
const START: Record<string, number> = { oxy_main: 1, lt_panel: 3, lt_console: 3, lt_flood: 3, lt_warn: 3, hud_brt: 3, stick_brake: 0 };
/** Switches that spring back when let go. */
const SPRING = new Set(['trim_stby', 'uhf_tone', 'oxy_test', 'cm_jett']);
const PRESSED_MS = 130;
const SPRING_MS = 350;

export type Motion =
  /** Tip about the hinge, radians (levers and guards). */
  | { tip: number }
  /** Turn about the panel's normal, degrees clockwise. */
  | { turn: number }
  /** In (+) or out (-) along the panel's normal, metres. */
  | { push: number };

const MOVES = new Set(['toggle', 'lever_wheel', 'lever_flap']);

export class Switchgear {
  private readonly spec = new Map<string, SwitchSpec>();
  private readonly at = new Map<string, number>();
  private readonly down = new Map<string, number>();

  constructor(controls: readonly SwitchSpec[]) {
    for (const c of controls) {
      this.spec.set(c.id, c);
      this.at.set(c.id, START[c.id] ?? this.startOf(c));
    }
  }

  private startOf(c: SwitchSpec): number {
    if (c.kind === 'knob') {
      const angles = this.angles(c);
      let best = 0;
      angles.forEach((a, i) => { if (Math.abs(a - (c.angle ?? 0)) < Math.abs(angles[best]! - (c.angle ?? 0))) best = i; });
      return best;
    }
    if (c.kind === 'breaker') return 1;
    if (c.kind === 'toggle') return c.states.length === 3 ? (c.pos ?? 0) + 1 : (c.pos ?? -1) > 0 ? 1 : 0;
    return 0;
  }

  private angles(c: SwitchSpec): readonly number[] { return c.angles && c.angles.length > 0 ? c.angles : PLAIN_KNOB_ANGLES; }

  private count(c: SwitchSpec): number { return c.kind === 'knob' ? this.angles(c).length : c.states.length; }

  /** Which of its positions the control stands in, from 0. */
  index(id: string): number { return this.at.get(id) ?? 0; }

  /** Put a control where the system it works really is. */
  set(id: string, index: number): void {
    const c = this.spec.get(id);
    if (c) this.at.set(id, Math.max(0, Math.min(this.count(c) - 1, index)));
  }

  /** The finger is on it: buttons go in, sprung switches lean over, for a moment. */
  touch(id: string, now: number): void { this.down.set(id, now); }

  /**
   * The mouse on a control with no system behind it. Knobs turn right when clicked on their right half and left on the left half. Returns what to
   * show: "Oxygen air mix: 100%".
   */
  press(id: string, now: number, rightHalf = true): string {
    const c = this.spec.get(id);
    if (!c) return '';
    this.touch(id, now);
    if (c.kind === 'knob') {
      const n = this.count(c);
      const next = Math.max(0, Math.min(n - 1, this.index(id) + (rightHalf ? 1 : -1)));
      this.at.set(id, next);
      return `${c.label}: ${c.states[next] ?? `${next + 1} of ${n}`}`;
    }
    if (c.states.length < 2) return c.label;
    if (SPRING.has(id)) return `${c.label}: ${c.states[c.states.length - 1]!}`;
    const next = (this.index(id) + 1) % c.states.length;
    this.at.set(id, next);
    return `${c.label}: ${c.states[next]!}`;
  }

  /** How the control stands now, compared with its straight-up rest position. */
  motion(id: string, now: number): Motion {
    const c = this.spec.get(id);
    if (!c) return { push: 0 };
    const held = now - (this.down.get(id) ?? -Infinity);
    const i = this.index(id);
    if (c.kind === 'knob') return { turn: this.angles(c)[i] ?? 0 };
    if (c.kind === 'handwheel') return { turn: i * 150 };
    if (MOVES.has(c.kind)) {
      if (SPRING.has(id)) return { tip: held < SPRING_MS ? -0.42 : c.pos === 0 ? 0 : 0.42 };
      return { tip: -(c.states.length === 3 ? i - 1 : i > 0 ? 1 : -1) * 0.42 };
    }
    if (c.kind === 'pull' || c.kind === 'bar_handle') return { push: i > 0 ? -0.022 : 0 };
    if (c.kind === 'breaker') return { push: i > 0 ? 0 : -0.005 };
    return { push: held < PRESSED_MS ? (c.kind === 'round_push' || c.kind === 'push' ? 0.0028 : 0.0014) : 0 };
  }

  /** A switch cover: open while the switch under it is on (or being held over), radians about its hinge. */
  guardTip(id: string, now: number): number {
    const c = this.spec.get(id);
    if (!c) return 0;
    const open = SPRING.has(id) ? now - (this.down.get(id) ?? -Infinity) < SPRING_MS * 2 : this.index(id) > 0;
    return open ? -1.75 : 0;
  }
}
