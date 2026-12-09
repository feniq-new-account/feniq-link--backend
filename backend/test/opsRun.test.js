'use strict';
// The owner's operations runner (scripts/ops/run.js, workflow ops.yml): the
// same services the admin panel calls, driven from GitHub Actions.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-ops-runner-tests-pad-pad-pad';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ExcelJS = require('exceljs');
const { startMemoryMongo, stopMemoryMongo, syncIndexes } = require('./helpers/mongo');

function stubModule(relativePath, exportsValue) {
  const resolved = require.resolve(path.join(__dirname, '..', 'src', relativePath));
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: exportsValue };
}
stubModule('realtime/index.js', { emitToWarehouse: () => {}, emitToAdmins: () => {}, emitToUser: () => {}, EVENTS: {} });
stubModule('services/notification.service.js', { sendToUser: async () => {}, sendToAll: async () => {} });
// No Cloudinary in tests: an upload returns a fake address and is recorded.
const uploads = [];
stubModule('services/upload.service.js', {
  uploadImage: async (buffer, folder) => {
    uploads.push({ size: buffer.length, folder });
    return `https://res.cloudinary.test/${folder}/logo-${uploads.length}.png`;
  },
  uploadMedia: async () => 'https://res.cloudinary.test/media',
  deleteImage: async () => {},
  deleteImageByUrl: async () => {},
  publicIdFromUrl: () => null,
});

const User = require('../src/models/user.model');
const Warehouse = require('../src/models/warehouse.model');
const Product = require('../src/models/product.model');
const ProductCatalog = require('../src/models/productCatalog.model');
const Manufacturer = require('../src/models/manufacturer.model');
const ExchangeRate = require('../src/models/exchangeRate.model');
const ops = require('../scripts/ops/run');

// Workbooks are read from inside the repository, like the committed data files.
const TMP_DIR = path.join(__dirname, '.ops-tmp');
const rel = (name) => path.relative(path.resolve(__dirname, '..', '..'), path.join(TMP_DIR, name));
async function writeXlsx(name, rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Sheet1');
  rows.forEach((row) => sheet.addRow(row));
  fs.mkdirSync(TMP_DIR, { recursive: true });
  await workbook.xlsx.writeFile(path.join(TMP_DIR, name));
  return rel(name);
}

test.before(async () => {
  await startMemoryMongo({ dbName: 'feniq-ops-runner' });
  await syncIndexes(Product, ProductCatalog, Manufacturer);
  await ExchangeRate.create({ _id: 'singleton', usdToSyp: 100, source: 'manual', manualOverride: true });
  await User.create([
    { name: 'Admin', phone: '0951111501', role: 'admin', status: 'active' },
    { name: 'Pharm', phone: '0931111501', role: 'pharmacy', status: 'active' },
  ]);
  const owner = await User.create({ name: 'Aljaded', phone: '0941111501', role: 'warehouse', status: 'active' });
  await Warehouse.create({ userId: owner._id, nameAr: 'مستودع الجديد', nameEn: 'Aljaded', address: 'r', city: 'Latakia',
    phone: '0941111501', isActive: true });
});
test.after(async () => {
  fs.rmSync(TMP_DIR, { recursive: true, force: true });
  await stopMemoryMongo();
});

test('an unknown task and files outside the repository or not xlsx are refused', async () => {
  await assert.rejects(ops.run({ task: 'drop-everything' }), /Unknown TASK/);
  assert.throws(() => ops.repoFile('../../etc/passwd.xlsx'), /inside the repository/);
  assert.throws(() => ops.repoFile('backend/package.json'), /\.xlsx/);
  assert.throws(() => ops.repoFile(''), /FILE is required/);
});

test('inputs come from the environment, scope defaulting to all', () => {
  const input = ops.readInput({ TASK: 'purge-preview', WAREHOUSE_PHONE: '0941111501' });
  assert.equal(input.scope, 'all');
  assert.equal(input.warehousePhone, '0941111501');
});

