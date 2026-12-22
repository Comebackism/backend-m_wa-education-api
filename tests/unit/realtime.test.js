import { after, before, describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import jwt from 'jsonwebtoken';
import { io as ioClient } from 'socket.io-client';

import { env } from '../../src/config/env.js';
import { signAccessToken, signRefreshToken } from '../../src/lib/jwt.js';
import {
  disconnectSessionSockets,
  disconnectUserSockets,
  emitToUser,
  emitToUsers,
} from '../../src/realtime/emit.js';
import { RealtimeClientEvent, RealtimeEvent, Room } from '../../src/realtime/events.js';
import { closeRealtime, getIO, initRealtime, isRealtimeReady } from '../../src/realtime/index.js';

/**
 * เทสต์ชั้น realtime แบบไม่ต้องต่อ DB
 * - ทดสอบตอนยังไม่ init io (คืน 0 เงียบ ๆ)
 * - ทดสอบ Socket.IO จริงด้วย findUser mock: auth, type check, PONG, และการตัด socket เมื่อบัญชีถูกระงับหรือ token หมดอายุ
 */

describe('emit (ยังไม่ init io)', () => {
  it('ยังไม่ init io → emit คืน 0 ไม่ throw', () => {
    assert.equal(emitToUser('user-1', RealtimeEvent.EXAM_PUBLISHED, { examId: 'e1' }), 0);
  });

  it('ไม่มี userId → 0', () => {
    assert.equal(emitToUser(null, 'x'), 0);
    assert.equal(emitToUser('', 'x'), 0);
  });

  it('emitToUsers ตัดค่าซ้ำและค่าว่าง', () => {
    assert.equal(emitToUsers(['a', 'a', 'b', null, ''], 'x'), 0);
    assert.equal(emitToUsers(undefined, 'x'), 0);
  });

  it('disconnectUserSockets และ disconnectSessionSockets ยังไม่ init io → คืน 0', () => {
    assert.equal(disconnectUserSockets('user-1'), 0);
    assert.equal(disconnectUserSockets(null), 0);
    assert.equal(disconnectSessionSockets('user-1', 'sess-1'), 0);
    assert.equal(disconnectSessionSockets('user-1', null), 0);
    assert.equal(disconnectSessionSockets(null, 'sess-1'), 0);
  });
});

describe('events / rooms', () => {
  it('ชื่อ event หลักตรงตามที่ตกลง', () => {
    assert.equal(RealtimeEvent.CONNECTED, 'connected');
    assert.equal(RealtimeEvent.EXAM_PUBLISHED, 'exam:published');
    assert.equal(RealtimeEvent.SUBMISSION_SUBMITTED, 'submission:submitted');
    assert.equal(RealtimeEvent.SUBMISSION_GRADED, 'submission:graded');
    assert.equal(RealtimeEvent.RESULT_RELEASED, 'result:released');
    assert.equal(RealtimeEvent.PONG, 'pong');
    assert.equal(RealtimeClientEvent.PING, 'ping');
  });

  it('room ต่อผู้ใช้และต่อ session', () => {
    assert.equal(Room.user('abc'), 'user:abc');
    assert.equal(Room.session('abc', 'sess-1'), 'session:abc:sess-1');
  });
});

describe('index (ยังไม่ init)', () => {
  it('ยังไม่ init → getIO() เป็น null และ isRealtimeReady() false', () => {
    assert.equal(getIO(), null);
    assert.equal(isRealtimeReady(), false);
  });

  it('closeRealtime ตอนยังไม่ init → resolve เฉย ๆ', async () => {
    await closeRealtime();
    assert.equal(getIO(), null);
  });
});

describe('realtime auth & session re-verification (mock findUser)', () => {
  let server;
  let baseUrl;
  const userState = {
    id: 'user-rt-1',
    role: 'TEACHER',
    email: 'rt@test.local',
    isActive: true,
    tokenVersion: 0,
  };

  function onceEvent(socket, event, timeoutMs = 5_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`timeout waiting for "${event}"`)), timeoutMs);
      socket.once(event, (payload) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });
  }

  function expectConnectError(socket, timeoutMs = 5_000) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('timeout waiting for connect_error')), timeoutMs);
      socket.once('connect_error', (err) => {
        clearTimeout(timer);
        resolve(err);
      });
      socket.once('connect', () => {
        clearTimeout(timer);
        reject(new Error('connected unexpectedly'));
      });
    });
  }

  before(async () => {
    server = createServer();
    initRealtime(server, {
      findUser: async (id) => (id === userState.id ? { ...userState } : null),
      isSessionActive: async (_uid, sid) => {
        if (sid === 'sess-throw') throw new Error('db down');
        return sid !== 'sess-revoked';
      },
      maxConnectionsPerUser: 2,
      maxEventsPerWindow: 3,
      eventWindowMs: 200,
      reverifyIntervalMs: 0,
    });
    server.listen(0);
    await new Promise((resolve) => server.once('listening', resolve));
    baseUrl = `http://127.0.0.1:${server.address().port}`;
  });

  after(async () => {
    await closeRealtime();
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
  });

  it('ปฏิเสธ refresh token ใน handshake (payload.type !== access)', async () => {
    const socket = ioClient(baseUrl, {
      auth: { token: signRefreshToken(userState) },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    const err = await expectConnectError(socket);
    assert.match(err.message, /UNAUTHORIZED/);
    socket.close();
  });

  it('รองรับ Bearer header และส่ง RealtimeEvent.PONG กลับเมื่อไม่มี ack', async () => {
    userState.isActive = true;
    const token = signAccessToken(userState);
    const socket = ioClient(baseUrl, {
      extraHeaders: { authorization: `Bearer ${token}` },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    const hello = await onceEvent(socket, RealtimeEvent.CONNECTED);
    assert.equal(hello.userId, userState.id);

    const pongPromise = onceEvent(socket, RealtimeEvent.PONG);
    socket.emit(RealtimeClientEvent.PING);
    const pong = await pongPromise;
    assert.equal(pong.pong, true);
    socket.close();
  });

  it('ตัดการเชื่อมต่อเมื่อบัญชีถูกระงับระหว่างใช้งานและมี event เข้ามา', async () => {
    userState.isActive = true;
    const token = signAccessToken(userState);
    const socket = ioClient(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    await onceEvent(socket, RealtimeEvent.CONNECTED);

    userState.isActive = false;
    const errSpy = mock.method(console, 'error', () => {});
    try {
      const disconnected = onceEvent(socket, 'disconnect');
      socket.emit(RealtimeClientEvent.PING);
      const reason = await disconnected;
      assert.ok(reason);
    } finally {
      errSpy.mock.restore();
      userState.isActive = true;
      socket.close();
    }
  });

  it('ตัดการเชื่อมต่ออัตโนมัติเมื่อ access token หมดอายุ', async () => {
    userState.isActive = true;
    const shortToken = jwt.sign(
      { sub: userState.id, role: userState.role, email: userState.email, type: 'access' },
      env.JWT_ACCESS_SECRET,
      { expiresIn: '1s', issuer: 'wa-education-api' },
    );
    const socket = ioClient(baseUrl, {
      auth: { token: shortToken },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    await onceEvent(socket, RealtimeEvent.CONNECTED);

    const reason = await onceEvent(socket, 'disconnect', 5_000);
    assert.ok(reason);
    socket.close();
  });

  it('ปฏิเสธและตัดการเชื่อมต่อเมื่อ tokenVersion ไม่ตรง และ disconnectUserSockets ตัด socket ทันที', async () => {
    userState.isActive = true;
    userState.tokenVersion = 2;

    const oldSocket = ioClient(baseUrl, {
      auth: { token: signAccessToken({ ...userState, tokenVersion: 1 }) },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    const err = await expectConnectError(oldSocket);
    assert.match(err.message, /UNAUTHORIZED/);
    oldSocket.close();

    const s1 = ioClient(baseUrl, {
      auth: { token: signAccessToken(userState) },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    await onceEvent(s1, RealtimeEvent.CONNECTED);

    const disconnectedPromise = onceEvent(s1, 'disconnect');
    assert.equal(disconnectUserSockets(userState.id), 1);
    await disconnectedPromise;
    assert.equal(disconnectUserSockets(userState.id), 0);
    s1.close();
    userState.tokenVersion = 0;
  });

  it('จำกัดจำนวน socket ต่อ user และ rate limit ต่อ event window', async () => {
    userState.isActive = true;
    userState.tokenVersion = 0;
    const token = signAccessToken(userState);

    const s1 = ioClient(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    await onceEvent(s1, RealtimeEvent.CONNECTED);

    const s2 = ioClient(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    await onceEvent(s2, RealtimeEvent.CONNECTED);

    const s3 = ioClient(baseUrl, {
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    const tooManyErr = await expectConnectError(s3);
    assert.match(tooManyErr.message, /TOO_MANY_CONNECTIONS/);
    s3.close();
    s2.close();

    // ยิง ping เกิน maxEventsPerWindow (3) → โดนตัดการเชื่อมต่อ
    const disconnected = onceEvent(s1, 'disconnect');
    for (let i = 0; i < 4; i += 1) {
      s1.emit(RealtimeClientEvent.PING);
    }
    await disconnected;
    s1.close();
  });

  it('disconnectSessionSockets ตัดเฉพาะ session เป้าหมาย และปฏิเสธเมื่อ isSessionActive คืน false หรือ throw', async () => {
    userState.isActive = true;
    userState.tokenVersion = 0;

    const errSpy = mock.method(console, 'error', () => {});
    try {
      const revokedSocket = ioClient(baseUrl, {
        auth: { token: signAccessToken(userState, { sid: 'sess-revoked' }) },
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
      });
      const revokedErr = await expectConnectError(revokedSocket);
      assert.match(revokedErr.message, /UNAUTHORIZED/);
      revokedSocket.close();

      const errorSocket = ioClient(baseUrl, {
        auth: { token: signAccessToken(userState, { sid: 'sess-throw' }) },
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
      });
      const internalErr = await expectConnectError(errorSocket);
      assert.match(internalErr.message, /INTERNAL/);
      errorSocket.close();

      const s1 = ioClient(baseUrl, {
        auth: { token: signAccessToken(userState, { sid: 'sess-1' }) },
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
      });
      await onceEvent(s1, RealtimeEvent.CONNECTED);

      const s2 = ioClient(baseUrl, {
        auth: { token: signAccessToken(userState, { sid: 'sess-2' }) },
        transports: ['websocket'],
        reconnection: false,
        forceNew: true,
      });
      await onceEvent(s2, RealtimeEvent.CONNECTED);

      const s1Disconnected = onceEvent(s1, 'disconnect');
      assert.equal(disconnectSessionSockets(userState.id, 'sess-1'), 1);
      await s1Disconnected;
      assert.equal(disconnectSessionSockets(userState.id, 'sess-1'), 0);

      // s2 ยังต่ออยู่และ ping ได้
      const pongPromise = onceEvent(s2, RealtimeEvent.PONG);
      s2.emit(RealtimeClientEvent.PING);
      const pong = await pongPromise;
      assert.equal(pong.pong, true);

      s1.close();
      s2.close();
    } finally {
      errSpy.mock.restore();
    }
  });
});
