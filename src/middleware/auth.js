import { ApiError } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { verifyAccessToken } from '../lib/jwt.js';

/** ดึง token จาก header `Authorization: Bearer <token>` (ใช้ร่วมกันทั้ง REST และ Socket.IO) */
export function extractBearerToken(header) {
  if (typeof header !== 'string') return null;
  const match = /^Bearer\s+(\S+)$/i.exec(header.trim());
  return match ? match[1] : null;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** ตรวจว่า refresh session ยังไม่ถูกเพิกถอนและยังไม่หมดอายุ */
export async function isRefreshSessionActive(userId, sessionId) {
  if (typeof sessionId !== 'string' || !UUID_PATTERN.test(sessionId)) return false;
  const session = await prisma.refreshToken.findFirst({
    where: {
      id: sessionId,
      userId,
      revokedAt: null,
      expiresAt: { gt: new Date() },
    },
    select: { id: true },
  });
  return Boolean(session);
}

/**
 * แนบ req.user จาก access token (Authorization: Bearer <token>)
 * รองรับการส่ง `findUser` / `isSessionActive` เพื่อทดสอบแบบไม่ต่อ DB
 */
export function createAuthenticate({
  findUser = (id) => prisma.user.findUnique({ where: { id } }),
  isSessionActive = isRefreshSessionActive,
} = {}) {
  return async function authenticate(req, res, next) {
    const token = extractBearerToken(req.headers.authorization);

    if (!token) {
      throw ApiError.unauthorized('ต้องระบุ header: Authorization: Bearer <access token>');
    }

    let payload;
    try {
      payload = verifyAccessToken(token);
    } catch {
      throw ApiError.unauthorized('access token ไม่ถูกต้องหรือหมดอายุ');
    }

    if (payload.type !== 'access') {
      throw ApiError.unauthorized('ต้องใช้ access token เท่านั้น');
    }

    const user = await findUser(payload.sub);
    if (!user || !user.isActive) {
      throw ApiError.unauthorized('ไม่พบผู้ใช้ หรือบัญชีถูกระงับการใช้งาน');
    }
    if ((payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
      throw ApiError.unauthorized('เซสชันหมดอายุแล้ว กรุณาเข้าสู่ระบบใหม่');
    }
    if (payload.sid) {
      const active = await isSessionActive(user.id, payload.sid);
      if (!active) {
        throw ApiError.unauthorized('เซสชันถูกยกเลิกแล้ว กรุณาเข้าสู่ระบบใหม่');
      }
    }

    req.user = user;
    req.tokenPayload = payload;
    next();
  };
}

export const authenticate = createAuthenticate();

/**
 * จำกัดสิทธิ์ตามบทบาท เช่น requireRole('TEACHER')
 * บทบาท ADMIN เข้าได้ทั้งฝั่งครูและฝั่งนักเรียน
 */
export function requireRole(...roles) {
  return (req, res, next) => {
    if (!req.user) throw ApiError.unauthorized();
    if (!roles.includes(req.user.role)) {
      throw ApiError.forbidden(`endpoint นี้สำหรับ ${roles.join(' / ')} เท่านั้น`);
    }
    next();
  };
}

export const teacherOnly = requireRole('TEACHER', 'ADMIN');
export const studentOnly = requireRole('STUDENT', 'ADMIN');
