import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { env, isProduction } from '../config/env.js';
import { getClientIp } from '../lib/ipAllowlist.js';
import { verifyAccessToken, verifyRefreshToken } from '../lib/jwt.js';
import { extractBearerToken } from './auth.js';

const jsonMessage = (message) => ({
  error: { code: 'TOO_MANY_REQUESTS', message },
});

/**
 * เพดานของ production ตรึงไว้ในโค้ด ไม่ขึ้นกับ env
 * เพื่อกันตั้ง env ผิดแล้วหลุดการกัน brute-force
 */
const PROD_GLOBAL_API_LIMIT = 600; // ครั้ง / 15 นาที
const PROD_LOGIN_LIMIT = 10; // ครั้ง / 15 นาที
const PROD_LOGIN_ACCOUNT_LIMIT = 20; // ครั้ง / 15 นาที (กัน distributed brute-force หลาย IP ต่อบัญชีเดียว)
const PROD_REGISTER_LIMIT = 120; // ครั้ง / 1 ชั่วโมง (รองรับห้องเรียนสมัครพร้อมกันหลัง NAT)
const PROD_CHANGE_PASSWORD_LIMIT = 10; // ครั้ง / 15 นาที
const PROD_REFRESH_LIMIT = 30; // ครั้ง / 15 นาที
const PROD_LOGOUT_LIMIT = 30; // ครั้ง / 15 นาที
const PROD_JOIN_CLASSROOM_LIMIT = 10; // ครั้ง / 15 นาที
const PROD_IMPORT_LIMIT = 10; // ครั้ง / 15 นาที
const PROD_HEAVY_ACTION_LIMIT = 30; // ครั้ง / 15 นาที

/**
 * ปิด limiter เพื่อทดสอบได้ด้วย `RATE_LIMIT_DISABLED=true`
 * — มีผลเฉพาะโหมดที่ไม่ใช่ production เท่านั้น
 */
const skipWhenDisabled = () => !isProduction && env.RATE_LIMIT_DISABLED === 'true';

/**
 * คีย์ของโควตา = IP จริงของผู้ใช้
 * - หลัง reverse proxy / Cloudflare Tunnel ทุก request มาจาก IP เดียวกัน
 *   ถ้าใช้ `req.ip` ตรง ๆ ทุกคนจะแชร์โควตาร่วมกัน (ล็อกอินได้ 10 ครั้งรวมทั้งระบบ)
 * - ใช้ `ipKeyGenerator` ของ express-rate-limit เพื่อจัดกลุ่ม IPv6 ตามช่วง /56
 *   (ไม่ให้ผู้ใช้คนเดียวหมุน IPv6 หนีโควตา)
 */
export function rateLimitKey(req) {
  return ipKeyGenerator(getClientIp(req) || 'unknown');
}

/**
 * คีย์ของโควตาสำหรับเส้นทางที่ล็อกอินแล้ว: ผูกตาม `req.user.id` ก่อน
 * เพื่อกันคนเดียวใช้หลาย IP ยิงรัว และกันคนทั้งห้องเรียนที่อยู่หลัง NAT เดียวกันโดนบล็อกพร้อมกัน
 */
export function userOrIpRateLimitKey(req) {
  return req?.user?.id ? `user:${req.user.id}` : rateLimitKey(req);
}

/**
 * คีย์ของโควตาสำหรับ globalApiLimiter: ตรวจ access token ก่อนเข้าสู่ auth middleware
 * เพื่อแยกโควตานักเรียนแต่ละคนหลัง NAT ห้องสอบเดียวกัน (fallback เป็น IP เมื่อไม่มี/token ผิด)
 */
export function bearerOrIpRateLimitKey(req) {
  const token = extractBearerToken(req?.headers?.authorization);
  if (token) {
    try {
      const payload = verifyAccessToken(token);
      if (payload?.type === 'access' && typeof payload.sub === 'string' && payload.sub) {
        return `user:${payload.sub}`;
      }
    } catch {}
  }
  return rateLimitKey(req);
}

function normalizedEmailFromBody(req) {
  return typeof req?.body?.email === 'string' ? req.body.email.trim().toLowerCase() : '';
}

function hasJoinCodeInBody(req) {
  return typeof req?.body?.joinCode === 'string' && req.body.joinCode.trim() !== '';
}

/**
 * คีย์ของโควตา login รายเครื่อง+บัญชี: แยกตาม (IP, email)
 * เพื่อไม่ให้ทั้งห้องเรียนหลัง NAT เดียวกันล็อกกันเองเมื่อมีคนพิมพ์รหัสผ่านผิด
 */
export function loginRateLimitKey(req) {
  const email = normalizedEmailFromBody(req);
  return email ? `${rateLimitKey(req)}:${email}` : rateLimitKey(req);
}

/**
 * คีย์ของโควตา login รายบัญชี: นับรวมทุก IP ที่ยิงเข้าอีเมลเดียวกัน
 * เพื่อกัน distributed brute-force (credential stuffing)
 */
export function loginAccountRateLimitKey(req) {
  return `account:${normalizedEmailFromBody(req)}`;
}

/**
 * คีย์ของโควตาสำหรับ refresh / logout / logout-all:
 * ผูกตาม req.user.id (กรณี logout-all) หรือ sub ของ refresh token ก่อน
 * เพื่อไม่ให้ทั้งห้องสอบหลัง NAT เดียวกันแชร์โควตาต่ออายุ/ออกจากระบบร่วมกัน
 */
export function refreshTokenOrIpRateLimitKey(req) {
  if (req?.user?.id) return `user:${req.user.id}`;
  const token = req?.body?.refreshToken;
  if (typeof token === 'string' && token.trim() !== '') {
    try {
      const payload = verifyRefreshToken(token);
      if (payload?.type === 'refresh' && typeof payload.sub === 'string' && payload.sub) {
        return `user:${payload.sub}`;
      }
    } catch {}
  }
  return rateLimitKey(req);
}

