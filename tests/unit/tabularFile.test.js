import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { deflateRawSync } from 'node:zlib';

import {
  MAX_CSV_RECORD_SIZE,
  MAX_XLSX_COMPRESSION_RATIO,
  MAX_XLSX_ENTRIES,
  MAX_XLSX_ENTRY_BYTES,
  MAX_XLSX_UNCOMPRESSED_BYTES,
  decodeCsvBuffer,
  parseTabularFileRows,
  validateXlsxZipSafety,
} from '../../src/lib/tabularFile.js';
import { buildXlsxBuffer, encodeCp874 } from '../helpers/csv.js';

/** เทสต์ตัวอ่านไฟล์ตารางดิบ (CSV หลาย encoding + .xlsx + ZIP safety) */

function buildZipBuffer(entries, { eocdOverrides = {}, reverseCdOrder = false } = {}) {
  const localChunks = [];
  const cdRecords = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const lhNameBuf = Buffer.from(entry.lhName ?? entry.name, 'utf8');
    const method = entry.method ?? 8;
    const lhMethod = entry.lhMethod ?? method;
    const cdFlags = entry.cdFlags ?? 0;
    const lhFlags = entry.lhFlags ?? 0;
    const rawData = Buffer.isBuffer(entry.data) ? entry.data : Buffer.from(entry.data ?? '', 'utf8');
    const compressedData = entry.compressedData ?? (method === 8 ? deflateRawSync(rawData) : rawData);
    const uncompressedSize = entry.declaredUncompressedSize ?? rawData.length;
    const compressedSize = entry.declaredCompressedSize ?? compressedData.length;

    const lh = Buffer.alloc(30);
    lh.writeUInt32LE(entry.localSig ?? 0x04034b50, 0);
    lh.writeUInt16LE(20, 4);
    lh.writeUInt16LE(lhFlags, 6);
    lh.writeUInt16LE(lhMethod, 8);
    lh.writeUInt32LE(compressedSize >>> 0, 18);
    lh.writeUInt32LE(uncompressedSize >>> 0, 22);
    lh.writeUInt16LE(lhNameBuf.length, 26);
    lh.writeUInt16LE(0, 28);

    localChunks.push(lh, lhNameBuf, compressedData);

    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(entry.cdSig ?? 0x02014b50, 0);
    cd.writeUInt16LE(20, 4);
    cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(cdFlags, 8);
    cd.writeUInt16LE(method, 10);
    cd.writeUInt32LE(compressedSize >>> 0, 20);
    cd.writeUInt32LE(uncompressedSize >>> 0, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt16LE(0, 30);
    cd.writeUInt16LE(0, 32);
    cd.writeUInt16LE(entry.diskNumberStart ?? 0, 34);
    cd.writeUInt32LE(entry.localHeaderOffset ?? offset, 42);

    cdRecords.push(Buffer.concat([cd, nameBuf]));
    offset += lh.length + lhNameBuf.length + compressedData.length;
  }

  if (reverseCdOrder) cdRecords.reverse();
  const cdBuffer = Buffer.concat(cdRecords);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(eocdOverrides.diskNumber ?? 0, 4);
  eocd.writeUInt16LE(eocdOverrides.cdStartDisk ?? 0, 6);
  eocd.writeUInt16LE(eocdOverrides.diskEntries ?? entries.length, 8);
  eocd.writeUInt16LE(eocdOverrides.entryCount ?? entries.length, 10);
  eocd.writeUInt32LE(eocdOverrides.cdSize ?? cdBuffer.length, 12);
  eocd.writeUInt32LE(eocdOverrides.cdOffset ?? offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localChunks, cdBuffer, eocd]);
}

describe('decodeCsvBuffer', () => {
  it('ตัด BOM UTF-8 ออก', () => {
    const buffer = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from('ชื่อ', 'utf8')]);
    assert.equal(decodeCsvBuffer(buffer), 'ชื่อ');
  });

  it('อ่าน UTF-8 ตรง ๆ', () => {
    assert.equal(decodeCsvBuffer(Buffer.from('สมชาย', 'utf8')), 'สมชาย');
  });

  it('ถอยไปใช้ windows-874 เมื่อไม่ใช่ UTF-8 ที่ถูกต้อง', () => {
    const buffer = encodeCp874('สมชาย');
    assert.equal(decodeCsvBuffer(buffer), 'สมชาย');
  });
});

