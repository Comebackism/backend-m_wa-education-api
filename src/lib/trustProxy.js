import { isIP } from 'node:net';

/**
 * แปลงค่า `TRUST_PROXY` จาก environment → ค่าที่ Express ใช้ตั้ง `app.set('trust proxy', ...)`
 *
 * ทำไมต้องมี: ตอนรันหลัง reverse proxy / Cloudflare Tunnel ทุก request จะมาจาก proxy
 * (เช่น 127.0.0.1) ทำให้ `req.ip` เป็น IP ของ proxy ไม่ใช่ของผู้ใช้จริง
 * ซึ่งกระทบทั้ง "จำกัด IP ตอนสอบ" และ rate limit
 *
 * ค่าที่รับได้
 *   - ไม่ตั้งค่า      → production ใช้ 1 hop, โหมดอื่นปิด (false)
 *   - `true` / `false` → เชื่อ proxy ทุกชั้น / ไม่เชื่อเลย
 *   - ตัวเลข `0`–`10`  → จำนวน hop ที่เชื่อ (แบบเดียวกับ Express)
 *   - ชื่อช่วง / IP / CIDR คั่นด้วย `,` เช่น `loopback`, `10.0.0.0/8`
 */

/** จำนวน hop สูงสุดที่ยอมให้ตั้ง (กันตั้งพลาดแล้วเชื่อ proxy เกินจำเป็น) */
const MAX_HOPS = 10;

/** ชื่อช่วง IP ที่ Express รองรับ */
const NAMED_RANGES = new Set(['loopback', 'linklocal', 'uniquelocal']);

function isValidIpOrCidr(token) {
  const slashIndex = token.indexOf('/');
  if (slashIndex === -1) return isIP(token) !== 0;

  if (token.indexOf('/', slashIndex + 1) !== -1) return false;

  const address = token.slice(0, slashIndex);
  const prefixText = token.slice(slashIndex + 1);
  if (!/^\d{1,3}$/.test(prefixText)) return false;

  const kind = isIP(address);
  if (kind === 0) return false;

  const prefix = Number(prefixText);
  const maxPrefix = kind === 4 ? 32 : 128;
  return prefix >= 0 && prefix <= maxPrefix;
}

/** ค่า TRUST_PROXY ที่ตั้งไว้ถูกต้องหรือไม่ */
export function isValidTrustProxy(raw) {
  if (typeof raw !== 'string') return false;

  const text = raw.trim();
  if (text === '') return false;
  if (text === 'true' || text === 'false') return true;

  if (/^\d+$/.test(text)) {
    const hops = Number(text);
    return hops >= 0 && hops <= MAX_HOPS;
  }

  return text.split(',').every((token) => {
    const part = token.trim();
    if (part === '') return false;
    if (NAMED_RANGES.has(part)) return true;
    return isValidIpOrCidr(part);
  });
}

/** ค่าที่จะส่งให้ `app.set('trust proxy', ...)` */
export function resolveTrustProxy(raw, { isProduction = false } = {}) {
  const fallback = isProduction ? 1 : false;
  if (raw === undefined || raw === null) return fallback;

  const text = String(raw).trim();
  if (text === '') return fallback;
  if (text === 'true') return true;
  if (text === 'false') return false;
  if (/^\d+$/.test(text)) return Number(text);

  return text;
}

/**
 * เปิดอยู่หรือไม่ — ใช้ตัดสินว่าไว้ใจ header ที่ proxy แนบมาได้ไหม
 * (`0` และ `false` = ปิด)
 */
export function isTrustProxyEnabled(value) {
  return value !== false && value !== 0;
}
