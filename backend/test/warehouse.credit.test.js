// Credit per warehouse: every warehouse starts on cash only; it chooses for
// itself, with the number of parts (owner decision 2026-12-23), or the admin
// sets it for them (2026-11-18). Each change is audited.
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'warehouse-credit-test-secret-at-least-32-characters';
process.env.MONGODB_URI = process.env.MONGODB_URI || 'mongodb://127.0.0.1/unused';

const test = require('node:test');
const assert = require('node:assert/strict');
const jwt = require('jsonwebtoken');
const { startMemoryMongo, stopMemoryMongo } = require('./helpers/mongo');
const User = require('../src/models/user.model');
const Warehouse = require('../src/models/warehouse.model');
const Audit = require('../src/models/warehouseAudit.model');

let server, base, admin, owner, accountant, warehouse;
const token = (user) => jwt.sign({ sub: String(user._id), role: user.role, tokenVersion: 0 }, process.env.JWT_SECRET);
async function request(user, path, method = 'GET', body) {
  const response = await fetch(`${base}/api${path}`, {
    method,
    headers: { authorization: `Bearer ${token(user)}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  return { status: response.status, body: await response.json() };
}

test.before(async () => {
  await startMemoryMongo({ dbName: 'warehouse-credit' });
  await User.init();
  admin = await User.create({ name: 'Admin', phone: '+963944100001', role: 'admin', status: 'active' });
  owner = await User.create({ name: 'Owner', phone: '+963944100002', role: 'warehouse', warehouseRole: 'owner', status: 'active' });
  accountant = await User.create({ name: 'Acc', phone: '+963944100003', role: 'warehouse', warehouseRole: 'accountant', status: 'active' });
  warehouse = await Warehouse.create({
    userId: owner._id, memberUserIds: [accountant._id], nameAr: 'م', nameEn: 'W',
    address: 'Latakia', city: 'Latakia', phone: '+963944100002',
  });
  const app = require('../src/app');
  server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});
test.after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  await stopMemoryMongo();
});

test('a warehouse starts on cash only, and its logins see that', async () => {
  for (const user of [owner, accountant]) {
    const settings = await request(user, '/warehouse/settings');
    assert.equal(settings.status, 200);
    assert.equal(settings.body.settings.allowsCredit, false);
  }
});

test('the admin turns credit on and off, and each real change is audited', async () => {
  const on = await request(admin, `/admin/warehouses/${warehouse.id}/credit`, 'PUT', { allowsCredit: true });
  assert.equal(on.status, 200);
  assert.equal(on.body.warehouse.allowsCredit, true);
  assert.equal((await request(owner, '/warehouse/settings')).body.settings.allowsCredit, true);

  // Same value again: nothing to record.
  await request(admin, `/admin/warehouses/${warehouse.id}/credit`, 'PUT', { allowsCredit: true });
  const off = await request(admin, `/admin/warehouses/${warehouse.id}/credit`, 'PUT', { allowsCredit: false });
  assert.equal(off.body.warehouse.allowsCredit, false);

  const audits = await Audit.find({ warehouseId: warehouse._id, action: 'credit.changed' }).sort({ createdAt: 1 }).lean();
  assert.deepEqual(audits.map((a) => a.after.allowsCredit), [true, false]);
  assert.equal(String(audits[0].actorId), String(admin._id));

  const list = await request(admin, '/admin/warehouses');
  assert.equal(list.body.warehouses.find((w) => w.id === warehouse.id).allowsCredit, false);
});

test('the admin route is the admin only, and only to true or false', async () => {
  assert.equal((await request(owner, `/admin/warehouses/${warehouse.id}/credit`, 'PUT', { allowsCredit: true })).status, 403);
  const bad = await request(admin, `/admin/warehouses/${warehouse.id}/credit`, 'PUT', { allowsCredit: 'yes' });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code ?? bad.body.error?.code, 'INVALID_ALLOWS_CREDIT');
  // The warehouse's own settings update cannot switch it on.
  await request(owner, '/warehouse/settings', 'PATCH', { allowsCredit: true });
  assert.equal((await Warehouse.findById(warehouse._id).lean()).allowsCredit, false);
  const missing = await request(admin, '/admin/warehouses/0123456789abcdef01234567/credit', 'PUT', { allowsCredit: true });
  assert.equal(missing.status, 404);
});

test('the warehouse chooses for itself, from either login, and it is audited', async () => {
  await Audit.deleteMany({});
  const on = await request(owner, '/warehouse/settings/credit', 'PUT', { allowsCredit: true, maxInstallments: 6 });
  assert.equal(on.status, 200);
  assert.equal(on.body.settings.allowsCredit, true);
  assert.equal(on.body.settings.creditMaxInstallments, 6);
  // Without a number, the number stays; the same choice again records nothing.
  const off = await request(accountant, '/warehouse/settings/credit', 'PUT', { allowsCredit: false });
  assert.equal(off.body.settings.creditMaxInstallments, 6);
  await request(accountant, '/warehouse/settings/credit', 'PUT', { allowsCredit: false });
  const audits = await Audit.find({ action: 'credit.changed' }).sort({ createdAt: 1 }).lean();
  assert.deepEqual(audits.map((a) => [String(a.actorId), a.after.allowsCredit, a.after.creditMaxInstallments]),
    [[String(owner._id), true, 6], [String(accountant._id), false, 6]]);
});

test('a bad choice is refused, and nobody else can choose for the warehouse', async () => {
  for (const body of [{}, { allowsCredit: 'yes' }, ...[0, 13, 2.5, '3', null].map((maxInstallments) => ({ allowsCredit: true, maxInstallments }))]) {
    assert.equal((await request(owner, '/warehouse/settings/credit', 'PUT', body)).status, 400);
  }
  const rep = await User.create({ name: 'Rep', phone: '+963944111004', role: 'rep', status: 'active' });
  const pharmacist = await User.create({ name: 'Ph', phone: '+963944111005', role: 'pharmacy', status: 'active' });
  for (const outsider of [admin, pharmacist, rep]) {
    assert.equal((await request(outsider, '/warehouse/settings/credit', 'PUT', { allowsCredit: true })).status, 403);
  }
  assert.equal((await Warehouse.findById(warehouse._id).lean()).allowsCredit, false);
});
