import type { WsoCallout } from './wso';

// Who may speak when. One voice at a time; what cannot wait cuts lesser talk off; the rest waits for its turn, and lapses when it comes too late to be
// of use; nothing is said twice within some seconds; and talk between other people is only heard when nobody has anything better to say.
// After the radio of Sortie (The Sortie contributors, MIT, see ATTRIBUTION.md), rewritten for this game's callers. Pure: no sound, no screen.

/** How much a call matters, the least first. */
export enum CallRank {
  /** Other people's traffic: towers talking to others, patrols reporting in. */
  Background,
  /** The wider war: the controller's picture, the package, the escorts. */
  News,
  /** Our wingman's doings, and the tower talking to us. */
  Flight,
  /** The man in the back, going about his work. */
  Crew,
  /** An answer we asked for, a threat seen by others, damage. */
  Warning,
  /** From here up a call cuts off everything below it. */
  Urgent,
  Break,
  /** "Pull up". */
  Ground,
}

/** Longest wait for a turn, s. */
const LAPSES_S: Record<CallRank, number> = { 0: 2, 1: 4, 2: 5, 3: 8, 4: 10, 5: 3, 6: 3, 7: 1 };
/** Shortest time before the same thing is said again, s. */
const AGAIN_S: Record<CallRank, number> = { 0: 180, 1: 60, 2: 20, 3: 30, 4: 25, 5: 10, 6: 6, 7: 1.8 };
/** Silence between two calls, s. */
const PAUSE_S = 0.35;
/** Background talk needs this much silence before it, and comes no more often than this. */
const BACKGROUND_SILENCE_S = 12;
const BACKGROUND_GAP_S = 90;
/** News leaves room as well. */
const NEWS_GAP_S = 12;
/** And so does everybody who is not in our own aircraft: the crew must be able to talk. */
const RADIO_GAP_S = 15;

const aboard = (callsign: string): boolean => /^(WARNING|WSO|RIO|GCI)$/i.test(callsign.trim());

export function callRank(c: WsoCallout): CallRank {
  const who = c.callsign.trim().toUpperCase();
  if (who === 'WARNING') return /^pull up/i.test(c.text) ? CallRank.Ground : CallRank.Urgent;
  if (c.category === 'chatter') return CallRank.Background;
  if (who === 'WSO' || who === 'RIO' || who === 'GCI') {
    if (c.priority === 'urgent') return /^(break|turn|pull)\b/i.test(c.text) ? CallRank.Break : CallRank.Urgent;
    return c.asked ? CallRank.Warning : CallRank.Crew;
  }
  // "Urgent" on the radio is urgent for the man who says it. It goes to the head of the queue and does not cut our own crew off.
  if (c.asked || c.priority === 'urgent') return CallRank.Warning;
  if (c.category === 'atc' || /^(VULCAN|LIMEY)/.test(who)) return CallRank.Flight;
  return CallRank.News;
}

/** Calls that say the same thing have the same kind, whatever the miles and whoever says it. */
export function callKind(text: string): string {
  const said = text.replace(/^[^—]*\b(MAGIC \d+|LOKI) — /, '').replace(/[\d,]*\d/g, '').toLowerCase();
  const first = said.split(/[,.!:—]/)[0]!.trim();
  return first.length >= 12 ? first : said;
}

interface Waiting { call: WsoCallout; rank: CallRank; kind: string; sinceS: number }

export class RadioNet {
  private waiting: Waiting[] = [];
  private onAir: { rank: CallRank; untilS: number } | null = null;
  private readonly saidAt = new Map<string, number>();
  private silentSinceS = -Infinity;
  private lastBackgroundS = -Infinity;
  private lastNewsS = -Infinity;
  private lastRadioS = -Infinity;

  reset(): void {
    this.waiting = [];
    this.onAir = null;
    this.saidAt.clear();
    this.silentSinceS = this.lastBackgroundS = this.lastNewsS = this.lastRadioS = -Infinity;
  }

  /** Forget what waits, such as when the game is paused. */
  hush(): void {
    this.waiting = [];
    this.onAir = null;
  }

  /** Somebody wants to say something. */
  call(call: WsoCallout, nowS: number): void {
    const rank = callRank(call);
    const kind = call.casualty ? `${call.callsign} ${call.text}` : rank === CallRank.Break ? 'break' : callKind(call.text || call.spoken);
    const own = call.asked || call.prompt;
    if (!own && nowS - (this.saidAt.get(kind) ?? -Infinity) < AGAIN_S[rank]) return;
    // The newer one knows better.
    this.waiting = this.waiting.filter((w) => w.kind !== kind);
    this.waiting.push({ call, rank, kind, sinceS: nowS });
  }

  /**
   * The call to begin now, or null. Whatever was being said stops for it. `lengthS`: how long a call takes, if nobody reports its end with `ended`.
   * `threat`: a missile or a lock is on us, and nobody else's business is heard.
   */
  next(nowS: number, threat: boolean, lengthS: (c: WsoCallout) => number): WsoCallout | null {
    this.waiting = this.waiting.filter((w) => nowS - w.sinceS <= LAPSES_S[w.rank] && !(threat && w.rank <= CallRank.News));
    if (this.onAir && nowS >= this.onAir.untilS) this.ended(this.onAir.untilS);
    let best: Waiting | null = null;
    for (const w of this.waiting) {
      if (w.rank === CallRank.Background && (nowS - this.silentSinceS < BACKGROUND_SILENCE_S || nowS - this.lastBackgroundS < BACKGROUND_GAP_S)) continue;
      if (w.rank === CallRank.News && nowS - this.lastNewsS < NEWS_GAP_S) continue;
      if (!w.call.asked && !w.call.casualty && !aboard(w.call.callsign) && nowS - this.lastRadioS < RADIO_GAP_S) continue;
      if (!best || w.rank > best.rank) best = w;
    }
    if (!best) return null;
    const on = this.onAir?.rank;
    if (on !== undefined) {
      const cuts = best.rank > on && (best.rank >= CallRank.Urgent || (best.call.prompt === true && on <= CallRank.Flight));
      if (!cuts) return null;
    } else if (best.rank < CallRank.Urgent && nowS - this.silentSinceS < PAUSE_S) return null;
    this.waiting = this.waiting.filter((w) => w !== best);
    this.saidAt.set(best.kind, nowS);
    if (best.rank === CallRank.Background) this.lastBackgroundS = nowS;
    if (best.rank === CallRank.News) this.lastNewsS = nowS;
    if (!aboard(best.call.callsign)) this.lastRadioS = nowS + lengthS(best.call);
    this.onAir = { rank: best.rank, untilS: nowS + lengthS(best.call) };
    return best.call;
  }

  /** The voice has finished. */
  ended(nowS: number): void {
    if (!this.onAir) return;
    this.onAir = null;
    this.silentSinceS = nowS;
  }
}
