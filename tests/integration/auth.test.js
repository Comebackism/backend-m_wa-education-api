import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { disconnectDatabase, prisma, resetDatabase } from '../helpers/db.js';
import {
  DEFAULT_PASSWORD,
  createAdmin,
  createClassroom,
  createStudent,
  createTeacher,
  uniqueEmail,
} from '../helpers/fixtures.js';
import { expectApiError } from '../helpers/api-error.js';
import * as authService from '../../src/services/auth.service.js';
import { isRefreshSessionActive } from '../../src/middleware/auth.js';
import { hashToken, signRefreshToken, verifyAccessToken, verifyRefreshToken } from '../../src/lib/jwt.js';
import { verifyPassword } from '../../src/lib/password.js';

/** เทสต์ auth service กับฐานข้อมูลจริง: สมัคร / ล็อกอิน / refresh / เปลี่ยนรหัสผ่าน / ออกจากระบบ */

beforeEach(resetDatabase);
after(disconnectDatabase);

const agent = 'jest/test-agent';

describe('registerTeacher', () => {
  it('สร้างบัญชี + ออก token และเก็บ refresh token แบบ hash ลง DB', async () => {
    const email = uniqueEmail('teacher');
    const { user, tokens } = await authService.registerTeacher(
      { email, password: DEFAULT_PASSWORD, fullName: 'ครูทดสอบ' },
      agent,
    );

    assert.equal(user.role, 'TEACHER');
    assert.equal(user.email, email);
    assert.ok(tokens.accessToken && tokens.refreshToken);
    assert.equal(verifyAccessToken(tokens.accessToken).role, 'TEACHER');

    const stored = await prisma.refreshToken.findMany({ where: { userId: user.id } });
    assert.equal(stored.length, 1);
    assert.equal(stored[0].tokenHash, hashToken(tokens.refreshToken));
    assert.notEqual(stored[0].tokenHash, tokens.refreshToken);
    assert.equal(stored[0].userAgent, agent);
  });

  it('อีเมลซ้ำ → 409', async () => {
    const email = uniqueEmail('teacher');
    await authService.registerTeacher({ email, password: DEFAULT_PASSWORD, fullName: 'คนแรก' }, agent);
    await expectApiError(
      authService.registerTeacher({ email, password: DEFAULT_PASSWORD, fullName: 'คนที่สอง' }, agent),
      409,
      /ถูกใช้งานแล้ว/,
    );
  });

  it('assertTeacherRegistrationAllowed บังคับ inviteCode ใน production หรือเมื่อกำหนด expectedCode', () => {
    // ใน production ที่ไม่ได้ตั้ง TEACHER_INVITE_CODE → ปิดการสมัครครูแบบสาธารณะ (403)
    assert.throws(
      () =>
        authService.assertTeacherRegistrationAllowed(undefined, {
          expectedCode: undefined,
          production: true,
        }),
      (err) => err.statusCode === 403 && /ปิดการสมัครครู/.test(err.message),
    );

    // เมื่อตั้ง expectedCode → ต้องส่ง inviteCode ที่ตรงกันเท่านั้น
    assert.throws(
      () =>
        authService.assertTeacherRegistrationAllowed(undefined, {
          expectedCode: 'INVITE-123',
          production: true,
        }),
      (err) => err.statusCode === 403 && /รหัสเชิญ/.test(err.message),
    );
    assert.throws(
      () =>
        authService.assertTeacherRegistrationAllowed('WRONG', {
          expectedCode: 'INVITE-123',
          production: false,
        }),
      (err) => err.statusCode === 403,
    );
    assert.doesNotThrow(() =>
      authService.assertTeacherRegistrationAllowed('INVITE-123', {
        expectedCode: 'INVITE-123',
        production: true,
      }),
    );
  });
});

