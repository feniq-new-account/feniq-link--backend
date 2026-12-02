// The warehouse import's bonus column ("العرض") naming a gift in another
// product - "6+1 نيو كريب كيور" (owner, 2026-12-02): matched to exactly one of
// the warehouse's own products, else the row waits in review; resolved once
// the gift exists; a plain "10+1" clears an old gift.
process.env.JWT_SECRET = process.env.JWT_SECRET || 'test-secret-for-gift-import-tests-0000000000';
process.env.NODE_ENV = 'test';

const test = require('node:test');
const assert = require('node:assert');
const ExcelJS = require('exceljs');
const { startMemoryMongo, stopMemoryMongo, syncIndexes } = require('./helpers/mongo');

const User = require('../src/models/user.model');
const Warehouse = require('../src/models/warehouse.model');
const Product = require('../src/models/product.model');
const ProductCatalog = require('../src/models/productCatalog.model');
const Manufacturer = require('../src/models/manufacturer.model');
const ExchangeRate = require('../src/models/exchangeRate.model');
const ImportBatchRow = require('../src/models/importBatchRow.model');
const ImportColumnMapping = require('../src/models/importColumnMapping.model');
const WarehouseProductAlias = require('../src/models/warehouseProductAlias.model');

const importService = require('../src/services/warehouseImport.service');
const { importProductsFromExcel } = require('../src/services/warehouseProduct.service');
const { serializeRow } = require('../src/viewmodels/importBatch.viewmodel');

const RATE = 100;
const HEADER = ['اسم المادة', 'الشركة', 'السعر', 'العملة', 'العرض', 'الوحدة'];
const ids = {};

const expectCode = (code) => (err) => {
  assert.strictEqual(err.code, code, `expected ${code}, got ${err.code}: ${err.message}`);
  return true;
};

async function xlsx(rows) {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Sheet1');
  [HEADER, ...rows].forEach((row) => sheet.addRow(row));
  return { buffer: await workbook.xlsx.writeBuffer(), originalname: 'prices.xlsx' };
}

let seq = 0;
async function makeWarehouse() {
  seq += 1;
  const phone = `09470${String(seq).padStart(5, '0')}`;
  const user = await User.create({ name: `WH${seq}`, phone, role: 'warehouse', status: 'active' });
  const warehouse = await Warehouse.create({
    userId: user._id, nameAr: `مستودع ${seq}`, nameEn: `Warehouse ${seq}`, address: 'r', city: 'Latakia', phone, isActive: true,
  });
  return { userId: user._id, warehouseId: warehouse._id };
}

const productOf = (warehouseId, item) => Product.findOne({ warehouseId, masterProductId: item._id }).lean();

test.before(async () => {
  await startMemoryMongo({ dbName: 'feniq-gift-import-test' });
  await syncIndexes(Product, ProductCatalog, Manufacturer, WarehouseProductAlias, ImportColumnMapping);
  await ExchangeRate.create({ _id: 'singleton', usdToSyp: RATE, source: 'manual', manualOverride: true });
  ids.calcicar = await ProductCatalog.create({ nameAr: 'CALCICAR TAB. (30 TAB)', manufacturerAr: 'ابن سينا' });
  ids.crepe = await ProductCatalog.create({ nameAr: 'نيو كريب كيور', manufacturerAr: 'ابن سينا' });
  ids.folio = await ProductCatalog.create({ nameAr: 'FOLIO TAB. (50 TAB)', manufacturerAr: 'ابن سينا' });
  ids.catasina = await ProductCatalog.create({ nameAr: 'CATASINA-50 CTD TAB. (20 TAB)', manufacturerAr: 'ابن سينا' });
  ids.spray = await ProductCatalog.create({ nameAr: 'سينا سيروم بخاخ / ابن سينا', manufacturerAr: 'ابن سينا' });
  ids.drops = await ProductCatalog.create({ nameAr: 'SINA SERUM NASAL DROPS (15 ML)', manufacturerAr: 'ابن سينا' });
  ids.crepeGel = await ProductCatalog.create({ nameAr: 'كريب كيور جل', manufacturerAr: 'ابن سينا' });
});

test.after(async () => {
  await stopMemoryMongo();
});