test('catalog import waits for new companies until they are confirmed', async () => {
  const file = await writeXlsx('catalog.xlsx', [['اسم الدواء', 'الشركة'], ['Rozana Shampoo 400', 'Rozana']]);
  const first = await ops.run({ task: 'catalog-import', file, confirmNewManufacturers: '' });
  assert.deepEqual(first.newManufacturersWaiting, [{ name: 'Rozana', rows: 1 }]);
  assert.equal(await Manufacturer.countDocuments(), 0);
  const second = await ops.run({ task: 'catalog-import', file, confirmNewManufacturers: 'Rozana' });
  assert.equal(second.added, 1);
  assert.deepEqual(second.newManufacturersWaiting, []);
});

test('warehouse import finds the warehouse by its owner phone and imports its prices', async () => {
  await assert.rejects(ops.run({ task: 'warehouse-import', file: 'x.xlsx', warehousePhone: '0999999999' }), /No warehouse/);
  const file = await writeXlsx('prices.xlsx', [['اسم الدواء', 'الشركة', 'السعر', 'العملة'], ['Rozana Shampoo 400', 'Rozana', 5, 'USD']]);
  const result = await ops.run({ task: 'warehouse-import', file, warehousePhone: '0941111501' });
  assert.equal(result.warehouse.nameEn, 'Aljaded');
  assert.equal(result.counts.errors, 0);
  assert.ok(result.counts.added + result.counts.review + result.counts.addedDisabled >= 1);
});

test('warehouse-hide-products hides only the listed products, keeps their prices, and reports names it does not sell', async () => {
  const owner = await User.create({ name: 'Hide', phone: '0941111599', role: 'warehouse', status: 'active' });
  const warehouse = await Warehouse.create({ userId: owner._id, nameAr: 'مستودع الإخفاء', nameEn: 'Hide', address: 'r',
    city: 'Latakia', phone: '0941111599', isActive: true });
  const prices = await writeXlsx('hide-prices.xlsx', [['اسم الدواء', 'الشركة', 'السعر', 'العملة'],
    ['كريم إخفاء أ', 'شركة الإخفاء', 100, 'ليرة'], ['كريم إخفاء ب', 'شركة الإخفاء', 200, 'ليرة']]);
  const catalogFile = await writeXlsx('hide-catalog.xlsx', [['اسم الصنف', 'الشركة'], ['كريم إخفاء أ', 'شركة الإخفاء'], ['كريم إخفاء ب', 'شركة الإخفاء']]);
  await ops.run({ task: 'catalog-import', file: catalogFile, confirmNewManufacturers: 'شركة الإخفاء' });
  await ops.run({ task: 'warehouse-import', file: prices, warehousePhone: '0941111599' });
  const visibleBefore = await Product.countDocuments({ warehouseId: warehouse._id, ...Product.VISIBLE_TO_PHARMACIES });

  const list = await writeXlsx('hide.xlsx', [['اسم الصنف', 'الشركة'], ['كريم اخفاء أ', 'شركة الاخفاء'], ['صنف مش عنده', 'شركة الإخفاء']]);
  const result = await ops.run({ task: 'warehouse-hide-products', file: list, warehousePhone: '0941111599' });
  assert.equal(result.hidden, 1);
  assert.deepEqual(result.notSold, ['صنف مش عنده | شركة الإخفاء']);
  assert.equal(result.visibleToPharmacies, visibleBefore - 1);
  const items = await ProductCatalog.find({ manufacturerAr: 'شركة الإخفاء' }).select('_id nameAr').lean();
  const byName = Object.fromEntries(items.map((i) => [i.nameAr, i._id]));
  const a = await Product.findOne({ warehouseId: warehouse._id, masterProductId: byName['كريم إخفاء أ'] }).lean();
  const b = await Product.findOne({ warehouseId: warehouse._id, masterProductId: byName['كريم إخفاء ب'] }).lean();
  assert.equal(a.hiddenByWarehouse, true);
  assert.equal(a.isActive, true);
  assert.equal(a.priceSyp, 100);
  assert.equal(b.hiddenByWarehouse, false);

  const again = await ops.run({ task: 'warehouse-hide-products', file: list, warehousePhone: '0941111599' });
  assert.equal(again.hidden, 0);
  assert.equal(again.alreadyHidden, 1);
  // The other tests count this file's warehouses.
  await Product.deleteMany({ warehouseId: warehouse._id });
  await Warehouse.deleteOne({ _id: warehouse._id });
  await User.deleteOne({ _id: owner._id });
});

