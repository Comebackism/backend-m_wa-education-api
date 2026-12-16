import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { isTrustProxyEnabled, isValidTrustProxy, resolveTrustProxy } from '../../src/lib/trustProxy.js';

/** เทสต์การแปลงค่า TRUST_PROXY (ใช้ตอนรันหลัง reverse proxy / Cloudflare Tunnel) */

describe('isValidTrustProxy', () => {
  it('รับ true/false', () => {
    assert.equal(isValidTrustProxy('true'), true);
    assert.equal(isValidTrustProxy('false'), true);
  });

  it('รับจำนวน hop 0–10 (ตัดช่องว่างหัวท้าย)', () => {
    assert.equal(isValidTrustProxy('0'), true);
    assert.equal(isValidTrustProxy(' 3 '), true);
    assert.equal(isValidTrustProxy('10'), true);
  });

  it('จำนวน hop เกิน 10 หรือติดลบ → ไม่รับ', () => {
    assert.equal(isValidTrustProxy('11'), false);
    assert.equal(isValidTrustProxy('-1'), false);
  });

  it('รับชื่อช่วงที่ Express รองรับ และรายการ IP/CIDR คั่นด้วย ,', () => {
    assert.equal(isValidTrustProxy('loopback'), true);
    assert.equal(isValidTrustProxy('linklocal, uniquelocal'), true);
    assert.equal(isValidTrustProxy('10.0.0.0/8'), true);
    assert.equal(isValidTrustProxy('192.168.1.1, ::1'), true);
    assert.equal(isValidTrustProxy('2001:db8::/32, ::ffff:192.168.1.0/120'), true);
  });

  it('ค่าที่ไม่รู้จัก/ว่าง/ไม่ใช่สตริง/IP หรือ prefix ผิดรูปแบบ → ไม่รับ', () => {
    assert.equal(isValidTrustProxy(''), false);
    assert.equal(isValidTrustProxy('   '), false);
    assert.equal(isValidTrustProxy('zzz'), false);
    assert.equal(isValidTrustProxy('1.2.3.4,'), false);
    assert.equal(isValidTrustProxy('...'), false);
    assert.equal(isValidTrustProxy('///'), false);
    assert.equal(isValidTrustProxy('1.2.3.4/99'), false);
    assert.equal(isValidTrustProxy('1.2.3.4/abc'), false);
    assert.equal(isValidTrustProxy('1.2.3.4/24/8'), false);
    assert.equal(isValidTrustProxy('2001:db8::/129'), false);
    assert.equal(isValidTrustProxy('999.1.1.1'), false);
    assert.equal(isValidTrustProxy('010.0.0.1'), false);
    assert.equal(isValidTrustProxy(123), false);
    assert.equal(isValidTrustProxy(undefined), false);
  });
});

describe('resolveTrustProxy', () => {
  it('ไม่ตั้งค่า → production ใช้ 1 hop, โหมดอื่นปิด', () => {
    assert.equal(resolveTrustProxy(undefined), false);
    assert.equal(resolveTrustProxy(undefined, { isProduction: true }), 1);
    assert.equal(resolveTrustProxy(null, { isProduction: true }), 1);
  });

  it('ค่าว่าง → ใช้ค่าเริ่มต้นตามโหมด', () => {
    assert.equal(resolveTrustProxy(''), false);
    assert.equal(resolveTrustProxy('  ', { isProduction: true }), 1);
  });

  it('true/false ผ่านตรง ๆ', () => {
    assert.equal(resolveTrustProxy('true'), true);
    assert.equal(resolveTrustProxy('false'), false);
  });

  it('ตัวเลข → number', () => {
    assert.equal(resolveTrustProxy('0'), 0);
    assert.equal(resolveTrustProxy('2'), 2);
  });

  it('ชื่อช่วง/รายการ IP → คืนสตริงเดิมให้ Express ตีความ', () => {
    assert.equal(resolveTrustProxy('loopback'), 'loopback');
    assert.equal(resolveTrustProxy('10.0.0.0/8, 172.16.0.0/12'), '10.0.0.0/8, 172.16.0.0/12');
  });
});

describe('isTrustProxyEnabled', () => {
  it('false และ 0 = ปิด', () => {
    assert.equal(isTrustProxyEnabled(false), false);
    assert.equal(isTrustProxyEnabled(0), false);
  });

  it('ค่าอื่น ๆ = เปิด', () => {
    assert.equal(isTrustProxyEnabled(true), true);
    assert.equal(isTrustProxyEnabled(1), true);
    assert.equal(isTrustProxyEnabled(2), true);
    assert.equal(isTrustProxyEnabled('loopback'), true);
  });
});
