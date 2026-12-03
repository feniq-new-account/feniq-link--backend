const zlib = require('zlib');

// Zip-bomb guard for uploaded .xlsx workbooks (security review 2026-12-03).
//
// An .xlsx is a zip. ExcelJS (via JSZip) inflates every entry fully into
// memory, and multer only caps the COMPRESSED upload (5 MB), so a 5 MB file
// whose sheet XML inflates to gigabytes would take the API process down for
// everyone. This walks the zip's central directory and inflates each entry
// against a hard output budget BEFORE ExcelJS ever sees the buffer; anything
// over budget, malformed, Zip64 or encrypted is refused as unreadable.
//
// The budget is far above any real price list (a 10,000-row sheet inflates to
// a few MB) and far below what a free Render instance can hold.
const MAX_TOTAL_UNCOMPRESSED_BYTES = 60 * 1024 * 1024;
const MAX_ENTRIES = 1000;

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;

function findEndOfCentralDirectory(buffer) {
  // EOCD is 22 bytes plus an optional comment of up to 65535 bytes.
  const stop = Math.max(0, buffer.length - (22 + 0xffff));
  for (let i = buffer.length - 22; i >= stop; i -= 1) {
    if (buffer.readUInt32LE(i) === EOCD_SIGNATURE) return i;
  }
  return -1;
}

// Returns true when the workbook is safe to hand to ExcelJS, false otherwise.
// Never throws: callers map false onto their own "unreadable file" error.
function isSafeXlsx(buffer, {
  maxTotalBytes = MAX_TOTAL_UNCOMPRESSED_BYTES,
  maxEntries = MAX_ENTRIES,
} = {}) {
  try {
    if (!Buffer.isBuffer(buffer) || buffer.length < 22) return false;
    const eocd = findEndOfCentralDirectory(buffer);
    if (eocd < 0) return false;
    const entryCount = buffer.readUInt16LE(eocd + 10);
    const centralOffset = buffer.readUInt32LE(eocd + 16);
    if (entryCount === 0xffff || centralOffset === 0xffffffff) return false; // Zip64
    if (entryCount > maxEntries) return false;

    let remaining = maxTotalBytes;
    let cursor = centralOffset;
    for (let n = 0; n < entryCount; n += 1) {
      if (cursor + 46 > buffer.length || buffer.readUInt32LE(cursor) !== CENTRAL_SIGNATURE) return false;
      const flags = buffer.readUInt16LE(cursor + 8);
      const method = buffer.readUInt16LE(cursor + 10);
      const compressedSize = buffer.readUInt32LE(cursor + 20);
      const nameLength = buffer.readUInt16LE(cursor + 28);
      const extraLength = buffer.readUInt16LE(cursor + 30);
      const commentLength = buffer.readUInt16LE(cursor + 32);
      const localOffset = buffer.readUInt32LE(cursor + 42);
      if (flags & 0x1) return false; // encrypted
      if (compressedSize === 0xffffffff || localOffset === 0xffffffff) return false; // Zip64

      if (localOffset + 30 > buffer.length || buffer.readUInt32LE(localOffset) !== LOCAL_SIGNATURE) return false;
      const dataStart = localOffset + 30 + buffer.readUInt16LE(localOffset + 26) + buffer.readUInt16LE(localOffset + 28);
      const dataEnd = dataStart + compressedSize;
      if (dataEnd > buffer.length) return false;

      let produced;
      if (method === 0) {
        produced = compressedSize;
      } else if (method === 8) {
        // Throws RangeError as soon as the output would pass the budget, so a
        // bomb is stopped after `remaining` bytes, not after inflating it all.
        produced = zlib.inflateRawSync(buffer.subarray(dataStart, dataEnd), { maxOutputLength: Math.max(1, remaining) }).length;
      } else {
        return false;
      }
      remaining -= produced;
      if (remaining < 0) return false;
      cursor += 46 + nameLength + extraLength + commentLength;
    }
    return true;
  } catch {
    return false;
  }
}

module.exports = { isSafeXlsx, MAX_TOTAL_UNCOMPRESSED_BYTES, MAX_ENTRIES };
