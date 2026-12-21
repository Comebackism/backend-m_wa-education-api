import { z } from 'zod';

/** UUID ตามรูปแบบของ Prisma @db.Uuid */
export const uuid = z.uuid();

export const idParams = (key = 'id') => z.object({ [key]: uuid });

/** query string แบบ optional */
export const optionalQueryString = z.string().trim().min(1).max(100).optional();

export const MIN_PASSWORD_LENGTH = 8;
export const MAX_BCRYPT_BYTES = 72;

export function hasAtMostTwoDecimals(value) {
  return (
    typeof value === 'number' &&
    Number.isFinite(value) &&
    Math.abs(value * 100 - Math.round(value * 100)) < 1e-6
  );
}

export function maxTwoDecimals(schema, message = 'ต้องมีทศนิยมไม่เกิน 2 ตำแหน่ง') {
  return schema.refine(hasAtMostTwoDecimals, { message });
}

export function isWithinBcryptByteLimit(value) {
  return typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= MAX_BCRYPT_BYTES;
}

export const passwordSchema = z
  .string()
  .min(MIN_PASSWORD_LENGTH, `รหัสผ่านต้องมีอย่างน้อย ${MIN_PASSWORD_LENGTH} ตัวอักษร`)
  .max(MAX_BCRYPT_BYTES, `รหัสผ่านยาวได้ไม่เกิน ${MAX_BCRYPT_BYTES} ตัวอักษร`)
  .refine(isWithinBcryptByteLimit, {
    message: `รหัสผ่านยาวได้ไม่เกิน ${MAX_BCRYPT_BYTES} bytes (UTF-8)`,
  });

/** บังคับให้ query เป็น boolean */
export const booleanQuery = z
  .enum(['true', 'false'])
  .optional()
  .transform((value) => value === 'true');

/**
 * ?page= & ?limit= สำหรับ list endpoint
 *
 * ทั้งคู่เป็น optional (ไม่มี default) เพื่อให้แยกได้ว่า "client ไม่ได้ขอแบ่งหน้า"
 * → endpoint จะคืนทั้งหมดเหมือนพฤติกรรมเดิม
 */
export const paginationQuery = {
  page: z.coerce.number().int().min(1).optional(),
  limit: z.coerce.number().int().min(1).max(100).optional(),
};

/** แทรก paginationQuery เข้า schema ของ query ได้ เช่น z.object({ q, ...paginationQuery }) */
export const withPagination = (shape = {}) => z.object({ ...shape, ...paginationQuery });