describe('parseTabularFileRows', () => {
  it('อ่าน CSV เป็น array ของแถว', async () => {
    const rows = await parseTabularFileRows(Buffer.from('a,b\n1,2\n', 'utf8'), 'x.csv');
    assert.deepEqual(rows, [
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('รองรับคอลัมน์ไม่เท่ากัน (relax_column_count)', async () => {
    const rows = await parseTabularFileRows(Buffer.from('a,b,c\n1,2\n', 'utf8'), 'x.csv');
    assert.deepEqual(rows[1], ['1', '2']);
  });

  it('CSV ที่มีจำนวนแถวเกิน maxRows → โยน ApiError', async () => {
    await assert.rejects(
      () => parseTabularFileRows(Buffer.from('a\n1\n2\n', 'utf8'), 'x.csv', { maxRows: 2 }),
      /จำนวนแถวเกินกำหนด/,
    );
  });

  it('CSV ที่แต่ละ record ยาวเกิน MAX_CSV_RECORD_SIZE → โยน ApiError', async () => {
    const huge = `a,${'x'.repeat(MAX_CSV_RECORD_SIZE + 100)}\n`;
    await assert.rejects(
      () => parseTabularFileRows(Buffer.from(huge, 'utf8'), 'huge.csv'),
      /อ่านไฟล์ CSV ไม่สำเร็จ/,
    );
  });

  it('อ่าน .xlsx เป็น array ของแถว', async () => {
    const buffer = await buildXlsxBuffer([
      ['a', 'b'],
      [1, 2],
    ]);
    const rows = await parseTabularFileRows(buffer, 'x.xlsx');
    assert.deepEqual(rows, [
      ['a', 'b'],
      ['1', '2'],
    ]);
  });

  it('นามสกุลไม่รองรับ → ApiError พร้อมข้อความ', async () => {
    await assert.rejects(
      () => parseTabularFileRows(Buffer.from('a'), 'x.txt'),
      (error) => {
        assert.match(error.message, /รองรับเฉพาะไฟล์/);
        return true;
      },
    );
  });

  it('.xlsx ที่เสียหาย → ApiError', async () => {
    await assert.rejects(
      () => parseTabularFileRows(Buffer.from('not an xlsx'), 'bad.xlsx'),
      /อ่านไฟล์ Excel ไม่สำเร็จ/,
    );
  });

  it('ไม่ระบุชื่อไฟล์ → ApiError (นามสกุลว่าง)', async () => {
    await assert.rejects(() => parseTabularFileRows(Buffer.from('a')), /รองรับเฉพาะไฟล์/);
  });

  it('.xlsx ที่มีจำนวนแถวเกิน maxRows → หยุดอ่านทันทีและโยน ApiError', async () => {
    const buffer = await buildXlsxBuffer([
      ['a', 'b'],
      [1, 2],
      [3, 4],
    ]);
    const okRows = await parseTabularFileRows(buffer, 'exact.xlsx', { maxRows: 3 });
    assert.equal(okRows.length, 3);

    await assert.rejects(
      () => parseTabularFileRows(buffer, 'too-many.xlsx', { maxRows: 2 }),
      /จำนวนแถวเกินกำหนด/,
    );
  });
});

describe('validateXlsxZipSafety', () => {
  it('ผ่านเมื่อเป็น ZIP ปกติ (ทั้ง stored และ deflate)', () => {
    const zip = buildZipBuffer([
      { name: 'xl/workbook.xml', method: 0, data: '<workbook/>' },
      { name: '_rels/.rels', method: 8, data: '<Relationships/>' },
    ]);
    assert.doesNotThrow(() => validateXlsxZipSafety(zip));
  });

  it('ปฏิเสธ ZIP64, ไม่มี entry, และจำนวน entry เกิน MAX_XLSX_ENTRIES', () => {
    const zip64 = buildZipBuffer([{ name: 'a.xml', data: '<a/>' }], {
      eocdOverrides: { entryCount: 0xffff },
    });
    assert.throws(() => validateXlsxZipSafety(zip64), /ZIP64/);

    const emptyZip = buildZipBuffer([]);
    assert.throws(() => validateXlsxZipSafety(emptyZip), /โครงสร้างไม่ถูกต้อง/);

    const tooMany = Array.from({ length: MAX_XLSX_ENTRIES + 1 }, (_, idx) => ({
      name: `f${idx}.txt`,
      method: 0,
      data: 'x',
    }));
    assert.throws(() => validateXlsxZipSafety(buildZipBuffer(tooMany)), /เกินกำหนด/);
  });

  it('ปฏิเสธ Zip Slip (path traversal, absolute path, drive letter, null byte)', () => {
    for (const badName of ['../evil.xml', '/etc/passwd', '\\win\\x.xml', 'C:\\evil.xml', 'a\0b.xml']) {
      const zip = buildZipBuffer([{ name: badName, method: 0, data: 'x' }]);
      assert.throws(() => validateXlsxZipSafety(zip), /เส้นทางไฟล์ที่ไม่ปลอดภัย/, badName);
    }
  });

  it('ปฏิเสธ compression method ที่ไม่รองรับ', () => {
    const zip = buildZipBuffer([{ name: 'a.txt', method: 9, compressedData: Buffer.from('x'), data: 'x' }]);
    assert.throws(() => validateXlsxZipSafety(zip), /วิธีบีบอัดที่ไม่รองรับ/);
  });

  it('ปฏิเสธ Zip Bomb: ขนาดต่อ entry, ขนาดรวม, อัตราบีบอัด, และข้อมูลจริงเกินงบหลังคลาย', () => {
    assert.equal(MAX_XLSX_UNCOMPRESSED_BYTES, 20 * 1024 * 1024);
    const hugeEntry = buildZipBuffer([
      { name: 'a.xml', data: 'x', declaredUncompressedSize: MAX_XLSX_ENTRY_BYTES + 1 },
    ]);
    assert.throws(() => validateXlsxZipSafety(hugeEntry), /ใหญ่เกินกำหนด/);

    const hugeTotalEntries = Array.from({ length: 21 }, (_, idx) => ({
      name: `f${idx}.txt`,
      data: 'x',
      declaredUncompressedSize: 1_000_000,
    }));
    assert.throws(() => validateXlsxZipSafety(buildZipBuffer(hugeTotalEntries)), /ขนาดหลังแตกไฟล์เกินกำหนด/);

    const highRatio = buildZipBuffer([
      {
        name: 'a.xml',
        data: 'x',
        declaredUncompressedSize: (MAX_XLSX_COMPRESSION_RATIO + 50) * 20_000,
        declaredCompressedSize: 100,
        compressedData: deflateRawSync(Buffer.from('x')),
      },
    ]);
    assert.throws(() => validateXlsxZipSafety(highRatio), /อัตราการบีบอัดสูงผิดปกติ/);

    // หลอก header ว่าเล็ก แต่ deflate stream จริงแตกออกมาเกิน MAX_XLSX_ENTRY_BYTES (10MB)
    // ใช้ compressed stream ที่ยาวเกิน budget (method 0) และอัตราบีบอัดจริง > 100x
    const lyingEntryBudget = buildZipBuffer([
      {
        name: 'big.txt',
        method: 0,
        data: Buffer.alloc(MAX_XLSX_ENTRY_BYTES + 1, 0x41),
        declaredUncompressedSize: 100,
      },
    ]);
    assert.throws(() => validateXlsxZipSafety(lyingEntryBudget), /ขนาดหลังแตกไฟล์เกินกำหนด/);

    // หลอก header ว่าเล็ก แต่หลัง deflate จริงมีอัตราการบีบอัดเกิน MAX_XLSX_COMPRESSION_RATIO
    const lyingRatioZip = buildZipBuffer([
      {
        name: 'ratio.txt',
        method: 8,
        compressedData: deflateRawSync(Buffer.alloc(2_000_000, 'A')),
        declaredUncompressedSize: 100,
      },
    ]);
    assert.throws(() => validateXlsxZipSafety(lyingRatioZip), /อัตราการบีบอัดสูงผิดปกติ/);

    // กินงบ 20MB เต็มแล้ว remainingBudget === 0 และมี entry ถัดไป → ไม่ชน ERR_OUT_OF_RANGE
    const halfBudget = Buffer.alloc(MAX_XLSX_ENTRY_BYTES, 0x41);
    const exhaustedBudgetZip = buildZipBuffer([
      { name: 's1.txt', method: 0, data: halfBudget, declaredUncompressedSize: 100 },
      { name: 's2.txt', method: 0, data: halfBudget, declaredUncompressedSize: 100 },
      { name: 's3.txt', method: 0, data: 'x', declaredUncompressedSize: 1 },
    ]);
    assert.throws(() => validateXlsxZipSafety(exhaustedBudgetZip), /ขนาดหลังแตกไฟล์เกินกำหนด/);
  });

  it('ปฏิเสธไฟล์เข้ารหัส และ CD กับ LFH ไม่ตรงกัน (ชื่อไฟล์/method)', () => {
    const encryptedCd = buildZipBuffer([{ name: 'a.xml', method: 0, data: '<a/>', cdFlags: 0x01 }]);
    assert.throws(() => validateXlsxZipSafety(encryptedCd), /เข้ารหัสยังไม่รองรับ/);

    const encryptedLh = buildZipBuffer([{ name: 'a.xml', method: 0, data: '<a/>', lhFlags: 0x01 }]);
    assert.throws(() => validateXlsxZipSafety(encryptedLh), /เข้ารหัสยังไม่รองรับ/);

    const mismatchMethod = buildZipBuffer([{ name: 'a.xml', method: 0, lhMethod: 8, data: '<a/>' }]);
    assert.throws(() => validateXlsxZipSafety(mismatchMethod), /โครงสร้างไฟล์ Excel ไม่สอดคล้องกัน/);

    const mismatchName = buildZipBuffer([{ name: 'a.xml', lhName: 'b.xml', method: 0, data: '<a/>' }]);
    assert.throws(() => validateXlsxZipSafety(mismatchName), /โครงสร้างไฟล์ Excel ไม่สอดคล้องกัน/);
  });

  it('ปฏิเสธ header/stream เสียหาย และ stored entry เกินงบ', () => {
    const badCdSig = buildZipBuffer([{ name: 'a.xml', data: '<a/>', cdSig: 0xdeadbeef }]);
    assert.throws(() => validateXlsxZipSafety(badCdSig), /อ่านไฟล์ Excel ไม่สำเร็จ/);

    const badLocalSig = buildZipBuffer([{ name: 'a.xml', data: '<a/>', localSig: 0xdeadbeef }]);
    assert.throws(() => validateXlsxZipSafety(badLocalSig), /อ่านไฟล์ Excel ไม่สำเร็จ/);

    const corruptDeflate = buildZipBuffer([
      {
        name: 'a.xml',
        method: 8,
        compressedData: Buffer.from([0xff, 0xff, 0xff, 0xff]),
        declaredUncompressedSize: 4,
      },
    ]);
    assert.throws(() => validateXlsxZipSafety(corruptDeflate), /อ่านไฟล์ Excel ไม่สำเร็จ/);
  });

  it('ปฏิเสธ XXE (<!DOCTYPE / <!ENTITY) ใน .xml / .rels ทั้ง UTF-8, UTF-16LE และ UTF-16BE (มีและไม่มี BOM)', () => {
    const xxeXml = buildZipBuffer([
      {
        name: 'xl/workbook.xml',
        data: '<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY x SYSTEM "file:///etc/passwd">]><a/>',
      },
    ]);
    assert.throws(() => validateXlsxZipSafety(xxeXml), /โครงสร้าง XML ที่ไม่อนุญาต/);

    const xxeRels = buildZipBuffer([
      { name: '_rels/.rels', data: '<!ENTITY evil SYSTEM "http://evil.local">' },
    ]);
    assert.throws(() => validateXlsxZipSafety(xxeRels), /โครงสร้าง XML ที่ไม่อนุญาต/);

    const lePayload = Buffer.from('<!DOCTYPE foo><a/>', 'utf16le');
    const utf16LeBom = buildZipBuffer([
      { name: 'xl/workbook.xml', data: Buffer.concat([Buffer.from([0xff, 0xfe]), lePayload]) },
    ]);
    assert.throws(() => validateXlsxZipSafety(utf16LeBom), /โครงสร้าง XML ที่ไม่อนุญาต/);

    const utf16LeNoBom = buildZipBuffer([{ name: 'xl/workbook.xml', data: lePayload }]);
    assert.throws(() => validateXlsxZipSafety(utf16LeNoBom), /โครงสร้าง XML ที่ไม่อนุญาต/);

    const bePayload = Buffer.from('<!ENTITY x SYSTEM "http://evil.local">', 'utf16le').swap16();
    const utf16BeBom = buildZipBuffer([
      { name: 'xl/workbook.xml', data: Buffer.concat([Buffer.from([0xfe, 0xff]), bePayload]) },
    ]);
    assert.throws(() => validateXlsxZipSafety(utf16BeBom), /โครงสร้าง XML ที่ไม่อนุญาต/);

    const utf16BeNoBom = buildZipBuffer([{ name: '_rels/.rels', data: bePayload }]);
    assert.throws(() => validateXlsxZipSafety(utf16BeNoBom), /โครงสร้าง XML ที่ไม่อนุญาต/);
  });

  it('ปฏิเสธ multi-disk ZIP และตรวจ ZIP64 ของ diskNumber / cdStartDisk', () => {
    for (const eocdOverrides of [{ diskNumber: 0xffff }, { cdStartDisk: 0xffff }]) {
      const zip64 = buildZipBuffer([{ name: 'a.xml', method: 0, data: '<a/>' }], { eocdOverrides });
      assert.throws(() => validateXlsxZipSafety(zip64), /ZIP64/);
    }

    for (const eocdOverrides of [{ diskNumber: 1 }, { cdStartDisk: 1 }, { diskEntries: 2, entryCount: 1 }]) {
      const multiDisk = buildZipBuffer([{ name: 'a.xml', method: 0, data: '<a/>' }], { eocdOverrides });
      assert.throws(() => validateXlsxZipSafety(multiDisk), /แบ่งหลายไฟล์/);
    }

    const diskStartEntry = buildZipBuffer([{ name: 'a.xml', method: 0, data: '<a/>', diskNumberStart: 1 }]);
    assert.throws(() => validateXlsxZipSafety(diskStartEntry), /แบ่งหลายไฟล์/);
  });

  it('ปฏิเสธช่วง byte ที่ซ้อนทับกัน แต่ยอมรับเมื่อเรียงสลับลำดับโดยไม่ซ้อนทับ', () => {
    const sameOffset = buildZipBuffer([
      { name: 'a.xml', method: 0, data: 'AAA' },
      { name: 'a.xml', method: 0, data: 'AAA', localHeaderOffset: 0 },
    ]);
    assert.throws(() => validateXlsxZipSafety(sameOffset), /โครงสร้างไฟล์ Excel ไม่สอดคล้องกัน/);

    const partialOverlap = buildZipBuffer([
      {
        name: 'a.xml',
        method: 0,
        data: 'XXXX',
        declaredCompressedSize: 39,
        declaredUncompressedSize: 39,
      },
      { name: 'b.xml', method: 0, data: 'BBB' },
    ]);
    assert.throws(() => validateXlsxZipSafety(partialOverlap), /โครงสร้างไฟล์ Excel ไม่สอดคล้องกัน/);

    const reversedNonOverlapping = buildZipBuffer(
      [
        { name: 'a.xml', method: 0, data: 'AAA' },
        { name: 'b.xml', method: 0, data: 'BBB' },
      ],
      { reverseCdOrder: true },
    );
    assert.doesNotThrow(() => validateXlsxZipSafety(reversedNonOverlapping));
  });

  it('ปฏิเสธ compressedSize === 0 เมื่อ uncompressedSize > 0 และยอมรับไฟล์ว่าง (0/0)', () => {
    for (const method of [8, 0]) {
      const zeroCompressed = buildZipBuffer([
        {
          name: 'a.xml',
          method,
          compressedData: Buffer.alloc(0),
          declaredCompressedSize: 0,
          declaredUncompressedSize: 5,
        },
      ]);
      assert.throws(() => validateXlsxZipSafety(zeroCompressed), /โครงสร้างไฟล์ Excel ไม่สอดคล้องกัน/);
    }

    const emptyStored = buildZipBuffer([{ name: 'empty.xml', method: 0, data: '' }]);
    assert.doesNotThrow(() => validateXlsxZipSafety(emptyStored));
  });
});
