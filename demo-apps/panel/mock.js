// Demo layer: the real panel runs on recorded sample data. No server.
import { adminMock } from './mock-admin.js';
const { fx: FX, tree: TREE, returns: RETURNS, phone: PHONE } = window.__DEMO;
const ADMIN = FX['/auth/me'].user.role === 'admin' ? adminMock(FX) : null;
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => { m.set(k, String(v)); }, removeItem: (k) => { m.delete(k); }, clear: () => m.clear(), key: (i) => [...m.keys()][i] ?? null, get length() { return m.size; } }; };
for (const n of ['localStorage', 'sessionStorage']) Object.defineProperty(window, n, { value: mem(), configurable: true });
localStorage.setItem('phoenix_lang', 'ar');
window.confirm = () => true; window.prompt = () => null; window.open = () => null; window.print = () => {};
const state = {}, moved = {}; const copy = (x) => JSON.parse(JSON.stringify(x));
const node = (id) => state[id] && TREE[id]?.[state[id].branch]?.[state[id].status];
const rowsOf = (d) => Object.entries(d).filter(([, v]) => Array.isArray(v) && v.every((x) => x && typeof x === 'object'));
function find(path, q) {
  const cands = Object.keys(FX).filter((k) => k.split('?')[0] === path); if (!cands.length) return null;
  const want = [...q].filter(([k, v]) => k !== 'limit' && v !== '');
  const exact = cands.find((k) => { const c = new URLSearchParams(k.split('?')[1] || ''); const have = [...c].filter(([a, v]) => a !== 'limit' && v !== ''); return have.length === want.length && want.every(([a, v]) => c.get(a) === v); });
  if (exact) return copy(FX[exact]);
  let best = cands[0], score = -99;
  for (const k of cands) { const c = new URLSearchParams(k.split('?')[1] || ''); let s = 0; for (const [a, v] of c) if (a !== 'limit' && v !== '') s += q.get(a) === v ? 2 : -3; if (s > score) { score = s; best = k; } }
  const d = copy(FX[best]), c = new URLSearchParams(best.split('?')[1] || '');
  const left = want.filter(([a, v]) => c.get(a) !== v && !['force', 'sort', 'period', 'from', 'to', 'date'].includes(a));
  for (const [name, list] of rowsOf(d)) for (const [a, v] of left) d[name] = a === 'after' || a === 'cursor' ? [] : (d[name] === list || Array.isArray(d[name]) ? d[name].filter((r) => JSON.stringify(r).toLowerCase().includes(v.toLowerCase())) : []);
  if (d.pagination) d.pagination = { ...d.pagination, hasMore: false, nextCursor: null };
  return d;
}
function read(path, q) {
  const own = ADMIN?.read(path, q); if (own) return own;
  const one = path.match(/^\/warehouse\/orders\/([0-9a-f]{24})$/); if (one && node(one[1])) return copy(node(one[1]).detail);
  const d = find(path, q); if (!d) return null;
  if (path === '/warehouse/orders' && d.orders) {
    const s = q.get('status'); d.orders = d.orders.map((o) => (node(o.id)?.row ? copy(node(o.id).row) : o)).filter((o) => !s || o.status === s);
    if (s && !q.get('after')) for (const id of Object.keys(state)) { const r = node(id)?.row; if (r && r.status === s && !d.orders.some((o) => o.id === id)) d.orders.unshift(copy(r)); }
  }
  if (path === '/warehouse/balances' && d.pharmacies) for (const p of d.pharmacies) { const m = moved[p.pharmacyId]; if (!m) continue; p.balanceSyp += m.charge - m.paid; p.outstandingDebtSyp = Math.max(0, p.balanceSyp); p.purchasesSyp += m.charge; p.paidSyp += m.paid; if (m.paid) p.lastPaymentAt = new Date().toISOString(); }
  return d;
}
const move = (id) => (moved[id] ||= { charge: 0, paid: 0 });
function write(method, path, body) {
  if (path.startsWith('/auth/login')) {
    if (!String(body.phone).replace(/\D/g, '').endsWith(PHONE) || body.password !== 'feniq2026') return { status: 401, success: false, code: 'INVALID_CREDENTIALS', message: 'Incorrect phone number or password.' };
    return { success: true, token: 'demo', refreshToken: 'demo', ...copy(FX['/auth/me']) };
  }
  if (path.startsWith('/auth/logout')) return { success: true };
  let m = path.match(/^\/admin\/warehouses\/([0-9a-f]{24})\/credit$/);
  if (m) { for (const k of Object.keys(FX)) if (k.startsWith('/admin/warehouses?')) for (const w of FX[k].warehouses) if (w.id === m[1]) w.allowsCredit = body.allowsCredit; return { success: true, warehouse: { id: m[1], allowsCredit: body.allowsCredit } }; }
  m = path.match(/^\/warehouse\/orders\/([0-9a-f]{24})\/(advance-status|payment-terms)$/);
  if (m && TREE[m[1]]) {
    const t = TREE[m[1]];
    if (m[2] === 'payment-terms' && t[body.decision]) { state[m[1]] = { branch: body.decision, status: t.start }; return copy(t[body.decision].decide); }
    if (m[2] === 'advance-status') { const cur = state[m[1]] || (t[''] && { branch: '', status: t.start }); const next = { pending: 'confirmed', confirmed: 'out_for_delivery', out_for_delivery: 'delivered' }[cur?.status];
      if (next && t[cur.branch]?.[next]) { state[m[1]] = { branch: cur.branch, status: next }; const n = t[cur.branch][next]; if (next === 'delivered') { const pid = n.row?.pharmacy?.id || n.detail.order.pharmacy?.id || n.row?.pharmacyId; if (pid) move(pid).charge += n.row?.finalPriceSyp || n.detail.order.finalPriceSyp || 0; } return copy(n.resp); } }
  }
  if (path === '/warehouse/payments' && method === 'POST') { move(body.pharmacyId).paid += Number(body.amount) || 0; const id = 'demo' + Math.random().toString(16).slice(2); return { success: true, payment: { ...body, id, _id: id, paymentNumber: 101, createdAt: new Date().toISOString(), status: 'posted' }, balance: null }; }
  m = path.match(/^\/warehouse\/returns\/([0-9a-f]{24})\/(approve|reject)$/);
  const answer = m && RETURNS[m[1]]?.[m[2]];
  if (answer) {
    FX[`/warehouse/returns/${m[1]}`] = copy(answer.detail); const done = answer.resp.return;
    for (const k of Object.keys(FX)) if (k.startsWith('/warehouse/returns?')) FX[k].returns = FX[k].returns.map((x) => (x.id === m[1] ? { ...x, status: done.status, creditSyp: done.creditSyp, creditUsd: done.creditUsd, resolvedAt: done.resolvedAt } : x)).filter((x) => !k.includes('status=') || k.includes('status=' + x.status));
    return copy(answer.resp);
  }
  const own = ADMIN?.write(method, path, body); if (own) return own;
  const settings = FX['/warehouse/settings']?.settings;
  if (path === '/warehouse/settings/credit') { Object.assign(settings, { allowsCredit: body.allowsCredit, creditMaxInstallments: body.maxInstallments ?? settings.creditMaxInstallments }); return { success: true, settings: copy(settings) }; }
  if (path === '/warehouse/settings/loyalty') { settings.loyalty = { ...body, revision: (settings.loyalty?.revision || 0) + 1 }; return { success: true, settings: copy(settings) }; }
  return null;
}
const reply = (status, data) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const native = window.fetch?.bind(window);
window.fetch = async (url, o = {}) => {
  const u = String(url); if (!u.startsWith('http://demo.invalid/api')) return native(url, o);
  await new Promise((r) => setTimeout(r, 90)); const [path, qs] = u.slice(23).split('?'); const method = o.method || 'GET';
  const d = method === 'GET' ? read(path, new URLSearchParams(qs || '')) : write(method, path, typeof o.body === 'string' ? JSON.parse(o.body) : {});
  return d ? reply(d.status > 399 ? d.status : 200, d) : reply(409, { success: false, code: 'DEMO_ONLY', message: method === 'GET' ? 'هذه التفاصيل غير متوفرة في نسخة العرض.' : 'هذه نسخة عرض: هذا الزر يعمل في فينيق الحقيقي، ولا يحفظ شيئاً هنا.' });
};
