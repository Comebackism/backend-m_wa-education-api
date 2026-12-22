import { randomUUID, timingSafeEqual } from 'node:crypto';
import { ApiError } from '../lib/errors.js';
import { prisma } from '../lib/prisma.js';
import { env, isProduction } from '../config/env.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import { hashToken, signAccessToken, signRefreshToken, verifyRefreshToken } from '../lib/jwt.js';
import { disconnectSessionSockets, disconnectUserSockets } from '../realtime/emit.js';

const REVOKED_TOKEN_RETENTION_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * คำนวณ dummy hash ครั้งเดียวตาม BCRYPT_ROUNDS ของระบบ
 * เพื่อใช้เทียบเวลาล็อกอินเมื่อไม่พบอีเมล (กัน timing side-channel)
 */
let dummyHashPromise;
function getDummyPasswordHash() {
  dummyHashPromise ??= hashPassword('__dummy_timing_guard__');
  return dummyHashPromise;
}

/**
 * ออก access + refresh token แล้วเก็บ refresh token แบบ hash ลง DB
 */
async function issueTokens(user, userAgent, db = prisma) {
  const sessionId = randomUUID();
  const accessToken = signAccessToken(user, { sid: sessionId });
  const refreshToken = signRefreshToken(user);
  const payload = verifyRefreshToken(refreshToken);

  await db.refreshToken.create({
    data: {
      id: sessionId,
      userId: user.id,
      tokenHash: hashToken(refreshToken),
      expiresAt: new Date(payload.exp * 1000),
      userAgent: userAgent?.slice(0, 255) ?? null,
    },
  });

  return { accessToken, refreshToken, expiresAt: new Date(payload.exp * 1000) };
}

export function assertTeacherRegistrationAllowed(
  inviteCode,
  { expectedCode = env.TEACHER_INVITE_CODE, production = isProduction } = {},
) {
  if (!expectedCode) {
    if (production) {
      throw ApiError.forbidden('ปิดการสมัครครูแบบสาธารณะในระบบ production');
    }
    return;
  }

  const provided = typeof inviteCode === 'string' ? Buffer.from(inviteCode, 'utf8') : Buffer.alloc(0);
  const expected = Buffer.from(expectedCode, 'utf8');
  if (provided.length === 0 || provided.length !== expected.length || !timingSafeEqual(provided, expected)) {
    throw ApiError.forbidden('รหัสเชิญสำหรับสมัครครูไม่ถูกต้องหรือไม่ได้รับอนุญาต');
  }
}

export async function registerTeacher({ email, password, fullName, inviteCode }, userAgent) {
  assertTeacherRegistrationAllowed(inviteCode);

  const normalizedEmail = email.trim().toLowerCase();
  const exists = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (exists) throw ApiError.conflict('อีเมลนี้ถูกใช้งานแล้ว');

  const user = await prisma.user.create({
    data: { email: normalizedEmail, passwordHash: await hashPassword(password), fullName, role: 'TEACHER' },
  });

  return { user, tokens: await issueTokens(user, userAgent) };
}

