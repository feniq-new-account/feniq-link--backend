// Security review 2026-12-03: zip-bomb guard for xlsx uploads, AES-GCM tag
// pinning for the stored Telegram token, and HS256 pinning on JWTs.
process.env.JWT_SECRET ||= 'feniq-security-hardening-tests-at-least-32-chars';
process.env.MONGODB_URI ||= 'mongodb://127.0.0.1:27017/unused';

const test = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');
const crypto = require('node:crypto');
const ExcelJS = require('exceljs');
const jwt = require('jsonwebtoken');
const { isSafeXlsx } = require('../src/utils/xlsxGuard');

// Builds a minimal single-entry zip (deflate) around `payload`.
function zipOf(name, payload) {
  const data = zlib.deflateRawSync(payload, { level: 9 });
  const nameBuf = Buffer.from(name);
  const crc = zlib.crc32 ? zlib.crc32(payload) : 0;
  const local = Buffer.alloc(30);
  local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(8, 8);
  local.writeUInt32LE(crc >>> 0, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(payload.length, 22);
  local.writeUInt16LE(nameBuf.length, 26);
  const central = Buffer.alloc(46);
  central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6);
  central.writeUInt16LE(8, 10); central.writeUInt32LE(crc >>> 0, 16); central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(payload.length, 24); central.writeUInt16LE(nameBuf.length, 28); central.writeUInt32LE(0, 42);
  const centralOffset = local.length + nameBuf.length + data.length;
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0); eocd.writeUInt16LE(1, 8); eocd.writeUInt16LE(1, 10);
  eocd.writeUInt32LE(central.length + nameBuf.length, 12); eocd.writeUInt32LE(centralOffset, 16);
  return Buffer.concat([local, nameBuf, data, central, nameBuf, eocd]);
}

test('xlsx guard accepts a real workbook', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Prices');
  for (let i = 0; i < 2000; i += 1) sheet.addRow([`Item ${i}`, i * 1.5, 'USD']);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());
  assert.equal(isSafeXlsx(buffer), true);
});

test('xlsx guard refuses a zip bomb before inflating it', () => {
  // ~200 MB of zeros compresses to ~200 KB.
  const bomb = zipOf('xl/worksheets/sheet1.xml', Buffer.alloc(200 * 1024 * 1024));
  assert.ok(bomb.length < 1024 * 1024);
  assert.equal(isSafeXlsx(bomb), false);
});

test('xlsx guard refuses garbage and truncated input', () => {
  assert.equal(isSafeXlsx(Buffer.from('not a zip at all')), false);
  assert.equal(isSafeXlsx(Buffer.alloc(0)), false);
  assert.equal(isSafeXlsx(null), false);
  const ok = zipOf('a.xml', Buffer.from('<a/>'));
  assert.equal(isSafeXlsx(ok), true);
  assert.equal(isSafeXlsx(ok.subarray(0, ok.length - 30)), false);
});

test('JWTs are verified as HS256 only', () => {
  const { authenticateToken } = require('../src/middlewares/auth.middleware');
  const forged = jwt.sign({ sub: '000000000000000000000000', tokenVersion: 0 }, process.env.JWT_SECRET, { algorithm: 'HS512' });
  return assert.rejects(authenticateToken(forged), (err) => err.statusCode === 401);
});

test('stored Telegram token refuses a truncated GCM tag', () => {
  const env = require('../src/config/env');
  const key = crypto.createHash('sha256').update(`${env.jwtSecret}:telegram-bot-token`).digest();
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
  const body = Buffer.concat([cipher.update('123:abc', 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  const { _decryptForTests: decrypt } = require('../src/services/platformSettings.service');
  const full = [iv, tag, body].map((b) => b.toString('base64')).join('.');
  const short = [iv, tag.subarray(0, 4), body].map((b) => b.toString('base64')).join('.');
  assert.equal(decrypt(full), '123:abc');
  assert.equal(decrypt(short), '');
});
