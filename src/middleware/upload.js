import { extname } from 'node:path';
import multer from 'multer';
import { ApiError } from '../lib/errors.js';

/**
 * อัปโหลดไฟล์สำหรับนำเข้าข้อมูล (CSV / Excel)
 * - เก็บใน memory (ไม่เขียนลงดิสก์) เพราะอ่านแล้วทิ้งทันที
 * - จำกัดขนาด 5 MB และ 1 ไฟล์ต่อคำขอ
 * - ตรวจนามสกุลก่อน แล้วให้ชั้นถัดไปตรวจเนื้อหาอีกครั้ง
 */

export const MAX_IMPORT_FILE_BYTES = 5 * 1024 * 1024;
export const MAX_IMPORT_FIELD_BYTES = 8 * 1024;
export const ALLOWED_IMPORT_EXTENSIONS = ['.csv', '.xlsx'];

const MULTER_ERROR_MESSAGES = {
  LIMIT_FILE_SIZE: () => `ไฟล์ใหญ่เกิน ${MAX_IMPORT_FILE_BYTES / 1024 / 1024} MB`,
  LIMIT_UNEXPECTED_FILE: (error, field) => `ไม่รู้จักฟิลด์ไฟล์ "${error.field}" — ใช้ฟิลด์ชื่อ "${field}"`,
  LIMIT_FIELD_COUNT: () => 'ไม่อนุญาตให้ส่งฟิลด์ข้อความเพิ่มเติมในคำขออัปโหลดไฟล์',
  LIMIT_PART_COUNT: () => 'จำนวนส่วนข้อมูลในคำขออัปโหลดไฟล์เกินกำหนด',
  LIMIT_FIELD_VALUE: () => 'ขนาดข้อมูลฟิลด์ในคำขออัปโหลดไฟล์ใหญ่เกินกำหนด',
  LIMIT_FILE_COUNT: () => 'อัปโหลดได้ครั้งละ 1 ไฟล์เท่านั้น',
};

/** ตรวจ magic bytes ของไฟล์ .xlsx (ต้องเป็นไฟล์ ZIP ที่ขึ้นต้นด้วย PK\x03\x04 / \x05\x06 / \x07\x08) */
function isZipMagicBytes(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 4) return false;
  return (
    buffer[0] === 0x50 &&
    buffer[1] === 0x4b &&
    ((buffer[2] === 0x03 && buffer[3] === 0x04) ||
      (buffer[2] === 0x05 && buffer[3] === 0x06) ||
      (buffer[2] === 0x07 && buffer[3] === 0x08))
  );
}

/** ตรวจว่าเนื้อหาไม่ใช่ไฟล์ไบนารีหรือมี NUL byte ปลอมเป็น .csv (รองรับทั้ง UTF-8 และ Windows-874) */
function containsBinaryOrNulBytes(buffer) {
  if (!Buffer.isBuffer(buffer)) return false;
  for (let i = 0; i < buffer.length; i += 1) {
    const byte = buffer[i];
    if (
      byte === 0x00 ||
      byte < 0x09 ||
      byte === 0x0b ||
      byte === 0x0c ||
      (byte >= 0x0e && byte <= 0x1f) ||
      byte === 0x7f
    ) {
      return true;
    }
  }
  return false;
}

function validateUploadedFileContent(file) {
  if (!file) return null;
  const ext = extname(file.originalname ?? '').toLowerCase();

  if (ext === '.xlsx' && !isZipMagicBytes(file.buffer)) {
    return ApiError.badRequest('เนื้อหาไฟล์ไม่ใช่ไฟล์ .xlsx ที่ถูกต้อง (signature ไม่ตรง)');
  }

  if (ext === '.csv' && containsBinaryOrNulBytes(file.buffer)) {
    return ApiError.badRequest('เนื้อหาไฟล์ไม่ใช่ข้อความ CSV ที่ถูกต้อง (พบข้อมูลไบนารีหรือ NUL byte)');
  }

  return null;
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_IMPORT_FILE_BYTES,
    files: 1,
    fields: 0,
    fieldSize: MAX_IMPORT_FIELD_BYTES,
    parts: 2,
    headerPairs: 50,
  },
  fileFilter(req, file, callback) {
    const ext = extname(file.originalname ?? '').toLowerCase();
    if (!ALLOWED_IMPORT_EXTENSIONS.includes(ext)) {
      callback(
        ApiError.badRequest(
          `รองรับเฉพาะไฟล์ ${ALLOWED_IMPORT_EXTENSIONS.join(', ')} (ได้รับ "${ext || file.originalname}")`,
        ),
      );
      return;
    }
    callback(null, true);
  },
});

/** ห่อ multer เพื่อแปลง MulterError เป็น ApiError (รูปแบบ error เดียวกับทั้งระบบ) */
export function uploadSingleFile(field = 'file') {
  const handler = upload.single(field);

  return (req, res, next) => {
    handler(req, res, (error) => {
      if (!error) {
        const contentError = validateUploadedFileContent(req.file);
        next(contentError ?? undefined);
        return;
      }
      if (error instanceof multer.MulterError) {
        const formatter = MULTER_ERROR_MESSAGES[error.code];
        const message = formatter ? formatter(error, field) : `อัปโหลดไฟล์ไม่สำเร็จ: ${error.message}`;
        next(ApiError.badRequest(message));
        return;
      }
      next(error);
    });
  };
}
