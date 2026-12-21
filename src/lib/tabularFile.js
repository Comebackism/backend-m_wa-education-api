import { extname } from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { parse as parseCsv } from 'csv-parse/sync';
import { ApiError } from './errors.js';

/**
 * ตัวช่วยอ่านไฟล์ตาราง (CSV / .xlsx) ที่ใช้ร่วมกัน
 * ระหว่างการนำเข้าข้อคำถามและการนำเข้ารายชื่อนักเรียน
 * - ไฟล์นี้ทำหน้าที่แค่ "แปลงไฟล์ → array ของแถว" ไม่รู้จักความหมายของคอลัมน์
 *   ชั้นที่เรียกจึงเป็นคนตรวจหัวตารางและข้อมูลเอง
 */

/**
 * ถอดรหัสไฟล์ CSV
 * Excel ภาษาไทยมักบันทึกเป็น ANSI (cp874/windows-874) ทำให้ภาษาไทยเพี้ยนถ้าอ่านเป็น UTF-8
 * จึงลอง UTF-8 แบบเข้มก่อน ถ้าไม่ผ่านค่อยตกไปที่ windows-874
 */
export function decodeCsvBuffer(buffer) {
  if (buffer.length >= 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf) {
    return buffer.subarray(3).toString('utf8');
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(buffer);
  } catch {
    try {
      return new TextDecoder('windows-874').decode(buffer);
    } catch {
      return buffer.toString('utf8');
    }
  }
}

export const MAX_TABULAR_ROWS = 1000;
export const MAX_XLSX_ENTRIES = 100;
export const MAX_XLSX_UNCOMPRESSED_BYTES = 20 * 1024 * 1024;
export const MAX_XLSX_ENTRY_BYTES = 10 * 1024 * 1024;
export const MAX_XLSX_COMPRESSION_RATIO = 100;
export const MAX_CSV_RECORD_SIZE = 65_536;

const ZIP_EOCD_SIG = 0x06054b50;
const ZIP_CD_SIG = 0x02014b50;
const ZIP_LOCAL_SIG = 0x04034b50;
const ZIP_MIN_EOCD_LEN = 22;
const ZIP_MAX_COMMENT_SEARCH = 65_557;
const INVALID_XLSX_MSG = 'อ่านไฟล์ Excel ไม่สำเร็จ — ไฟล์อาจเสียหายหรือไม่ใช่ .xlsx';

function findEocdOffset(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < ZIP_MIN_EOCD_LEN) return -1;
  const minOffset = Math.max(0, buffer.length - ZIP_MAX_COMMENT_SEARCH);
  for (let offset = buffer.length - ZIP_MIN_EOCD_LEN; offset >= minOffset; offset -= 1) {
    if (buffer.readUInt32LE(offset) === ZIP_EOCD_SIG) {
      const commentLen = buffer.readUInt16LE(offset + 20);
      if (offset + ZIP_MIN_EOCD_LEN + commentLen === buffer.length) {
        return offset;
      }
    }
  }
  return -1;
}

function isSafeZipEntryName(entryName) {
  if (entryName.includes('\0') || entryName.startsWith('/') || entryName.startsWith('\\')) return false;
  if (/^[A-Za-z]:/.test(entryName)) return false;
  return !entryName.split(/[\\/]/).includes('..');
}

function decodeXmlForSafetyCheck(buffer) {
  if (buffer.length >= 2 && buffer[0] === 0xff && buffer[1] === 0xfe) {
    return buffer.subarray(2).toString('utf16le');
  }
  if (buffer.length >= 2 && buffer[0] === 0xfe && buffer[1] === 0xff) {
    const raw = buffer.subarray(2);
    const evenLen = raw.length - (raw.length % 2);
    return Buffer.from(raw.subarray(0, evenLen)).swap16().toString('utf16le');
  }
  if (buffer.subarray(0, 256).includes(0x00)) {
    const evenLen = buffer.length - (buffer.length % 2);
    const utf16be = Buffer.from(buffer.subarray(0, evenLen)).swap16().toString('utf16le');
    return `${buffer.toString('utf8')}\n${buffer.toString('utf16le')}\n${utf16be}`;
  }
  return buffer.toString('utf8');
}

function inflateZipEntry(compressedData, method, entryBudget) {
  if (method === 0) {
    if (compressedData.length > entryBudget) {
      throw ApiError.badRequest('ไฟล์ Excel มีขนาดหลังแตกไฟล์เกินกำหนด');
    }
    return compressedData;
  }

  try {
    return inflateRawSync(compressedData, { maxOutputLength: entryBudget });
  } catch (error) {
    if (error?.code === 'ERR_BUFFER_TOO_LARGE') {
      throw ApiError.badRequest('ไฟล์ Excel มีขนาดหลังแตกไฟล์เกินกำหนด');
    }
    throw ApiError.badRequest(INVALID_XLSX_MSG);
  }
}

