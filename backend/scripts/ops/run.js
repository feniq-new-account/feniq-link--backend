'use strict';
// Owner's operations, run by Claude from GitHub Actions (workflow ops.yml)
// against the production database - so the owner does not have to open the
// admin panel for them (owner's call, 2026-12-01: "you do these, I only tell
// you what I want"). Each task calls the same service the admin panel calls,
// so it obeys the same rules and checks.
//
//   purge-preview      what the warehouse purge would delete (writes nothing)
//   purge-execute      the purge itself; needs the previewed plan token
//   catalog-import     the admin catalog Excel import (names + companies)
//   warehouse-import   a warehouse's products/prices Excel import
//   warehouse-logo     a warehouse's logo, from an image file in the repository
//   warehouse-featured-manufacturers  companies shown first on its list (NAMES)
//   warehouse-hide-products  hides a warehouse's products listed in a file
//                      (name + company), as its own panel's "hide" does
//   warehouse-create   a new warehouse account (owner login = WAREHOUSE_PHONE),
//                      with a random password that is never printed: the admin
//                      sets the real one from the panel (reset password)
//
// Inputs come from the environment (see ops.yml). Output: one JSON object on
// stdout, also written to the job summary when GITHUB_STEP_SUMMARY is set.
// No passwords or tokens are printed.
require('dotenv').config();
const fs = require('node:fs');
const path = require('node:path');
const mongoose = require('mongoose');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..');
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function fail(message) {
  const error = new Error(message);
  error.ops = true;
  throw error;
}

// A file committed in this repository, read as the upload the panel sends.
function repoFile(relativePath) {
  if (!relativePath) fail('FILE is required (a path inside the repository).');
  const resolved = path.resolve(REPO_ROOT, relativePath);
  if (!resolved.startsWith(REPO_ROOT + path.sep)) fail('FILE must stay inside the repository.');
  if (!/\.xlsx$/i.test(resolved)) fail('FILE must be an .xlsx workbook.');
  if (!fs.existsSync(resolved)) fail(`FILE not found: ${relativePath}`);
  const buffer = fs.readFileSync(resolved);
  return { buffer, originalname: path.basename(resolved), mimetype: XLSX_MIME, size: buffer.length };
}

// An image committed in this repository (png / jpg / webp), checked by its
// content like any upload the panel accepts.
function repoImage(relativePath) {
  if (!relativePath) fail('FILE is required (a path inside the repository).');
  const resolved = path.resolve(REPO_ROOT, relativePath);
  if (!resolved.startsWith(REPO_ROOT + path.sep)) fail('FILE must stay inside the repository.');
  if (!/\.(png|jpe?g|webp)$/i.test(resolved)) fail('FILE must be a .png, .jpg or .webp image.');
  if (!fs.existsSync(resolved)) fail(`FILE not found: ${relativePath}`);
  const buffer = fs.readFileSync(resolved);
  const { verifyImageMagicBytes } = require('../../src/middlewares/upload.middleware');
  if (!verifyImageMagicBytes(buffer)) fail('FILE is not a valid image.');
  return buffer;
}

function list(value) {
  return String(value || '').split(/[,\n،]/).map((s) => s.trim()).filter(Boolean);
}

async function firstAdmin() {
  const User = require('../../src/models/user.model');
  const admin = await User.findOne({ role: 'admin', status: 'active' }).sort({ createdAt: 1, _id: 1 }).select('_id').lean();
  if (!admin) fail('No active admin account to act as.');
  return admin._id;
}

async function warehouseByPhone(phone) {
  if (!phone) fail('WAREHOUSE_PHONE is required.');
  const User = require('../../src/models/user.model');
  const Warehouse = require('../../src/models/warehouse.model');
  const owner = await User.findOne({ phone, role: 'warehouse' }).select('_id').lean();
  const warehouse = owner && await Warehouse.findOne({ userId: owner._id }).select('_id userId nameAr nameEn').lean();
  if (!warehouse) fail(`No warehouse whose owner login is ${phone}.`);
  return warehouse;
}

