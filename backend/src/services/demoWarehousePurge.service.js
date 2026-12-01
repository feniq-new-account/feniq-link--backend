'use strict';
// Deletes the known demo/pilot warehouses and everything scoped to them, so
// real ordering starts with the first real warehouse on a clean page (owner's
// call, 2026-11-17: every warehouse in the system today is a demo; Asfoura is
// the first real one).
//
// What goes: each demo warehouse, its own logins (owner/members, its reps),
// and every record that names it - products, offers, orders and their items,
// returns, payments, the pharmacy<->warehouse ledger accounts with their
// entries, credits, loyalty, discount codes, complaints, reviews, imports,
// collection/remittance records, audits - plus the pharmacists' notifications
// about those orders.
//
// What NEVER goes: pharmacy accounts (users with role 'pharmacy' and their
// Pharmacy profiles), admin accounts, drivers and delivery trips (admin-level,
// not tied to a warehouse), the global catalog, and the financial audit log
// (kept as the trail, with one 'maintenance.demo_purge' row per warehouse).
//
// Two scopes:
// - 'demo' (default): only the three pilot phones qualify - a real warehouse
//   can never be selected.
// - 'all' (owner's call, 2026-12-01: "start a clean page with real products,
//   delete every warehouse, product and order, then add warehouses again"):
//   every warehouse in the system, every warehouse/rep login (also ones no
//   longer linked to a warehouse), and so every product, offer and order.
//   Owner, same day: the drivers were tests too, so 'all' also deletes every
//   driver login and every distribution trip (with its events and live
//   location). Pharmacy and admin accounts and the global catalog still stay.
//   It has its own, longer confirmation phrase.
// The write needs the exact plan the admin previewed (planToken, which
// includes the scope) and a typed confirmation, and runs in one transaction:
// all or nothing.
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');
const User = require('../models/user.model');
const Warehouse = require('../models/warehouse.model');
const { ApiError } = require('../utils/ApiError');
const { runInTransaction } = require('../utils/transaction');
const financialAudit = require('./financialAudit.service');

// The demo warehouses' owner logins (same list as the maintenance preview).
const PILOT_PHONES = Object.freeze(['0930000101', '0930000102', '0930000103']);
const CONFIRM_PHRASE = 'احذف المستودعات التجريبية';
const CONFIRM_PHRASE_ALL = 'احذف كل المستودعات والأصناف والطلبات';
const SCOPES = Object.freeze({ demo: CONFIRM_PHRASE, all: CONFIRM_PHRASE_ALL });
// The login roles each scope may delete. Never 'pharmacy' or 'admin'.
const LOGIN_ROLES = Object.freeze({ demo: ['warehouse', 'rep'], all: ['warehouse', 'rep', 'driver'] });

function normaliseScope(scope) {
  if (scope === undefined || scope === null || scope === '') return 'demo';
  if (typeof scope !== 'string' || !Object.prototype.hasOwnProperty.call(SCOPES, scope)) {
    throw ApiError.badRequest('Unknown purge scope.', undefined, 'DEMO_PURGE_SCOPE_INVALID');
  }
  return scope;
}

// Big catalogue/import/notification tables with no money in them: deleted in
// batches BEFORE the money transaction (a demo catalogue can run to tens of
// thousands of rows - too much for one transaction's time and cache limits).
const BULK_FIRST = new Set(['Product', 'ImportBatchRow', 'ImportBatch', 'ImportColumnMapping',
  'WarehouseProductAlias', 'OrderRoutingLog', 'CatalogRequest']);
const BULK_BATCH = 2000;

// Models that must never be swept even if they carry a warehouseId-like path.
const NEVER_SWEEP = new Set(['User', 'Pharmacy', 'FinancialAuditLog', 'Warehouse']);

let modelsLoaded = false;
function loadAllModels() {
  if (modelsLoaded) return;
  const dir = path.join(__dirname, '..', 'models');
  for (const file of fs.readdirSync(dir)) {
    if (file.endsWith('.model.js')) require(path.join(dir, file));
  }
  modelsLoaded = true;
}

// Index builds must not start inside the transaction (they contend with it).
async function initAllModels() {
  loadAllModels();
  await Promise.all(mongoose.modelNames().map((name) => mongoose.model(name).init()));
}

// Every registered model with a warehouseId path, sorted for a stable plan.
function warehouseScopedModels() {
  loadAllModels();
  return mongoose.modelNames()
    .filter((name) => !NEVER_SWEEP.has(name))
    .map((name) => mongoose.model(name))
    .filter((model) => model.schema.path('warehouseId'))
    .sort((a, b) => a.modelName.localeCompare(b.modelName));
}

