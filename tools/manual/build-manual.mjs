// Writes tsr2manual.html, the aircrew manual of the TSR-2 GR.4: one file that opens with a double-click, with the pictures inside it.
//   npm run manual
// The panel drawings come from the cockpit's own layout (content/aircraft/tsr2/gr4-cockpit.json) and the keys from the game's own key list
// (content/controls/sf2-default.json), so they cannot drift from the game: a control or a key without an explanation stops this script.
// Words: controls.mjs (switches), keys.mjs (key caps), chapters.mjs (everything else). Pictures: panel_art.py and pictures.mjs, both into img/.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DIAGRAMS, DIALS, ONLY_SHOW_PANELS, SHOW, WORKS } from './controls.mjs';
import { GROUPS, NOT_DRAWN, ROWS, SHORT, keyName } from './keys.mjs';
import { CHAPTERS, PREFACE } from './chapters.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..', '..');
const layout = JSON.parse(readFileSync(join(root, 'content/aircraft/tsr2/gr4-cockpit.json'), 'utf8'));
const keymap = JSON.parse(readFileSync(join(root, 'content/controls/sf2-default.json'), 'utf8'));
const problems = [];
const esc = (t) => String(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const jpg = (name) => {
  const p = join(here, 'img', `${name}.jpg`);
  if (!existsSync(p)) { problems.push(`picture missing: tools/manual/img/${name}.jpg`); return ''; }
  return `data:image/jpeg;base64,${readFileSync(p).toString('base64')}`;
};
const kbd = (keys) => keys.split(', ').map((part) => part.split(' then ').map((k) => `<kbd>${esc(k)}</kbd>`).join(' then ')).join(' ');

// ---------------- are all controls explained? ----------------
const controls = layout.controls.filter((c) => c.kind !== 'osb');
const byId = new Map(controls.map((c) => [c.id, c]));
/** These work without sending a command: the cockpit itself does it. */
const LOCAL = new Set(['hud_brt', 'hud_dec', 'g_reset', 'cwp_test', 'lt_panel', 'lt_console', 'lt_flood', 'lt_warn']);
for (const c of controls) {
  const works = Boolean(c.action) || LOCAL.has(c.id);
  if (works && !WORKS[c.id]) problems.push(`controls.mjs: "${c.id}" (${c.label}) works a system and has no text in WORKS`);
  if (!works && !SHOW.has(c.id)) problems.push(`controls.mjs: "${c.id}" (${c.label}) does nothing and is not in SHOW`);
}
for (const id of [...Object.keys(WORKS), ...SHOW]) if (!byId.has(id)) problems.push(`controls.mjs: "${id}" is not in the cockpit`);

// ---------------- panel drawings ----------------
const MM = 1000;
function diagram(d) {
  const p = layout.panels[d.panel];
  const [u0, v0, u1, v1] = d.crop ?? [-p.w / 2, -p.h / 2, p.w / 2, p.h / 2];
  const X = (u) => ((u - u0) * MM).toFixed(1);
  const Y = (v) => ((v1 - v) * MM).toFixed(1);
  const inside = (c) => c.u >= u0 && c.u <= u1 && c.v >= v0 && c.v <= v1;
  const out = [];
  const W = (u1 - u0) * MM;
  const H = (v1 - v0) * MM;
  out.push(`<image href="${jpg(`panel-${d.panel}`)}" x="${X(-p.w / 2)}" y="${Y(p.h / 2)}" width="${p.w * MM}" height="${p.h * MM}" preserveAspectRatio="none"/>`);
  const label = (u, v, t, size, fill = '#dfe5e4') => `<text x="${X(u)}" y="${Y(v)}" font-size="${size}" fill="${fill}" text-anchor="middle" dominant-baseline="central">${esc(t)}</text>`;
  for (const s of p.displays ?? []) {
    out.push(`<rect x="${X(s.u - s.size / 2)}" y="${Y(s.v + s.size / 2)}" width="${s.size * MM}" height="${s.size * MM}" rx="4" fill="#1b1e20"/>`,
      `<rect x="${X(s.u - s.screen / 2)}" y="${Y(s.v + s.screen / 2)}" width="${s.screen * MM}" height="${s.screen * MM}" rx="2" fill="#04120b" stroke="#3a4144" stroke-width=".6"/>`,
      label(s.u, s.v, { L: 'LEFT DISPLAY', C: 'CENTRE DISPLAY', R: 'RIGHT DISPLAY' }[s.id], 7, '#7dff9b'));
    for (const o of layout.controls.filter((c) => c.kind === 'osb' && c.display === s.id)) out.push(`<rect x="${(+X(o.u) - 3.4).toFixed(1)}" y="${(+Y(o.v) - 3.4).toFixed(1)}" width="6.8" height="6.8" rx="1.2" fill="#3b4144" stroke="#0c0e0f" stroke-width=".5"/>`);
  }
  for (const a of p.dials ?? []) {
    if (!inside(a)) continue;
    const w = a.w * MM;
    const h = (a.h ?? a.w) * MM;
    const name = DIALS[a.name];
    if (!name && !['gear', 'flap', 'mcaution'].includes(a.name)) problems.push(`controls.mjs: dial "${a.name}" has no text in DIALS`);
    if (a.round) out.push(`<circle cx="${X(a.u)}" cy="${Y(a.v)}" r="${w / 2}" fill="#0c0e0f" stroke="#8a9292" stroke-width="1.2"/>`);
    else out.push(`<rect x="${X(a.u - a.w / 2)}" y="${Y(a.v + (a.h ?? a.w) / 2)}" width="${w}" height="${h}" rx="1.5" fill="#0a0c0d" stroke="#5a6262" stroke-width=".5"/>`);
    const t = { gear: 'NOSE  L  R', flap: 'UP   T/O   LDG   BLC', mcaution: 'MASTER CAUTION', mwarn: 'MASTER WARNING', firel: 'ENG FIRE', caution: '15 WARNING LIGHTS', emd: 'ENGINES, FUEL', ufc: 'RADIO, BEACON', ins: 'NAV COMPUTER', aoa: 'ALPHA', gmeter: 'g', rwr: 'RADAR WARNING' }[a.name];
    if (t) out.push(label(a.u, a.v, t, Math.min(5.2, (w / t.length) * 1.45), /WARNING$|FIRE/.test(t) && a.name !== 'rwr' ? '#ff9a88' : '#a9b6b4'));
  }
  for (const l of p.lamps ?? []) {
    if (!inside(l)) continue;
    const t = { hudFlir: 'FLIR', nvis: 'DAY', modeNav: 'NAV', modeAa: 'A-A', modeAg: 'A-G', cmds: 'CHF 60   FLR 30', bayMode: 'AUTO', wsoCue: 'CUE', exting: '2 FULL', armFront: 'ARMED', frontTfr: 'TFR OFF  500 FT', tfr: 'TFR OFF', arm: 'BOMBS AND FUZE', nav: 'NAV OFF' }[l.id];
    if (t) out.push(label(l.u, l.v, t, Math.min(7, ((l.w * MM) / t.length) * 1.3), '#7dff9b'));
  }
  const rows = [];
  let n = 0;
  const badge = [];
  const show = [];
  for (const c of controls.filter((x) => x.panel === d.panel && inside(x))) {
    const x = +X(c.u);
    const y = +Y(c.v);
    const works = WORKS[c.id];
    const dim = works ? 1 : 0.55;
    const g = [];
    let r = 6;
    if (c.kind === 'toggle') {
      g.push(`<circle cx="${x}" cy="${y}" r="4.6" fill="#8d9494" stroke="#15181a" stroke-width=".7"/><rect x="${x - 1.7}" y="${y - (c.pos === -1 ? -1 : 9)}" width="3.4" height="8.5" rx="1.6" fill="#e8ebea" stroke="#15181a" stroke-width=".5"/>`);
      if (c.guard) g.push(`<rect x="${x - 6}" y="${y - 10}" width="12" height="20" rx="1.5" fill="${c.guard === 'red' ? '#d23a2c' : '#d9a92a'}" fill-opacity=".45" stroke="${c.guard === 'red' ? '#ff7a6a' : '#ffd668'}" stroke-width=".7"/>`);
    } else if (c.kind === 'knob') {
      r = c.r * MM;
      g.push(`<g transform="rotate(${c.angle ?? 0} ${x} ${y})"><circle cx="${x}" cy="${y}" r="${r}" fill="#2c3134" stroke="#a6adad" stroke-width=".7"/><line x1="${x}" y1="${y}" x2="${x}" y2="${y - r}" stroke="#fff" stroke-width="1.2"/></g>`);
    } else if (c.kind === 'round_push') {
      r = c.r * MM;
      g.push(`<circle cx="${x}" cy="${y}" r="${r}" fill="${c.col === 'red' ? '#c93325' : '#26292b'}" stroke="#d8dcdc" stroke-width=".9"/>`);
    } else if (c.kind === 'handwheel') g.push(`<circle cx="${x}" cy="${y}" r="${c.r * MM}" fill="none" stroke="#c9cfcf" stroke-width="4"/><circle cx="${x}" cy="${y}" r="5" fill="#c9cfcf"/>`);
    else if (c.kind === 'lever_wheel' || c.kind === 'lever_flap') g.push(`<rect x="${x - 2}" y="${y - 30}" width="4" height="30" fill="#b9c0c0"/><circle cx="${x}" cy="${y - 32}" r="9" fill="${c.kind === 'lever_wheel' ? '#d8dcdc' : '#4a5154'}" stroke="#15181a" stroke-width="1"/>`);
    else if (c.kind === 'pull') g.push(`<rect x="${x - (c.w * MM) / 2}" y="${y - 6}" width="${c.w * MM}" height="12" rx="4" fill="#d9a92a" stroke="#15181a" stroke-width="1"/>`);
    else if (c.kind === 'breaker') g.push(`<circle cx="${x}" cy="${y}" r="4.5" fill="#15181a" stroke="#a6adad" stroke-width=".8"/>`);
    // push buttons, lit windows and pads are already painted on the panel
    if (g.length) out.push(`<g opacity="${dim}">${g.join('')}</g>`);
    if (!works) { show.push(c); continue; }
    n += 1;
    const bw = c.w ? c.w * MM / 2 : c.kind === 'toggle' ? 8 : c.kind.startsWith('lever') ? 13 : r + 1;
    const bh = c.h && c.kind !== 'knob' ? c.h * MM / 2 : c.kind === 'toggle' ? 4 : c.kind.startsWith('lever') ? 32 : 0;
    const R = Math.max(3.4, Math.min(6, W / 62));
    const cx = Math.min(W - R - 0.3, Math.max(R + 0.3, x + bw));
    const cy = Math.min(H - R - 0.3, Math.max(R + 0.3, y - bh));
    badge.push(`<a href="#c-${d.id}-${n}"><g class="n"><circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${R.toFixed(1)}"/><text x="${cx.toFixed(1)}" y="${cy.toFixed(1)}" font-size="${(R * 1.25).toFixed(1)}">${n}</text><title>${esc(works[0])}: ${esc(works[1])}</title></g></a>`);
    rows.push(`<tr id="c-${d.id}-${n}"><td class="num"><b>${n}</b></td><th scope="row">${esc(works[0])}</th><td>${esc(works[1])}</td><td class="k">${works[2] ? kbd(works[2]) : ''}</td></tr>`);
  }
  const dials = (p.dials ?? []).filter((a) => inside(a) && DIALS[a.name]);
  const showNames = [...new Set(show.map((c) => c.label.replace(/^(INS key|INS page|Circuit breaker|UHF frequency digit) .*$/, '$1s').replace(/^Up-front controller: /, '').replace(/^IFF mode .*/, 'IFF modes')))];
  return `<section class="panel${d.wide ? ' wide' : ''}" id="p-${d.id}"><h3>${esc(d.title)}</h3><p class="where">${esc(d.where)}</p>
<div class="pair"><svg viewBox="0 0 ${W.toFixed(1)} ${H.toFixed(1)}" role="img" aria-label="Drawing of the ${esc(d.title.toLowerCase())}, with its working controls numbered">${out.join('')}${badge.join('')}</svg>
<div class="keys">${rows.length ? `<table class="ctl"><tbody>${rows.join('')}</tbody></table>` : ''}
${dials.length ? `<p><b>Instruments.</b> ${dials.map((a) => `${esc(DIALS[a.name][0])}: ${esc(DIALS[a.name][1].replace(/^./, (x) => (/^(MASTER|[A-Z]{2})/.test(DIALS[a.name][1]) ? x : x.toLowerCase())))}`).join(' ')}</p>` : ''}
${showNames.length ? `<p class="show"><b>For show:</b> ${showNames.map((t) => esc(t.replace(/^[A-Z](?=[a-z])/, (x) => x.toLowerCase()))).join(', ')}.</p>` : ''}</div></div></section>`;
}
const drawn = new Set();
for (const d of DIAGRAMS) {
  const p = layout.panels[d.panel];
  const [u0, v0, u1, v1] = d.crop ?? [-p.w / 2, -p.h / 2, p.w / 2, p.h / 2];
  for (const c of controls) if (c.panel === d.panel && c.u >= u0 && c.u <= u1 && c.v >= v0 && c.v <= v1) drawn.add(c.id);
}
for (const id of Object.keys(WORKS)) if (byId.has(id) && !drawn.has(id)) problems.push(`"${id}" works a system and is on none of the drawings`);
for (const p of Object.keys(layout.panels)) if (!DIAGRAMS.some((d) => d.panel === p) && ONLY_SHOW_PANELS[p] === undefined) problems.push(`panel "${p}" is not in DIAGRAMS`);

// ---------------- the cockpit picture with the panels marked on it ----------------
function overview() {
  const VIEW = { pitch: -17, fov: 76, w: 1600, h: 900 };
  const a = (VIEW.pitch * Math.PI) / 180;
  const f = VIEW.h / 2 / Math.tan((VIEW.fov * Math.PI) / 360);
  const at = ([x, y, z]) => {
    const zz = -z * Math.cos(a) + y * Math.sin(a);
    const yy = y * Math.cos(a) + z * Math.sin(a);
    return [VIEW.w / 2 + (x / zz) * f, VIEW.h / 2 - (yy / zz) * f];
  };
  const marks = [['ufc', 'Up-front controller'], ['stripL', 'Left strip'], ['stripR', 'Right strip'], ['centre', 'Main panel'], ['wingL', 'Left lower panel'], ['wingR', 'Right lower panel']]
    .map(([id, name]) => {
      const p = layout.panels[id];
      const cs = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([i, j]) => at([0, 1, 2].map((k) => p.center[k] + p.right[k] * i * p.w / 2 + p.up[k] * j * p.h / 2)));
      const [cx, cy] = at(p.center);
      return `<a href="#p-${id}"><g class="area"><polygon points="${cs.map((c) => c.map((v) => v.toFixed(0)).join(',')).join(' ')}"/><rect x="${cx - name.length * 7.4 - 10}" y="${cy - 17}" width="${name.length * 14.8 + 20}" height="34" rx="6"/><text x="${cx.toFixed(0)}" y="${cy.toFixed(0)}">${name}</text></g></a>`;
    });
  marks.push(`<a href="#hud"><g class="area"><rect x="${VIEW.w / 2 - 135}" y="205" width="270" height="34" rx="6"/><text x="800" y="222">Head-up display</text></g></a>`);
  return `<figure><svg viewBox="0 0 1600 900" role="img" aria-label="The front cockpit with its panels named"><image href="${jpg('overview')}" width="1600" height="900"/>${marks.join('')}</svg><figcaption>What you see on sitting down. Click a panel to go to its drawing. The consoles are beside your hips: drag the mouse down and to the side.</figcaption></figure>`;
}