/**
 * ตรวจความปลอดภัยของไฟล์ .xlsx (ZIP) ก่อนส่งเข้า ExcelJS:
 * - ป้องกัน ZIP64 / ไฟล์เสียหาย / จำนวน entry เกินกำหนด
 * - ป้องกัน Zip Slip (path traversal)
 * - ป้องกัน Zip Bomb (ตรวจทั้ง header, compression ratio และขนาดหลังแตกไฟล์จริง)
 * - ป้องกัน XXE (ห้าม `<!DOCTYPE` / `<!ENTITY` ใน `.xml` / `.rels`)
 */
export function validateXlsxZipSafety(buffer) {
  const eocdOffset = findEocdOffset(buffer);
  if (eocdOffset === -1) throw ApiError.badRequest(INVALID_XLSX_MSG);

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdStartDisk = buffer.readUInt16LE(eocdOffset + 6);
  const diskEntries = buffer.readUInt16LE(eocdOffset + 8);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (
    diskNumber === 0xffff ||
    cdStartDisk === 0xffff ||
    diskEntries === 0xffff ||
    entryCount === 0xffff ||
    cdSize === 0xffffffff ||
    cdOffset === 0xffffffff
  ) {
    throw ApiError.badRequest('ไม่รองรับไฟล์ Excel รูปแบบ ZIP64');
  }

  if (diskNumber !== 0 || cdStartDisk !== 0 || diskEntries !== entryCount) {
    throw ApiError.badRequest('ไม่รองรับไฟล์ Excel แบบแบ่งหลายไฟล์');
  }

  if (entryCount === 0 || entryCount > MAX_XLSX_ENTRIES || cdOffset + cdSize > eocdOffset) {
    throw ApiError.badRequest('ไฟล์ Excel มีโครงสร้างไม่ถูกต้องหรือมีจำนวนไฟล์ภายในเกินกำหนด');
  }

  let cursor = cdOffset;
  const cdEnd = cdOffset + cdSize;
  let totalDeclaredBytes = 0;
  let totalActualBytes = 0;
  const occupiedRanges = [];

  for (let index = 0; index < entryCount; index += 1) {
    if (cursor + 46 > cdEnd || buffer.readUInt32LE(cursor) !== ZIP_CD_SIG) {
      throw ApiError.badRequest(INVALID_XLSX_MSG);
    }

    const cdFlags = buffer.readUInt16LE(cursor + 8);
    if ((cdFlags & 0x01) !== 0) {
      throw ApiError.badRequest('ไฟล์ Excel ที่เข้ารหัสยังไม่รองรับ');
    }

    const method = buffer.readUInt16LE(cursor + 10);
    const compressedSize = buffer.readUInt32LE(cursor + 20);
    const uncompressedSize = buffer.readUInt32LE(cursor + 24);
    const nameLen = buffer.readUInt16LE(cursor + 28);
    const extraLen = buffer.readUInt16LE(cursor + 30);
    const commentLen = buffer.readUInt16LE(cursor + 32);
    const diskNumberStart = buffer.readUInt16LE(cursor + 34);
    const localHeaderOffset = buffer.readUInt32LE(cursor + 42);

    const nextCursor = cursor + 46 + nameLen + extraLen + commentLen;
    if (nextCursor > cdEnd) throw ApiError.badRequest(INVALID_XLSX_MSG);

    if (diskNumberStart !== 0) {
      throw ApiError.badRequest('ไม่รองรับไฟล์ Excel แบบแบ่งหลายไฟล์');
    }
    if (compressedSize === 0 && uncompressedSize > 0) {
      throw ApiError.badRequest('โครงสร้างไฟล์ Excel ไม่สอดคล้องกัน');
    }

    const entryName = buffer.subarray(cursor + 46, cursor + 46 + nameLen).toString('utf8');
    if (!isSafeZipEntryName(entryName)) {
      throw ApiError.badRequest('ไฟล์ Excel มีเส้นทางไฟล์ที่ไม่ปลอดภัย');
    }
    if (method !== 0 && method !== 8) {
      throw ApiError.badRequest('ไฟล์ Excel ใช้วิธีบีบอัดที่ไม่รองรับ');
    }
    if (uncompressedSize > MAX_XLSX_ENTRY_BYTES) {
      throw ApiError.badRequest('ไฟล์ Excel มีข้อมูลภายในใหญ่เกินกำหนด');
    }

    totalDeclaredBytes += uncompressedSize;
    if (totalDeclaredBytes > MAX_XLSX_UNCOMPRESSED_BYTES) {
      throw ApiError.badRequest('ไฟล์ Excel มีขนาดหลังแตกไฟล์เกินกำหนด');
    }
    if (
      uncompressedSize > 1_000_000 &&
      compressedSize > 0 &&
      uncompressedSize / compressedSize > MAX_XLSX_COMPRESSION_RATIO
    ) {
      throw ApiError.badRequest('ไฟล์ Excel มีอัตราการบีบอัดสูงผิดปกติ');
    }

    if (localHeaderOffset + 30 > cdOffset || buffer.readUInt32LE(localHeaderOffset) !== ZIP_LOCAL_SIG) {
      throw ApiError.badRequest(INVALID_XLSX_MSG);
    }

    const lhFlags = buffer.readUInt16LE(localHeaderOffset + 6);
    if ((lhFlags & 0x01) !== 0) {
      throw ApiError.badRequest('ไฟล์ Excel ที่เข้ารหัสยังไม่รองรับ');
    }
    const lhMethod = buffer.readUInt16LE(localHeaderOffset + 8);
    if (lhMethod !== method) {
      throw ApiError.badRequest('โครงสร้างไฟล์ Excel ไม่สอดคล้องกัน');
    }

    const lhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + lhNameLen + lhExtraLen;
    const dataEnd = dataStart + compressedSize;
    if (dataEnd > cdOffset) throw ApiError.badRequest(INVALID_XLSX_MSG);

    for (const [prevStart, prevEnd] of occupiedRanges) {
      if (localHeaderOffset < prevEnd && dataEnd > prevStart) {
        throw ApiError.badRequest('โครงสร้างไฟล์ Excel ไม่สอดคล้องกัน');
      }
    }
    occupiedRanges.push([localHeaderOffset, dataEnd]);

    const lhName = buffer
      .subarray(localHeaderOffset + 30, localHeaderOffset + 30 + lhNameLen)
      .toString('utf8');
    if (lhNameLen !== nameLen || lhName !== entryName) {
      throw ApiError.badRequest('โครงสร้างไฟล์ Excel ไม่สอดคล้องกัน');
    }

    const compressedData = buffer.subarray(dataStart, dataEnd);
    const remainingBudget = MAX_XLSX_UNCOMPRESSED_BYTES - totalActualBytes;
    if (remainingBudget <= 0) {
      throw ApiError.badRequest('ไฟล์ Excel มีขนาดหลังแตกไฟล์เกินกำหนด');
    }
    const entryBudget = Math.min(remainingBudget, MAX_XLSX_ENTRY_BYTES);
    const inflated = inflateZipEntry(compressedData, method, entryBudget);
    if (
      inflated.length > 1_000_000 &&
      compressedData.length > 0 &&
      inflated.length / compressedData.length > MAX_XLSX_COMPRESSION_RATIO
    ) {
      throw ApiError.badRequest('ไฟล์ Excel มีอัตราการบีบอัดสูงผิดปกติ');
    }
    totalActualBytes += inflated.length;

    if (
      /\.(?:xml|rels)$/i.test(entryName) &&
      /<!(?:DOCTYPE|ENTITY)\b/i.test(decodeXmlForSafetyCheck(inflated))
    ) {
      throw ApiError.badRequest('ไฟล์ Excel มีโครงสร้าง XML ที่ไม่อนุญาต');
    }

    cursor = nextCursor;
  }
}