function optionalModel(name) {
  loadAllModels();
  return mongoose.modelNames().includes(name) ? mongoose.model(name) : null;
}

async function findDemoWarehouses(session = null, scope = 'demo') {
  if (scope === 'all') {
    return Warehouse.find({}).select('_id userId memberUserIds nameAr nameEn city')
      .sort({ _id: 1 }).session(session).lean();
  }
  const owners = await User.find({ phone: { $in: PILOT_PHONES }, role: 'warehouse' })
    .select('_id phone').session(session).lean();
  const warehouses = await Warehouse.find({ userId: { $in: owners.map((u) => u._id) } })
    .select('_id userId memberUserIds nameAr nameEn city').session(session).lean();
  return warehouses;
}

// The logins that belong only to these warehouses: the owner, its members and
// its reps - and only with a warehouse or rep role. A pharmacy or admin user
// can never end up here, whatever the data says.
async function warehouseLogins(warehouses, session = null, scope = 'demo') {
  const ids = new Set();
  if (scope === 'all') {
    // Every warehouse and rep login, including leftovers no warehouse names.
    const all = await User.find({ role: { $in: LOGIN_ROLES.all } }).select('_id').session(session).lean();
    for (const u of all) ids.add(String(u._id));
  }
  for (const w of warehouses) {
    ids.add(String(w.userId));
    for (const m of w.memberUserIds || []) ids.add(String(m));
  }
  const Rep = optionalModel('Rep');
  if (Rep) {
    const reps = await Rep.find({ warehouseId: { $in: warehouses.map((w) => w._id) } })
      .select('userId').session(session).lean();
    for (const r of reps) if (r.userId) ids.add(String(r.userId));
  }
  if (ids.size === 0) return [];
  return User.find({ _id: { $in: [...ids] }, role: { $in: LOGIN_ROLES[scope] } })
    .select('_id name phone role warehouseRole').sort({ _id: 1 }).session(session).lean();
}

// Everything the purge would delete, as { label, model, filter } steps.
async function buildSteps(warehouses, logins, session = null, scope = 'demo') {
  const warehouseIds = warehouses.map((w) => w._id);
  const inWarehouses = { warehouseId: { $in: warehouseIds } };
  const steps = [];

  const Order = mongoose.model('Order');
  const orderIds = (await Order.find(inWarehouses).select('_id').session(session).lean()).map((o) => o._id);
  const LedgerAccount = optionalModel('LedgerAccount');
  const accountIds = LedgerAccount
    ? (await LedgerAccount.find(inWarehouses).select('_id').session(session).lean()).map((a) => a._id)
    : [];
  const DiscountCode = optionalModel('DiscountCode');
  const codeIds = DiscountCode
    ? (await DiscountCode.find(inWarehouses).select('_id').session(session).lean()).map((c) => c._id)
    : [];

  // Records hanging off orders, ledger accounts and the warehouses' own codes
  // that do not carry a warehouseId themselves.
  const OrderItem = optionalModel('OrderItem');
  if (OrderItem) steps.push({ label: 'OrderItem', model: OrderItem, filter: { orderId: { $in: orderIds } } });
  const Notification = optionalModel('Notification');
  if (Notification) {
    steps.push({ label: 'Notification', bulk: true, model: Notification, filter: { $or: [
      { relatedOrderId: { $in: orderIds } }, { relatedWarehouseId: { $in: warehouseIds } },
      { userId: { $in: logins.map((u) => u._id) } },
    ] } });
  }
  const LedgerEntry = optionalModel('LedgerEntry');
  if (LedgerEntry) {
    // Only entries the warehouseId sweep below would miss (no double count).
    steps.push({ label: 'LedgerEntry (by account)', model: LedgerEntry,
      filter: { accountId: { $in: accountIds }, warehouseId: { $nin: warehouseIds } } });
  }
  // A complaint about one of these orders that names no warehouse.
  const Complaint = optionalModel('Complaint');
  if (Complaint) {
    steps.push({ label: 'Complaint (by order)', model: Complaint,
      filter: { relatedOrderId: { $in: orderIds }, warehouseId: { $nin: warehouseIds } } });
  }
  const Usage = optionalModel('DiscountCodePharmacyUsage');
  if (Usage) steps.push({ label: 'DiscountCodePharmacyUsage', model: Usage, filter: { codeId: { $in: codeIds } } });

  // 'all': the distribution trips were tests too (no money in them).
  if (scope === 'all') {
    for (const name of ['DistributionLiveLocation', 'DistributionTripEvent', 'DistributionTrip']) {
      const model = optionalModel(name);
      if (model) steps.push({ label: name, model, filter: {} });
    }
  }
  for (const model of warehouseScopedModels()) {
    steps.push({ label: model.modelName, model, filter: inWarehouses, bulk: BULK_FIRST.has(model.modelName) });
  }
  return steps;
}