test('warehouse logo: an image from the repository becomes the warehouse logo', async () => {
  await assert.rejects(ops.run({ task: 'warehouse-logo', file: 'data/aljaded/2-prices-import.xlsx', warehousePhone: '0941111501' }), /png, \.jpg or \.webp/);
  await assert.rejects(ops.run({ task: 'warehouse-logo', file: '../outside.png', warehousePhone: '0941111501' }), /inside the repository/);
  await assert.rejects(ops.run({ task: 'warehouse-logo', file: 'data/warehouse-logos/aljaded.png', warehousePhone: '0999999999' }), /No warehouse/);

  const result = await ops.run({ task: 'warehouse-logo', file: 'data/warehouse-logos/aljaded.png', warehousePhone: '0941111501' });
  assert.equal(result.warehouse.nameEn, 'Aljaded');
  assert.equal(uploads.at(-1).folder, 'warehouses');
  const warehouse = await Warehouse.findOne({ nameEn: 'Aljaded' }).lean();
  assert.equal(warehouse.logo, result.logo);

  // A file that only pretends to be an image is refused before any upload.
  fs.mkdirSync(TMP_DIR, { recursive: true });
  fs.writeFileSync(path.join(TMP_DIR, 'fake.png'), 'not an image at all');
  const before = uploads.length;
  await assert.rejects(ops.run({ task: 'warehouse-logo', file: rel('fake.png'), warehousePhone: '0941111501' }), /not a valid image/);
  assert.equal(uploads.length, before);
});

test('featured companies come first on the warehouse list, in order, and change the catalog revision', async () => {
  const productService = require('../src/services/product.service');
  const { getCatalogRevision } = require('../src/services/catalogRevision.service');
  const catalog = await writeXlsx('featured-catalog.xlsx', [['اسم الدواء', 'الشركة'],
    ['آراك شامبو', 'آراك'], ['سينا ماكس', 'ابن سينا'], ['ديدال حب', 'فارماسير']]);
  await ops.run({ task: 'catalog-import', file: catalog, confirmNewManufacturers: 'آراك,ابن سينا,فارماسير' });
  const prices = await writeXlsx('featured-prices.xlsx', [['اسم الدواء', 'الشركة', 'السعر', 'العملة'],
    ['آراك شامبو', 'آراك', 250, 'SYP'], ['سينا ماكس', 'ابن سينا', 72, 'SYP'], ['ديدال حب', 'فارماسير', 40, 'SYP']]);
  await ops.run({ task: 'warehouse-import', file: prices, warehousePhone: '0941111501' });
  const warehouse = await Warehouse.findOne({ nameEn: 'Aljaded' }).lean();
  const names = async () => (await productService.listManufacturersWithDiscountsForWarehouse(warehouse._id)).map((m) => m.manufacturerAr);

  // Untouched: Arabic names first, by name, then Latin ones (owner, 2026-12-02).
  const before = await names();
  assert.deepEqual(before, ['آراك', 'ابن سينا', 'فارماسير', 'Rozana']);
  const revisionBefore = (await getCatalogRevision(warehouse._id)).revision;

  await assert.rejects(ops.run({ task: 'warehouse-featured-manufacturers', warehousePhone: '0941111501', names: 'فارماسير,شركة ما بتبيعها' }), /Not companies of this warehouse/);
  const result = await ops.run({ task: 'warehouse-featured-manufacturers', warehousePhone: '0941111501', names: 'فارماسير، ابن سينا, rozana' });
  assert.deepEqual(result.featured, ['فارماسير', 'ابن سينا', 'Rozana']);
  assert.deepEqual(await names(), ['فارماسير', 'ابن سينا', 'Rozana', 'آراك']);
  assert.notEqual((await getCatalogRevision(warehouse._id)).revision, revisionBefore);

  // Empty clears it: back to plain name order and the same revision as before.
  await ops.run({ task: 'warehouse-featured-manufacturers', warehousePhone: '0941111501', names: '' });
  assert.deepEqual(await names(), before);
  assert.equal((await getCatalogRevision(warehouse._id)).revision, revisionBefore);
});