test('the three offers as the warehouse writes them: full and partial names of a product it already has', async () => {
  const { userId, warehouseId } = await makeWarehouse();
  // The gifts first, as they already are at the warehouse.
  await importProductsFromExcel(warehouseId, userId, await xlsx([
    ['نيو كريب كيور', 'ابن سينا', 80, 'ليرة', '6+1', 'علبة'],
    ['CATASINA-50 CTD TAB. (20 TAB)', 'ابن سينا', 58, 'ليرة', '4+1', 'علبة'],
    ['SINA SERUM NASAL DROPS (15 ML)', 'ابن سينا', 121, 'ليرة', '2+1', 'علبة'],
  ]));
  const report = await importProductsFromExcel(warehouseId, userId, await xlsx([
    ['CALCICAR TAB. (30 TAB)', 'ابن سينا', 129, 'ليرة', '6+1 نيو كريب كيور', 'علبة'],
    ['FOLIO TAB. (50 TAB)', 'ابن سينا', 99, 'ليرة', '4+1 CATASINA', 'علبة'],
    ['سينا سيروم بخاخ / ابن سينا', 'ابن سينا', 141, 'ليرة', '2+1 SINA SERUM NASAL DROPS', 'علبة'],
  ]));
  assert.strictEqual(report.counts.added, 3, JSON.stringify(report.counts));
  assert.strictEqual(report.counts.review, 0);

  const crepe = await productOf(warehouseId, ids.crepe);
  const catasina = await productOf(warehouseId, ids.catasina);
  const drops = await productOf(warehouseId, ids.drops);
  const calcicar = await productOf(warehouseId, ids.calcicar);
  assert.strictEqual(calcicar.priceSyp, 129);
  assert.deepStrictEqual(calcicar.bonuses.map((t) => [t.buy, t.free]), [[6, 1]]);
  assert.strictEqual(String(calcicar.bonusProductId), String(crepe._id));
  assert.strictEqual(String((await productOf(warehouseId, ids.folio)).bonusProductId), String(catasina._id));
  assert.strictEqual(String((await productOf(warehouseId, ids.spray)).bonusProductId), String(drops._id));
  // The gift's own same-product bonus is untouched.
  assert.strictEqual(crepe.bonusProductId, null);
  assert.deepStrictEqual(crepe.bonuses.map((t) => [t.buy, t.free]), [[6, 1]]);
});

test('a gift the warehouse does not have (yet) sends the row to review; resolving it once the gift exists writes both', async () => {
  const { userId, warehouseId } = await makeWarehouse();
  // Same file: the gift is new here, so the Calcicar row cannot point at it yet.
  const report = await importProductsFromExcel(warehouseId, userId, await xlsx([
    ['CALCICAR TAB. (30 TAB)', 'ابن سينا', 129, 'ليرة', '6+1 نيو كريب كيور', 'علبة'],
    ['نيو كريب كيور', 'ابن سينا', 80, 'ليرة', '', 'علبة'],
  ]));
  assert.strictEqual(report.counts.added, 1);
  assert.strictEqual(report.counts.review, 1);
  const [row] = await ImportBatchRow.find({ batchId: report.batchId, bucket: 'review' }).lean();
  assert.deepStrictEqual(row.reasons, ['unknown_bonus_product']);
  assert.strictEqual(serializeRow(row).parsed.bonusGiftName, 'نيو كريب كيور');
  assert.strictEqual(await productOf(warehouseId, ids.calcicar), null, 'nothing written while in review');

  // The gift now exists (the same file added it): resolving matches it.
  await importService.resolveImportRow(warehouseId, userId, report.batchId, row._id, {});
  const calcicar = await productOf(warehouseId, ids.calcicar);
  const crepe = await productOf(warehouseId, ids.crepe);
  assert.strictEqual(String(calcicar.bonusProductId), String(crepe._id));
  assert.strictEqual(calcicar.priceSyp, 129);
});

test('review: a gift name still unknown is refused with INVALID_BONUS_PRODUCT; a corrected bonus resolves it', async () => {
  const { userId, warehouseId } = await makeWarehouse();
  await importProductsFromExcel(warehouseId, userId, await xlsx([
    ['نيو كريب كيور', 'ابن سينا', 80, 'ليرة', '', 'علبة'],
  ]));
  const report = await importProductsFromExcel(warehouseId, userId, await xlsx([
    // The warehouse's typo, as it was on the real list.
    ['CALCICAR TAB. (30 TAB)', 'ابن سينا', 129, 'ليرة', '6+1 غريب كيور', 'علبة'],
  ]));
  const [row] = await ImportBatchRow.find({ batchId: report.batchId, bucket: 'review' }).lean();
  assert.deepStrictEqual(row.reasons, ['unknown_bonus_product']);
  await assert.rejects(
    importService.resolveImportRow(warehouseId, userId, report.batchId, row._id, {}),
    expectCode('INVALID_BONUS_PRODUCT')
  );
  await importService.resolveImportRow(warehouseId, userId, report.batchId, row._id, { bonus: '6+1 كريب كيور' });
  const calcicar = await productOf(warehouseId, ids.calcicar);
  assert.strictEqual(String(calcicar.bonusProductId), String((await productOf(warehouseId, ids.crepe))._id));
});