function planToken(summary) {
  return crypto.createHash('sha256').update(JSON.stringify(summary)).digest('hex').slice(0, 16);
}

// The money these warehouses still carry, in whole lira: what the pharmacies
// owe them (and are owed), store credit, cash Feniq holds for them, and
// transfers not yet confirmed. Shown in the preview, part of the plan, and
// written to the audit row - so the trail keeps the amounts, not only counts
// (MONEY_FLOW.md section 2 exception for the pre-launch clean page).
async function sumField(name, filter, field, session) {
  const model = optionalModel(name);
  if (!model) return { total: 0, count: 0 };
  const rows = await model.aggregate([{ $match: filter },
    { $group: { _id: null, total: { $sum: '$' + field }, count: { $sum: 1 } } }]).session(session);
  return rows.length ? { total: rows[0].total, count: rows[0].count } : { total: 0, count: 0 };
}

async function moneyAtStake(warehouseIds, session = null) {
  const money = { receivableSyp: 0, payableSyp: 0, nonZeroAccounts: 0, pharmacyCreditSyp: 0, loyaltySyp: 0,
    openCustodySyp: 0, openCustodyCount: 0, pendingRemittanceSyp: 0, pendingRemittanceCount: 0 };
  if (warehouseIds.length === 0) return { money, accounts: [] };
  const match = { warehouseId: { $in: warehouseIds } };
  const LedgerAccount = optionalModel('LedgerAccount');
  const accounts = LedgerAccount
    ? await LedgerAccount.find({ ...match, 'balanceCache.syp': { $ne: 0 } })
      .select('_id pharmacyId warehouseId balanceCache.syp').sort({ _id: 1 }).session(session).lean()
    : [];
  for (const a of accounts) {
    const syp = a.balanceCache.syp;
    if (syp > 0) money.receivableSyp += syp; else money.payableSyp += -syp;
  }
  money.nonZeroAccounts = accounts.length;
  money.pharmacyCreditSyp = (await sumField('PharmacyCredit', match, 'balanceSyp', session)).total;
  money.loyaltySyp = (await sumField('PharmacyCredit', match, 'loyaltyBalanceSyp', session)).total;
  const custody = await sumField('FeniqCashCustody',
    { ...match, status: { $in: ['awaiting_reconciliation', 'remittance_pending'] } }, 'grossHeldSyp', session);
  money.openCustodySyp = custody.total; money.openCustodyCount = custody.count;
  const remit = await sumField('FeniqRemittance', { ...match, status: 'pending' }, 'amountSyp', session);
  money.pendingRemittanceSyp = remit.total; money.pendingRemittanceCount = remit.count;
  return { money, accounts: accounts.map((a) => ({ accountId: String(a._id), pharmacyId: String(a.pharmacyId),
    warehouseId: String(a.warehouseId), syp: a.balanceCache.syp })) };
}

async function plan(session = null, scope = 'demo') {
  const warehouses = await findDemoWarehouses(session, scope);
  const logins = await warehouseLogins(warehouses, session, scope);
  const steps = warehouses.length || logins.length ? await buildSteps(warehouses, logins, session, scope) : [];
  const counts = {};
  for (const step of steps) {
    const n = await step.model.countDocuments(step.filter).session(session);
    if (n > 0) counts[step.label] = (counts[step.label] || 0) + n;
  }
  const summary = {
    scope,
    warehouses: warehouses.map((w) => ({ id: String(w._id), nameAr: w.nameAr, nameEn: w.nameEn, city: w.city })),
    logins: logins.map((u) => ({ id: String(u._id), name: u.name, phone: u.phone, role: u.role })),
    counts,
  };
  const { money, accounts } = await moneyAtStake(warehouses.map((w) => w._id), session);
  summary.money = money;
  const bulkLabels = new Set(steps.filter((st) => st.bulk).map((st) => st.label));
  const moneyCounts = Object.fromEntries(Object.entries(counts).filter(([label]) => !bulkLabels.has(label)));
  return { summary, steps, warehouses, logins, moneyCounts, accounts };
}

// Read-only: what would be deleted, and the token the delete must echo.
async function previewDemoPurge({ scope } = {}) {
  const chosen = normaliseScope(scope);
  const { summary } = await plan(null, chosen);
  const pharmacyAccounts = await User.countDocuments({ role: 'pharmacy' });
  return { ...summary, pharmacyAccountsKept: pharmacyAccounts, planToken: planToken(summary),
    confirmPhrase: SCOPES[chosen] };
}

