import { Server } from 'socket.io';
import { corsOrigins, env } from '../config/env.js';
import { verifyAccessToken } from '../lib/jwt.js';
import { prisma } from '../lib/prisma.js';
import { extractBearerToken, isRefreshSessionActive } from '../middleware/auth.js';
import { RealtimeClientEvent, RealtimeEvent, Room } from './events.js';

/**
 * ชั้น realtime (Socket.IO) — แนบอยู่บน HTTP server ตัวเดียวกับ REST API
 *
 * - ยืนยันตัวตนตอน handshake ด้วย access token (JWT) อันเดียวกับ REST
 * - เมื่อต่อได้ ทุก socket จะถูกใส่ห้อง `user:<id>` อัตโนมัติ
 *   จึงยิงถึงผู้ใช้คนหนึ่งได้ทุกแท็บ/ทุกอุปกรณ์พร้อมกันด้วย emitToUser()
 * - ถ้าไม่ได้เรียก initRealtime() (เช่นใน unit test) ระบบ realtime จะเงียบ ๆ ไม่ทำอะไร
 *   โดย REST ยังทำงานปกติทุก endpoint
 */

const MAX_TIMER_MS = 2_147_483_647;

let io = null;

const defaultFindUser = (id) =>
  prisma.user.findUnique({
    where: { id },
    select: { id: true, role: true, email: true, isActive: true, tokenVersion: true },
  });

