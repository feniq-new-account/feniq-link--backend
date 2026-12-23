// The marks of the five invented warehouses, drawn in layers as SVG (0..512).
// Each has its own idea, palette and lettering so the list reads as five firms.
const rnd = (seed) => () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const ring = (n, f) => Array.from({ length: n }, (_, i) => f((i * 360) / n, i)).join('');
const lin = (id, a, b, more = 'x1="0" y1="0" x2="0" y2="1"') => `<linearGradient id="${id}" ${more}>${[].concat(a, b).map((c, i, l) => `<stop offset="${i / (l.length - 1)}" stop-color="${c}"/>`).join('')}</linearGradient>`;
const rad = (id, stops, at = 'cx=".5" cy=".4" r=".75"') => `<radialGradient id="${id}" ${at}>${stops.map(([o, c, a = 1]) => `<stop offset="${o}" stop-color="${c}" stop-opacity="${a}"/>`).join('')}</radialGradient>`;
const shadow = (id, dy, blur, color, o) => `<filter id="${id}" x="-40%" y="-40%" width="180%" height="180%"><feDropShadow dx="0" dy="${dy}" stdDeviation="${blur}" flood-color="${color}" flood-opacity="${o}"/></filter>`;

// Jasmine: two rows of porcelain petals over leaves.
function yasmin() {
  const petal = 'M0 4C-30 -12 -47 -62 -30 -98C-22 -115 -8 -124 0 -132C8 -124 22 -115 30 -98C47 -62 30 -12 0 4Z';
  const leaf = 'M0 0C-34 -34 -36 -98 0 -150C36 -98 34 -34 0 0Z';
  return { defs: rad('yb', [[0, '#7a4be0'], [0.55, '#4a22a8'], [1, '#22095c']]) + lin('yp', ['#ffffff', '#fdf8ff'], '#cdb8f3') + lin('yi', '#ffffff', '#e4d6fb') + lin('yl', '#8fe0a0', '#15703f') + rad('yc', [[0, '#fff3b0'], [0.5, '#ffc93d'], [1, '#e08a00']]) + lin('yt', ['#fff6d6', '#ffe08a'], '#e2a83a') + shadow('ys', 5, 6, '#1d0650', 0.45),
    bg: 'url(#yb)',
    mark: `<g opacity=".1" fill="none" stroke="#fff" stroke-width="2">${ring(12, (a) => `<ellipse cx="256" cy="98" rx="44" ry="118" transform="rotate(${a} 256 196)"/>`)}</g>
<g transform="translate(256 192)"><g filter="url(#ys)">${[-128, 128, 180].map((a, i) => `<g transform="rotate(${a}) scale(${i === 2 ? 0.86 : 1.06})"><path d="${leaf}" fill="url(#yl)"/><path d="M0 -8V-132M0 -50L-15 -70M0 -50L15 -70M0 -82L-13 -100M0 -82L13 -100" stroke="#0d5a30" stroke-width="2.6" fill="none" opacity=".55"/></g>`).join('')}</g>
${ring(5, (a) => `<g transform="rotate(${a})" filter="url(#ys)"><path d="${petal}" fill="url(#yp)"/><path d="M0 -20V-108M-7 -26C-17 -52 -17 -76 -10 -96M7 -26C17 -52 17 -76 10 -96" stroke="#a98be0" stroke-width="2.2" fill="none" opacity=".55"/></g>`)}
${ring(5, (a) => `<g transform="rotate(${a + 36}) scale(.56)" filter="url(#ys)"><path d="${petal}" fill="url(#yi)"/><path d="M0 -18V-96" stroke="#b79be8" stroke-width="3" fill="none" opacity=".6"/></g>`)}
<circle r="19" fill="url(#yc)" filter="url(#ys)"/>${ring(8, (a) => `<circle cy="-13" r="3.4" fill="#fff0a8" transform="rotate(${a})"/>`)}</g>`,
    word: ['الياسمين', 'Aref Ruqaa', 700, 98, 'url(#yt)', 424], latin: ['AL-YASMIN', '#e9dcff'] };
}
// Healing: a cross woven from four leaves that overlap like glass.
function shifa() {
  const leaf = 'M0 14C-46 -8 -62 -62 -42 -104C-32 -124 -14 -134 0 -142C14 -134 32 -124 42 -104C62 -62 46 -8 0 14Z';
  return { defs: lin('hb', '#ffffff', '#d3eefb') + ['h0', 'h1', 'h2', 'h3'].map((id, i) => lin(id, ['#4fe0d0', '#38c0ee', '#3a86f5', '#22b58d'][i], ['#0fa7a4', '#0b7fc9', '#1746b8', '#087a63'][i])).join('') + shadow('hs', 8, 9, '#0b4c86', 0.32) + lin('hg', '#ffffff', '#ffffff00') + lin('ht', '#1a57c4', '#0a2f73'),
    bg: 'url(#hb)',
    mark: `<g fill="none" stroke="#1583c9" opacity=".13" stroke-width="2">${[128, 158, 190].map((r) => `<circle cx="256" cy="190" r="${r}"/>`).join('')}</g>
<g transform="translate(256 190)">${ring(4, (a, i) => `<g transform="rotate(${a})" filter="url(#hs)"><path d="${leaf}" fill="url(#h${i})" opacity=".94"/><path d="M-8 -20C-38 -50 -42 -92 -18 -118C-6 -96 -4 -50 -8 -20Z" fill="url(#hg)" opacity=".5"/><path d="M0 -26V-112" stroke="#fff" stroke-width="3.4" stroke-linecap="round" opacity=".7"/></g>`)}
<circle r="34" fill="#fff" filter="url(#hs)"/><path d="M0 19C-26 1 -20 -18 -9 -18C-3 -18 0 -13 0 -9C0 -13 3 -18 9 -18C20 -18 26 1 0 19Z" fill="#ee4562"/></g>`,
    word: ['الشفاء', 'Reem Kufi', 700, 98, 'url(#ht)', 426], latin: ['AL-SHIFA', '#3f7fb5'] };
}
// Hope: sunrise over the Latakia sea, with gulls.
function amal() {
  const wave = (y, h, c, s = 0) => `<path d="M-40 ${y}${Array.from({ length: 5 }, (_, i) => `q${40} ${(i + s) % 2 ? h : -h} 80 0t80 0`).join('')}V520H-40Z" fill="${c}"/>`;
  return { defs: lin('ab', ['#3b1a78', '#b52f7b', '#ff7a4d'], '#ffd27a') + rad('as', [[0, '#fffbe0'], [0.6, '#ffe07a'], [1, '#ffb52e']], '') + rad('ag', [[0, '#fff2b0', 0.95], [0.4, '#ffd36b', 0.45], [1, '#ffd36b', 0]], '') + lin('w1', '#ff8f6b', '#c23f86') + lin('w2', '#b2387f', '#6b2590') + lin('w3', '#5d2391', '#27105e') + shadow('ash', 3, 6, '#2a0b55', 0.6),
    bg: 'url(#ab)',
    mark: `<g transform="translate(256 226)"><g opacity=".3">${ring(28, (a, i) => `<path d="M-5 -112L0 ${i % 2 ? -186 : -238}L5 -112Z" fill="#fff3c0" transform="rotate(${a})"/>`)}</g><circle r="235" fill="url(#ag)"/><circle r="94" fill="url(#as)"/></g>
<g fill="none" stroke="#fff" stroke-linecap="round" stroke-width="8"><path d="M84 116q24 -25 42 1q18 -26 42 -1"/><path d="M352 74q18 -19 32 1q14 -20 32 -1" stroke-width="6"/><path d="M398 142q12 -13 21 1q9 -14 21 -1" stroke-width="5" opacity=".85"/></g>
${wave(262, 15, 'url(#w1)')}<path d="M190 280h132M212 298h88M232 314h48" stroke="#ffe9a8" stroke-width="6" stroke-linecap="round" opacity=".85"/>${wave(300, 17, 'url(#w2)', 1)}${wave(338, 15, 'url(#w3)')}`,
    word: ['الأمل', 'Lalezar', 400, 108, '#fff', 426], latin: ['AL-AMAL', '#ffd9a8'] };
}
// Sindyan is the Syrian oak: a crown of real oak leaves with acorns.
function sindyan() {
  const r = rnd(77); const leaf = 'M0 0C-3 -5 -9 -5 -10 -11C-17 -12 -18 -20 -12 -23C-19 -27 -17 -36 -10 -37C-13 -45 -6 -52 0 -56C6 -52 13 -45 10 -37C17 -36 19 -27 12 -23C18 -20 17 -12 10 -11C9 -5 3 -5 0 0Z';
  const greens = [['#0c4a2a', '#062f1a'], ['#1a6b3c', '#0c4527'], ['#2f9150', '#15602f'], ['#5cb55a', '#2a7d3c'], ['#9ad267', '#4c9a43']];
  const leaves = []; for (let layer = 0; layer < 5; layer += 1) for (let i = 0; i < 34; i += 1) { const a = r() * 6.283; const d = Math.sqrt(r()) * (1 - layer * 0.1); const x = 256 + Math.cos(a) * d * 146 - layer * 5; const y = 158 + Math.sin(a) * d * 96 - layer * 9; const s = 0.86 + r() * 0.4; leaves.push(`<path d="${leaf}" fill="url(#g${layer})" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${((Math.atan2(y - 178, x - 256) * 180) / Math.PI + 90 + (r() - 0.5) * 70).toFixed(0)}) scale(${s.toFixed(2)})"/>${i % 2 ? '' : `<path d="M0 -4V-46" stroke="#fff" stroke-opacity=".22" stroke-width="1.6" transform="translate(${x.toFixed(1)} ${y.toFixed(1)}) rotate(${((Math.atan2(y - 178, x - 256) * 180) / Math.PI + 90).toFixed(0)}) scale(${s.toFixed(2)})"/>`}`); }
  const acorn = (x, y, a) => `<g transform="translate(${x} ${y}) rotate(${a})" filter="url(#ss)"><path d="M-12 0C-12 18 -5 27 0 32C5 27 12 18 12 0Z" fill="url(#ga)"/><path d="M-15 2C-16 -12 16 -12 15 2Q0 7 -15 2Z" fill="#7a4a1e"/><path d="M0 -8V-17" stroke="#5b3412" stroke-width="4" stroke-linecap="round"/></g>`;
  return { defs: rad('sb', [[0, '#fffdf4'], [1, '#ecdfbd']]) + greens.map(([a, b], i) => lin(`g${i}`, a, b)).join('') + lin('gt', ['#9b6a35', '#6e431b'], '#4a2a0e', 'x1="0" y1="0" x2="1" y2="0"') + lin('ga', '#ffd169', '#c67a16') + lin('gw', '#1b6b3d', '#0a3d22') + shadow('ss', 4, 4, '#23331a', 0.4),
    bg: 'url(#sb)',
    mark: `<g transform="translate(28 38) scale(.89)"><ellipse cx="256" cy="338" rx="122" ry="11" fill="#6b5a2a" opacity=".22"/><path d="M232 200C240 262 236 306 184 336C216 330 236 334 256 341C276 334 296 330 328 336C276 306 272 262 280 200L306 168L294 160L264 194L262 150H250L248 194L214 156L203 165Z" fill="url(#gt)"/><path d="M250 214C252 264 250 300 238 328M266 222C264 262 266 296 280 326" stroke="#3c210a" stroke-width="3" fill="none" opacity=".45"/>
<g filter="url(#ss)">${leaves.join('')}</g>${acorn(158, 196, 14)}${acorn(338, 208, -12)}${acorn(286, 118, 8)}</g>`,
    word: ['السنديان', 'Rakkas', 400, 108, 'url(#gw)', 432], latin: ['AL-SINDYAN', '#8a6a34'] };
}
// Ugarit gave the first alphabet and sailed from this coast: a ship whose
// sail carries wedge writing.
function ugarit() {
  const wedge = (x, y, s = 1, a = 0) => `<path d="M-7 -8L7 -8L1.6 1L1 17L-1 17L-1.6 1Z" transform="translate(${x} ${y}) rotate(${a}) scale(${s})"/>`;
  const wave = (y, c, k) => `<path d="M92 ${y}${Array.from({ length: 8 }, (_, i) => `q10 ${(i + k) % 2 ? 11 : -11} 20.5 0t20.5 0`).join('')}" stroke="${c}" stroke-width="7" fill="none" stroke-linecap="round"/>`;
  return { defs: rad('ub', [[0, '#a02a4c'], [0.6, '#6a1233'], [1, '#35051a']]) + lin('ug', ['#fff0bd', '#eebc5a'], '#a8691c') + lin('ul', ['#fffaf0', '#f7e3bb'], '#dbb877', 'x1="0" y1="0" x2="1" y2=".4"') + lin('uh', ['#c9813a', '#8a4a1a'], '#542708') + shadow('us', 5, 6, '#1d0210', 0.55),
    bg: 'url(#ub)',
    mark: `<g fill="url(#ug)" opacity=".85">${ring(36, (a) => `<g transform="rotate(${a} 256 192)">${wedge(256, 34, 0.72, 0)}</g>`)}</g><circle cx="256" cy="192" r="137" fill="none" stroke="url(#ug)" stroke-width="3.5"/>
<g filter="url(#us)"><path d="M256 80V256" stroke="url(#ug)" stroke-width="8" stroke-linecap="round"/><path d="M176 98C222 88 290 88 336 98C352 136 352 172 338 208C290 196 222 196 174 208C160 172 160 136 176 98Z" fill="url(#ul)"/><path d="M168 97H344" stroke="url(#ug)" stroke-width="8" stroke-linecap="round"/><path d="M222 93C214 130 214 166 220 200M290 93C298 130 298 166 292 200" stroke="#b98d4a" stroke-width="2.5" fill="none" opacity=".6"/><path d="M256 78L292 66L256 56Z" fill="#ffce5c"/></g>
<g fill="#8a1c3c">${wedge(196, 128, 1.15)}${wedge(196, 162, 1.15)}${wedge(243, 126, 1.15)}${wedge(269, 126, 1.15)}${wedge(256, 162, 1.15)}${wedge(316, 128, 1.15, 90)}${wedge(318, 162, 1.15)}</g>
<g filter="url(#us)"><path d="M146 206C140 190 148 178 162 180C156 186 158 196 166 208C184 234 328 234 346 208C354 196 356 186 350 180C364 178 372 190 366 206C356 256 326 278 256 278C186 278 156 256 146 206Z" fill="url(#uh)"/><path d="M158 226C190 250 322 250 354 226" stroke="url(#ug)" stroke-width="5" fill="none"/>${[196, 226, 256, 286, 316].map((x) => `<circle cx="${x}" cy="257" r="5" fill="#ffd77a"/>`).join('')}</g>
<clipPath id="uc"><circle cx="256" cy="192" r="133"/></clipPath><g clip-path="url(#uc)">${wave(279, '#ffe3a0', 0)}${wave(296, '#e6a94a', 1)}${wave(312, '#b9763a', 0)}</g>`,
    word: ['أوغاريت', 'El Messiri', 700, 90, 'url(#ug)', 420], latin: ['UGARIT', '#f3cf96'] };
}
const LOGO = { yasmin, shifa, amal, sindyan, ugarit };
function logo(key, { size = 512, words = true } = {}) {
  const l = LOGO[key](); const [t, f, w, s, c, y] = l.word; const box = words ? '0 0 512 512' : '46 -16 420 420';
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="${box}"><defs>${l.defs}</defs><rect x="-50" y="-50" width="620" height="620" fill="${l.bg}"/>${l.mark}${words ? `<text x="256" y="${y}" text-anchor="middle" font-family="${f}" font-weight="${w}" font-size="${s}" fill="${c}">${t}</text><text x="260" y="482" text-anchor="middle" font-family="R" font-weight="600" font-size="25" letter-spacing="8" fill="${l.latin[1]}">${l.latin[0]}</text>` : ''}</svg>`;
}
module.exports = { logo, KEYS: Object.keys(LOGO) };