async function deleteInBatches(model, filter) {
  let total = 0;
  for (;;) {
    const ids = (await model.find(filter).select('_id').limit(BULK_BATCH).lean()).map((d) => d._id);
    if (ids.length === 0) return total;
    total += (await model.deleteMany({ _id: { $in: ids } })).deletedCount;
  }
}

// Admin discount codes (warehouseId null) are not deleted, but the demo
// orders that used them are: give each use back, exactly as a cancellation
// does, or a real pharmacist could be locked out of a code for good.
async function releaseAdminCodeUses(warehouseIds, session) {
  const Order = mongoose.model('Order');
  const orders = await Order.find({ warehouseId: { $in: warehouseIds },
    'discountCode.codeId': { $ne: null }, 'discountCode.releasedAt': null })
    .select('_id pharmacyId discountCode').session(session);
  const discountCodes = require('./discountCode.service');
  let released = 0;
  for (const order of orders) {
    if (await discountCodes.releaseUse(order, 'cancelled', session)) released += 1;
  }
  return released;
}

// The warehouses rated pharmacies; once those reviews go, each pharmacy's
// average and count are recomputed from the reviews that remain.
async function recomputePharmacyRatings(pharmacyIds, session) {
  const Review = optionalModel('Review');
  const Pharmacy = optionalModel('Pharmacy');
  if (!Review || !Pharmacy || pharmacyIds.length === 0) return;
  const rows = await Review.aggregate([
    { $match: { pharmacyId: { $in: pharmacyIds }, reviewerType: 'warehouse' } },
    { $group: { _id: '$pharmacyId', avg: { $avg: '$rating' }, count: { $sum: 1 } } },
  ]).session(session);
  const byId = new Map(rows.map((r) => [String(r._id), r]));
  for (const id of pharmacyIds) {
    const row = byId.get(String(id));
    await Pharmacy.updateOne({ _id: id }, { $set: { averageRating: row ? row.avg : 0, reviewsCount: row ? row.count : 0 } }, { session });
  }
}

