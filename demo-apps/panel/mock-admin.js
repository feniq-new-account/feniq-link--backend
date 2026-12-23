// The admin side of the demo layer. The recorded lists become small stores in
// memory: reads filter them, buttons and switches change them. Nothing is kept
// after the page closes and nothing leaves it.
const copy = (x) => JSON.parse(JSON.stringify(x));
const now = () => new Date().toISOString();
const newId = () => Array.from({ length: 24 }, () => Math.floor(Math.random() * 16).toString(16)).join('');

export function adminMock(FX) {
  const idOf = (r) => r.user?.id || r.id || r._id;
  // Every row of a list seen under any filter, once, newest id first.
  const pool = (path, name) => {
    const seen = new Map();
    for (const k of Object.keys(FX)) if (k.split('?')[0] === path) for (const r of FX[k][name] || []) if (!seen.has(idOf(r))) seen.set(idOf(r), copy(r));
    return [...seen.values()];
  };
  const byNew = (a, b) => (idOf(a) < idOf(b) ? 1 : -1);
  const S = {
    accounts: pool('/admin/accounts', 'accounts').sort(byNew), offers: pool('/admin/offers/all', 'offers').sort(byNew),
    banners: pool('/admin/banners', 'banners').sort(byNew), ads: pool('/admin/advertisements', 'advertisements').sort(byNew),
    requests: pool('/admin/catalog/requests', 'requests').sort(byNew), complaints: pool('/admin/complaints', 'complaints').sort(byNew),
    trips: pool('/admin/distribution/trips', 'trips').sort(byNew), products: pool('/admin/products', 'products'),
    catalog: pool('/admin/catalog', 'items'), makers: pool('/admin/manufacturers', 'manufacturers'),
    categories: pool('/admin/categories', 'categories'), places: pool('/admin/visit-verification/pharmacies', 'pharmacies'),
    codes: pool('/admin/discount-codes', 'discountCodes').sort(byNew), history: [], events: [],
  };
  let productCount = FX['/admin/products/count']?.count || S.products.length;
  const one = (key) => FX[key];
  Object.assign(one('/admin/pilot-notice').configuration, { textAr: 'أهلاً بكم في فينيق. الانطلاقة 1/1/2027', textEn: 'Welcome to Feniq. Launch: 1 January 2027' });
  const count = (rows, status, names) => Object.fromEntries(['all', ...names].map((n) => [n, n === 'all' ? rows.length : rows.filter((r) => status(r) === n).length]));
  const inReview = (o) => o.status === 'pending' || Boolean(o.pendingUpdate);
  const offerIs = (o, f) => {
    if (f === 'all') return true; if (f === 'review') return inReview(o); if (f === 'permanent') return o.isPermanent === true;
    if (o.status !== 'approved') return false; const t = Date.now(), a = Date.parse(o.startDate), z = o.endDate ? Date.parse(o.endDate) : Infinity;
    return f === 'upcoming' ? a > t : f === 'active' ? a <= t && z >= t : f === 'expired' ? z < t : true;
  };
  const page = (rows, q, name, more = {}) => {
    const term = (q.get('search') || q.get('q') || '').trim().toLowerCase(); const limit = Number(q.get('limit')) || 200;
    const list = term ? rows.filter((r) => JSON.stringify(r).toLowerCase().includes(term)) : rows;
    const start = q.get('after') ? list.findIndex((r) => idOf(r) === q.get('after')) + 1 : 0; const part = list.slice(start, start + limit); const hasMore = start + limit < list.length;
    return { success: true, [name]: copy(part), pagination: { hasMore, nextCursor: hasMore ? idOf(part.at(-1)) : null }, ...more };
  };
  const has = (q, key) => (q.get(key) && q.get(key) !== 'all' ? q.get(key) : null);
  const overview = () => {
    const o = copy(one('/admin/distribution/overview').overview); o.asOf = now();
    for (const s of ['planned', 'in_progress', 'completed', 'cancelled']) o.statuses[s] = S.trips.filter((t) => t.status === s).length;
    const old = new Map(o.activeTrips.map((t) => [t.id, t])); const live = S.trips.filter((t) => t.status === 'in_progress');
    o.activeTrips = live.map((t) => ({ gpsState: 'unavailable', gpsMeasuredAt: null, ...old.get(t._id), id: t._id, region: t.region, driverName: t.driverName, driverAssigned: Boolean(t.driverUserId), totalStops: t.stops.length, pendingStops: t.stops.filter((s) => s.status === 'pending').length }));
    o.pendingStops = o.activeTrips.reduce((n, t) => n + t.pendingStops, 0); return { success: true, overview: o };
  };

  function read(path, q) {
    const st = has(q, 'status');
    if (path === '/admin/accounts') {
      const rows = S.accounts.filter((a) => !has(q, 'role') || a.user.role === q.get('role'));
      return page(rows.filter((a) => !st || a.user.status === st), q, 'accounts', { counts: count(rows, (a) => a.user.status, ['pending', 'active', 'blocked']) });
    }
    if (path === '/admin/pending-accounts') return { success: true, accounts: copy(S.accounts.filter((a) => a.user.status === 'pending')) };
    if (path === '/admin/offers') return { success: true, offers: copy(S.offers.filter(inReview)) };
    if (path === '/admin/offers/all') return page(S.offers.filter((o) => offerIs(o, q.get('status') || 'all')), q, 'offers', { reviewCount: S.offers.filter(inReview).length });
    if (path === '/admin/banners') return page(S.banners.filter((b) => !st || b.status === st), q, 'banners');
    if (path === '/admin/advertisements') { const rows = S.ads.filter((b) => !st || b.status === st); return page(rows, q, 'advertisements', { totalCount: rows.length }); }
    if (path === '/admin/catalog/requests') return page(S.requests.filter((r) => !st || r.status === st), q, 'requests');
    if (path === '/admin/complaints') return page(S.complaints.filter((c) => !st || c.status === st), q, 'complaints', { counts: count(S.complaints, (c) => c.status, ['pending', 'in_review', 'resolved', 'closed']) });
    let m = path.match(/^\/admin\/complaints\/([0-9a-f]{24})$/); if (m) return one(path) ? copy(one(path)) : null;
    if (path === '/admin/distribution/trips') return page(S.trips.filter((t) => !st || t.status === st), q, 'trips');
    if (path === '/admin/distribution/overview') return overview();
    if (path === '/admin/products/count') return { success: true, count: productCount };
    if (path === '/admin/products') return page(S.products.filter((p) => (!q.get('warehouseId') || p.warehouseId === q.get('warehouseId')) && (!q.get('categoryId') || p.categoryId === q.get('categoryId')) && (!q.get('manufacturer') || [p.manufacturerAr, p.manufacturerEn].includes(q.get('manufacturer')))), q, 'products');
    if (path === '/admin/catalog') return page(S.catalog.filter((p) => (!q.get('categoryId') || p.categoryId === q.get('categoryId')) && (!q.get('manufacturer') || [p.manufacturerAr, p.manufacturerEn].includes(q.get('manufacturer'))) && (!has(q, 'image') || (q.get('image') === 'present' ? p.imageUrl : q.get('image') === 'missing' && !p.imageUrl))), q, 'items');
    if (path === '/admin/manufacturers') return page(S.makers, q, 'manufacturers');
    if (path === '/admin/categories' || path === '/categories') return { success: true, categories: copy(S.categories) };
    if (path === '/admin/visit-verification/pharmacies') return page(S.places.filter((p) => !has(q, 'approval') || p.approval === q.get('approval')), q, 'pharmacies');
    if (path === '/admin/discount-codes') { const v = q.get('view'); return page(S.codes.filter((c) => (v === 'review' ? c.status === 'pending' || c.pendingUpdate : v === 'admin' ? c.ownerRole === 'admin' : true)), q, 'discountCodes', { reviewCount: S.codes.filter((c) => c.status === 'pending' || c.pendingUpdate).length }); }
    if (path === '/admin/exchange-rate/history') return page(S.history, q, 'history');
    if (path === '/admin/feature-control/audit') return { success: true, events: copy(S.events) };
    if (path === '/admin/registration') return { ...copy(one(path)), pendingPharmacies: S.accounts.filter((a) => a.user.status === 'pending').length };
    return null;
  }

  const ok = (x = {}) => ({ success: true, ...copy(x) });
  const find = (rows, id) => rows.find((r) => idOf(r) === id);
  const drop = (name, id) => { S[name] = S[name].filter((r) => idOf(r) !== id); return ok(); };
  const config = (key, body, extra = {}) => { const c = one(key).configuration; const { revision, ...rest } = body; Object.assign(c, rest, extra, { revision: (c.revision || 0) + 1 }); return ok({ configuration: c }); };
  const rate = (usdToSyp, manual) => {
    const r = one('/admin/exchange-rate').exchangeRate; S.history.unshift({ id: newId(), usdToSyp, previousUsdToSyp: r.usdToSyp, source: manual ? 'manual' : 'api', effectiveFrom: now() });
    Object.assign(r, { usdToSyp, source: manual ? 'manual' : 'api', manualOverride: manual, lastUpdated: now() }); if (one('/exchange-rate')) one('/exchange-rate').usdToSyp = usdToSyp; return ok({ exchangeRate: r });
  };

  function write(method, path, body) {
    const id = path.match(/[0-9a-f]{24}/)?.[0]; const act = path.split('/').pop(); const at = (p) => path.startsWith(p);
    if (path === '/admin/launch') return config(path, body);
    if (path === '/admin/pilot-notice') return config(path, body);
    if (path === '/admin/pilot-access') return config(path, body);
    if (path === '/admin/registration/approval') {
      one('/admin/registration').approvalRequired = body.required; let released = 0;
      if (!body.required) for (const a of S.accounts) if (a.user.status === 'pending') { a.user.status = 'active'; released += 1; }
      return ok({ approvalRequired: body.required, released });
    }
    if (path === '/admin/registration/min-score') { one('/admin/registration').minScore = body.minScore; return ok({ minScore: body.minScore }); }
    if (path === '/admin/feature-control') {
      const d = one(path); const before = copy(d.platform); d.platform = { revision: d.platform.revision + 1, features: { ...d.platform.features, ...body.features } };
      S.events.unshift({ _id: newId(), scope: 'platform', action: 'platform.features.updated', reason: body.reason, revision: d.platform.revision, before, after: d.platform, actorId: { name: 'إدارة فينيق' }, warehouseId: null, createdAt: now() });
      for (const k of Object.keys(FX)) if (/\/(entitlements|subscription)$/.test(k) && FX[k].features) for (const [f, on] of Object.entries(body.features)) if (f in FX[k].features) { FX[k].features[f] = on; if (FX[k].decisions?.[f]) Object.assign(FX[k].decisions[f], { allowed: on, reason: on ? 'promotion' : 'platform_disabled' }); }
      return ok({ platform: d.platform });
    }
    if (path === '/admin/exchange-rate') return rate(Number(body.usdToSyp), true);
    if (path === '/admin/exchange-rate/reset') return rate(126.5, false);
    if (path === '/admin/notifications') return ok({ recipientCount: S.accounts.filter((a) => a.user.status === 'active').length });
    if (path === '/admin/visit-verification') { const p = one(path).policy; Object.assign(p, body, { version: (p.version || 0) + 1 }); return ok({ policy: p }); }
    if (at('/admin/visit-verification/pharmacies/')) { const p = find(S.places, id); if (!p) return null; const { approval, latitude, longitude } = body; Object.assign(p, { approval: approval || p.approval, version: (p.version || 0) + 1, approvedAt: approval === 'approved' ? now() : p.approvedAt }); if (latitude != null) p.location = { type: 'Point', coordinates: [longitude, latitude] }; return ok({ pharmacy: p }); }
    if (at('/auth/admin/reset-password/')) return ok();
    if (at('/admin/accounts/')) { const a = find(S.accounts, id); if (!a) return null; if (act === 'reject') return drop('accounts', id); a.user.status = act === 'block' ? 'blocked' : 'active'; return ok(a); }
    if (path === '/admin/warehouses' && method === 'POST') {
      const user = { id: newId(), name: body.ownerName || body.name || body.nameAr, phone: body.phone, role: 'warehouse', status: 'active', lang: 'ar', createdAt: now() }; const w = { id: newId(), nameAr: body.nameAr, nameEn: body.nameEn, city: body.city, address: body.address, phone: body.phone, allowsCredit: false, isActive: true };
      S.accounts.unshift({ user, pharmacy: null, warehouse: w }); for (const k of Object.keys(FX)) if (k.startsWith('/admin/warehouses?')) FX[k].warehouses.push({ ...w, _id: w.id }); return ok({ user, warehouse: w });
    }
    if (at('/admin/offers/')) {
      const o = find(S.offers, id); if (!o) return null; if (method === 'DELETE') return drop('offers', id);
      if (act === 'reject') { if (o.pendingUpdate) { o.pendingUpdate = null; return ok({ offer: o }); } return drop('offers', id); }
      if (act === 'approve') { Object.assign(o, o.pendingUpdate || {}, { status: 'approved', pendingUpdate: null }); return ok({ offer: o }); } Object.assign(o, body); return ok({ offer: o });
    }
    for (const [p, name, key] of [['/admin/banners/', 'banners', 'banner'], ['/admin/advertisements/', 'ads', 'advertisement']]) if (at(p)) {
      const b = find(S[name], id); if (!b) return null; if (method === 'DELETE') return drop(name, id);
      if (act === 'approve') b.status = 'approved'; else if (act === 'reject') Object.assign(b, { status: 'rejected', rejectionNote: body.rejectionNote }); else Object.assign(b, body); return ok({ [key]: b });
    }
    if (at('/admin/catalog/requests/')) { const r = find(S.requests, id); if (!r) return null; Object.assign(r, { status: { approve: 'approved', merge: 'merged', reject: 'rejected' }[act], rejectReason: body.reason || null, resolvedAt: now() }); return ok({ request: r }); }
    if (at('/admin/catalog/')) { const c = find(S.catalog, id); if (!c) return null; if (act === 'image') c.imageUrl = null; else if (method === 'DELETE') c.isActive = false; else Object.assign(c, body); return ok({ item: c }); }
    if (at('/admin/products/')) { const p = find(S.products, id); if (!p) return null; if (method === 'DELETE') { productCount -= 1; return drop('products', id); } Object.assign(p, body); return ok({ product: p }); }
    for (const [p, name, key] of [['/admin/manufacturers/', 'makers', 'manufacturer'], ['/admin/categories/', 'categories', 'category']]) if (at(p) && !path.endsWith('/merge')) { const r = find(S[name], id); if (!r) return null; if (act === 'logo') r.logoUrl = null; else Object.assign(r, body); return ok({ [key]: r }); }
    if (at('/admin/complaints/')) {
      const row = find(S.complaints, id), d = one(`/admin/complaints/${id}`)?.complaint; if (!d) return null; const patch = { status: body.status || d.status, updatedAt: now(), ...(body.response ? { adminResponse: body.response, respondedAt: now() } : {}) };
      Object.assign(d, patch); if (row) Object.assign(row, patch); return ok({ complaint: d });
    }
    if (at('/admin/discount-codes/')) { const c = find(S.codes, id); if (!c) return null; const s = { approve: 'active', reject: 'rejected', stop: 'stopped' }[act]; if (!s) return null; Object.assign(c, { status: act === 'approve' ? 'approved' : s, displayStatus: s, pendingUpdate: null, rejectionNote: body.note || null }); return ok({ discountCode: c }); }
    if (path === '/admin/distribution/drivers') { const v = { userId: newId(), name: body.name, phone: body.phone, role: 'driver' }; one(path).drivers.push(v); return ok({ driver: v }); }
    if (path === '/admin/distribution/trips') {
      const stops = body.pharmacyIds.map((pid) => { const p = S.accounts.find((a) => a.pharmacy?.id === pid)?.pharmacy || {}; return { _id: newId(), pharmacyId: pid, pharmacyName: p.nameAr || 'صيدلية', address: p.address || '', status: 'pending', note: '', decidedAt: null }; });
      const trip = { _id: newId(), region: body.region, serviceDate: body.serviceDate, driverName: body.driverName, driverPhone: body.driverPhone || '', driverUserId: body.driverUserId || null, status: 'planned', routeCorridorMeters: 300, routePoints: [], revision: 0, stops, createdAt: now() }; S.trips.unshift(trip); return ok({ trip });
    }
    if (at('/admin/distribution/trips/')) {
      const t = find(S.trips, id); if (!t) return null; t.revision += 1;
      if (act === 'start') Object.assign(t, { status: 'in_progress', startedAt: now() }); else if (act === 'complete') Object.assign(t, { status: 'completed', endedAt: now() });
      else if (act === 'cancel') Object.assign(t, { status: 'cancelled', cancellationReason: body.reason, endedAt: now() }); else if (act === 'assign-driver') t.driverUserId = body.driverUserId;
      else if (path.includes('/stops/')) Object.assign(t.stops.find((s) => s._id === act), { status: body.status, note: body.note || '', decidedAt: now() }); else return null;
      return ok({ trip: t });
    }
    const w = path.match(/^\/admin\/warehouses\/([0-9a-f]{24})\/(subscription|members)$/);
    if (w && w[2] === 'members' && method === 'POST') { const v = { id: newId(), name: body.name, phone: body.phone, warehouseRole: body.warehouseRole, status: 'active', createdAt: now() }; one(path)?.members?.push(v); return ok({ member: v }); }
    if (w && w[2] === 'subscription') { const d = one(path); if (!d) return null; Object.assign(d.features, body.features || {}); d.configuration = { ...d.configuration, ...body, revision: (d.configuration?.revision || 0) + 1 }; return copy(d); }
    return null;
  }
  return { read, write };
}