describe('registerStudent', () => {
  it('สมัครด้วย joinCode → เข้าห้องทันที', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher, { joinCode: 'JOIN01' });

    const { user } = await authService.registerStudent(
      { email: uniqueEmail('student'), password: DEFAULT_PASSWORD, fullName: 'นักเรียน', joinCode: 'JOIN01' },
      agent,
    );

    const enrollment = await prisma.enrollment.findFirst({ where: { studentId: user.id } });
    assert.equal(enrollment.classroomId, classroom.id);
  });

  it('joinCode ไม่ถูกต้อง → 404 และไม่สร้างบัญชีค้าง', async () => {
    const before = await prisma.user.count();
    await expectApiError(
      authService.registerStudent(
        { email: uniqueEmail('student'), password: DEFAULT_PASSWORD, fullName: 'นักเรียน', joinCode: 'NOPE99' },
        agent,
      ),
      404,
      /ไม่พบห้องเรียน/,
    );
    assert.equal(await prisma.user.count(), before);
  });

  it('รหัสนักเรียนซ้ำ → 409', async () => {
    await createStudent({ studentCode: 'S0001' });
    await expectApiError(
      authService.registerStudent(
        {
          email: uniqueEmail('student'),
          password: DEFAULT_PASSWORD,
          fullName: 'นักเรียน',
          studentCode: 'S0001',
        },
        agent,
      ),
      409,
      /รหัสนักเรียนนี้ถูกใช้งานแล้ว/,
    );
  });

  it('อีเมลซ้ำ → 409', async () => {
    const email = uniqueEmail('student');
    await authService.registerStudent({ email, password: DEFAULT_PASSWORD, fullName: 'คนแรก' }, agent);
    await expectApiError(
      authService.registerStudent({ email, password: DEFAULT_PASSWORD, fullName: 'คนที่สอง' }, agent),
      409,
      /ถูกใช้งานแล้ว/,
    );
  });
});

describe('login', () => {
  it('สำเร็จเมื่อรหัสผ่านถูกและบทบาทตรง', async () => {
    const teacher = await createTeacher({ email: uniqueEmail('teacher') });
    const { user, tokens } = await authService.login(
      { email: teacher.email, password: DEFAULT_PASSWORD, role: 'TEACHER' },
      agent,
    );
    assert.equal(user.id, teacher.id);
    assert.ok(tokens.refreshToken);
  });

  it('รหัสผ่านผิด → 401', async () => {
    const teacher = await createTeacher();
    await expectApiError(
      authService.login({ email: teacher.email, password: 'wrong-password', role: 'TEACHER' }, agent),
      401,
      /ไม่ถูกต้อง/,
    );
  });

  it('ไม่พบอีเมล → 401 (ไม่บอกว่าไม่มีบัญชี)', async () => {
    await expectApiError(
      authService.login({ email: uniqueEmail('ghost'), password: DEFAULT_PASSWORD, role: 'TEACHER' }, agent),
      401,
    );
  });

  it('บทบาทไม่ตรงกับบัญชี → 403', async () => {
    const student = await createStudent();
    await expectApiError(
      authService.login({ email: student.email, password: DEFAULT_PASSWORD, role: 'TEACHER' }, agent),
      403,
      /บทบาท/,
    );
  });

  it('บัญชีถูกระงับ → 403', async () => {
    const teacher = await createTeacher({ isActive: false });
    await expectApiError(
      authService.login({ email: teacher.email, password: DEFAULT_PASSWORD, role: 'TEACHER' }, agent),
      403,
      /ระงับการใช้งาน/,
    );
  });

  it('บัญชี ADMIN เข้าได้ทั้งช่องทางครูและนักเรียน', async () => {
    const admin = await createAdmin();
    for (const role of ['TEACHER', 'STUDENT']) {
      const { user } = await authService.login(
        { email: admin.email, password: DEFAULT_PASSWORD, role },
        agent,
      );
      assert.equal(user.id, admin.id, role);
    }
  });

  it('ไม่ส่ง userAgent → เก็บ refresh token เป็น null', async () => {
    const teacher = await createTeacher();
    const { user } = await authService.login({
      email: teacher.email,
      password: DEFAULT_PASSWORD,
      role: 'TEACHER',
    });

    const stored = await prisma.refreshToken.findFirst({ where: { userId: user.id } });
    assert.equal(stored.userAgent, null);
  });
});

