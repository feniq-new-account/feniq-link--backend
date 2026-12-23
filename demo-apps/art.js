// Draws the logos and ads of the invented warehouses, in the style of the first
// demo ads (backend/src/data/demo-banners), which are reused as they are.
const fs = require('fs'); const path = require('path');
const { chromium } = require('playwright');
const ROOT = path.join(__dirname, '..'); const OUT = process.env.DEMO_OUT + '/art'; fs.mkdirSync(OUT, { recursive: true });
const uri = (f, t) => `data:${t};base64,${fs.readFileSync(f).toString('base64')}`;
const font = (w) => `@font-face{font-family:R;font-weight:${w};src:url(${uri(`${ROOT}/phoenix/assets/fonts/ReadexPro-${w}.ttf`, 'font/ttf')})}`;
const petal = (n, d) => Array.from({ length: n }, (_, i) => `<path transform="rotate(${(i * 360) / n} 50 50)" d="${d}"/>`).join('');
const MARK = {
  yasmin: petal(5, 'M50 50C38 36 40 18 50 8C60 18 62 36 50 50Z') + '<circle cx="50" cy="50" r="6" fill="#ffd166"/>',
  sindyan: '<path d="M50 8L74 42H62L84 72H56V92H44V72H16L38 42H26Z"/>',
  ugarit: '<path d="M12 40L50 12L88 40V50H12ZM18 54H30V80H18ZM44 54H56V80H44ZM70 54H82V80H70ZM10 84H90V93H10Z"/>',
};
const W = [
  ['yasmin', 'الياسمين', 'اللاذقية', '#4b2ea8', '#8b6cf0', '#ffd166', '#3a2380', '15%', 'عروض الشتاء بلّشت', 'خصم حتى 15% على أصناف مختارة، وتوصيل بنفس اليوم'],
  ['sindyan', 'السنديان', 'جبلة', '#0f5a35', '#2fa36b', '#ffd166', '#0f4a2d', '12%', 'كل يلي بتحتاجه صيدليتك', 'مئات الأصناف من 12 شركة، وبونص على الكميات'],
  ['ugarit', 'أوغاريت', 'اللاذقية', '#7d1f2b', '#d2574f', '#ffd9a0', '#7d1f2b', '8%', 'أدوية الأمراض المزمنة', 'أسعار خاصة للضغط والسكري والشحوم، ودفع آجل على دفعات'],
];
const M = JSON.parse(fs.readFileSync(`${ROOT}/data/catalog-images/manifest.json`));
const pic = (n) => { const x = M.find((r) => r.nameAr.startsWith(n)); if (!x) throw new Error('no picture ' + n); return uri(`${ROOT}/data/catalog-images/images/${x.file}`, 'image/webp'); };
const PICS = { yasmin: ['BARAVIT', 'AMOXIPEN'], sindyan: ['BILAXINE', 'ASIAPROFEN'], ugarit: ['NORMOTEN', 'PIOGLIT'] };
(async () => {
  const b = await chromium.launch(); const p = await b.newPage({ viewport: { width: 1200, height: 500 } });
  for (const [k, name, city, a, c, accent, ink, pct, title, sub] of W) {
    const svg = (size, fill = '#fff') => `<svg width="${size}" height="${size}" viewBox="0 0 100 100" fill="${fill}">${MARK[k]}</svg>`;
    await p.setViewportSize({ width: 512, height: 512 });
    await p.setContent(`<style>${font(700)}*{margin:0}body{width:512px;height:512px;background:linear-gradient(145deg,${c},${a});display:flex;flex-direction:column;align-items:center;justify-content:center;gap:14px;font:700 82px R;color:#fff}</style>${svg(270)}<div>${name}</div>`);
    await p.evaluate(() => document.fonts.ready); await p.screenshot({ path: `${OUT}/${k}.png` });
    await p.setViewportSize({ width: 1200, height: 500 });
    await p.setContent(`<html dir=rtl><style>${font(400)}${font(600)}${font(700)}*{margin:0;box-sizing:border-box}
main{position:fixed;inset:0;background:linear-gradient(120deg,${a},${c});font-family:R;color:#fff;overflow:hidden}
.glow{position:absolute;left:-60px;top:-120px;width:680px;height:680px;border-radius:50%;background:radial-gradient(#fff 0 45%,#ffffffcc 60%,#fff0 72%)}
.card{position:absolute;background:#fff;border-radius:28px;box-shadow:0 16px 36px #0004;display:flex;align-items:center;justify-content:center;padding:18px}.card img{max-width:100%;max-height:100%}
.pct{position:absolute;left:36px;top:300px;width:150px;height:150px;border-radius:50%;background:${accent};border:6px solid #fff;color:${ink};display:flex;flex-direction:column;align-items:center;justify-content:center;font:700 40px/1.05 R;transform:rotate(-6deg)}.pct small{font-size:24px}
.t{position:absolute;right:64px;top:62px;width:560px}.b{display:flex;gap:14px;align-items:center;font:700 30px R}.b i{width:58px;height:58px;border-radius:14px;background:#fff3;display:grid;place-items:center}.b small{display:block;font:400 17px R;opacity:.85}
h1{font:700 60px/1.18 R;margin:30px 0 10px}p{font:400 23px/1.5 R}.cta{display:inline-block;margin-top:20px;background:${accent};color:${ink};border-radius:40px;padding:13px 30px;font:600 24px R}</style>
<main><div class=glow></div><div class=card style="left:70px;top:70px;width:300px;height:300px;transform:rotate(-4deg)"><img src="${pic(PICS[k][0])}"></div>
<div class=card style="left:305px;top:210px;width:232px;height:232px;transform:rotate(6deg)"><img src="${pic(PICS[k][1])}"></div>
<div class=pct><span dir=ltr>${pct}</span><small>خصم</small></div>
<div class=t><div class=b><i>${svg(38)}</i><span>مستودع ${name}<small>${city} · عبر فينيق</small></span></div><h1>${title}</h1><p>${sub}</p><span class=cta>اطلب الآن من التطبيق ←</span></div></main>`);
    await p.evaluate(() => document.fonts.ready); await p.screenshot({ path: `${OUT}/${k}-ad.jpg`, type: 'jpeg', quality: 88 });
  }
  await b.close(); console.log('art ok');
})().catch((e) => { console.error(e); process.exit(1); });