const TASKS = {
  async 'purge-preview'(input) {
    const purge = require('../../src/services/demoWarehousePurge.service');
    const preview = await purge.previewDemoPurge({ scope: input.scope });
    // This repo is public, and so are its Actions logs and step summaries:
    // staff names never go there, only how many logins of each role.
    const loginsByRole = {};
    for (const u of preview.logins) loginsByRole[u.role] = (loginsByRole[u.role] || 0) + 1;
    return { ...preview, logins: loginsByRole, loginsCount: preview.logins.length };
  },

  async 'purge-execute'(input) {
    const purge = require('../../src/services/demoWarehousePurge.service');
    if (!input.planToken) fail('PLAN_TOKEN is required: run purge-preview first and pass its planToken.');
    const confirm = input.scope === 'all' ? purge.CONFIRM_PHRASE_ALL : purge.CONFIRM_PHRASE;
    const result = await purge.executeDemoPurge(await firstAdmin(), { scope: input.scope, planToken: input.planToken, confirm });
    return { ...result, logins: result.logins.length };
  },

  async 'catalog-import'(input) {
    const catalog = require('../../src/services/productCatalog.service');
    const result = await catalog.importFromExcel(repoFile(input.file), { confirmNewManufacturers: list(input.confirmNewManufacturers) });
    return {
      added: result.added, updated: result.updated, unchanged: result.unchanged, withdrawn: result.withdrawn,
      newManufacturersWaiting: result.newManufacturers.map((m) => ({ name: m.name, rows: m.rows.length })),
      newCategories: result.newCategories, errors: result.errors,
    };
  },

  // Same storage as every other warehouse image (Cloudinary, or this server's
  // disk when MEDIA_DIR is set). The old logo is reported, not deleted.
  async 'warehouse-logo'(input) {
    const Warehouse = require('../../src/models/warehouse.model');
    const { uploadImage } = require('../../src/services/upload.service');
    const buffer = repoImage(input.file);
    const warehouse = await warehouseByPhone(input.warehousePhone);
    const before = await Warehouse.findById(warehouse._id).select('logo').lean();
    const logo = await uploadImage(buffer, 'warehouses');
    await Warehouse.updateOne({ _id: warehouse._id }, { $set: { logo } });
    return { warehouse: { nameAr: warehouse.nameAr, nameEn: warehouse.nameEn }, logo, previousLogo: before?.logo ?? null };
  },

  // The companies shown first on the warehouse's company list, in order
  // (NAMES, comma separated; empty clears it). A name the warehouse does not
  // sell is refused, so a typo never silently does nothing.
  async 'warehouse-featured-manufacturers'(input) {
    const Warehouse = require('../../src/models/warehouse.model');
    const { listDistinctManufacturersForWarehouse } = require('../../src/services/product.service');
    const { normalizeText } = require('../../src/utils/normalizeText');
    const warehouse = await warehouseByPhone(input.warehousePhone);
    const names = list(input.names);
    if (names.length > 10) fail('At most 10 featured companies.');
    const sold = new Map((await listDistinctManufacturersForWarehouse(warehouse._id)).map((n) => [normalizeText(n), n]));
    const unknown = names.filter((n) => !sold.has(normalizeText(n)));
    if (unknown.length) fail(`Not companies of this warehouse: ${unknown.join(', ')}`);
    const featured = names.map((n) => sold.get(normalizeText(n)));
    await Warehouse.updateOne({ _id: warehouse._id }, { $set: { featuredManufacturers: featured } });
    const order = await listDistinctManufacturersForWarehouse(warehouse._id);
    return { warehouse: { nameAr: warehouse.nameAr, nameEn: warehouse.nameEn }, featured, firstCompanies: order.slice(0, 5) };
  },

  // The admin panel's "new warehouse" form (admin.service createWarehouseAccount,
  // same checks: valid phone, no existing account on it). The password is
  // random and never leaves this process - this repo's Actions logs are
  // public - and the account must change it on first login; the admin hands
  // over a real one with the panel's reset password.
  async 'warehouse-create'(input) {
    const crypto = require('node:crypto');
    const adminService = require('../../src/services/admin.service');
    if (!input.nameAr) fail('NAME_AR is required.');
    if (!input.warehousePhone) fail('WAREHOUSE_PHONE is required.');
    const { warehouse } = await adminService.createWarehouseAccount({
      ownerName: input.ownerName || input.nameAr,
      phone: input.warehousePhone,
      password: crypto.randomBytes(24).toString('base64url'),
      nameAr: input.nameAr,
      nameEn: input.nameEn,
      city: input.city || 'Latakia',
      address: input.address || input.city || 'Latakia',
    });
    // The number pharmacies see and call can differ from the owner's login
    // (CONTACT_PHONE), e.g. when the owner's own number already has an account.
    if (input.contactPhone) {
      const { normalizePhone, isValidPhone } = require('../../src/utils/phone');
      const Warehouse = require('../../src/models/warehouse.model');
      const contact = normalizePhone(input.contactPhone);
      if (!isValidPhone(contact)) fail('CONTACT_PHONE is not a valid phone number.');
      await Warehouse.updateOne({ _id: warehouse._id }, { $set: { phone: contact } });
    }
    return {
      created: true,
      warehouse: { id: String(warehouse._id), nameAr: warehouse.nameAr, nameEn: warehouse.nameEn, city: warehouse.city },
      password: 'random, not printed - set it from the admin panel (reset password)',
    };
  },

  // Hides the products listed in FILE (first sheet: name, company; header row
  // first) from the pharmacists, exactly what the warehouse's own "hide"
  // toggle does (hiddenByWarehouse, through the same update path): nothing is
  // deleted, the prices stay, and the warehouse can show any of them again
  // from its panel. A listed item the warehouse does not sell is reported,
  // never guessed.
  async 'warehouse-hide-products'(input) {
    const ExcelJS = require('exceljs');
    const ProductCatalog = require('../../src/models/productCatalog.model');
    const Product = require('../../src/models/product.model');
    const { updateProduct } = require('../../src/services/warehouseProduct.service');
    const { normalizeText } = require('../../src/utils/normalizeText');
    const warehouse = await warehouseByPhone(input.warehousePhone);
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(repoFile(input.file).buffer);
    const wanted = [];
    workbook.worksheets[0].eachRow((row, n) => {
      if (n === 1) return;
      const name = String(row.getCell(1).text || '').trim();
      const company = String(row.getCell(2).text || '').trim();
      if (name) wanted.push({ name, company });
    });
    if (!wanted.length) fail('FILE lists no products.');
    const result = { listed: wanted.length, hidden: 0, alreadyHidden: 0, notSold: [] };
    for (const { name, company } of wanted) {
      const items = await ProductCatalog.find({ nameKey: normalizeText(name), manufacturerKey: normalizeText(company) }).select('_id').lean();
      const products = items.length
        ? await Product.find({ warehouseId: warehouse._id, masterProductId: { $in: items.map((i) => i._id) } }).select('_id hiddenByWarehouse').lean()
        : [];
      if (!products.length) { result.notSold.push(`${name} | ${company}`); continue; }
      for (const product of products) {
        if (product.hiddenByWarehouse) { result.alreadyHidden += 1; continue; }
        await updateProduct(product._id, warehouse._id, warehouse.userId, { hiddenByWarehouse: true }, { resolve: false });
        result.hidden += 1;
      }
    }
    result.visibleToPharmacies = await Product.countDocuments({ warehouseId: warehouse._id, ...Product.VISIBLE_TO_PHARMACIES });
    return { warehouse: { nameAr: warehouse.nameAr, nameEn: warehouse.nameEn }, ...result };
  },

  async 'warehouse-import'(input) {
    const imports = require('../../src/services/warehouseImport.service');
    const warehouse = await warehouseByPhone(input.warehousePhone);
    const result = await imports.importWarehouseFile(warehouse._id, warehouse.userId, repoFile(input.file));
    return { warehouse: { nameAr: warehouse.nameAr, nameEn: warehouse.nameEn }, ...result };
  },
};