describe('refresh', () => {
  it('rotate: ใช้ token เก่าได้ครั้งเดียว แล้วถูกเพิกถอน', async () => {
    const teacher = await createTeacher();
    const first = await authService.login(
      { email: teacher.email, password: DEFAULT_PASSWORD, role: 'TEACHER' },
      agent,
    );

    const rotated = await authService.refresh(first.tokens.refreshToken, agent);
    assert.equal(verifyRefreshToken(rotated.tokens.refreshToken).sub, teacher.id);

    await expectApiError(authService.refresh(first.tokens.refreshToken, agent), 401, /เพิกถอน|หมดอายุ/);
  });

  it('token ที่ปลอมขึ้นมา → 401', async () => {
    await expectApiError(authService.refresh('a'.repeat(40), agent), 401, /ไม่ถูกต้อง/);
  });

  it('refresh token ที่ชี้ผู้ใช้ที่ถูกลบ → 401', async () => {
    const teacher = await createTeacher();
    const ghost = signRefreshToken({ id: '11111111-1111-1111-1111-111111111111', role: 'TEACHER' });
    await prisma.refreshToken.create({
      data: {
        userId: teacher.id,
        tokenHash: hashToken(ghost),
        expiresAt: new Date(Date.now() + 3_600_000),
      },
    });

    await expectApiError(authService.refresh(ghost, agent), 401, /ไม่พบผู้ใช้/);
  });

  it('replay attack → เพิ่ม tokenVersion เพื่อตัด active access sessions ทันที', async () => {
    const teacher = await createTeacher();
    const first = await authService.login(
      { email: teacher.email, password: DEFAULT_PASSWORD, role: 'TEACHER' },
      agent,
    );
    await authService.refresh(first.tokens.refreshToken, agent);

    // ใช้ token เก่าซ้ำ (replay)
    await expectApiError(authService.refresh(first.tokens.refreshToken, agent), 401, /เพิกถอน|หมดอายุ/);

    const updated = await prisma.user.findUnique({ where: { id: teacher.id } });
    assert.equal(updated.tokenVersion, 1);
  });
});

describe('changePassword', () => {
  it('รหัสผ่านปัจจุบันผิด → 400', async () => {
    const teacher = await createTeacher();
    await expectApiError(
      authService.changePassword(teacher, { currentPassword: 'wrong', newPassword: 'NewPassword1!' }, agent),
      400,
      /ปัจจุบันไม่ถูกต้อง/,
    );
  });

  it('สำเร็จ → เปลี่ยน hash, เพิกถอน refresh token เดิมทั้งหมด และออกชุดใหม่', async () => {
    const teacher = await createTeacher();
    await authService.login({ email: teacher.email, password: DEFAULT_PASSWORD, role: 'TEACHER' }, agent);

    const { user, tokens } = await authService.changePassword(
      teacher,
      { currentPassword: DEFAULT_PASSWORD, newPassword: 'NewPassword1!' },
      agent,
    );

    assert.equal(await verifyPassword('NewPassword1!', user.passwordHash), true);

    const active = await prisma.refreshToken.findMany({ where: { userId: teacher.id, revokedAt: null } });
    assert.equal(active.length, 1, 'เหลือเฉพาะ refresh token ของเครื่องที่เปลี่ยนรหัสผ่าน');
    assert.equal(active[0].tokenHash, hashToken(tokens.refreshToken));

    const all = await prisma.refreshToken.count({ where: { userId: teacher.id } });
    assert.ok(all >= 2);
    assert.equal(user.tokenVersion, 1);
    assert.equal(verifyAccessToken(tokens.accessToken).tokenVersion, 1);
  });
});