// ---------------- keys ----------------
const works = keymap.commands.filter((c) => c.action);
const bound = new Set(works.flatMap((c) => c.keys));
for (const k of bound) if (!SHORT[k] && !NOT_DRAWN.test(k)) problems.push(`keys.mjs: ${k} has no words in SHORT`);
for (const k of Object.keys(SHORT)) if (!bound.has(k)) problems.push(`keys.mjs: ${k} does nothing in the game`);
const groupOf = (k) => works.find((c) => c.keys.includes(k))?.group;
function keyboard() {
  const U = 72;
  const out = [];
  ROWS.forEach((row, j) => {
    let x = 0;
    for (const [code, cap, w] of row) {
      const W = w * U - 5;
      const y = j * U + (j > 0 ? 8 : 0);
      if (cap || code) {
        const a = SHORT[code];
        const b = SHORT[`Shift+${code}`];
        const fit = (t, most) => (t && t.length * most * 0.55 > W - 8 ? ` textLength="${(W - 8).toFixed(0)}" lengthAdjust="spacingAndGlyphs"` : '');
        out.push(`<g class="key g-${a || b ? groupOf(a ? code : `Shift+${code}`) : 'none'}" transform="translate(${x.toFixed(1)} ${y})"><rect width="${W.toFixed(1)}" height="${U - 5}" rx="7"/><text class="cap" x="7" y="18">${esc(cap)}</text>${a ? `<text class="a" x="${(W / 2).toFixed(1)}" y="38"${fit(a, 11)}>${esc(a)}</text>` : ''}${b ? `<text class="b" x="${(W / 2).toFixed(1)}" y="56"${fit(b, 10.5)}>${esc(b)}</text>` : ''}</g>`);
      }
      x += w * U;
    }
  });
  return `<figure class="kb"><svg viewBox="0 0 1050 440" role="img" aria-label="Keyboard with the job of each key">${out.join('')}</svg><figcaption>Upper words: the key alone. <i>Lower words, slanted: with Shift.</i> Blank keys do nothing. Page Up, Home and the number pad are in the list below.</figcaption>
<ul class="legend">${Object.entries(GROUPS).map(([g, t]) => `<li class="g-${g}"><span></span>${t}</li>`).join('')}</ul></figure>`;
}
const keyList = () => Object.entries(GROUPS).map(([g, title]) => `<h3>${title}</h3><table class="list"><tbody>${works.filter((c) => c.group === g).map((c) => `<tr><td class="k">${c.keys.map((k) => `<kbd>${esc(keyName(k))}</kbd>`).join(' ')}</td><td>${esc(c.name.replace(/ \u2014 /g, ': '))}${c.type === 'hold' && !/hold/i.test(c.name) ? ' (hold)' : ''}</td></tr>`).join('')}</tbody></table>`).join('');