/** ตัวเลือกที่ใช้ร่วมกันทุก limiter */
const limiterOptions = {
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  keyGenerator: rateLimitKey,
  skip: skipWhenDisabled,
};

function createLimiter({
  windowMs,
  limit,
  message,
  keyGenerator = rateLimitKey,
  skipSuccessfulRequests = false,
  skip = skipWhenDisabled,
}) {
  return rateLimit({
    ...limiterOptions,
    windowMs,
    limit,
    keyGenerator,
    skipSuccessfulRequests,
    skip,
    message: jsonMessage(message),
  });
}

/** กันยิง API รัว ๆ ระดับระบบ */
export const globalApiLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: isProduction ? PROD_GLOBAL_API_LIMIT : env.GLOBAL_RATE_LIMIT_MAX,
  keyGenerator: bearerOrIpRateLimitKey,
  message: 'เรียกใช้งานระบบถี่เกินไป กรุณาลองใหม่ภายหลัง',
});

/** กัน brute-force ที่ endpoint login รายเครื่อง+บัญชี (นับเฉพาะคำขอที่ล็อกอินไม่สำเร็จ) */
export const loginLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: isProduction ? PROD_LOGIN_LIMIT : env.LOGIN_RATE_LIMIT_MAX,
  keyGenerator: loginRateLimitKey,
  skipSuccessfulRequests: true,
  message: 'พยายามเข้าสู่ระบบหลายครั้งเกินไป กรุณาลองใหม่ภายหลัง',
});

/** กัน distributed brute-force รายบัญชี (นับทุก IP ต่อ 1 อีเมล เฉพาะคำขอที่ล็อกอินไม่สำเร็จ) */
export const loginAccountLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: PROD_LOGIN_ACCOUNT_LIMIT,
  keyGenerator: loginAccountRateLimitKey,
  skipSuccessfulRequests: true,
  skip: (req) => skipWhenDisabled() || !normalizedEmailFromBody(req),
  message: 'พยายามเข้าสู่ระบบด้วยบัญชีนี้หลายครั้งเกินไป กรุณาลองใหม่ภายหลัง',
});

/** กันการสร้างบัญชีรัว ๆ */
export const registerLimiter = createLimiter({
  windowMs: 60 * 60 * 1000,
  limit: isProduction ? PROD_REGISTER_LIMIT : env.REGISTER_RATE_LIMIT_MAX,
  message: 'สมัครสมาชิกหลายครั้งเกินไป กรุณาลองใหม่ภายหลัง',
});

/** กันเดารหัสห้องเรียน (joinCode) ผ่านหน้าสมัครนักเรียน (นับเฉพาะคำขอที่มี joinCode และไม่สำเร็จ) */
export const registerJoinCodeLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: PROD_JOIN_CLASSROOM_LIMIT,
  keyGenerator: rateLimitKey,
  skipSuccessfulRequests: true,
  skip: (req) => skipWhenDisabled() || !hasJoinCodeInBody(req),
  message: 'ลองกรอกรหัสเข้าห้องเรียนผิดหลายครั้งเกินไป กรุณาลองใหม่ภายหลัง',
});

/** กันเดารหัสผ่านปัจจุบันซ้ำ ๆ ที่ endpoint เปลี่ยนรหัสผ่าน (นับแยกตาม user id) */
export const changePasswordLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: isProduction ? PROD_CHANGE_PASSWORD_LIMIT : env.CHANGE_PASSWORD_RATE_LIMIT_MAX,
  keyGenerator: userOrIpRateLimitKey,
  message: 'เปลี่ยนรหัสผ่านหลายครั้งเกินไป กรุณาลองใหม่ภายหลัง',
});

/** กันยิง refresh token ซ้ำ/เดา token รัว ๆ */
export const refreshLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: PROD_REFRESH_LIMIT,
  keyGenerator: refreshTokenOrIpRateLimitKey,
  message: 'ต่ออายุ session หลายครั้งเกินไป กรุณาลองใหม่ภายหลัง',
});

/** กันยิง logout รัว ๆ */
export const logoutLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: PROD_LOGOUT_LIMIT,
  keyGenerator: refreshTokenOrIpRateLimitKey,
  message: 'ออกจากระบบหลายครั้งเกินไป กรุณาลองใหม่ภายหลัง',
});

/** กันเดารหัสเข้าร่วมห้องเรียน (joinCode) แบบ brute-force (นับเฉพาะคำขอที่ไม่สำเร็จ) */
export const joinClassroomLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: PROD_JOIN_CLASSROOM_LIMIT,
  keyGenerator: userOrIpRateLimitKey,
  skipSuccessfulRequests: true,
  message: 'ลองกรอกรหัสเข้าห้องเรียนผิดหลายครั้งเกินไป กรุณาลองใหม่ภายหลัง',
});

/** กันนำเข้าไฟล์ขนาดใหญ่รัว ๆ */
export const importLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: PROD_IMPORT_LIMIT,
  keyGenerator: userOrIpRateLimitKey,
  message: 'นำเข้าไฟล์หลายครั้งเกินไป กรุณาลองใหม่ภายหลัง',
});

/** กันเรียก endpoint ที่ใช้ทรัพยากรสูง (bcrypt/export) รัว ๆ */
export const heavyActionLimiter = createLimiter({
  windowMs: 15 * 60 * 1000,
  limit: PROD_HEAVY_ACTION_LIMIT,
  keyGenerator: userOrIpRateLimitKey,
  message: 'ทำรายการนี้หลายครั้งเกินไป กรุณาลองใหม่ภายหลัง',
});