function readInput(envVars = process.env) {
  return {
    task: envVars.TASK,
    scope: envVars.SCOPE || 'all',
    planToken: envVars.PLAN_TOKEN || '',
    file: envVars.FILE || '',
    warehousePhone: envVars.WAREHOUSE_PHONE || '',
    confirmNewManufacturers: envVars.CONFIRM_NEW_MANUFACTURERS || '',
    names: envVars.NAMES || '',
    nameAr: (envVars.NAME_AR || '').trim(),
    nameEn: (envVars.NAME_EN || '').trim(),
    ownerName: (envVars.OWNER_NAME || '').trim(),
    city: (envVars.CITY || '').trim(),
    address: (envVars.ADDRESS || '').trim(),
    contactPhone: (envVars.CONTACT_PHONE || '').trim(),
  };
}

async function run(input) {
  const task = TASKS[input.task];
  if (!task) fail(`Unknown TASK "${input.task}". One of: ${Object.keys(TASKS).join(', ')}.`);
  return task(input);
}

// Ops output lands in PUBLIC Actions logs (security review 2026-12-03), so
// money amounts are reduced to "is there any" before printing: the operator
// still sees what is at stake, the internet does not see balances. Counts
// (keys ending in Count) stay as they are.
function redactMoney(value) {
  if (Array.isArray(value)) return value.map(redactMoney);
  if (!value || typeof value !== 'object') return value;
  const out = {};
  for (const [key, inner] of Object.entries(value)) {
    if (key === 'money' && inner && typeof inner === 'object' && !Array.isArray(inner)) {
      out[key] = Object.fromEntries(Object.entries(inner).map(([k, v]) =>
        [k, /Count$/.test(k) || typeof v !== 'number' ? v : (v !== 0 ? 'non-zero (hidden in public log)' : 0)]));
    } else {
      out[key] = redactMoney(inner);
    }
  }
  return out;
}

function report(task, output) {
  const json = JSON.stringify(redactMoney(output), null, 2);
  console.log(json);
  if (process.env.GITHUB_STEP_SUMMARY) {
    fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, `### ${task}\n\n\`\`\`json\n${json}\n\`\`\`\n`);
  }
}

async function main() {
  const env = require('../../src/config/env');
  const input = readInput();
  await mongoose.connect(env.mongodbUri);
  try {
    report(input.task, await run(input));
  } finally {
    await mongoose.disconnect();
  }
}

if (require.main === module) {
  main().catch((error) => {
    console.error(error.ops ? `ops: ${error.message}` : error);
    if (error.code) console.error(`code: ${error.code}`);
    process.exitCode = 1;
  });
}

module.exports = { run, readInput, repoFile, repoImage, TASKS, redactMoney };
