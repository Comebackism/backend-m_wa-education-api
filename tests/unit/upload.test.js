import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import {
  ALLOWED_IMPORT_EXTENSIONS,
  MAX_IMPORT_FIELD_BYTES,
  MAX_IMPORT_FILE_BYTES,
  uploadSingleFile,
} from '../../src/middleware/upload.js';
import { errorHandler } from '../../src/middleware/error.js';

/**
 * เทสต์ middleware อัปโหลดไฟล์ (multer) ผ่าน Express จริง
 * - แปลง MulterError เป็น ApiError รูปแบบเดียวกับทั้งระบบ
 */

let server;
let baseUrl;

before(async () => {
  const app = express();
  app.post('/upload', uploadSingleFile('file'), (req, res) => {
    res.json({ name: req.file.originalname, size: req.file.size });
  });
  app.use(errorHandler);

  server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

async function postFile(field, filename, content) {
  const form = new FormData();
  form.append(field, new Blob([content]), filename);
  const response = await fetch(`${baseUrl}/upload`, { method: 'POST', body: form });
  return { status: response.status, data: await response.json() };
}

describe('ค่าคงที่ของ upload', () => {
  it('รองรับเฉพาะ .csv และ .xlsx', () => {
    assert.deepEqual(ALLOWED_IMPORT_EXTENSIONS, ['.csv', '.xlsx']);
  });

  it('จำกัดขนาดไฟล์ 5 MB และขนาดฟิลด์ 8 KB', () => {
    assert.equal(MAX_IMPORT_FILE_BYTES, 5 * 1024 * 1024);
    assert.equal(MAX_IMPORT_FIELD_BYTES, 8 * 1024);
  });
});

describe('uploadSingleFile', () => {
  it('ไฟล์ .csv ผ่าน → เขียน req.file', async () => {
    const { status, data } = await postFile('file', 'students.csv', 'a,b\n1,2\n');
    assert.equal(status, 200);
    assert.equal(data.name, 'students.csv');
    assert.ok(data.size > 0);
  });

  it('ไฟล์ .xlsx ที่มี ZIP PK magic bytes ผ่าน → เขียน req.file', async () => {
    const zipLike = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00, 0x00, 0x00]);
    const { status, data } = await postFile('file', 'students.xlsx', zipLike);
    assert.equal(status, 200);
    assert.equal(data.name, 'students.xlsx');
    assert.equal(data.size, zipLike.length);
  });

  it('ไฟล์ปลอมนามสกุล .xlsx ที่ไม่ใช่ ZIP signature → 400', async () => {
    const { status, data } = await postFile('file', 'fake.xlsx', '<html>not excel</html>');
    assert.equal(status, 400);
    assert.match(data.error.message, /\.xlsx/);
  });

  it('ไฟล์ไบนารี/มี NUL byte ปลอมเป็น .csv → 400', async () => {
    const binaryPayload = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0x01]);
    const { status, data } = await postFile('file', 'fake.csv', binaryPayload);
    assert.equal(status, 400);
    assert.match(data.error.message, /CSV/);
  });

  it('ไฟล์ .csv ภาษาไทย (Windows-874) ผ่าน', async () => {
    const cp874Like = Buffer.from([0xca, 0xc1, 0x2c, 0x31, 0x0d, 0x0a]);
    const { status } = await postFile('file', 'thai.csv', cp874Like);
    assert.equal(status, 200);
  });

  it('นามสกุลไม่รองรับ → 400', async () => {
    const { status, data } = await postFile('file', 'note.txt', 'hello');
    assert.equal(status, 400);
    assert.match(data.error.message, /รองรับเฉพาะไฟล์/);
  });

  it('ชื่อฟิลด์ผิด → 400 พร้อมบอกชื่อฟิลด์ที่ถูก', async () => {
    const { status, data } = await postFile('document', 'a.csv', 'a,b\n');
    assert.equal(status, 400);
    assert.match(data.error.message, /"file"/);
  });

  it('ไฟล์ใหญ่เกินกำหนด → 400', async () => {
    const { status, data } = await postFile('file', 'big.csv', Buffer.alloc(MAX_IMPORT_FILE_BYTES + 1024));
    assert.equal(status, 400);
    assert.match(data.error.message, /ใหญ่เกิน/);
  });

  it('ส่ง text field ปนใน multipart → 400 (LIMIT_FIELD_COUNT)', async () => {
    const form = new FormData();
    form.append('extra', 'unexpected-text');
    form.append('file', new Blob(['a,b\n1,2\n']), 'students.csv');
    const response = await fetch(`${baseUrl}/upload`, { method: 'POST', body: form });
    const data = await response.json();
    assert.equal(response.status, 400);
    assert.match(data.error.message, /ฟิลด์ข้อความเพิ่มเติม/);
  });

  it('ส่ง text field ขนาดใหญ่เกิน MAX_IMPORT_FIELD_BYTES → 400 (LIMIT_FIELD_VALUE)', async () => {
    const form = new FormData();
    form.append('extra', 'x'.repeat(MAX_IMPORT_FIELD_BYTES + 128));
    const response = await fetch(`${baseUrl}/upload`, { method: 'POST', body: form });
    const data = await response.json();
    assert.equal(response.status, 400);
    assert.match(data.error.message, /ขนาดข้อมูลฟิลด์|ฟิลด์ข้อความเพิ่มเติม/);
  });

  it('ส่งไฟล์เกินจำนวนที่กำหนด → 400 (LIMIT_FILE_COUNT / LIMIT_PART_COUNT)', async () => {
    const form = new FormData();
    form.append('file', new Blob(['a,b\n1,2\n']), 'students1.csv');
    form.append('file', new Blob(['a,b\n3,4\n']), 'students2.csv');
    const response = await fetch(`${baseUrl}/upload`, { method: 'POST', body: form });
    const data = await response.json();
    assert.equal(response.status, 400);
    assert.match(data.error.message, /ครั้งละ 1 ไฟล์|ส่วนข้อมูล/);
  });
});
