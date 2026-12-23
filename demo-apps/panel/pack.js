// One self-contained HTML file: panel + recorded data + small pictures.
// usage: DEMO_OUT=... node pack.js [accountant|admin]
const fs = require('fs'); const D = process.env.DEMO_OUT; const { chromium } = require('playwright');
const ROLE = process.argv[2] || 'accountant'; const ADMIN = ROLE === 'admin';
const [PHONE, TITLE, FILE] = ADMIN ? ['955555555', 'لوحة أدمن فينيق', 'admin.html'] : ['944444444', 'لوحة محاسب فينيق', 'panel.html'];
const FX = fs.readFileSync(`${D}/fx_${ROLE}.json`, 'utf8').replace(/http:\/\/127\.0\.0\.1:\d+\/media/g, '{MEDIA}');
const M = ADMIN ? { orders: {}, returns: {} } : JSON.parse(fs.readFileSync(D + '/manager.json', 'utf8'));
(async () => {
  const data = `{"phone":"${PHONE}","fx":${FX},"tree":${JSON.stringify(M.orders)},"returns":${JSON.stringify(M.returns)}}`;
  const files = [...new Set(data.match(/\{MEDIA\}\/[^"\\]+/g) || [])]; const pics = {};
  const b = await chromium.launch(); const g = await b.newPage();
  for (const f of files) {
    const p = D + '/media' + f.slice(7); const e = p.split('.').pop();
    pics[f] = await g.evaluate(async (src) => { const i = new Image(); i.src = src; await i.decode(); const k = Math.min(1, 160 / Math.max(i.width, i.height)); const c = document.createElement('canvas'); c.width = i.width * k; c.height = i.height * k; c.getContext('2d').drawImage(i, 0, 0, c.width, c.height); return c.toDataURL('image/webp', 0.75); }, `data:image/${e};base64,${fs.readFileSync(p).toString('base64')}`);
  }
  await b.close();
  const safe = (s) => s.replace(/<\/script/gi, '<\\/script').replace(/<!--/g, '<\\!--');
  // As demo_server.dart does: the recorded "today" becomes today, nothing is later than now.
  const boot = (raw, pics) => {
    const day = 864e5, tz = 108e5, rec = Date.UTC(2026, 11, 23, 13), now = Date.now(), mid = (t) => Math.floor((t + tz) / day) * day - tz, from = mid(rec), to = mid(now);
    const text = raw.replace(/([":=])(20\d\d-\d\d-\d\d)(T\d\d:\d\d:\d\d(?:\.\d+)?Z)?/g, (_, q, d, t) => {
      if (!t) return q + new Date(Date.parse(d) + to - from).toISOString().slice(0, 10);
      const x = Date.parse(d + t); return q + new Date(x >= from && x < from + day ? to + Math.round((Math.min(x, rec) - from) * (now - to) / (rec - from)) : x + to - from).toISOString();
    });
    window.__DEMO = JSON.parse(text, (k, v) => (typeof v === 'string' && pics[v]) || v);
  };
  const run = `(${boot})(${JSON.stringify(data)},${JSON.stringify(pics)});`;
  const css = fs.readFileSync(D + '/panel/panel.css', 'utf8'), js = fs.readFileSync(D + '/panel/panel.js', 'utf8');
  fs.writeFileSync(`${D}/${FILE}`, `<!DOCTYPE html>\n<html lang="ar" dir="rtl"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${TITLE} (نسخة عرض)</title><meta name="claude:search" content="${TITLE}، نسخة عرض ببيانات وهمية"><style>${css}</style></head><body><div id="root"></div><script>${safe(run)}</script><script>${safe(js)}</script></body></html>`);
  console.log(FILE, (fs.statSync(`${D}/${FILE}`).size / 1e6).toFixed(1) + ' MB', files.length, 'pictures');
})();