test('warehouse-create opens an active warehouse whose owner must change a password nobody saw', async () => {
  const out = await ops.run(ops.readInput({ TASK: 'warehouse-create', WAREHOUSE_PHONE: '0941111777',
    NAME_AR: 'مستودع النجاح', NAME_EN: 'Al-Najah', CONTACT_PHONE: '0941111779' }));
  assert.equal(out.created, true);
  assert.equal(out.warehouse.nameAr, 'مستودع النجاح');
  assert.equal(out.warehouse.city, 'Latakia');
  assert.doesNotMatch(JSON.stringify(out), /\$2[aby]\$/);
  const owner = await User.findOne({ phone: '0941111777' }).lean();
  assert.equal(owner.role, 'warehouse');
  assert.equal(owner.mustChangePassword, true);
  const warehouse = await Warehouse.findOne({ userId: owner._id }).lean();
  assert.equal(warehouse.isActive, true);
  assert.equal(warehouse.phone, '0941111779');
  // The same number twice is refused, like the admin form.
  await assert.rejects(ops.run(ops.readInput({ TASK: 'warehouse-create', WAREHOUSE_PHONE: '0941111777', NAME_AR: 'x' })), /already exists/);
  await assert.rejects(ops.run(ops.readInput({ TASK: 'warehouse-create', WAREHOUSE_PHONE: '0941111778' })), /NAME_AR/);
  await Warehouse.deleteOne({ _id: warehouse._id });
  await User.deleteOne({ _id: owner._id });
});

test('purge: the preview prints no phones, and the delete needs that preview', async () => {
  const preview = await ops.run({ task: 'purge-preview', scope: 'all' });
  assert.equal(preview.loginsCount, 1);
  assert.deepEqual(Object.keys(preview.logins).every((role) => typeof preview.logins[role] === 'number'), true);
  assert.ok(!JSON.stringify(preview.logins).includes('09'), 'no phone numbers or names in the public log');
  assert.equal(preview.pharmacyAccountsKept, 1);
  await assert.rejects(ops.run({ task: 'purge-execute', scope: 'all', planToken: '' }), /PLAN_TOKEN is required/);
  const result = await ops.run({ task: 'purge-execute', scope: 'all', planToken: preview.planToken });
  assert.equal(result.deleted.Warehouse, 1);
  assert.equal(await Warehouse.countDocuments(), 0);
  assert.equal(await User.countDocuments({ role: { $in: ['admin', 'pharmacy'] } }), 2);
});

test('ops output hides money amounts from the public Actions log but keeps counts', () => {
  const { redactMoney } = require('../scripts/ops/run');
  const out = redactMoney({ scope: 'all', money: { pharmacyCreditSyp: 125000, loyaltySyp: 0, openCustodyCount: 2 }, nested: [{ money: { amountSyp: -5 } }] });
  assert.deepEqual(out.money, { pharmacyCreditSyp: 'non-zero (hidden in public log)', loyaltySyp: 0, openCustodyCount: 2 });
  assert.equal(out.nested[0].money.amountSyp, 'non-zero (hidden in public log)');
  assert.equal(out.scope, 'all');
});