async function executeDemoPurge(actorId, { planToken: token, confirm, scope } = {}) {
  const chosen = normaliseScope(scope);
  if (confirm !== SCOPES[chosen]) {
    throw ApiError.badRequest('Type the confirmation phrase exactly.', undefined, 'DEMO_PURGE_CONFIRM_REQUIRED');
  }
  if (typeof token !== 'string' || !token) {
    throw ApiError.badRequest('Preview first, then confirm that plan.', undefined, 'DEMO_PURGE_PLAN_REQUIRED');
  }
  await initAllModels();
  const first = await plan(null, chosen);
  if (planToken(first.summary) !== token) {
    throw ApiError.conflict('The data changed since the preview. Preview again.', 'DEMO_PURGE_PLAN_CHANGED');
  }
  if (first.warehouses.length === 0 && first.logins.length === 0) return { deleted: {}, warehouses: [], logins: [], pharmacyAccountsKept: await User.countDocuments({ role: 'pharmacy' }), pharmacyAccountsUnchanged: true };

  // Stop the demo warehouses first, so nothing new lands on them while they
  // are being deleted: hidden from pharmacies, and their logins blocked and
  // signed out. A change that slipped in since the preview fails the plan
  // check inside the transaction and the admin previews again.
  const warehouseIds = first.warehouses.map((w) => w._id);
  const loginIds = first.logins.map((u) => u._id);
  await Warehouse.updateMany({ _id: { $in: warehouseIds } }, { $set: { isActive: false } });
  await User.updateMany({ _id: { $in: loginIds }, role: { $in: LOGIN_ROLES[chosen] } },
    { $set: { status: 'blocked' }, $inc: { tokenVersion: 1 } });

  const pharmacyUsersBefore = await User.countDocuments({ role: 'pharmacy' });
  // The big catalogue/notification tables first, outside the transaction:
  // no money in them, and the warehouses still exist if anything after this
  // fails, so a re-run finds and finishes the rest.
  // Admin banners (no warehouse) that point at a product about to go keep
  // their picture but lose the dead link. Before the bulk step, which
  // deletes the products.
  let bannersUnlinked = 0;
  const Banner = optionalModel('Banner');
  if (Banner && warehouseIds.length) {
    const productIds = await mongoose.model('Product').distinct('_id', { warehouseId: { $in: warehouseIds } });
    if (productIds.length) {
      bannersUnlinked = (await Banner.updateMany({ warehouseId: { $nin: warehouseIds }, productId: { $in: productIds } },
        { $set: { productId: null } })).modifiedCount;
    }
  }
  const bulkDeleted = {};
  for (const step of first.steps) {
    if (!step.bulk) continue;
    const n = await deleteInBatches(step.model, step.filter);
    if (n) bulkDeleted[step.label] = (bulkDeleted[step.label] || 0) + n;
  }
  const Review = optionalModel('Review');
  const ratedPharmacyIds = Review
    ? await Review.distinct('pharmacyId', { warehouseId: { $in: warehouseIds }, reviewerType: 'warehouse' })
    : [];

  const result = await runInTransaction(async (session) => {
    const current = await plan(session, chosen);
    // The money side must be exactly what was previewed.
    // The money side, the warehouses and the logins must be exactly what was
    // previewed. The warehouses are already stopped at this point, so say so.
    if (JSON.stringify(current.moneyCounts) !== JSON.stringify(first.moneyCounts)
      || JSON.stringify(current.summary.warehouses) !== JSON.stringify(first.summary.warehouses)
      || JSON.stringify(current.summary.logins) !== JSON.stringify(first.summary.logins)
      || JSON.stringify(current.summary.money) !== JSON.stringify(first.summary.money)) {
      throw ApiError.conflict('The data changed during the delete. The warehouses are stopped - preview and run it again now.',
        'DEMO_PURGE_PLAN_CHANGED');
    }
    const releasedCodeUses = await releaseAdminCodeUses(warehouseIds, session);
    // Fresh on every attempt: a retried transaction must not add up twice.
    const deleted = { ...bulkDeleted };
    for (const step of current.steps) {
      if (step.bulk) continue;
      const { deletedCount } = await step.model.deleteMany(step.filter, { session });
      if (deletedCount) deleted[step.label] = (deleted[step.label] || 0) + deletedCount;
    }
    await recomputePharmacyRatings(ratedPharmacyIds, session);
    // A rep can drive a distribution trip: an open trip loses a deleted
    // driver login instead of pointing at nobody.
    const DistributionTrip = optionalModel('DistributionTrip');
    let tripsUnassigned = 0;
    if (DistributionTrip && loginIds.length) {
      tripsUnassigned = (await DistributionTrip.updateMany(
        { driverUserId: { $in: loginIds }, status: { $in: ['planned', 'in_progress'] } },
        { $set: { driverUserId: null } }, { session })).modifiedCount;
    }
    const RefreshToken = optionalModel('RefreshToken');
    if (RefreshToken && loginIds.length) await RefreshToken.deleteMany({ userId: { $in: loginIds } }, { session });
    // Belt and braces: the login list is role-filtered already.
    const users = await User.deleteMany({ _id: { $in: loginIds }, role: { $in: LOGIN_ROLES[chosen] } }, { session });
    deleted.User = users.deletedCount;
    const warehouseDocs = await Warehouse.deleteMany({ _id: { $in: warehouseIds } }, { session });
    deleted.Warehouse = warehouseDocs.deletedCount;
    for (const w of current.warehouses) {
      await financialAudit.record({
        action: chosen === 'all' ? 'maintenance.all_warehouses_purge' : 'maintenance.demo_purge', actorId, actorRole: 'admin',
        entityType: 'Warehouse', entityId: w._id,
        before: { nameAr: w.nameAr, nameEn: w.nameEn, city: w.city,
          // The money that went with it: its non-zero ledger accounts.
          nonZeroAccounts: first.accounts.filter((a) => a.warehouseId === String(w._id)) },
        // The counts are for the whole purge (all demo warehouses together).
        after: { scope: chosen, purgeTotals: first.summary.counts, moneyTotals: first.summary.money,
          warehousesInPurge: current.warehouses.length,
          loginsDeleted: first.summary.logins.length, adminCodeUsesReleased: releasedCodeUses },
      }, session);
    }
    return { scope: chosen, deleted, releasedCodeUses, bannersUnlinked, tripsUnassigned,
      money: first.summary.money, warehouses: first.summary.warehouses, logins: first.summary.logins };
  });

  // Never part of it - checked after the commit as well.
  const pharmacyUsersAfter = await User.countDocuments({ role: 'pharmacy' });
  return { ...result, pharmacyAccountsKept: pharmacyUsersAfter, pharmacyAccountsUnchanged: pharmacyUsersAfter === pharmacyUsersBefore };
}

module.exports = { previewDemoPurge, executeDemoPurge, PILOT_PHONES, CONFIRM_PHRASE, CONFIRM_PHRASE_ALL };