describe('logout & logoutAll', () => {
  it('logout เพิกถอนเฉพาะ session นั้น (isRefreshSessionActive เป็น false) โดย session อื่นยังใช้งานได้', async () => {
    const teacher = await createTeacher();
    const s1 = await authService.login(
      { email: teacher.email, password: DEFAULT_PASSWORD, role: 'TEACHER' },
      agent,
    );
    const s2 = await authService.login(
      { email: teacher.email, password: DEFAULT_PASSWORD, role: 'TEACHER' },
      agent,
    );

    const p1 = verifyAccessToken(s1.tokens.accessToken);
    const p2 = verifyAccessToken(s2.tokens.accessToken);
    assert.ok(p1.sid);
    assert.ok(p2.sid);
    assert.notEqual(p1.sid, p2.sid);

    assert.equal(await isRefreshSessionActive(teacher.id, p1.sid), true);
    assert.equal(await isRefreshSessionActive(teacher.id, p2.sid), true);

    await authService.logout(s1.tokens.refreshToken);
    const stored = await prisma.refreshToken.findUnique({
      where: { tokenHash: hashToken(s1.tokens.refreshToken) },
    });
    assert.ok(stored.revokedAt instanceof Date);

    assert.equal(await isRefreshSessionActive(teacher.id, p1.sid), false);
    assert.equal(await isRefreshSessionActive(teacher.id, p2.sid), true);

    // เรียกซ้ำ / ไม่มี token / token ปลอม ไม่ throw
    await authService.logout(s1.tokens.refreshToken);
    await authService.logout(null);
    await authService.logout('not-a-real-token');
  });

  it('logoutAll เพิกถอนทุก session และเพิ่ม tokenVersion', async () => {
    const teacher = await createTeacher();
    const s1 = await authService.login(
      { email: teacher.email, password: DEFAULT_PASSWORD, role: 'TEACHER' },
      agent,
    );
    const s2 = await authService.login(
      { email: teacher.email, password: DEFAULT_PASSWORD, role: 'TEACHER' },
      agent,
    );

    const p1 = verifyAccessToken(s1.tokens.accessToken);
    const p2 = verifyAccessToken(s2.tokens.accessToken);

    await authService.logoutAll(teacher.id);

    const updated = await prisma.user.findUnique({ where: { id: teacher.id } });
    assert.equal(updated.tokenVersion, 1);
    assert.equal(await isRefreshSessionActive(teacher.id, p1.sid), false);
    assert.equal(await isRefreshSessionActive(teacher.id, p2.sid), false);
    assert.equal(await prisma.refreshToken.count({ where: { userId: teacher.id, revokedAt: null } }), 0);
  });
});

describe('cleanupExpiredRefreshTokens', () => {
  it('ลบ token ที่หมดอายุและ token ที่ถูกเพิกถอนเกินระยะเก็บ โดยคง token ที่ยังใช้งานอยู่และที่เพิกถอนล่าสุดไว้', async () => {
    const teacher = await createTeacher();
    const now = new Date('2026-06-01T00:00:00.000Z');
    const eightDaysAgo = new Date(now.getTime() - 8 * 24 * 60 * 60 * 1000);
    const twoDaysAgo = new Date(now.getTime() - 2 * 24 * 60 * 60 * 1000);
    const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
    const yesterday = new Date(now.getTime() - 24 * 60 * 60 * 1000);

    await prisma.refreshToken.createMany({
      data: [
        { userId: teacher.id, tokenHash: 'expired-hash', expiresAt: yesterday },
        {
          userId: teacher.id,
          tokenHash: 'stale-revoked-hash',
          expiresAt: tomorrow,
          revokedAt: eightDaysAgo,
        },
        {
          userId: teacher.id,
          tokenHash: 'recent-revoked-hash',
          expiresAt: tomorrow,
          revokedAt: twoDaysAgo,
        },
        { userId: teacher.id, tokenHash: 'active-hash', expiresAt: tomorrow },
      ],
    });

    const deletedCount = await authService.cleanupExpiredRefreshTokens(now);
    assert.equal(deletedCount, 2);

    const remaining = await prisma.refreshToken.findMany({
      where: { userId: teacher.id },
      orderBy: { tokenHash: 'asc' },
    });
    assert.deepEqual(
      remaining.map((row) => row.tokenHash),
      ['active-hash', 'recent-revoked-hash'],
    );
  });
});
