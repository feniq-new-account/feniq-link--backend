// Records what the real backend answers to each app, for the server inside it.
// Run with seed.js up. Writes DEMO_OUT/{pharmacy,rep,manager}.json.
const fs = require('fs'); const OUT = process.env.DEMO_OUT; const R = JSON.parse(fs.readFileSync(OUT + '/ready.json'));
const API = 'http://127.0.0.1:4200/api'; const missed = [];
const call = async (role, path, method = 'GET', body) => { const r = await fetch(API + path, { method, headers: { authorization: 'Bearer ' + R.users[role], 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) }); const j = await r.json().catch(() => null); if (!r.ok) { missed.push(`${role} ${method} ${path} ${r.status} ${j?.code || ''}`); return null; } return j; };
const ctl = (p) => fetch('http://127.0.0.1:4201' + p).then((r) => { if (!r.ok) throw new Error(p); });
const all = async (role, path, key) => { const sep = path.includes('?') ? '&' : '?'; let first, after = ''; const rows = []; for (;;) { const p = await call(role, `${path}${sep}limit=100${after && `&after=${encodeURIComponent(after)}`}`) || await call(role, `${path}${sep}limit=20${after && `&after=${encodeURIComponent(after)}`}`); if (!p) break; first ||= p; rows.push(...p[key]); after = p.pagination?.nextCursor; if (!p.pagination?.hasMore || !after) break; } return { ...first, [key]: rows, ...(first?.pagination ? { pagination: { hasMore: false, nextCursor: null } } : {}) }; };
const save = (name, data) => { const s = JSON.stringify(data).replaceAll('http://127.0.0.1:4200/media', '{MEDIA}'); fs.writeFileSync(`${OUT}/${name}.json`, s); console.log(name, Object.keys(data.fx).length, 'answers', (s.length / 1e6).toFixed(2) + ' MB', new Set(s.match(/\{MEDIA\}\/[^"]+/g)).size, 'pictures'); };
const common = async (role) => { const fx = {}; for (const k of ['/auth/me', '/app/features', '/app/release', '/app/status', '/exchange-rate']) fx[k] = await call(role, k); fx['/app/pilot-notice'] = { success: true, notice: { enabled: false, textAr: '', textEn: '' } }; return fx; };
(async () => {
  await ctl('/snap');
  { // The pharmacist.
    const fx = await common('pharmacy'), g = async (k) => { fx[k] = await call('pharmacy', k); return fx[k]; }, products = {};
    const wh = (await g('/warehouses')).warehouses;
    for (const w of wh) { await g(`/warehouses/${w.id}/profile`); await g(`/warehouses/${w.id}/manufacturers`); await g(`/pharmacy/debts/${w.id}`); products[w.id] = (await all('pharmacy', `/warehouses/${w.id}/products`, 'products')).products; }
    for (const k of ['/categories', '/orders/returnable', '/orders/savings-summary', '/returns', '/complaints', '/reviews', '/pharmacy/debts', '/pharmacy/visit-code', '/pharmacy/license', '/banners/active', '/offers/active', '/advertisements/active']) await g(k);
    fx['/orders'] = await all('pharmacy', '/orders', 'orders'); for (const o of fx['/orders'].orders) await g('/orders/' + o.id);
    for (const r of fx['/returns'].returns) await g('/returns/' + r.id); for (const c of fx['/complaints'].complaints) await g('/complaints/' + c.id);
    for (const a of fx['/advertisements/active'].advertisements) await g(`/advertisements/${a.id}/cart`);
    save('pharmacy', { fx, products, rules: R.rules });
  }
  { // The rep, and the code each of their pharmacies shows.
    const fx = await common('rep'); fx['/rep/me'] = await call('rep', '/rep/me'); fx['/rep/pharmacies'] = await call('rep', '/rep/pharmacies'); fx['/rep/visits'] = await all('rep', '/rep/visits', 'visits'); const codes = {};
    for (const p of fx['/rep/pharmacies'].pharmacies) { fx['/rep/pharmacies/' + p.id] = await call('rep', '/rep/pharmacies/' + p.id); codes[(await call('owner', `/warehouse/reps/pharmacies/${p.id}/visit-code`)).code] = p.id; }
    save('rep', { fx, codes });
  }
  { // The warehouse owner: every answer, and what each decision on a live order or return leads to.
    const o = 'owner', fx = await common(o), g = async (k, as) => { fx[as || k] = await call(o, k); return fx[as || k]; };
    for (const k of ['/warehouse/entitlements', '/warehouse/subscription', '/warehouse/insights/alerts', '/warehouse/delivery', '/warehouse/settings', '/warehouse/reps', '/warehouse/orders/pipeline', '/warehouse/payments/receipts', '/warehouse/collection-accounting/cash-reconciliation', '/warehouse/delivery/pharmacies']) await g(k);
    for (const p of ['today', 'yesterday', 'week', 'month', '7d', '30d', '90d', 'year', 'all']) for (const k of ['/warehouse/insights/report', '/warehouse/balances/summary', '/warehouse/collection-accounting']) { const r = await call(o, `${k}?period=${p}`); if (r) { fx[`${k}?period=${p}`] = r; fx[k] ||= r; } }
    for (const k of ['overdue', 'inactive', 'unpaid']) { const r = await call(o, `/warehouse/insights/follow-up?kind=${k}`); if (r) fx[`/warehouse/insights/follow-up?kind=${k}`] = r; }
    fx['/warehouse/orders'] = await all(o, '/warehouse/orders', 'orders'); for (const x of fx['/warehouse/orders'].orders) await g('/warehouse/orders/' + x.id);
    fx['/warehouse/balances'] = await all(o, '/warehouse/balances', 'pharmacies'); for (const p of fx['/warehouse/balances'].pharmacies) await g('/warehouse/balances/' + p.pharmacyId);
    for (const r of fx['/warehouse/reps'].reps) await g(`/warehouse/reps/${r.id}/pharmacies`); fx['/warehouse/reps/visits'] = await all(o, '/warehouse/reps/visits', 'visits');
    fx['/warehouse/returns'] = await all(o, '/warehouse/returns', 'returns'); fx['/warehouse/products/search'] = await all(o, '/warehouse/products/search', 'products');
    const orders = {}, returns = {}, NEXT = { pending: 'confirmed', confirmed: 'out_for_delivery', out_for_delivery: 'delivered' };
    for (const r of fx['/warehouse/returns'].returns) { await g('/warehouse/returns/' + r.id); if (r.status !== 'pending') continue; await g(`/warehouse/returns/${r.id}/credit-preview`); returns[r.id] = {};
      for (const [d, body] of [['approve', {}], ['reject', { rejectionNote: 'لا يطابق سياسة المرتجعات' }]]) { const resp = await call(o, `/warehouse/returns/${r.id}/${d}`, 'POST', body); if (resp) returns[r.id][d] = { resp, detail: await call(o, '/warehouse/returns/' + r.id) }; await ctl('/restore'); } }
    for (const x of fx['/warehouse/orders'].orders.filter((v) => NEXT[v.status])) { const t = orders[x.id] = { start: x.status }; const cap = async (s) => ({ detail: await call(o, '/warehouse/orders/' + x.id), row: (await call(o, `/warehouse/orders?status=${s}&limit=50`)).orders.find((v) => v.id === x.id) });
      for (const d of x.paymentTerms?.status === 'requested' ? ['approve', 'cash'] : ['']) { t[d] = {}; if (d) t[d].decide = await call(o, `/warehouse/orders/${x.id}/payment-terms`, 'POST', { decision: d }); let s = x.status; t[d][s] = await cap(s); while (NEXT[s]) { const resp = await call(o, `/warehouse/orders/${x.id}/advance-status`, 'POST', { expectedStatus: s, targetStatus: NEXT[s] }); if (!resp) break; s = NEXT[s]; t[d][s] = { ...(await cap(s)), resp }; } await ctl('/restore'); } }
    save('manager', { fx, orders, returns });
  }
  console.log([...new Set(missed)].join('\n'));
})().catch((e) => { console.error(e); process.exit(1); });
