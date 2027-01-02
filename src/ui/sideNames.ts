import type { WarFile } from '../campaign/campaignFile';

// What the two sides are called in a campaign that is not NATO against the Soviets, such as Red and Blue in an exercise. Every sentence in the
// game is written with "Soviet" and "NATO"; here those words are changed just before the player sees them, on the page and on the canvases.
// Until a campaign asks for other names nothing here runs.

type Sides = WarFile['sides'];

/** Put the names of the sides in a sentence. */
export function withSideNames(text: string, sides: Sides): string {
  if (!sides || !/soviet|nato/i.test(text)) return text;
  const people = (s: { name: string; people?: string }): string => s.people ?? `the ${s.name} side`;
  const bare = (s: string): string => s.replace(/^the /i, '');
  const first = (s: string): string => s[0]!.toUpperCase() + s.slice(1);
  return text
    .replace(/\b(the )?(soviets)\b/gi, (_m, the: string | undefined, word: string) => {
      const p = people(sides.enemy);
      if (word === 'SOVIETS') return (the ? p : bare(p)).toUpperCase();
      return the ? (the[0] === 'T' ? first(p) : p) : bare(p);
    })
    .replace(/\bSOVIET\b/g, sides.enemy.name.toUpperCase())
    .replace(/\bSoviet\b/g, sides.enemy.name)
    .replace(/\bNATO\b/g, sides.own.name);
}

let now: Sides;
let started = false;
/** What a piece of text said before its names were changed, and what it says since. */
const changed = new WeakMap<Text, { from: string; to: string }>();

function rename(t: Text): void {
  if (t.parentElement?.closest('[data-real-sides]')) return; // it speaks of another campaign
  const was = changed.get(t);
  if (was && was.to === t.data) return;
  const to = withSideNames(t.data, now);
  if (to === t.data) return;
  changed.set(t, { from: t.data, to });
  t.data = to;
}

function allTexts(root: Node, each: (t: Text) => void): void {
  if (root.nodeType === Node.TEXT_NODE) { each(root as Text); return; }
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let n = walk.nextNode(); n; n = walk.nextNode()) if (!/^(SCRIPT|STYLE)$/.test(n.parentElement?.tagName ?? '')) each(n as Text);
}

/** For words that are spoken: the page is not what the navigator reads from. */
export const sideWords = (text: string): string => withSideNames(text, now);

/** The names of the campaign that is open now. */
export function setSideNames(sides: Sides): void {
  if (sides === now) return;
  if (!started) {
    started = true;
    new MutationObserver((list) => {
      if (!now) return;
      for (const m of list) {
        if (m.type === 'characterData') rename(m.target as Text);
        else for (const n of m.addedNodes) allTexts(n, rename);
      }
    }).observe(document.body, { childList: true, characterData: true, subtree: true });
    const draw = CanvasRenderingContext2D.prototype.fillText;
    CanvasRenderingContext2D.prototype.fillText = function (text, ...rest): void { draw.call(this, now ? withSideNames(String(text), now) : text, ...rest); };
  }
  // Put the old words back first, for the next campaign may have other names or none.
  allTexts(document.body, (t) => {
    const was = changed.get(t);
    if (was && was.to === t.data) { t.data = was.from; changed.delete(t); }
  });
  now = sides;
  if (now) allTexts(document.body, rename);
}