async function verifyActiveAccessSocket(token, findUser, isSessionActive) {
  let payload;
  try {
    payload = verifyAccessToken(token);
  } catch {
    return { error: 'UNAUTHORIZED: token ไม่ถูกต้องหรือหมดอายุ' };
  }

  if (payload.type !== 'access') {
    return { error: 'UNAUTHORIZED: ต้องใช้ access token เท่านั้น' };
  }

  let user;
  try {
    user = await findUser(payload.sub);
  } catch {
    return { error: 'INTERNAL: ตรวจสอบบัญชีไม่สำเร็จ' };
  }

  if (!user || !user.isActive) {
    return { error: 'UNAUTHORIZED: ไม่พบผู้ใช้ หรือบัญชีถูกระงับการใช้งาน' };
  }

  if ((payload.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
    return { error: 'UNAUTHORIZED: เซสชันถูกยกเลิกแล้ว' };
  }

  if (payload.sid) {
    let active;
    try {
      active = await isSessionActive(user.id, payload.sid);
    } catch {
      return { error: 'INTERNAL: ตรวจสอบบัญชีไม่สำเร็จ' };
    }
    if (!active) {
      return { error: 'UNAUTHORIZED: เซสชันถูกยกเลิกแล้ว' };
    }
  }

  return { user, payload };
}

export function initRealtime(
  httpServer,
  {
    findUser = defaultFindUser,
    isSessionActive = isRefreshSessionActive,
    maxConnectionsPerUser = 5,
    maxEventsPerWindow = 20,
    eventWindowMs = 10_000,
    reverifyIntervalMs = 30_000,
  } = {},
) {
  io = new Server(httpServer, {
    // ปิด serve client SDK จาก backend เพราะ frontend import จาก npm เอง
    serveClient: false,
    maxHttpBufferSize: 16 * 1024,
    cors: { origin: corsOrigins },
  });

  // --- ยืนยันตัวตน (รับ token ได้ทั้ง handshake.auth.token และ Authorization: Bearer) ---
  io.use(async (socket, next) => {
    const authToken = socket.handshake.auth?.token;
    const rawAuth = typeof authToken === 'string' && authToken.trim() !== '' ? authToken.trim() : null;
    const token = rawAuth || extractBearerToken(socket.handshake.headers?.authorization);

    if (!token) return next(new Error('UNAUTHORIZED: ต้องแนบ access token'));

    const result = await verifyActiveAccessSocket(token, findUser, isSessionActive);
    if (result.error) return next(new Error(result.error));

    const activeCount = io.sockets.adapter.rooms.get(Room.user(result.user.id))?.size ?? 0;
    if (activeCount >= maxConnectionsPerUser) {
      return next(new Error('TOO_MANY_CONNECTIONS: เชื่อมต่อพร้อมกันเกินจำนวนที่กำหนด'));
    }

    socket.user = { id: result.user.id, role: result.user.role, email: result.user.email };
    socket.data.accessToken = token;
    socket.data.tokenExp = result.payload.exp;
    socket.data.sessionId = result.payload.sid ?? null;
    return next();
  });

  io.on('connection', (socket) => {
    const { id, role } = socket.user;
    const room = Room.user(id);
    if ((io.sockets.adapter.rooms.get(room)?.size ?? 0) >= maxConnectionsPerUser) {
      socket.disconnect(true);
      return;
    }

    socket.data.lastVerifiedAt = Date.now();
    socket.data.eventWindow = { count: 0, start: Date.now() };

    // ตัดการเชื่อมต่ออัตโนมัติเมื่อ access token หมดอายุ
    let expiryTimer = null;
    if (typeof socket.data.tokenExp === 'number') {
      const remainingMs = socket.data.tokenExp * 1000 - Date.now();
      if (remainingMs <= 0) {
        socket.disconnect(true);
        return;
      }
      if (remainingMs <= MAX_TIMER_MS) {
        expiryTimer = setTimeout(() => {
          socket.disconnect(true);
        }, remainingMs);
        expiryTimer.unref?.();
      }
    }

    socket.on('disconnect', () => {
      if (expiryTimer) clearTimeout(expiryTimer);
    });

    // ตรวจ rate limit + JWT + สถานะบัญชี (reverify DB ตามรอบเวลา)
    socket.use(async (_packet, next) => {
      const now = Date.now();
      const win = socket.data.eventWindow;
      if (now - win.start >= eventWindowMs) {
        win.count = 0;
        win.start = now;
      }
      win.count += 1;
      if (win.count > maxEventsPerWindow) {
        socket.disconnect(true);
        return next(new Error('TOO_MANY_REQUESTS: ส่งคำขอถี่เกินกำหนด'));
      }

      try {
        verifyAccessToken(socket.data.accessToken);
      } catch {
        socket.disconnect(true);
        return next(new Error('UNAUTHORIZED: token ไม่ถูกต้องหรือหมดอายุ'));
      }

      if (reverifyIntervalMs === 0 || now - socket.data.lastVerifiedAt >= reverifyIntervalMs) {
        const result = await verifyActiveAccessSocket(socket.data.accessToken, findUser, isSessionActive);
        socket.data.lastVerifiedAt = now;
        if (result.error) {
          socket.disconnect(true);
          return next(new Error(result.error));
        }
      }

      return next();
    });

    socket.join(room);
    if (socket.data.sessionId) socket.join(Room.session(id, socket.data.sessionId));
    socket.emit(RealtimeEvent.CONNECTED, {
      userId: id,
      role,
      room,
      serverTime: new Date().toISOString(),
    });

    // ใช้เช็คว่าฝั่ง client ต่อติดจริง (มี ack ได้ถ้าส่ง callback มา)
    socket.on(RealtimeClientEvent.PING, (ack) => {
      const payload = { pong: true, serverTime: new Date().toISOString() };
      if (typeof ack === 'function') ack(payload);
      else socket.emit(RealtimeEvent.PONG, payload);
    });

    socket.on('error', (error) => {
      console.error(`[realtime] socket error (${id}):`, error?.message ?? error);
    });
  });

  console.log(`[realtime] socket.io ready (${env.NODE_ENV})`);
  return io;
}

/** คืน instance ของ io (null ถ้ายังไม่ init) */
export function getIO() {
  return io;
}

export function isRealtimeReady() {
  return io !== null;
}

/** ปิดการเชื่อมต่อทั้งหมดตอน shutdown */
export function closeRealtime() {
  if (!io) return Promise.resolve();
  return new Promise((resolve) => {
    io.close(() => {
      io = null;
      resolve();
    });
  });
}