async function parseXlsxRows(buffer, { maxRows = MAX_TABULAR_ROWS } = {}) {
  validateXlsxZipSafety(buffer);

  // import แบบ dynamic เพื่อไม่ให้ exceljs ถูกโหลดตอนไม่ได้ใช้ endpoint นี้
  const { default: ExcelJS } = await import('exceljs');
  const workbook = new ExcelJS.Workbook();

  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw ApiError.badRequest(INVALID_XLSX_MSG);
  }

  const sheet = workbook.worksheets[0];
  if (!sheet) return [];

  const rows = [];
  let limitExceeded = false;
  try {
    sheet.eachRow({ includeEmpty: true }, (row) => {
      if (rows.length >= maxRows) {
        limitExceeded = true;
        throw new Error('MAX_ROWS_EXCEEDED');
      }
      const cells = [];
      const width = Math.max(row.cellCount, 1);
      for (let column = 1; column <= width; column += 1) {
        cells.push(row.getCell(column).text ?? '');
      }
      rows.push(cells);
    });
  } catch (error) {
    if (limitExceeded) {
      throw ApiError.badRequest(`ไฟล์มีจำนวนแถวเกินกำหนด (สูงสุด ${maxRows} แถว)`);
    }
    throw error;
  }

  return rows;
}

/** แปลงไฟล์ → ตาราง (array ของแถว) ตามนามสกุลไฟล์ */
export async function parseTabularFileRows(buffer, filename, options = {}) {
  const ext = extname(filename ?? '').toLowerCase();
  const { maxRows = MAX_TABULAR_ROWS } = options;

  if (ext === '.csv') {
    let rows;
    try {
      rows = parseCsv(decodeCsvBuffer(buffer), {
        bom: true,
        trim: true,
        relax_column_count: true,
        relax_quotes: true,
        skip_empty_lines: false,
        to: maxRows + 1,
        max_record_size: MAX_CSV_RECORD_SIZE,
      });
    } catch (error) {
      throw ApiError.badRequest(`อ่านไฟล์ CSV ไม่สำเร็จ: ${error.message}`);
    }
    if (rows.length > maxRows) {
      throw ApiError.badRequest(`ไฟล์มีจำนวนแถวเกินกำหนด (สูงสุด ${maxRows} แถว)`);
    }
    return rows;
  }

  if (ext === '.xlsx') return parseXlsxRows(buffer, options);

  throw ApiError.badRequest('รองรับเฉพาะไฟล์ .csv และ .xlsx (.xls แบบเก่ายังไม่รองรับ)');
}
