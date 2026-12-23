// The invented data of the demo apps: a throwaway in-memory database behind the
// real backend code, with every order, payment and return made through it.
// It never touches a real database. See README.md.
process.env.NODE_ENV = 'test'; process.env.MONGODB_URI = 'mongodb://127.0.0.1/unused';
process.env.JWT_SECRET = 'demo-only-'.repeat(5);
const OUT = process.env.DEMO_OUT; process.env.MEDIA_DIR = OUT + '/media'; process.env.MEDIA_PUBLIC_URL = 'http://127.0.0.1:4200/media';
const fs = require('fs'); fs.mkdirSync(process.env.MEDIA_DIR, { recursive: true });
const B = require('path').join(__dirname, '../backend') + '/'; const ROOT = B + '../';
// The recorder reads hundreds of screens in a row, so no request limits here.
const limiter = require.resolve(B + 'node_modules/express-rate-limit'); const realLimiter = require(limiter); const open = () => (q, s, n) => n();
require.cache[limiter].exports = Object.assign(open, realLimiter, { rateLimit: open, default: open });
const RealDate = Date; let off = 0; const DAY = 86400000, H = 3600000;
global.Date = new Proxy(RealDate, {
  construct: (T, a) => a.length ? new T(...a) : new T(RealDate.now() + off),
  apply: () => new RealDate(RealDate.now() + off).toString(),
  get: (T, k) => k === 'now' ? () => RealDate.now() + off : Reflect.get(T, k),
});
const START = RealDate.parse('2026-12-23T13:00:00Z'); const setClock = (t) => { off = t - RealDate.now(); const c = require(B + 'node_modules/mongoose').connection; if (c._lastHeartbeatAt != null) c._lastHeartbeatAt = Date.now() + 60 * DAY; };
const jwt = require(B + 'node_modules/jsonwebtoken'); const bcrypt = require(B + 'node_modules/bcrypt');
const { startMemoryMongo } = require(B + 'test/helpers/mongo');
const M = (n) => require(B + 'src/models/' + n + '.model');
let r = 7; const rnd = () => (r = (r * 16807) % 2147483647) / 2147483647;
const pick = (a) => a[Math.floor(rnd() * a.length)]; const int = (a, b) => a + Math.floor(rnd() * (b - a + 1));
const PASS = 'feniq2026';
const WH = [ // phone, names, address, city, price factor, offer on, %, sells on credit, most parts, logo, ad
  ['0933333333', 'مستودع الياسمين', 'Al-Yasmin Warehouse', 'المنطقة الصناعية', 'Latakia', 1, 'Paracetamol 500mg', 15, true, 4, 'art/yasmin.png', 'art/yasmin-ad.jpg'],
  ['0930000102', 'مستودع الشفاء', 'Al-Shifa Warehouse', 'شارع المرفأ', 'Latakia', 0.96, 'Amoxicillin 500mg', 10, false, 3, 'art/shifa.png', 'art/shifa-ad.jpg'],
  ['0930000103', 'مستودع الأمل', 'Al-Amal Warehouse', 'الكورنيش الجنوبي', 'Latakia', 1.04, 'Vitamin D 50000 IU', 20, true, 2, 'art/amal.png', 'art/amal-ad.jpg'],
  ['0930000105', 'مستودع السنديان', 'Al-Sindyan Warehouse', 'مدخل جبلة', 'Jableh', 0.98, 'Ibuprofen 400mg', 12, false, 3, 'art/sindyan.png', 'art/sindyan-ad.jpg'],
  ['0930000106', 'مستودع أوغاريت', 'Ugarit Warehouse', 'رأس شمرا', 'Latakia', 1.02, 'Azithromycin 250mg', 8, true, 6, 'art/ugarit.png', 'art/ugarit-ad.jpg'],
];
const artFile = (f) => (f.startsWith('art/') ? `${OUT}/${f}` : `${B}src/data/${f}`);
const PH = [
  ['صيدلية الشروق', 'Al-Shorouk Pharmacy', 'د. سامر العلي', 'Latakia', 'city', 'شارع 8 آذار'],
  ['صيدلية الزيتون', 'Al-Zaytoun Pharmacy', 'د. رنا حسن', 'Latakia', 'city', 'الزراعة'],
  ['صيدلية المرفأ', 'Al-Marfa Pharmacy', 'د. مازن ديب', 'Latakia', 'city_ring', 'الرمل الجنوبي'],
  ['صيدلية الريحان', 'Al-Rayhan Pharmacy', 'د. لمى يوسف', 'Jableh', 'city', 'وسط جبلة'],
  ['صيدلية النبع', 'Al-Nabee Pharmacy', 'د. باسل خضور', 'Latakia', 'rural', 'كسب'],
  ['صيدلية السلام', 'Al-Salam Pharmacy', 'د. هبة منصور', 'Latakia', 'city', 'المشروع السابع'],
  ['صيدلية البيدر', 'Al-Baydar Pharmacy', 'د. نزار صالح', 'Al-Qardaha', 'rural', 'القرداحة'],
  ['صيدلية الندى', 'Al-Nada Pharmacy', 'د. ريم ابراهيم', 'Latakia', 'city_ring', 'دمسرخو'],
  ['صيدلية الفيروز', 'Al-Fayrouz Pharmacy', 'د. كرم سليمان', 'Latakia', 'city', 'الأميركان'],
  ['صيدلية البيلسان', 'Al-Bilasan Pharmacy', 'د. نور عيسى', 'Latakia', 'city', 'الصليبة'],
  ['صيدلية المنارة', 'Al-Manara Pharmacy', 'د. وائل حمود', 'Jableh', 'city', 'كورنيش جبلة'],
  ['صيدلية الواحة', 'Al-Waha Pharmacy', 'د. ديمة زيدان', 'Latakia', 'city', 'الزقزقانية'],
];
const log = (...a) => console.log(...a);
(async () => {
  await startMemoryMongo({ dbName: 'feniq_private_demo' });
  for (const f of fs.readdirSync(B + 'src/models')) if (f.endsWith('.model.js')) { const m = require(B + 'src/models/' + f); if (m.init) await m.init(); }
  setClock(START - 55 * DAY);
  const seed = require(B + 'src/services/demoSeed.service');
  seed.WAREHOUSES.splice(0, 9, ...WH.map(([phone, nameAr, nameEn, address, city, priceFactor, offerOn, discount]) => ({ phone, nameAr, nameEn, address, city, priceFactor, offerOn, discount })));
  await seed.seedDemoDataIfEmpty();
  await require('./catalog')({ M, B, ROOT, warehouses: await M('warehouse').find().sort({ _id: 1 }).lean(), factors: WH.map((w) => w[5]), log });
  const RATE = 125;
  await M('exchangeRate').create({ _id: 'singleton', usdToSyp: RATE, source: 'manual', manualOverride: true });
  const hash = await bcrypt.hash(PASS, 10);
  const person = (name, role, phone, x = {}) => M('user').create({ name, role, phone, password: hash, status: 'active', ...x });
  const admin = await person('إدارة فينيق', 'admin', '0955555555');
  const W = [];
  for (const [i, w] of WH.entries()) {
    const owner = await M('user').findOneAndUpdate({ phone: w[0] }, { $set: { name: ['أبو كريم', 'أبو جاد', 'أبو نور', 'أبو علي', 'أبو ليث'][i], password: hash, warehouseRole: 'owner' } }, { new: true });
    const doc = await M('warehouse').findOne({ userId: owner._id });
    doc.allowsCredit = w[8]; doc.creditMaxInstallments = w[9]; doc.deliveryStartTime = '09:00'; doc.deliveryEndTime = '17:00';
    doc.logo = await require(B + 'src/services/upload.service').uploadImage(fs.readFileSync(artFile(w[10])), 'warehouses');
    if (i === 0) doc.loyalty = { enabled: true, mode: 'per_order', revision: 1, tiers: [{ minSyp: 20000, discountSyp: 400 }, { minSyp: 40000, discountSyp: 1000 }] };
    await doc.save(); W.push({ doc, owner, id: doc.id });
  }
  const P = [];
  for (const [i, p] of PH.entries()) {
    const user = await person(p[2], 'pharmacy', i ? `09440003${String(i).padStart(2, '0')}` : '0911111111', { pharmacyApprovedAt: new Date() });
    const doc = await M('pharmacy').create({ userId: user.id, nameAr: p[0], nameEn: p[1], ownerName: p[2], phone: user.phone, city: p[3], areaType: p[4], address: p[5], areaName: p[5], addedBy: 'self', locationApproval: 'approved', location: { type: 'Point', coordinates: [35.775 + (i % 4) * .009, 35.515 + Math.floor(i / 4) * .012] } });
    P.push({ doc, user, id: doc.id });
  }
  const app = require(B + 'src/app'); const server = app.listen(4200, '127.0.0.1'); await new Promise((k) => server.once('listening', k));
  const token = (u) => jwt.sign({ sub: String(u._id), role: u.role, tokenVersion: u.tokenVersion || 0 }, process.env.JWT_SECRET, { expiresIn: '400d' });
  const call = async (u, path, method = 'GET', body) => {
    const res = await fetch('http://127.0.0.1:4200/api' + path, { method, headers: { authorization: 'Bearer ' + token(u), 'content-type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
    const d = await res.json().catch(() => ({})); if (!res.ok) throw new Error(`${method} ${path} ${res.status} ${JSON.stringify(d).slice(0, 300)}`); return d;
  };
  const soft = async (name, fn) => { try { return await fn(); } catch (e) { log('SKIP', name, e.message); return null; } };
  // Subscriptions so every feature shows, an accountant each, reps for the main warehouse.
  for (const [i, w] of W.entries()) {
    await soft('sub', () => require(B + 'src/services/warehouseSubscription.service').configureSubscription(w.id, admin.id, { status: 'trial', plan: 'field_team', note: '' }));
    const m = await soft('accountant', () => call(admin, `/admin/warehouses/${w.id}/members`, 'POST', { name: ['محاسب الياسمين', 'محاسب الشفاء', 'محاسب الأمل', 'محاسب السنديان', 'محاسب أوغاريت'][i], phone: i ? `09440004${String(i).padStart(2, '0')}` : '0944444444', password: PASS + 'x', warehouseRole: 'accountant' }));
    if (m) { await M('user').updateOne({ _id: m.member.id }, { $set: { mustChangePassword: false, password: hash } }); w.acc = await M('user').findById(m.member.id); }
  }
  const rs = require(B + 'src/services/rep.service'); const reps = [];
  for (const [i, n] of ['ياسر', 'مروان'].entries()) await soft('rep', async () => {
    const rep = await rs.createRep(W[0].id, { name: n, phone: i ? '0944000501' : '0922222222', password: PASS + 'y', commissionRate: 3, warehouseShareToRep: false });
    await M('user').updateOne({ _id: rep.userId }, { $set: { mustChangePassword: false, password: hash } }); reps.push(rep);
  });
  for (const [i, p] of P.entries()) if (reps.length) await soft('assign', () => rs.assignPharmacy(W[0].id, W[0].acc.id, p.id, reps[i % 3 === 2 ? 1 : 0].id));

  const prods = {}; for (const w of W) prods[w.id] = await M('product').find({ warehouseId: w.id, isAvailable: true }).sort({ _id: 1 }).lean();
  const Account = M('ledgerAccount'), Order = M('order');
  const bal = async (w, p) => (await Account.findOne({ warehouseId: w.id, pharmacyId: p.id }))?.balanceCache?.syp || 0;
  let seq = 0; const place = async (w, p, terms, note, count) => {
    const all = prods[w.id]; const items = []; const used = new Set();
    const n = count || int(3, 7); while (items.length < n) { const x = pick(all); if (used.has(String(x._id))) continue; used.add(String(x._id)); items.push({ productId: String(x._id), quantity: pick([5, 6, 10, 10, 12, 15, 20]) }); }
    const o = await call(p.user, '/orders', 'POST', { warehouseId: w.id, items, rateUsed: RATE, idempotencyKey: `demo-${++seq}`, ...(note ? { notes: note } : {}), ...(terms ? { paymentTerms: terms } : {}) });
    return o.order.id || o.order._id;
  };
  const adv = (w, id) => call(w.owner, `/warehouse/orders/${id}/advance-status`, 'POST', {});
  const decide = (w, id, d) => call(w.owner, `/warehouse/orders/${id}/payment-terms`, 'POST', { decision: d });
  const pay = (w, p, amount, method = 'cash', note) => call(w.acc, '/warehouse/payments', 'POST', { pharmacyId: p.id, amount, currency: 'SYP', method, idempotencyKey: `demo-pay-${++seq}`, ...(note ? { note } : {}) });
  const ev = []; const at = (t, fn) => { ev.push([t, ev.length, fn]); }; const stats = { orders: 0, credit: 0, pays: 0 };
  const delivered = []; let seen = 0, ri = 0;
  const wantReturn = (w, p, id, t) => { if (seen++ % 3 !== 1 || ri >= 5) return; const i = ri++; at(t + 3 * H, async () => {
    const item = await M('orderItem').findOne({ orderId: id });
    const { returnRequest } = await require(B + 'src/services/return.service').createReturn({ pharmacyId: p.id, orderId: String(id), items: [{ orderItemId: item.id, quantity: 1 + (i % 3), reasonType: i % 2 ? 'wrong_item' : 'damaged' }], notes: ['علبة مكسورة عند الاستلام', 'وصل صنف غير المطلوب', 'كرتونة مبلولة', 'وصل عيار مختلف', 'عبوة مفتوحة'][i], images: [] });
    if (i < 3) at(t + 6 * H, () => require(B + 'src/services/warehouseReturn.service').approveReturn(returnRequest.id || String(returnRequest._id), w.id, w.acc.id)); }); };
  for (let d = 48; d >= 0; d--) for (let k = 0, n = d === 0 ? 4 : d % 7 === 5 ? 0 : int(1, 3); k < n; k++) {
    const w = d === 0 && k < 3 ? W[0] : W[pick([0, 0, 0, 0, 1, 2, 3, 4])], p = P[pick([0, 0, 0, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])];
    const credit = w.doc.allowsCredit && rnd() < (d === 0 ? .3 : .5); const parts = int(1, Math.min(3, w.doc.creditMaxInstallments)); const t = d === 0 ? START - 8 * H + k * 900000 : START - d * DAY - int(2, 7) * H + k * 600000;
    at(t, async () => {
      const id = await place(w, p, credit ? { method: 'credit', installments: parts } : { method: 'cash' }); stats.orders++;
      if (d && rnd() < .06) { at(t + H, () => call(p.user, `/orders/${id}/cancel`, 'POST', {})); return; }
      let ok = credit; if (credit) { ok = rnd() < .88; at(t + H, () => decide(w, id, ok ? 'approve' : 'cash')); }
      at(t + 2 * H, () => adv(w, id)); at(t + 5 * H, () => adv(w, id));
      const deliveredAt = t + (d > 3 ? 24 : d ? 6 : 5.5) * H;
      at(deliveredAt, async () => {
        const before = await bal(w, p); await adv(w, id); const amount = (await bal(w, p)) - before; delivered.push({ w, p, id, t: deliveredAt }); if (w === W[0] && d < 22) wantReturn(w, p, id, deliveredAt);
        if (!ok) { if (amount > 0 && rnd() < .93) { await pay(w, p, amount, 'cash'); stats.pays++; } return; }
        stats.credit++;
        const late = rnd() < .5; const each = Math.floor(amount / parts);
        for (let i = 1; i <= parts; i++) { const when = deliveredAt + i * 7 * DAY + (late ? 9 : 0) * DAY + int(-20, 6) * H;
          at(when, async () => { const b = await bal(w, p); const a = Math.min(b, i === parts ? amount - each * (parts - 1) : each); if (a > 0) { await pay(w, p, a, 'cash', `دفعة ${i} من ${parts}`); stats.pays++; } }); }
      });
    });
  }
  for (;;) { ev.sort((a, b) => a[0] - b[0] || a[1] - b[1]); const e = ev.shift(); if (!e || e[0] > START - 30 * 60000) break; setClock(e[0]); await soft('event', e[2]); }
  log('history', stats);
  // Today.
  const minsAgo = (m) => setClock(START - m * 60000);
  minsAgo(28 * 60); await soft('codes', async () => { for (const [i, w] of W.slice(0, 3).entries()) {
    const c = await require(B + 'src/services/warehouseDiscountCode.service').createCode(w.id, w.owner.id, { type: 'percentage', value: [5, 7, 10][i], startDate: new Date().toISOString(), endDate: new Date(Date.now() + 40 * DAY).toISOString(), maxUses: 100, maxUsesPerPharmacy: 3 });
    if (i < 2) await require(B + 'src/services/adminDiscountCode.service').approveCode(String(c._id || c.id), admin._id); } });
  const pics = new Map((await M('productCatalog').find({ imageUrl: { $ne: null } }).lean()).map((x) => [String(x._id), x.imageUrl]));
  for (const [i, w] of W.entries()) await soft('promo', async () => {
    const ps = prods[w.id].filter((x) => pics.has(String(x.masterProductId))).slice(i * 3, i * 3 + 4);
    const ad = await require(B + 'src/services/warehouseAdvertisement.service').createAdvertisement(w.id, { titleAr: ['سلة الشتاء', 'سلة الأمراض المزمنة', 'سلة الالتهابات', 'سلة الصيدلية الجديدة', 'سلة القلب والضغط'][i], titleEn: 'Package ' + (i + 1), items: ps.slice(0, 3).map((x) => ({ productId: String(x._id), quantity: 5 })), totalPriceUsd: Math.round(ps.slice(0, 3).reduce((s, x) => s + x.price * 5, 0) * 85) / 100, startDate: new Date().toISOString(), endDate: new Date(Date.now() + 30 * DAY).toISOString(), imageUrl: await require(B + 'src/services/upload.service').uploadImage(fs.readFileSync(`${OUT}/art/pack-${['winter', 'chronic', 'infection', 'pharmacy', 'heart'][i]}.jpg`), 'banners') });
    if (i !== 3) await require(B + 'src/services/adminAdvertisement.service').approveAdvertisement(String((ad.advertisement || ad)._id || (ad.advertisement || ad).id), admin._id);
  });
  await soft('ads', async () => { const up = require(B + 'src/services/upload.service').uploadImage; let n = 900;
    const ads = [['demo-banners/feniq-all-warehouses.jpg', null], ...W.map((w, i) => [WH[i][11], w]), ['demo-banners/feniq-cash-on-delivery.jpg', null]];
    for (const [f, w] of ads) await M('banner').create({ bannerNumber: ++n, warehouseId: w ? w.id : null, productId: w ? prods[w.id][3]._id : null, title: w ? w.doc.nameAr : 'فينيق', imageUrl: await up(fs.readFileSync(artFile(f)), 'banners'), status: 'approved', approvedBy: admin._id, createdBy: admin._id, startDate: new Date(), endDate: new Date(Date.now() + 90 * DAY), createdAt: new Date(Date.now() - n * 1000) }); });
  await soft('pending offer', async () => M('offer').create({ warehouseId: W[1].id, productId: prods[W[1].id][8]._id, titleAr: 'خصم على فيتامين د', titleEn: 'Vitamin D offer', discountPercentage: 12, startDate: new Date(), endDate: new Date(Date.now() + 30 * DAY), status: 'pending' }));
  minsAgo(20 * 60);
  const mine = delivered.filter((x) => x.w === W[0]);
  for (const [i, x] of delivered.slice(-26).entries()) if (i % 3 !== 2) await soft('review', () => require(B + 'src/services/review.service').createWarehouseReview(x.p.doc._id, x.p.user._id, { orderId: String(x.id), rating: [5, 4, 5, 5, 3, 4][i % 6], comment: ['توصيل سريع وتعامل ممتاز', 'الطلب وصل كامل وبوقته', 'أسعار مناسبة', 'خدمة ممتازة', 'تأخر التوصيل قليلاً', 'تعامل محترم'][i % 6] }));
  for (const [i, x] of [mine.at(-3), delivered.filter((y) => y.w !== W[0]).at(-1)].entries()) await soft('complaint', () => require(B + 'src/services/complaint.service').createComplaint({ pharmacyId: x.p.id, pharmacyUserId: x.p.user.id, warehouseId: x.w.id, relatedOrderId: String(x.id), subject: ['تأخر في التوصيل', 'نقص علبة بالطلبية'][i], description: ['الطلب وصل متأخراً يوماً عن الموعد المتفق عليه.', 'وصلت الطلبية ناقصة علبة واحدة من أحد الأصناف.'][i] }));
  for (let i = 0; i < 14 && reps.length; i++) await soft('visit', () => M('repVisit').create({ repId: reps[[0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1, 0, 1][i]].id, warehouseId: W[0].id, pharmacyId: P[[0, 2, 1, 5, 3, 8, 4, 11, 6, 2, 7, 5, 9, 8][i]].id, status: i % 6 === 5 ? 'out_of_range' : 'verified', scannedAt: new RealDate(START - i * 7 * H), accuracyMeters: 15, distanceMeters: i % 6 === 5 ? 640 : 12, verificationPolicy: { radiusMeters: 150, maxAccuracyMeters: 100, maxAgeSeconds: 120 } }));
  for (const [i, n] of ['صيدلية الأفق', 'صيدلية الساحل'].entries()) await soft('pending', async () => { const u = await person(['د. جاد مرهج', 'د. سوسن غانم'][i], 'pharmacy', `094400060${i}`, { status: 'pending' });
    await M('pharmacy').create({ userId: u.id, nameAr: n, nameEn: ['Al-Ufuq Pharmacy', 'Al-Sahel Pharmacy'][i], ownerName: u.name, phone: u.phone, city: 'Latakia', areaType: 'city', address: 'اللاذقية', addedBy: 'self' }); });
  // Live queue: every stage, with a credit request waiting for the warehouse.
  const live = [ // warehouse, pharmacy, terms, decision, steps, minutes ago
    [0, 0, { method: 'cash' }, null, 3, 290], [0, 4, { method: 'credit', installments: 4 }, 'approve', 2, 430],
    [0, 2, { method: 'credit', installments: 2 }, 'approve', 2, 400], [0, 5, { method: 'cash' }, null, 2, 380], [0, 0, { method: 'credit', installments: 3 }, 'approve', 1, 300],
    [1, 0, { method: 'cash' }, null, 2, 260], [2, 0, { method: 'credit', installments: 1 }, null, 0, 200], [3, 6, { method: 'cash' }, null, 0, 170], [4, 1, { method: 'credit', installments: 2 }, null, 0, 150],
    [0, 3, { method: 'cash' }, null, 1, 120], [0, 7, { method: 'cash' }, null, 0, 45], [0, 1, { method: 'credit', installments: 3 }, null, 0, 22], [0, 0, { method: 'credit', installments: 2 }, null, 0, 8]];
  for (const [wi, pi, terms, dec, steps, m] of live) await soft('live', async () => { minsAgo(m); const id = await place(W[wi], P[pi], terms, m === 45 ? 'لو سمحتوا قبل الساعة 4' : null, 5); if (dec) await decide(W[wi], id, dec); for (let i = 0; i < steps; i++) await adv(W[wi], id); });
  await soft('license', () => M('pharmacy').updateMany({}, { $set: { 'license.status': 'approved', licenseStatus: 'approved' } }));
  // What the admin finds waiting: new medicines to add, and the day's delivery trips.
  await soft('launch text', () => M('platformSetting').updateOne({ key: 'pharmacistLaunch' }, { $set: { 'value.message': 'استقبال الطلبات متاح الآن.' } }));
  const makers = await M('manufacturer').find().limit(3).lean();
  for (const [i, n] of ['شراب سعال أطفال 120 مل', 'كريم مرطب يوريا 10%', 'فيتامين B12 حقن'].entries()) await soft('catalog request', () => M('catalogRequest').create({ warehouseId: W[i].id, nameAr: n, manufacturerAr: makers[i].nameAr, manufacturerId: makers[i]._id, priceUsd: [1.4, 2.1, 0.9][i], requestedBy: W[i].owner._id }));
  const today = new Date(START).toISOString().slice(0, 10);
  for (const [i, [region, driver, stops]] of [['وسط اللاذقية', 'أبو سليمان', [0, 1, 5, 8]], ['جبلة', 'أبو يزن', [3, 10]], ['ريف الشمال', 'أبو سليمان', [4, 7]]].entries()) await soft('trip', async () => {
    const T = '/admin/distribution/trips'; let { trip } = await call(admin, T, 'POST', { region, driverName: driver, driverPhone: '', serviceDate: today, pharmacyIds: stops.map((n) => P[n].id) });
    if (i === 2) return; trip = (await call(admin, `${T}/${trip._id}/start`, 'POST', { revision: trip.revision })).trip;
    for (const stop of trip.stops.slice(0, 2)) trip = (await call(admin, `${T}/${trip._id}/stops/${stop._id}`, 'PATCH', { revision: trip.revision, status: 'delivered', note: '' })).trip;
    if (i) await call(admin, `${T}/${trip._id}/complete`, 'POST', { revision: trip.revision });
  });
  setClock(START);
  await soft('reminders', () => require(B + 'src/services/paymentTerms.service').sendDueReminders(new Date()));
  for (const a of await Account.find()) if (!(await require(B + 'src/services/ledger.service').verifyAccount(a.id)).ok) log('LEDGER MISMATCH', a.id);
  const out = { rules: Object.fromEntries(W.map((w) => [w.id, { allowsCredit: w.doc.allowsCredit, max: w.doc.creditMaxInstallments, loyalty: w.doc.loyalty?.enabled ? w.doc.loyalty.tiers.map((t) => [t.minSyp, t.discountSyp]) : [] }])), users: { admin: token(admin), owner: token(W[0].owner), accountant: token(W[0].acc), pharmacy: token(P[0].user), rep: token(await M('user').findById(reps[0].userId)) }, warehouseId: W[0].id, phones: { pharmacy: P[0].user.phone }, password: PASS };
  fs.writeFileSync(OUT + '/ready.json', JSON.stringify(out));
  log('orders by status', await Order.aggregate([{ $group: { _id: '$status', n: { $sum: 1 } } }]));
  for (const w of W) log(w.doc.nameEn, 'debt', await Promise.all(P.map((p) => bal(w, p))));
  const db = require(B + 'node_modules/mongoose').connection.db; let snap;
  require('http').createServer(async (q, r) => { try {
    const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name).filter((n) => !n.startsWith('system.'));
    if (q.url === '/snap') { snap = {}; for (const n of names) snap[n] = await db.collection(n).find().toArray(); }
    if (q.url === '/restore') for (const n of names) { await db.collection(n).deleteMany({}); if (snap[n]?.length) await db.collection(n).insertMany(snap[n]); }
    r.end('ok'); } catch (e) { r.statusCode = 500; r.end(e.message); } }).listen(4201, '127.0.0.1');
  log('READY', await M('payment').countDocuments(), 'payments');
})().catch((e) => { console.error('FATAL', e); process.exit(1); });