export async function registerStudent({ email, password, fullName, studentCode, joinCode }, userAgent) {
  const normalizedEmail = email.trim().toLowerCase();
  const normalizedJoinCode = joinCode ? joinCode.trim().toUpperCase() : undefined;

  const exists = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  if (exists) throw ApiError.conflict('อีเมลนี้ถูกใช้งานแล้ว');

  if (studentCode) {
    const codeTaken = await prisma.user.findUnique({ where: { studentCode } });
    if (codeTaken) throw ApiError.conflict('รหัสนักเรียนนี้ถูกใช้งานแล้ว');
  }

  if (normalizedJoinCode) {
    const classroom = await prisma.classroom.findUnique({ where: { joinCode: normalizedJoinCode } });
    if (!classroom) throw ApiError.notFound('ไม่พบห้องเรียนที่ตรงกับรหัสที่ให้มา');
  }

  const passwordHash = await hashPassword(password);

  const user = await prisma.$transaction(async (tx) => {
    const created = await tx.user.create({
      data: {
        email: normalizedEmail,
        passwordHash,
        fullName,
        role: 'STUDENT',
        studentCode: studentCode ?? null,
      },
    });

    // สมัครด้วยรหัสห้องเรียน → เข้าห้องให้เลย
    if (normalizedJoinCode) {
      const classroom = await tx.classroom.findUnique({ where: { joinCode: normalizedJoinCode } });
      if (!classroom) throw ApiError.notFound('ไม่พบห้องเรียนที่ตรงกับรหัสที่ให้มา');
      await tx.enrollment.create({ data: { classroomId: classroom.id, studentId: created.id } });
    }

    return created;
  });

  // ออก token หลัง transaction commit แล้วเท่านั้น (refresh token อ้าง FK ไปที่ user)
  return { user, tokens: await issueTokens(user, userAgent) };
}

/**
 * login แยกช่องทาง 2 บทบาท → ต้องระบุ role และต้องตรงกับบัญชีจริง
 * บัญชี ADMIN เข้าได้ทั้งช่องทางนักเรียนและครู
 * - ตรวจรหัสผ่านก่อนเช็ค isActive/role เพื่อไม่ให้ผู้ที่ไม่รู้รหัสผ่านเดาบัญชี/สถานะ/บทบาทได้
 */
export async function login({ email, password, role }, userAgent) {
  const normalizedEmail = email.trim().toLowerCase();
  const user = await prisma.user.findUnique({ where: { email: normalizedEmail } });
  const passwordHash = user ? user.passwordHash : await getDummyPasswordHash();

  const ok = await verifyPassword(password, passwordHash);
  if (!user || !ok) throw ApiError.unauthorized('อีเมลหรือรหัสผ่านไม่ถูกต้อง');
  if (!user.isActive) throw ApiError.forbidden('บัญชีนี้ถูกระงับการใช้งาน');
  if (user.role !== role && user.role !== 'ADMIN') {
    throw ApiError.forbidden(`บัญชีนี้เป็นบทบาท ${user.role} กรุณาเข้าสู่ระบบผ่านช่องทางของ ${user.role}`);
  }

  return { user, tokens: await issueTokens(user, userAgent) };
}

/**
 * เปลี่ยนรหัสผ่านของบัญชีตัวเอง (ทุกบทบาทที่ล็อกอินอยู่)
 * - ต้องยืนยันรหัสผ่านปัจจุบันก่อน
 * - เพิกถอน refresh token ทุกตัว (session เก่าทุกเครื่องหลุด) แล้วออกชุดใหม่ให้เครื่องนี้
 */
export async function changePassword(user, { currentPassword, newPassword }, userAgent) {
  const ok = await verifyPassword(currentPassword, user.passwordHash);
  if (!ok) throw ApiError.badRequest('รหัสผ่านปัจจุบันไม่ถูกต้อง');

  const passwordHash = await hashPassword(newPassword);

  const result = await prisma.$transaction(async (tx) => {
    const updated = await tx.user.update({
      where: { id: user.id },
      data: { passwordHash, tokenVersion: { increment: 1 } },
    });

    await tx.refreshToken.updateMany({
      where: { userId: user.id, revokedAt: null },
      data: { revokedAt: new Date() },
    });

    const tokens = await issueTokens(updated, userAgent, tx);
    return { user: updated, tokens };
  });

  disconnectUserSockets(user.id);
  return result;
}