// ---------------- the page ----------------
const parts = {
  overview, keyboard, keyList,
  panels: () => DIAGRAMS.map(diagram).join('\n'),
  counts: () => `${Object.keys(WORKS).length} controls work a system and ${SHOW.size} are for show`,
  shot: (name, caption, crop) => `<figure class="shot"><img src="${jpg(name)}" alt="${esc(caption)}"${crop ? ` style="${crop}"` : ''}><figcaption>${caption}</figcaption></figure>`,
};
const body = CHAPTERS.map((c, i) => `<section class="chapter" id="${c.id}"><h2><span>${i + 1}</span>${esc(c.title)}</h2>${typeof c.html === 'function' ? c.html(parts) : c.html}</section>`).join('\n');
if (problems.length) {
  console.error(`tsr2manual.html NOT written:\n  ${problems.join('\n  ')}`);
  process.exit(1);
}
const html = `<!DOCTYPE html>
<html lang="en-GB"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>TSR-2 GR.4 aircrew manual</title>
<!-- Made by tools/manual/build-manual.mjs (npm run manual). Change the words in tools/manual/, not here. -->
<style>${readFileSync(join(here, 'manual.css'), 'utf8')}</style></head><body>
<nav aria-label="Contents"><a class="home" href="#top">TSR-2 GR.4</a><ol>${CHAPTERS.map((c) => `<li><a href="#${c.id}">${esc(c.title)}</a></li>`).join('')}</ol></nav>
<main id="top">${PREFACE(parts)}${body}</main></body></html>`;
writeFileSync(process.argv[2] ?? join(root, 'tsr2manual.html'), html); // tests/manual.test.ts names a file of its own
console.log(`tsr2manual.html: ${(html.length / 1e6).toFixed(1)} MB, ${Object.keys(WORKS).length} working controls, ${SHOW.size} for show, ${works.length} commands`);
