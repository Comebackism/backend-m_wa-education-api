import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { z } from 'zod';

import {
  MAX_BCRYPT_BYTES,
  MIN_PASSWORD_LENGTH,
  booleanQuery,
  idParams,
  isWithinBcryptByteLimit,
  optionalQueryString,
  paginationQuery,
  passwordSchema,
  uuid,
  withPagination,
} from '../../src/validators/common.js';

const VALID_UUID = '11111111-1111-4111-8111-111111111111';

describe('uuid & idParams', () => {
  it('รับ UUID ที่ถูกต้องและปฏิเสธค่าที่ไม่ใช่ UUID', () => {
    assert.equal(uuid.safeParse(VALID_UUID).success, true);
    assert.equal(uuid.safeParse('not-a-uuid').success, false);
    assert.equal(uuid.safeParse('').success, false);
  });

  it('idParams ใช้ key เริ่มต้นเป็น "id" และปรับชื่อ key ได้', () => {
    const defaultSchema = idParams();
    assert.deepEqual(defaultSchema.parse({ id: VALID_UUID }), { id: VALID_UUID });
    assert.equal(defaultSchema.safeParse({ id: 'bad' }).success, false);

    const examSchema = idParams('examId');
    assert.deepEqual(examSchema.parse({ examId: VALID_UUID }), { examId: VALID_UUID });
    assert.equal(examSchema.safeParse({ id: VALID_UUID }).success, false);
  });
});

describe('optionalQueryString', () => {
  it('trim ช่องว่างรอบคำ และปฏิเสธสตริงว่างล้วนหรือยาวเกิน 100 ตัวอักษร', () => {
    assert.equal(optionalQueryString.parse(undefined), undefined);
    assert.equal(optionalQueryString.parse('  math 101  '), 'math 101');
    assert.equal(optionalQueryString.safeParse('').success, false);
    assert.equal(optionalQueryString.safeParse('   ').success, false);
    assert.equal(optionalQueryString.safeParse('a'.repeat(101)).success, false);
  });
});

describe('passwordSchema & isWithinBcryptByteLimit', () => {
  it('บังคับความยาว >= 8 ตัวอักษร และ <= 72 UTF-8 bytes', () => {
    assert.equal(MIN_PASSWORD_LENGTH, 8);
    assert.equal(MAX_BCRYPT_BYTES, 72);
    assert.equal(isWithinBcryptByteLimit('Password1!'), true);
    assert.equal(isWithinBcryptByteLimit('ก'.repeat(24)), true); // 72 bytes
    assert.equal(isWithinBcryptByteLimit('ก'.repeat(25)), false); // 75 bytes > 72
    assert.equal(isWithinBcryptByteLimit(null), false);

    assert.equal(passwordSchema.safeParse('Password1!').success, true);
    assert.equal(passwordSchema.safeParse('short').success, false);
    assert.equal(passwordSchema.safeParse('a'.repeat(73)).success, false);
    assert.equal(passwordSchema.safeParse('ก'.repeat(25)).success, false);
  });
});

describe('booleanQuery', () => {
  it('แปลง "true"/"false" และ undefined เป็น boolean ตามกำหนด', () => {
    assert.equal(booleanQuery.parse('true'), true);
    assert.equal(booleanQuery.parse('false'), false);
    assert.equal(booleanQuery.parse(undefined), false);
    assert.equal(booleanQuery.safeParse('1').success, false);
    assert.equal(booleanQuery.safeParse('yes').success, false);
  });
});

describe('paginationQuery & withPagination', () => {
  it('ปล่อย undefined เมื่อไม่ได้ส่ง และ coerce เลขจำนวนเต็มเมื่อส่งมา', () => {
    const base = z.object(paginationQuery);
    assert.deepEqual(base.parse({}), {});
    assert.deepEqual(base.parse({ page: '2', limit: '25' }), { page: 2, limit: 25 });
  });

  it('ปฏิเสธ page < 1, limit < 1, limit > 100 และทศนิยม', () => {
    const base = z.object(paginationQuery);
    assert.equal(base.safeParse({ page: '0' }).success, false);
    assert.equal(base.safeParse({ limit: '0' }).success, false);
    assert.equal(base.safeParse({ limit: '101' }).success, false);
    assert.equal(base.safeParse({ page: '1.5' }).success, false);
  });

  it('withPagination รวม filter ของปลายทางเข้ากับ paginationQuery ได้', () => {
    const schema = withPagination({
      q: optionalQueryString,
      status: z.enum(['DRAFT', 'PUBLISHED']).optional(),
    });
    const parsed = schema.parse({ q: '  quiz ', status: 'DRAFT', page: '3', limit: '10' });
    assert.deepEqual(parsed, { q: 'quiz', status: 'DRAFT', page: 3, limit: 10 });
  });
});
