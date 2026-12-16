import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { prisma } from './lib/prisma.js';
import { closeRealtime, initRealtime } from './realtime/index.js';

export function createShutdown({
  server,
  closeIo = closeRealtime,
  disconnect = () => prisma.$disconnect(),
  exit = process.exit,
  timeoutMs = 10_000,
} = {}) {
  let shuttingDown = false;

  return async function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log(`[api] ${signal} received — shutting down`);
    // ถ้าไม่ปิดภายใน timeout ให้บังคับปิด
    const forceExit = setTimeout(() => exit(1), timeoutMs);
    forceExit.unref?.();

    try {
      await closeIo().catch(() => {});
      if (server?.listening) {
        server.closeIdleConnections?.();
        await new Promise((resolve) => server.close(() => resolve()));
      }
    } finally {
      await disconnect().catch(() => {});
      clearTimeout(forceExit);
    }

    exit(0);
  };
}

export function startServer() {
  const app = createApp();

  // REST API และ Socket.IO ใช้พอร์ตเดียวกัน (แยก path กันคนละส่วน)
  const server = createServer(app);
  initRealtime(server);

  server.listen(env.PORT, () => {
    console.log(`[api] listening on http://localhost:${env.PORT} (${env.NODE_ENV})`);
    console.log(`[realtime] connect at ws://localhost:${env.PORT}/socket.io`);
  });

  const shutdown = createShutdown({ server });
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));

  return { app, server, shutdown };
}

const isEntrypoint = Boolean(
  process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url,
);

if (isEntrypoint) {
  startServer();
}