test('an ambiguous gift name is never guessed, and an Arabic spelling of an English name is not a match', async () => {
  const { userId, warehouseId } = await makeWarehouse();
  await importProductsFromExcel(warehouseId, userId, await xlsx([
    ['نيو كريب كيور', 'ابن سينا', 80, 'ليرة', '', 'علبة'],
    ['كريب كيور جل', 'ابن سينا', 90, 'ليرة', '', 'علبة'],
    ['CATASINA-50 CTD TAB. (20 TAB)', 'ابن سينا', 58, 'ليرة', '', 'علبة'],
  ]));
  const report = await importProductsFromExcel(warehouseId, userId, await xlsx([
    // "كريب كيور" is a part of both names.
    ['CALCICAR TAB. (30 TAB)', 'ابن سينا', 129, 'ليرة', '6+1 كريب كيور', 'علبة'],
    // The catalog only knows it as "CATASINA-50 ...": the warehouse writes
    // the English name, or resolves the row.
    ['FOLIO TAB. (50 TAB)', 'ابن سينا', 99, 'ليرة', '4+1 كاتاسينا', 'علبة'],
  ]));
  const rows = await ImportBatchRow.find({ batchId: report.batchId, bucket: 'review' }).sort({ rowNumber: 1 }).lean();
  assert.strictEqual(rows.length, 2);
  for (const row of rows) assert.deepStrictEqual(row.reasons, ['unknown_bonus_product']);
  assert.strictEqual(await productOf(warehouseId, ids.calcicar), null);
});

test('a plain bonus in a later file clears an old gift; an empty cell clears both', async () => {
  const { userId, warehouseId } = await makeWarehouse();
  await importProductsFromExcel(warehouseId, userId, await xlsx([
    ['نيو كريب كيور', 'ابن سينا', 80, 'ليرة', '', 'علبة'],
  ]));
  await importProductsFromExcel(warehouseId, userId, await xlsx([
    ['CALCICAR TAB. (30 TAB)', 'ابن سينا', 129, 'ليرة', '6+1 نيو كريب كيور', 'علبة'],
  ]));
  assert.ok((await productOf(warehouseId, ids.calcicar)).bonusProductId);

  await importProductsFromExcel(warehouseId, userId, await xlsx([
    ['CALCICAR TAB. (30 TAB)', 'ابن سينا', 129, 'ليرة', '10+1', 'علبة'],
  ]));
  let calcicar = await productOf(warehouseId, ids.calcicar);
  assert.strictEqual(calcicar.bonusProductId, null);
  assert.deepStrictEqual(calcicar.bonuses.map((t) => [t.buy, t.free]), [[10, 1]]);

  await importProductsFromExcel(warehouseId, userId, await xlsx([
    ['CALCICAR TAB. (30 TAB)', 'ابن سينا', 129, 'ليرة', '6+1 نيو كريب كيور', 'علبة'],
  ]));
  await importProductsFromExcel(warehouseId, userId, await xlsx([
    ['CALCICAR TAB. (30 TAB)', 'ابن سينا', 129, 'ليرة', '', 'علبة'],
  ]));
  calcicar = await productOf(warehouseId, ids.calcicar);
  assert.deepStrictEqual(calcicar.bonuses, []);
  assert.strictEqual(calcicar.bonusProductId, null);
});

test('a product named as its own gift is just a same-product bonus', async () => {
  const { userId, warehouseId } = await makeWarehouse();
  await importProductsFromExcel(warehouseId, userId, await xlsx([
    ['نيو كريب كيور', 'ابن سينا', 80, 'ليرة', '', 'علبة'],
  ]));
  await importProductsFromExcel(warehouseId, userId, await xlsx([
    ['نيو كريب كيور', 'ابن سينا', 80, 'ليرة', '6+1 نيو كريب كيور', 'علبة'],
  ]));
  const crepe = await productOf(warehouseId, ids.crepe);
  assert.deepStrictEqual(crepe.bonuses.map((t) => [t.buy, t.free]), [[6, 1]]);
  assert.strictEqual(crepe.bonusProductId, null);
});
