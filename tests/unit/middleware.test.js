import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';

import { query, validate } from '../../src/middleware/validate.js';
import {
  createAuthenticate,
  extractBearerToken,
  isRefreshSessionActive,
  requireRole,
  studentOnly,
  teacherOnly,
} from '../../src/middleware/auth.js';
import { errorHandler, notFoundHandler } from '../../src/middleware/error.js';
import { ApiError } from '../../src/lib/errors.js';
import { signAccessToken, signRefreshToken } from '../../src/lib/jwt.js';
import { createApp, stripQueryFromUrl } from '../../src/app.js';
import { createShutdown, registerProcessHandlers } from '../../src/server.js';

/** เทสต์ middleware ที่ไม่ต้องใช้ DB: validate / auth / requireRole / error handler / production app / shutdown */

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));

function makeRes() {
  const res = {
    statusCode: null,
    body: null,
    headersSent: false,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('validate middleware', () => {
  it('body ผ่าน → เขียนค่าที่ coerce แล้วกลับลง req.body', () => {
    const req = { body: { points: '5' } };
    const next = mock.fn();
    validate({ body: z.object({ points: z.coerce.number() }) })(req, makeRes(), next);
    assert.equal(req.body.points, 5);
    assert.equal(next.mock.callCount(), 1);
  });

  it('params ผ่าน → เขียนทับ req.params', () => {
    const req = { params: { id: 'abc' } };
    validate({ params: z.object({ id: z.string().min(2) }) })(req, makeRes(), mock.fn());
    assert.deepEqual(req.params, { id: 'abc' });
  });

  it('body ผิด → โยน ApiError 400 พร้อม field/ message', () => {
    const req = { body: {} };
    assert.throws(
      () => validate({ body: z.object({ email: z.email() }) })(req, makeRes(), mock.fn()),
      (error) => {
        assert.equal(error.statusCode, 400);
        assert.equal(error.details[0].field, 'body.email');
        assert.ok(error.details[0].message);
        return true;
      },
    );
  });

  it('query เก็บที่ req.validatedQuery (ไม่ทับ getter ของ Express)', () => {
    const req = { query: { q: 'abc' } };
    validate({ query: z.object({ q: z.string() }) })(req, makeRes(), mock.fn());
    assert.deepEqual(req.validatedQuery, { q: 'abc' });
    assert.deepEqual(query(req), { q: 'abc' });
  });

  it('ไม่มี req.body เลย → ถือเป็น {} แล้วผ่าน', () => {
    const req = {};
    validate({ body: z.object({ name: z.string().optional() }) })(req, makeRes(), mock.fn());
    assert.deepEqual(req.body, {});
  });

  it('ไม่มี req.query เลย → ถือเป็น {} แล้วผ่าน', () => {
    const req = {};
    validate({ query: z.object({ q: z.string().optional() }) })(req, makeRes(), mock.fn());
    assert.deepEqual(req.validatedQuery, {});
  });

  it('query ผิด → field ขึ้นต้นด้วย "query."', () => {
    assert.throws(
      () =>
        validate({ query: z.object({ n: z.coerce.number() }) })({ query: { n: 'x' } }, makeRes(), mock.fn()),
      (error) => {
        assert.equal(error.details[0].field, 'query.n');
        return true;
      },
    );
  });

  it('รวบรวม error จากหลายแหล่งพร้อมกัน', () => {
    const schemas = {
      params: z.object({ id: z.uuid() }),
      body: z.object({ name: z.string().min(1) }),
    };
    assert.throws(
      () => validate(schemas)({ params: { id: 'bad' }, body: { name: '' } }, makeRes(), mock.fn()),
      (error) => {
        assert.equal(error.details.length, 2);
        return true;
      },
    );
  });

  it('query() บน req ที่ยังไม่ validate → {}', () => {
    assert.deepEqual(query({}), {});
  });
});

describe('requireRole / teacherOnly / studentOnly', () => {
  it('ไม่มี req.user → 401', () => {
    assert.throws(
      () => requireRole('TEACHER')({}, makeRes(), mock.fn()),
      (error) => error.statusCode === 401,
    );
  });

  it('บทบาทไม่ตรง → 403 และข้อความไม่มีช่องว่างนำหน้า', () => {
    assert.throws(
      () => requireRole('TEACHER')({ user: { role: 'STUDENT' } }, makeRes(), mock.fn()),
      (error) => {
        assert.equal(error.statusCode, 403);
        assert.equal(/^\s/.test(error.message), false);
        return true;
      },
    );
  });

  it('บทบาทตรง → ผ่าน', () => {
    const next = mock.fn();
    requireRole('TEACHER')({ user: { role: 'TEACHER' } }, makeRes(), next);
    assert.equal(next.mock.callCount(), 1);
  });

  it('teacherOnly เปิดให้ทั้ง TEACHER และ ADMIN', () => {
    for (const role of ['TEACHER', 'ADMIN']) {
      const next = mock.fn();
      teacherOnly({ user: { role } }, makeRes(), next);
      assert.equal(next.mock.callCount(), 1, role);
    }
    assert.throws(() => teacherOnly({ user: { role: 'STUDENT' } }, makeRes(), mock.fn()));
  });

  it('studentOnly เปิดให้ทั้ง STUDENT และ ADMIN', () => {
    for (const role of ['STUDENT', 'ADMIN']) {
      const next = mock.fn();
      studentOnly({ user: { role } }, makeRes(), next);
      assert.equal(next.mock.callCount(), 1, role);
    }
    assert.throws(() => studentOnly({ user: { role: 'TEACHER' } }, makeRes(), mock.fn()));
  });
});

describe('notFoundHandler', () => {
  it('ตอบ 404 พร้อม method + url', () => {
    const res = makeRes();
    notFoundHandler({ method: 'GET', originalUrl: '/api/nope' }, res);
    assert.equal(res.statusCode, 404);
    assert.match(res.body.error.message, /GET \/api\/nope/);
  });
});

describe('errorHandler', () => {
  it('ApiError → ใช้ statusCode และรูปแบบ error มาตรฐาน', () => {
    const res = makeRes();
    errorHandler(ApiError.badRequest('ข้อมูลไม่ถูกต้อง', [{ field: 'x' }]), {}, res, mock.fn());
    assert.equal(res.statusCode, 400);
    assert.deepEqual(res.body, {
      error: { code: 'BAD_REQUEST', message: 'ข้อมูลไม่ถูกต้อง', details: [{ field: 'x' }] },
    });
  });

  it('ApiError ที่ไม่มี details → details เป็น undefined', () => {
    const res = makeRes();
    errorHandler(ApiError.notFound('ไม่พบ'), {}, res, mock.fn());
    assert.equal(res.statusCode, 404);
    assert.equal(res.body.error.details, undefined);
  });

  it('Prisma P2002 → 409 CONFLICT และไม่เปิดเผย err.meta.target', () => {
    const res = makeRes();
    errorHandler(
      { name: 'PrismaClientKnownRequestError', code: 'P2002', meta: { target: ['email'] } },
      {},
      res,
      mock.fn(),
    );
    assert.equal(res.statusCode, 409);
    assert.equal(res.body.error.code, 'CONFLICT');
    assert.doesNotMatch(res.body.error.message, /email/);
  });

  it('Prisma P2025 → 404 / P2003 → 409', () => {
    const notFound = makeRes();
    errorHandler({ name: 'PrismaClientKnownRequestError', code: 'P2025' }, {}, notFound, mock.fn());
    assert.equal(notFound.statusCode, 404);

    const conflict = makeRes();
    errorHandler({ name: 'PrismaClientKnownRequestError', code: 'P2003' }, {}, conflict, mock.fn());
    assert.equal(conflict.statusCode, 409);
  });

  it('JSON เพี้ยน → 400, payload ใหญ่เกิน → 413, encoding ไม่รองรับ → 415', () => {
    const parseRes = makeRes();
    errorHandler({ type: 'entity.parse.failed' }, {}, parseRes, mock.fn());
    assert.equal(parseRes.statusCode, 400);
    assert.equal(parseRes.body.error.code, 'BAD_REQUEST');

    const largeRes = makeRes();
    errorHandler({ type: 'entity.too.large' }, {}, largeRes, mock.fn());
    assert.equal(largeRes.statusCode, 413);
    assert.equal(largeRes.body.error.code, 'PAYLOAD_TOO_LARGE');

    const encodingRes = makeRes();
    errorHandler({ type: 'encoding.unsupported' }, {}, encodingRes, mock.fn());
    assert.equal(encodingRes.statusCode, 415);
    assert.equal(encodingRes.body.error.code, 'UNSUPPORTED_MEDIA_TYPE');
  });

  it('error ที่ไม่รู้จัก → 500 (โหมดเทสต์เห็นข้อความจริง)', () => {
    const res = makeRes();
    const spy = mock.method(console, 'error', () => {});
    try {
      errorHandler(new Error('พัง'), {}, res, mock.fn());
    } finally {
      spy.mock.restore();
    }
    assert.equal(res.statusCode, 500);
    assert.equal(res.body.error.code, 'INTERNAL_ERROR');
    assert.equal(res.body.error.message, 'พัง');
  });
});

describe('extractBearerToken & authenticate', () => {
  it('extractBearerToken แยก token ได้ถูกและปฏิเสธรูปแบบผิด', () => {
    assert.equal(extractBearerToken('Bearer abc.def.ghi'), 'abc.def.ghi');
    assert.equal(extractBearerToken('bearer  token-1 '), 'token-1');
    assert.equal(extractBearerToken('Basic abc'), null);
    assert.equal(extractBearerToken('Bearer   '), null);
    assert.equal(extractBearerToken('Bearer a b'), null);
    assert.equal(extractBearerToken(null), null);
  });

  it('authenticate ปฏิเสธเมื่อไม่มี token, token ผิด, เป็น refresh token, หรือผู้ใช้ถูกระงับ', async () => {
    const auth = createAuthenticate({
      findUser: async () => ({ id: 'u1', role: 'TEACHER', email: 't@x.com', isActive: false }),
    });

    await assert.rejects(
      () => auth({ headers: {} }, makeRes(), mock.fn()),
      (e) => e.statusCode === 401,
    );
    await assert.rejects(
      () => auth({ headers: { authorization: 'Bearer invalid' } }, makeRes(), mock.fn()),
      (e) => e.statusCode === 401,
    );

    const refresh = signRefreshToken({ id: 'u1', role: 'TEACHER' });
    await assert.rejects(
      () => auth({ headers: { authorization: `Bearer ${refresh}` } }, makeRes(), mock.fn()),
      (e) => e.statusCode === 401,
    );

    const access = signAccessToken({ id: 'u1', role: 'TEACHER', email: 't@x.com' });
    await assert.rejects(
      () => auth({ headers: { authorization: `Bearer ${access}` } }, makeRes(), mock.fn()),
      (e) => e.statusCode === 401,
    );

    const staleAuth = createAuthenticate({
      findUser: async () => ({
        id: 'u1',
        role: 'TEACHER',
        email: 't@x.com',
        isActive: true,
        tokenVersion: 2,
      }),
    });
    const staleToken = signAccessToken({ id: 'u1', role: 'TEACHER', email: 't@x.com', tokenVersion: 1 });
    await assert.rejects(
      () => staleAuth({ headers: { authorization: `Bearer ${staleToken}` } }, makeRes(), mock.fn()),
      (e) => e.statusCode === 401 && /เซสชันหมดอายุ/.test(e.message),
    );
  });

  it('authenticate แนบ req.user และ req.tokenPayload เมื่อ token และบัญชีถูกต้อง', async () => {
    const user = { id: 'u1', role: 'TEACHER', email: 't@x.com', isActive: true };
    const auth = createAuthenticate({ findUser: async (id) => (id === 'u1' ? user : null) });
    const req = { headers: { authorization: `Bearer ${signAccessToken(user)}` } };
    const next = mock.fn();
    await auth(req, makeRes(), next);
    assert.equal(req.user, user);
    assert.equal(req.tokenPayload.sub, 'u1');
    assert.equal(next.mock.callCount(), 1);
  });

  it('authenticate ตรวจ isSessionActive เมื่อ token มี sid', async () => {
    const user = { id: 'u1', role: 'TEACHER', email: 't@x.com', isActive: true };
    const activeToken = signAccessToken(user, { sid: 'sess-active' });
    const revokedToken = signAccessToken(user, { sid: 'sess-revoked' });

    const auth = createAuthenticate({
      findUser: async () => user,
      isSessionActive: async (_uid, sid) => sid === 'sess-active',
    });

    const req = { headers: { authorization: `Bearer ${activeToken}` } };
    const next = mock.fn();
    await auth(req, makeRes(), next);
    assert.equal(next.mock.callCount(), 1);

    await assert.rejects(
      () => auth({ headers: { authorization: `Bearer ${revokedToken}` } }, makeRes(), mock.fn()),
      (e) => e.statusCode === 401 && /เซสชันถูกยกเลิก/.test(e.message),
    );
  });

  it('isRefreshSessionActive คืน false ทันทีเมื่อ sessionId ไม่ใช่ UUID (ไม่โยน error)', async () => {
    assert.equal(await isRefreshSessionActive('00000000-0000-0000-0000-000000000001', 'not-a-uuid'), false);
    assert.equal(await isRefreshSessionActive('00000000-0000-0000-0000-000000000001', null), false);
    assert.equal(await isRefreshSessionActive('00000000-0000-0000-0000-000000000001', ''), false);
  });
});

describe('stripQueryFromUrl', () => {
  it('ตัด query string ออกจาก URL และคืนค่าเดิมเมื่อไม่มี ?', () => {
    assert.equal(stripQueryFromUrl('/api/auth/me?email=a@b.com&token=xyz'), '/api/auth/me');
    assert.equal(stripQueryFromUrl('/api/auth/me'), '/api/auth/me');
    assert.equal(stripQueryFromUrl(null), '');
  });
});

describe('NODE_ENV=production app & errorHandler', () => {
  it('ซ่อน error message/stack, ปิด docs, ปิด x-powered-by, ตั้ง no-store และตัด query PII จาก morgan', async () => {
    const script = `
      import { createApp } from './src/app.js';
      import { errorHandler } from './src/middleware/error.js';
      const loggedLines = [];
      const origWrite = process.stdout.write.bind(process.stdout);
      process.stdout.write = (chunk, encoding, cb) => {
        const text = typeof chunk === 'string' ? chunk : chunk.toString();
        if (!text.startsWith('RESULT:')) loggedLines.push(text);
        return origWrite(chunk, encoding, cb);
      };
      const app = createApp({ checkDb: async () => 1 });
      const server = app.listen(0);
      await new Promise((r) => server.once('listening', r));
      const base = 'http://127.0.0.1:' + server.address().port;
      const health = await fetch(base + '/health', { headers: { Origin: 'https://app.example.com' } });
      const apiRes = await fetch(base + '/api?secretEmail=pii@example.com&token=topsecret', {
        headers: { Referer: 'https://app.example.com/reset?token=refsecret&email=ref@example.com' },
      });
      const docs = await fetch(base + '/api/docs/openapi.json');
      let boomStatus = 0;
      let boomBody = null;
      const fakeRes = {
        status(code) { boomStatus = code; return this; },
        json(body) { boomBody = body; return this; },
      };
      const origErr = console.error;
      console.error = () => {};
      errorHandler(new Error('secret-db-detail'), {}, fakeRes, () => {});
      console.error = origErr;
      const result = {
        poweredBy: health.headers.get('x-powered-by'),
        allowOrigin: health.headers.get('access-control-allow-origin'),
        allowCreds: health.headers.get('access-control-allow-credentials'),
        cacheControl: apiRes.headers.get('cache-control'),
        pragma: apiRes.headers.get('pragma'),
        docsStatus: docs.status,
        boomStatus,
        boomBody,
        loggedText: loggedLines.join(''),
      };
      origWrite('RESULT:' + JSON.stringify(result) + '\\n');
      await new Promise((r) => server.close(r));
    `;

    const res = await new Promise((resolve, reject) => {
      const proc = spawn(process.execPath, ['--input-type=module', '-e', script], {
        cwd: projectRoot,
        env: {
          DOTENV_CONFIG_PATH: path.join(tmpdir(), 'wa-edu-nonexistent.env'),
          NODE_ENV: 'production',
          DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/wa_education_test?schema=public',
          JWT_ACCESS_SECRET: 'prod-access-secret-0123456789abcdef',
          JWT_REFRESH_SECRET: 'prod-refresh-secret-0123456789abcdef',
          CORS_ORIGIN: 'https://app.example.com',
        },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      proc.stdout.on('data', (c) => {
        stdout += c.toString();
      });
      proc.stderr.on('data', (c) => {
        stderr += c.toString();
      });
      const timer = setTimeout(() => {
        proc.kill();
        reject(new Error('production app test timed out'));
      }, 15_000);
      proc.on('exit', (code) => {
        clearTimeout(timer);
        resolve({ code, stdout, stderr });
      });
      proc.on('error', reject);
    });

    assert.equal(res.code, 0, res.stderr);
    const resultLine = res.stdout.split(/\r?\n/).find((line) => line.startsWith('RESULT:'));
    assert.ok(resultLine, `missing RESULT line in stdout:\n${res.stdout}`);
    const data = JSON.parse(resultLine.slice('RESULT:'.length));
    assert.equal(data.poweredBy, null);
    assert.equal(data.allowOrigin, 'https://app.example.com');
    assert.equal(data.allowCreds, null);
    assert.equal(data.cacheControl, 'no-store');
    assert.equal(data.pragma, 'no-cache');
    assert.equal(data.docsStatus, 404);
    assert.equal(data.boomStatus, 500);
    assert.equal(data.boomBody.error.code, 'INTERNAL_ERROR');
    assert.equal(data.boomBody.error.stack, undefined);
    assert.doesNotMatch(data.boomBody.error.message, /secret-db-detail/);
    assert.match(data.loggedText, /"GET \/api HTTP\//);
    assert.doesNotMatch(data.loggedText, /pii@example\.com/);
    assert.doesNotMatch(data.loggedText, /topsecret/);
    assert.match(data.loggedText, /"https:\/\/app\.example\.com\/reset"/);
    assert.doesNotMatch(data.loggedText, /refsecret/);
    assert.doesNotMatch(data.loggedText, /ref@example\.com/);
  });
});

describe('server createShutdown', () => {
  it('ปิด realtime, HTTP server (ถ้ายัง listening), Prisma และ exit(0) — และทำงานครั้งเดียวเมื่อเรียกซ้ำ', async () => {
    const calls = [];
    const fakeServer = {
      listening: true,
      closeIdleConnections() {
        calls.push('closeIdle');
      },
      close(cb) {
        calls.push('serverClose');
        this.listening = false;
        cb();
      },
    };
    const exit = mock.fn();
    const logSpy = mock.method(console, 'log', () => {});
    try {
      const shutdown = createShutdown({
        server: fakeServer,
        closeIo: async () => {
          calls.push('closeIo');
        },
        disconnect: async () => {
          calls.push('disconnect');
        },
        exit,
      });

      await shutdown('SIGTERM');
      await shutdown('SIGINT');
    } finally {
      logSpy.mock.restore();
    }

    assert.deepEqual(calls, ['closeIo', 'closeIdle', 'serverClose', 'disconnect']);
    assert.equal(exit.mock.callCount(), 1);
    assert.equal(exit.mock.calls[0].arguments[0], 0);
  });

  it('ข้าม server.close เมื่อ closeIo ปิด server ไปแล้ว และบังคับ exit(1) เมื่อค้างเกิน timeout', async () => {
    const exitSkipped = mock.fn();
    const closeSpy = mock.fn();
    const logSpy = mock.method(console, 'log', () => {});
    try {
      const shutdownClean = createShutdown({
        server: { listening: false, close: closeSpy },
        closeIo: async () => {},
        disconnect: async () => {},
        exit: exitSkipped,
      });
      await shutdownClean('SIGINT');
      assert.equal(closeSpy.mock.callCount(), 0);
      assert.equal(exitSkipped.mock.calls[0].arguments[0], 0);

      const exitTimeout = mock.fn();
      const shutdownHang = createShutdown({
        server: { listening: true, close() {} },
        closeIo: async () => {},
        disconnect: async () => {},
        exit: exitTimeout,
        timeoutMs: 25,
      });
      shutdownHang('SIGTERM');
      await new Promise((resolve) => setTimeout(resolve, 60));
      assert.equal(exitTimeout.mock.calls[0].arguments[0], 1);
    } finally {
      logSpy.mock.restore();
    }
  });

  it('รองรับ onBeforeClose และ exitCode ที่กำหนดเองได้', async () => {
    const calls = [];
    const exit = mock.fn();
    const logSpy = mock.method(console, 'log', () => {});
    try {
      const shutdown = createShutdown({
        server: { listening: false },
        closeIo: async () => calls.push('closeIo'),
        disconnect: async () => calls.push('disconnect'),
        onBeforeClose: () => calls.push('beforeClose'),
        exit,
      });

      await shutdown('unhandledRejection', 1);
      assert.deepEqual(calls, ['beforeClose', 'closeIo', 'disconnect']);
      assert.equal(exit.mock.calls[0].arguments[0], 1);
    } finally {
      logSpy.mock.restore();
    }
  });
});

describe('registerProcessHandlers', () => {
  it('ติดตั้งและเรียก shutdown ด้วย signal/exitCode ที่ถูกต้องสำหรับ SIGINT, SIGTERM, unhandledRejection, uncaughtException', async () => {
    const { EventEmitter } = await import('node:events');
    const fakeProc = new EventEmitter();
    const calls = [];
    const shutdown = mock.fn(async (signal, exitCode) => {
      calls.push({ signal, exitCode });
    });

    const errSpy = mock.method(console, 'error', () => {});
    const detach = registerProcessHandlers(shutdown, fakeProc);
    try {
      fakeProc.emit('SIGINT');
      fakeProc.emit('SIGTERM');
      fakeProc.emit('unhandledRejection', new Error('boom-rejection'));
      fakeProc.emit('uncaughtException', new Error('boom-exception'));

      assert.deepEqual(calls, [
        { signal: 'SIGINT', exitCode: 0 },
        { signal: 'SIGTERM', exitCode: 0 },
        { signal: 'unhandledRejection', exitCode: 1 },
        { signal: 'uncaughtException', exitCode: 1 },
      ]);
      assert.equal(errSpy.mock.callCount(), 2);
    } finally {
      detach();
      errSpy.mock.restore();
    }
  });
});

describe('GET /health', () => {
  it('ตอบ 200 ok เมื่อฐานข้อมูลปกติ และตอบ 503 degraded เมื่อฐานข้อมูลล้มเหลว', async () => {
    const healthyApp = createApp({ checkDb: async () => [{ '?column?': 1 }] });
    const healthyServer = healthyApp.listen(0);
    await new Promise((resolve) => healthyServer.once('listening', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${healthyServer.address().port}/health`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.status, 'ok');
      assert.equal(body.database, 'ok');
      assert.equal(typeof body.uptime, 'number');
      assert.ok(body.timestamp);
    } finally {
      await new Promise((resolve) => healthyServer.close(resolve));
    }

    const degradedApp = createApp({
      checkDb: async () => {
        throw new Error('db down');
      },
    });
    const degradedServer = degradedApp.listen(0);
    await new Promise((resolve) => degradedServer.once('listening', resolve));
    try {
      const res = await fetch(`http://127.0.0.1:${degradedServer.address().port}/health`);
      assert.equal(res.status, 503);
      const body = await res.json();
      assert.equal(body.status, 'degraded');
      assert.equal(body.database, 'error');
    } finally {
      await new Promise((resolve) => degradedServer.close(resolve));
    }
  });
});