/** ต่ออายุ token (rotate: refresh token เก่าถูกเพิกถอนแบบ atomic และตรวจการ replay) */
export async function refresh(refreshToken, userAgent) {
  let payload;
  try {
    payload = verifyRefreshToken(refreshToken);
  } catch {
    throw ApiError.unauthorized('refresh token ไม่ถูกต้องหรือหมดอายุ');
  }

  if (payload.type !== 'refresh') {
    throw ApiError.unauthorized('ต้องใช้ refresh token เท่านั้น');
  }

  const tokenHash = hashToken(refreshToken);
  const now = new Date();
  const staleRevokedBefore = new Date(now.getTime() - REVOKED_TOKEN_RETENTION_MS);

  const outcome = await prisma.$transaction(async (tx) => {
    const stored = await tx.refreshToken.findUnique({ where: { tokenHash } });
    if (!stored) return { status: 'INVALID' };

    if (stored.revokedAt) {
      // Replay detected: เพิกถอน access + refresh token ทั้งหมดของผู้ใช้คนนี้
      await tx.user.update({
        where: { id: stored.userId },
        data: { tokenVersion: { increment: 1 } },
      });
      await tx.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: now },
      });
      return { status: 'REVOKED', userId: stored.userId };
    }

    if (stored.expiresAt <= now) {
      return { status: 'EXPIRED' };
    }

    const rotated = await tx.refreshToken.updateMany({
      where: { id: stored.id, revokedAt: null },
      data: { revokedAt: now },
    });
    if (rotated.count === 0) {
      await tx.user.update({
        where: { id: stored.userId },
        data: { tokenVersion: { increment: 1 } },
      });
      await tx.refreshToken.updateMany({
        where: { userId: stored.userId, revokedAt: null },
        data: { revokedAt: now },
      });
      return { status: 'REVOKED', userId: stored.userId };
    }

    const user = await tx.user.findUnique({ where: { id: payload.sub } });
    if (!user || !user.isActive || user.id !== stored.userId) {
      return { status: 'INVALID_USER' };
    }

    // เก็บกวาด token ที่หมดอายุแล้วหรือถูกเพิกถอนไว้นานแล้ว
    await tx.refreshToken.deleteMany({
      where: {
        userId: user.id,
        OR: [{ expiresAt: { lt: now } }, { revokedAt: { lt: staleRevokedBefore } }],
      },
    });

    const tokens = await issueTokens(user, userAgent, tx);
    return { status: 'OK', user, tokens };
  });

  if (outcome.status === 'REVOKED' && outcome.userId) {
    disconnectUserSockets(outcome.userId);
  }
  if (outcome.status === 'INVALID_USER') {
    throw ApiError.unauthorized('ไม่พบผู้ใช้ หรือบัญชีถูกระงับ');
  }
  if (outcome.status !== 'OK') {
    throw ApiError.unauthorized('refresh token ถูกเพิกถอนหรือหมดอายุแล้ว');
  }

  return { user: outcome.user, tokens: outcome.tokens };
}

export async function logout(refreshToken) {
  if (!refreshToken) return;
  const stored = await prisma.refreshToken.findUnique({
    where: { tokenHash: hashToken(refreshToken) },
    select: { id: true, userId: true, revokedAt: true },
  });
  if (!stored || stored.revokedAt) return;

  await prisma.refreshToken.updateMany({
    where: { id: stored.id, revokedAt: null },
    data: { revokedAt: new Date() },
  });
  disconnectSessionSockets(stored.userId, stored.id);
}

export async function logoutAll(userId) {
  await prisma.$transaction(async (tx) => {
    await tx.user.update({
      where: { id: userId },
      data: { tokenVersion: { increment: 1 } },
    });
    await tx.refreshToken.updateMany({
      where: { userId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  });
  disconnectUserSockets(userId);
}

export async function cleanupExpiredRefreshTokens(now = new Date(), db = prisma) {
  const staleRevokedBefore = new Date(now.getTime() - REVOKED_TOKEN_RETENTION_MS);
  const deleted = await db.refreshToken.deleteMany({
    where: {
      OR: [{ expiresAt: { lt: now } }, { revokedAt: { lt: staleRevokedBefore } }],
    },
  });
  return deleted.count;
}
