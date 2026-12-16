import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { rateLimitKey } from '../../src/middleware/rateLimit.js';

/** เทสต์คีย์ของ rate limit — ต้องคิดตาม IP จริง ไม่ใช่ IP ของ proxy/tunnel */

describe('rateLimitKey', () => {
  it('ใช้ IP ของผู้เรียกเป็นคีย์', () => {
    assert.equal(rateLimitKey({ ip: '203.0.113.9' }), '203.0.113.9');
  });

  it('อ่าน CF-Connecting-IP เมื่ออยู่หลัง Cloudflare Tunnel (TRUST_PROXY เปิดในเทสต์)', () => {
    assert.equal(
      rateLimitKey({ ip: '127.0.0.1', headers: { 'cf-connecting-ip': '198.51.100.7' } }),
      '198.51.100.7',
    );
  });

  it('ถอยไปใช้ socket.remoteAddress เมื่อไม่มี req.ip', () => {
    assert.equal(rateLimitKey({ socket: { remoteAddress: '192.0.2.10' } }), '192.0.2.10');
  });

  it('จัดกลุ่ม IPv6 ในช่วงเดียวกันให้เป็นคีย์เดียว (กันหมุน IP หนีโควตา)', () => {
    const first = rateLimitKey({ ip: '2001:db8:1:2::1' });
    const second = rateLimitKey({ ip: '2001:db8:1:2::9999' });
    assert.equal(first, second);
    assert.notEqual(first, '2001:db8:1:2::1');
  });

  it('อ่าน IP ไม่ได้ → ใช้คีย์กลาง "unknown"', () => {
    assert.equal(rateLimitKey({}), 'unknown');
    assert.equal(rateLimitKey(null), 'unknown');
  });
});
