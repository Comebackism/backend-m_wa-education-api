import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import { env } from '../../src/config/env.js';
import { signAccessToken, signRefreshToken } from '../../src/lib/jwt.js';
import {
  bearerOrIpRateLimitKey,
  changePasswordLimiter,
  globalApiLimiter,
  heavyActionLimiter,
  importLimiter,
  joinClassroomLimiter,
  loginAccountLimiter,
  loginAccountRateLimitKey,
  loginLimiter,
  loginRateLimitKey,
  logoutLimiter,
  rateLimitKey,
  refreshLimiter,
  refreshTokenOrIpRateLimitKey,
  registerJoinCodeLimiter,
  userOrIpRateLimitKey,
} from '../../src/middleware/rateLimit.js';

/** เทสต์คีย์และการบังคับเพดาน 429 ของ rate limit (ไม่แตะ DB) */

function withRateLimitEnabled(fn) {
  const prev = env.RATE_LIMIT_DISABLED;
  env.RATE_LIMIT_DISABLED = 'false';
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      env.RATE_LIMIT_DISABLED = prev;
    });
}

async function withExpressApp(configure, run) {
  const app = express();
  app.set('trust proxy', true);
  configure(app);
  const server = app.listen(0);
  await new Promise((resolve) => server.once('listening', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  try {
    await run(baseUrl);
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}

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

describe('userOrIpRateLimitKey', () => {
  it('ใช้ user:<id> เมื่อมี req.user.id และถอยไปใช้ rateLimitKey เมื่อไม่มี', () => {
    assert.equal(userOrIpRateLimitKey({ user: { id: 'u-123' }, ip: '203.0.113.9' }), 'user:u-123');
    assert.equal(userOrIpRateLimitKey({ ip: '203.0.113.9' }), '203.0.113.9');
  });
});

describe('loginRateLimitKey & loginAccountRateLimitKey', () => {
  it('loginRateLimitKey แยกตาม IP + normalized email และถอยเป็น IP เมื่อไม่มี email', () => {
    assert.equal(
      loginRateLimitKey({ ip: '203.0.113.9', body: { email: '  Student1@Test.Local ' } }),
      '203.0.113.9:student1@test.local',
    );
    assert.equal(loginRateLimitKey({ ip: '203.0.113.9', body: {} }), '203.0.113.9');
    assert.equal(loginRateLimitKey({ ip: '203.0.113.9', body: { email: 123 } }), '203.0.113.9');
  });

  it('loginAccountRateLimitKey ผูกตาม normalized email', () => {
    assert.equal(
      loginAccountRateLimitKey({ body: { email: '  Victim@School.AC.TH ' } }),
      'account:victim@school.ac.th',
    );
    assert.equal(loginAccountRateLimitKey({ body: {} }), 'account:');
  });
});

describe('bearerOrIpRateLimitKey & refreshTokenOrIpRateLimitKey', () => {
  it('bearerOrIpRateLimitKey ใช้ user:<sub> สำหรับ access token ที่ถูกต้อง และ fallback เป็น IP เมื่อไม่ถูกต้อง/ผิดประเภท', () => {
    const access = signAccessToken({ id: 'student-1', role: 'STUDENT', email: 's1@test.local' });
    const refresh = signRefreshToken({ id: 'student-1', role: 'STUDENT' });

    assert.equal(
      bearerOrIpRateLimitKey({
        headers: { authorization: `Bearer ${access}` },
        ip: '203.0.113.50',
      }),
      'user:student-1',
    );
    assert.equal(
      bearerOrIpRateLimitKey({
        headers: { authorization: `Bearer ${refresh}` },
        ip: '203.0.113.50',
      }),
      '203.0.113.50',
    );
    assert.equal(
      bearerOrIpRateLimitKey({
        headers: { authorization: 'Bearer bad.token.here' },
        ip: '203.0.113.50',
      }),
      '203.0.113.50',
    );
    assert.equal(bearerOrIpRateLimitKey({ headers: {}, ip: '203.0.113.50' }), '203.0.113.50');
  });

  it('refreshTokenOrIpRateLimitKey ใช้ user:<sub> สำหรับ refresh token ที่ถูกต้อง และ fallback เป็น IP เมื่อไม่ถูกต้อง/ผิดประเภท', () => {
    const access = signAccessToken({ id: 'student-2', role: 'STUDENT', email: 's2@test.local' });
    const refresh = signRefreshToken({ id: 'student-2', role: 'STUDENT' });

    assert.equal(
      refreshTokenOrIpRateLimitKey({
        body: { refreshToken: refresh },
        ip: '203.0.113.51',
      }),
      'user:student-2',
    );
    assert.equal(
      refreshTokenOrIpRateLimitKey({
        body: { refreshToken: access },
        ip: '203.0.113.51',
      }),
      '203.0.113.51',
    );
    assert.equal(
      refreshTokenOrIpRateLimitKey({
        body: { refreshToken: '   ' },
        ip: '203.0.113.51',
      }),
      '203.0.113.51',
    );
    assert.equal(
      refreshTokenOrIpRateLimitKey({
        body: { refreshToken: 'invalid-refresh' },
        ip: '203.0.113.51',
      }),
      '203.0.113.51',
    );
    assert.equal(refreshTokenOrIpRateLimitKey({ ip: '203.0.113.51' }), '203.0.113.51');
    assert.equal(
      refreshTokenOrIpRateLimitKey({ user: { id: 'u-logout-all' }, ip: '203.0.113.51' }),
      'user:u-logout-all',
    );
  });
});

describe('การบังคับใช้ 429 rate limit', () => {
  it('loginLimiter นับเฉพาะความพยายามที่ล้มเหลว (skipSuccessfulRequests) และตอบ 429 เมื่อเกินเพดาน', async () => {
    await withRateLimitEnabled(async () => {
      await withExpressApp(
        (app) => {
          app.post('/login-ok', loginLimiter, (_req, res) => res.status(200).json({ ok: true }));
          app.post('/login-fail', loginLimiter, (_req, res) => res.status(401).json({ ok: false }));
        },
        async (baseUrl) => {
          const okIp = '198.51.100.11';
          for (let i = 0; i < 12; i += 1) {
            const res = await fetch(`${baseUrl}/login-ok`, {
              method: 'POST',
              headers: { 'CF-Connecting-IP': okIp },
            });
            assert.equal(res.status, 200);
          }

          const failIp = '198.51.100.12';
          for (let i = 0; i < env.LOGIN_RATE_LIMIT_MAX; i += 1) {
            const res = await fetch(`${baseUrl}/login-fail`, {
              method: 'POST',
              headers: { 'CF-Connecting-IP': failIp },
            });
            assert.equal(res.status, 401);
          }

          const blocked = await fetch(`${baseUrl}/login-fail`, {
            method: 'POST',
            headers: { 'CF-Connecting-IP': failIp },
          });
          assert.equal(blocked.status, 429);
          const body = await blocked.json();
          assert.equal(body.error.code, 'TOO_MANY_REQUESTS');
        },
      );
    });
  });

  it('changePasswordLimiter แยกโควตาตาม user id (ผู้ใช้คนอื่นบน IP เดียวกันไม่โดนบล็อก)', async () => {
    await withRateLimitEnabled(async () => {
      await withExpressApp(
        (app) => {
          app.patch(
            '/password',
            (req, _res, next) => {
              req.user = { id: req.headers['x-test-user'] };
              next();
            },
            changePasswordLimiter,
            (_req, res) => res.status(400).json({ ok: false }),
          );
        },
        async (baseUrl) => {
          const sharedIp = '198.51.100.20';
          for (let i = 0; i < env.CHANGE_PASSWORD_RATE_LIMIT_MAX; i += 1) {
            const res = await fetch(`${baseUrl}/password`, {
              method: 'PATCH',
              headers: { 'CF-Connecting-IP': sharedIp, 'x-test-user': 'user-a' },
            });
            assert.equal(res.status, 400);
          }

          const blockedA = await fetch(`${baseUrl}/password`, {
            method: 'PATCH',
            headers: { 'CF-Connecting-IP': sharedIp, 'x-test-user': 'user-a' },
          });
          assert.equal(blockedA.status, 429);

          const allowedB = await fetch(`${baseUrl}/password`, {
            method: 'PATCH',
            headers: { 'CF-Connecting-IP': sharedIp, 'x-test-user': 'user-b' },
          });
          assert.equal(allowedB.status, 400);
        },
      );
    });
  });

  it('refreshLimiter, logoutLimiter และ joinClassroomLimiter บังคับเพดาน 429 เมื่อเกินกำหนด', async () => {
    await withRateLimitEnabled(async () => {
      await withExpressApp(
        (app) => {
          app.post('/refresh', refreshLimiter, (_req, res) => res.status(200).json({ ok: true }));
          app.post('/logout', logoutLimiter, (_req, res) => res.status(204).end());
          app.post(
            '/join',
            (req, _res, next) => {
              req.user = { id: req.headers['x-test-user'] };
              next();
            },
            joinClassroomLimiter,
            (_req, res) => res.status(404).json({ ok: false }),
          );
        },
        async (baseUrl) => {
          for (let i = 0; i < 30; i += 1) {
            const r = await fetch(`${baseUrl}/refresh`, {
              method: 'POST',
              headers: { 'CF-Connecting-IP': '198.51.100.30' },
            });
            assert.equal(r.status, 200);
          }
          const refreshBlocked = await fetch(`${baseUrl}/refresh`, {
            method: 'POST',
            headers: { 'CF-Connecting-IP': '198.51.100.30' },
          });
          assert.equal(refreshBlocked.status, 429);

          for (let i = 0; i < 30; i += 1) {
            const l = await fetch(`${baseUrl}/logout`, {
              method: 'POST',
              headers: { 'CF-Connecting-IP': '198.51.100.31' },
            });
            assert.equal(l.status, 204);
          }
          const logoutBlocked = await fetch(`${baseUrl}/logout`, {
            method: 'POST',
            headers: { 'CF-Connecting-IP': '198.51.100.31' },
          });
          assert.equal(logoutBlocked.status, 429);

          for (let i = 0; i < 10; i += 1) {
            const j = await fetch(`${baseUrl}/join`, {
              method: 'POST',
              headers: { 'CF-Connecting-IP': '198.51.100.32', 'x-test-user': 'student-join-1' },
            });
            assert.equal(j.status, 404);
          }
          const joinBlocked = await fetch(`${baseUrl}/join`, {
            method: 'POST',
            headers: { 'CF-Connecting-IP': '198.51.100.32', 'x-test-user': 'student-join-1' },
          });
          assert.equal(joinBlocked.status, 429);
        },
      );
    });
  });

  it('importLimiter, heavyActionLimiter และ globalApiLimiter บังคับเพดาน 429', async () => {
    await withRateLimitEnabled(async () => {
      await withExpressApp(
        (app) => {
          app.post(
            '/import',
            (req, _res, next) => {
              req.user = { id: req.headers['x-test-user'] };
              next();
            },
            importLimiter,
            (_req, res) => res.status(200).json({ ok: true }),
          );
          app.post(
            '/heavy',
            (req, _res, next) => {
              req.user = { id: req.headers['x-test-user'] };
              next();
            },
            heavyActionLimiter,
            (_req, res) => res.status(200).json({ ok: true }),
          );
          app.get('/global', globalApiLimiter, (_req, res) => res.status(200).json({ ok: true }));
        },
        async (baseUrl) => {
          for (let i = 0; i < 10; i += 1) {
            const res = await fetch(`${baseUrl}/import`, {
              method: 'POST',
              headers: { 'CF-Connecting-IP': '198.51.100.40', 'x-test-user': 'imp-user' },
            });
            assert.equal(res.status, 200);
          }
          const impBlocked = await fetch(`${baseUrl}/import`, {
            method: 'POST',
            headers: { 'CF-Connecting-IP': '198.51.100.40', 'x-test-user': 'imp-user' },
          });
          assert.equal(impBlocked.status, 429);

          for (let i = 0; i < 30; i += 1) {
            const res = await fetch(`${baseUrl}/heavy`, {
              method: 'POST',
              headers: { 'CF-Connecting-IP': '198.51.100.41', 'x-test-user': 'heavy-user' },
            });
            assert.equal(res.status, 200);
          }
          const heavyBlocked = await fetch(`${baseUrl}/heavy`, {
            method: 'POST',
            headers: { 'CF-Connecting-IP': '198.51.100.41', 'x-test-user': 'heavy-user' },
          });
          assert.equal(heavyBlocked.status, 429);

          const okGlobal = await fetch(`${baseUrl}/global`, {
            headers: { 'CF-Connecting-IP': '198.51.100.42' },
          });
          assert.equal(okGlobal.status, 200);
        },
      );
    });
  });

  it('NAT exam-room: ผู้ใช้หลายคนบน IP เดียวกันแยกโควตา globalApiLimiter / refreshLimiter / logoutLimiter ตาม token', async () => {
    await withRateLimitEnabled(async () => {
      await withExpressApp(
        (app) => {
          app.use(express.json());
          app.get('/api/ping', globalApiLimiter, (_req, res) => res.status(200).json({ ok: true }));
          app.post('/api/refresh', refreshLimiter, (_req, res) => res.status(200).json({ ok: true }));
          app.post('/api/logout', logoutLimiter, (_req, res) => res.status(204).end());
        },
        async (baseUrl) => {
          const natIp = '198.51.100.99';
          const refreshA = signRefreshToken({ id: 'nat-user-a', role: 'STUDENT' });
          const refreshB = signRefreshToken({ id: 'nat-user-b', role: 'STUDENT' });
          const accessB = signAccessToken({ id: 'nat-user-b', role: 'STUDENT', email: 'b@test.local' });

          // ผู้ใช้ A ยิง refresh จนครบ 30 ครั้งแล้วโดน 429 บน IP NAT เดียวกัน
          for (let i = 0; i < 30; i += 1) {
            const res = await fetch(`${baseUrl}/api/refresh`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': natIp },
              body: JSON.stringify({ refreshToken: refreshA }),
            });
            assert.equal(res.status, 200);
          }
          const blockedRefreshA = await fetch(`${baseUrl}/api/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': natIp },
            body: JSON.stringify({ refreshToken: refreshA }),
          });
          assert.equal(blockedRefreshA.status, 429);

          // ผู้ใช้ B บน IP เดียวกันยัง refresh / logout / เรียก API ได้ปกติ
          const allowedRefreshB = await fetch(`${baseUrl}/api/refresh`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': natIp },
            body: JSON.stringify({ refreshToken: refreshB }),
          });
          assert.equal(allowedRefreshB.status, 200);

          const allowedLogoutB = await fetch(`${baseUrl}/api/logout`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': natIp },
            body: JSON.stringify({ refreshToken: refreshB }),
          });
          assert.equal(allowedLogoutB.status, 204);

          const allowedGlobalB = await fetch(`${baseUrl}/api/ping`, {
            headers: { Authorization: `Bearer ${accessB}`, 'CF-Connecting-IP': natIp },
          });
          assert.equal(allowedGlobalB.status, 200);
        },
      );
    });
  });

  it('NAT isolation ของ loginLimiter, distributed brute-force ใน loginAccountLimiter และ registerJoinCodeLimiter', async () => {
    await withRateLimitEnabled(async () => {
      await withExpressApp(
        (app) => {
          app.use(express.json());
          app.post('/api/login-ip', loginLimiter, (_req, res) => res.status(401).json({ ok: false }));
          app.post('/api/login', loginLimiter, loginAccountLimiter, (req, res) => {
            if (req.body?.ok) return res.status(200).json({ ok: true });
            return res.status(401).json({ ok: false });
          });
          app.post('/api/student/register', registerJoinCodeLimiter, (req, res) => {
            if (req.body?.ok) return res.status(201).json({ ok: true });
            return res.status(404).json({ ok: false });
          });
        },
        async (baseUrl) => {
          // 1) NAT isolation: นักเรียนคนละอีเมลบน IP เดียวกันไม่ล็อกกันเอง
          const natIp = '198.51.100.120';
          for (let i = 0; i < env.LOGIN_RATE_LIMIT_MAX; i += 1) {
            const r = await fetch(`${baseUrl}/api/login-ip`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': natIp },
              body: JSON.stringify({ email: 'nat-a@test.local' }),
            });
            assert.equal(r.status, 401);
          }
          const blockedNatA = await fetch(`${baseUrl}/api/login-ip`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': natIp },
            body: JSON.stringify({ email: 'nat-a@test.local' }),
          });
          assert.equal(blockedNatA.status, 429);

          const allowedNatB = await fetch(`${baseUrl}/api/login-ip`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': natIp },
            body: JSON.stringify({ email: 'nat-b@test.local' }),
          });
          assert.equal(allowedNatB.status, 401);

          // 2) Distributed brute-force: 20 IP บนอีเมลเดียว → ครั้งที่ 21 ได้ 429
          const victimEmail = 'victim@test.local';
          for (let i = 1; i <= 20; i += 1) {
            const r = await fetch(`${baseUrl}/api/login`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': `198.51.101.${i}` },
              body: JSON.stringify({ email: victimEmail }),
            });
            assert.equal(r.status, 401);
          }
          const blockedAccount = await fetch(`${baseUrl}/api/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.101.21' },
            body: JSON.stringify({ email: victimEmail }),
          });
          assert.equal(blockedAccount.status, 429);

          // ล็อกอินสำเร็จ (200) ไม่นับรวม และไม่ส่ง email ข้าม limiter
          const okLogin = await fetch(`${baseUrl}/api/login`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': '198.51.101.22' },
            body: JSON.stringify({ email: 'other@test.local', ok: true }),
          });
          assert.equal(okLogin.status, 200);

          // 3) registerJoinCodeLimiter: สมัครสำเร็จหรือไม่มี joinCode ไม่โดนจำกัด, พลาดพร้อม joinCode 10 ครั้ง → ครั้งที่ 11 ได้ 429
          const joinIp = '198.51.100.130';
          const noCodeOk = await fetch(`${baseUrl}/api/student/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': joinIp },
            body: JSON.stringify({}),
          });
          assert.equal(noCodeOk.status, 404);

          const withCodeSuccess = await fetch(`${baseUrl}/api/student/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': joinIp },
            body: JSON.stringify({ joinCode: 'GOOD01', ok: true }),
          });
          assert.equal(withCodeSuccess.status, 201);

          for (let i = 0; i < 10; i += 1) {
            const failJoin = await fetch(`${baseUrl}/api/student/register`, {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': joinIp },
              body: JSON.stringify({ joinCode: 'BAD999' }),
            });
            assert.equal(failJoin.status, 404);
          }
          const blockedJoin = await fetch(`${baseUrl}/api/student/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': joinIp },
            body: JSON.stringify({ joinCode: 'BAD999' }),
          });
          assert.equal(blockedJoin.status, 429);

          // ไม่มี joinCode ยังคงไม่ติด registerJoinCodeLimiter
          const stillAllowedNoCode = await fetch(`${baseUrl}/api/student/register`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': joinIp },
            body: JSON.stringify({}),
          });
          assert.equal(stillAllowedNoCode.status, 404);
        },
      );
    });
  });
});
