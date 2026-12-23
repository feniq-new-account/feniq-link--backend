// Opens the packed admin file as a phone would (no server, no network) and
// presses what the owner will press. usage: DEMO_OUT=... node check-admin.js
const { chromium } = require('playwright'); const D = process.env.DEMO_OUT; const S = D + '/admin-shots'; require('fs').mkdirSync(S, { recursive: true });
(async () => {
  const b = await chromium.launch(); const c = await b.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, locale: 'ar' });
  const g = await c.newPage(); const bad = [], net = []; const ok = (n, v) => { console.log(v ? 'ok  ' : 'FAIL', n); if (!v) process.exitCode = 1; };
  g.on('pageerror', (e) => bad.push(e.message.slice(0, 160))); g.on('request', (r) => { if (!/^(file|data|blob):/.test(r.url())) net.push(r.url()); });
  await g.goto(`file://${D}/admin.html`); const login = async (p, w) => { await g.locator('input').first().fill(p); await g.locator('input[type=password]').fill(w); await g.locator('button[type=submit]').click(); await g.waitForTimeout(900); };
  await g.screenshot({ path: S + '/00-login.png' });
  await login('0955555555', 'wrong-pass'); ok('wrong password refused', await g.locator('.admin-shell').count() === 0);
  await login('0955555555', 'feniq2026'); ok('login', await g.locator('.admin-shell').count() === 1);
  const go = async (href) => { await g.locator('.adm-hamburger').click(); await g.waitForTimeout(250); await g.locator(`.adm-nav a[href="${href}"]`).click(); await g.waitForTimeout(650); };
  const text = () => g.locator('.adm-content').innerText();
  await g.locator('.adm-hamburger').click(); await g.waitForTimeout(400); await g.screenshot({ path: S + '/01-menu.png' });
  const links = await g.locator('.adm-nav a').evaluateAll((a) => a.map((x) => x.getAttribute('href'))); await g.locator('.adm-close-nav').click(); await g.waitForTimeout(300);
  for (const [i, h] of links.entries()) {
    await go(h); const t = await text(); const wide = await g.evaluate(() => document.documentElement.scrollWidth); const cut = await g.evaluate(() => [...document.querySelectorAll('.adm-content button, .adm-content input, .adm-content select')].filter((e) => { const r = e.getBoundingClientRect(); return r.width && !e.closest('.adm-pills, .table-scroll table') && (r.left < -1 || r.right > 391); }).length);
    ok(`${h} (${t.length})`, t.length > 40 && wide <= 390 && !cut && !/غير متوفرة في نسخة العرض|undefined|NaN/.test(t)); await g.screenshot({ path: `${S}/${String(i + 2).padStart(2, '0')}-${h.split('/').pop()}.png`, fullPage: i < 2 });
  }
  await go('/admin/controls'); const sw = (id) => g.locator(`[aria-labelledby="sw-${id}"]`); const on = (id) => sw(id).getAttribute('aria-checked'); const tab = async (n) => { await g.locator('.switchboard-tabs button').nth(n).click(); await g.waitForTimeout(400); };
  const flip = async (id) => { const a = await on(id); await sw(id).click(); await g.waitForTimeout(400); ok(`switch ${id} ${a} -> ${await on(id)}`, a !== await on(id)); };
  for (const id of ['ordering', 'approval', 'pilot']) await flip(id);
  await tab(1); const ids = await g.locator('[role=switch]').evaluateAll((a) => a.map((x) => x.getAttribute('aria-labelledby').slice(3))); ok('11 feature switches', ids.length === 11); for (const id of ids) await flip(id);
  await tab(2); const pick = g.locator('.warehouse-credit-list li').nth(1).locator('button'); await pick.nth(1).click(); await g.waitForTimeout(400); ok('credit on', await pick.nth(1).getAttribute('aria-pressed') === 'true');
  await go('/admin/dashboard'); await go('/admin/controls'); ok('choices kept', await on('ordering') === 'false'); await tab(1); ok('features kept', await on('loyalty') === 'false'); await tab(2); ok('credit kept', await pick.nth(1).getAttribute('aria-pressed') === 'true');
  await go('/admin/accounts'); const n0 = await g.getByRole('button', { name: 'موافقة', exact: true }).count(); await g.getByRole('button', { name: 'موافقة', exact: true }).first().click(); await g.waitForTimeout(600); ok('approve an account', await g.getByRole('button', { name: 'موافقة', exact: true }).count() === n0 - 1);
  await go('/admin/offers'); await g.getByRole('button', { name: 'موافقة', exact: true }).first().click(); await g.waitForTimeout(600); ok('approve an offer', await g.getByRole('button', { name: 'موافقة', exact: true }).count() === 0);
  await go('/admin/exchange-rate'); await g.locator('.adm-rate-form input').fill('130'); await g.locator('.adm-rate-form button').click(); await g.waitForTimeout(600); ok('new rate', (await g.locator('.adm-rate-value').innerText()).includes('130')); await g.screenshot({ path: S + '/90-rate.png', fullPage: true });
  await go('/admin/complaints'); await g.locator('.adm-table tbody tr').first().click(); await g.waitForTimeout(600); ok('complaint opens', (await text()).includes('شكوى')); await g.screenshot({ path: S + '/91-complaint.png', fullPage: true });
  await go('/admin/warehouse-access'); await g.locator('.warehouse-access-list button').first().click(); await g.waitForTimeout(700); ok('warehouse opens', (await text()).length > 400); await g.screenshot({ path: S + '/92-warehouse.png', fullPage: true });
  await g.locator('.adm-account-toggle').click(); await g.locator('.adm-logout-btn').click(); await g.waitForTimeout(500); ok('logout', await g.locator('.admin-shell').count() === 0);
  ok('no page errors ' + bad.join(' | '), !bad.length); ok('no network ' + net.slice(0, 3).join(' '), !net.length); await b.close();
})();
