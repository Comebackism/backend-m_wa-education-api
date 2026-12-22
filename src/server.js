import { realpathSync } from 'node:fs';
import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { createApp } from './app.js';
import { env } from './config/env.js';
import { prisma } from './lib/prisma.js';
import { closeRealtime, initRealtime } from './realtime/index.js';
import { cleanupExpiredRefreshTokens } from './services/auth.service.js';

const REFRESH_CLEANUP_INTERVAL_MS = 60 * 60 * 1000;

export function createShutdown({
  server,
  closeIo = closeRealtime,
  disconnect = () => prisma.$disconnect(),
  onBeforeClose,
  exit = process.exit,
  timeoutMs = 10_000,
} = {}) {
  let shuttingDown = false;

  return async function shutdown(signal, exitCode = 0) {
    if (shuttingDown) return;
    shuttingDown = true;

    console.log(`[api] ${signal} received — shutting down`);
    // ถ้าไม่ปิดภายใน timeout ให้บังคับปิด
    const forceExit = setTimeout(() => exit(1), timeoutMs);
    forceExit.unref?.();

    try {
      onBeforeClose?.();
      await closeIo().catch(() => {});
      if (server?.listening) {
        server.closeIdleConnections?.();
        await new Promise((resolve) => server.close(() => resolve()));
      }
    } finally {
      await disconnect().catch(() => {});
      clearTimeout(forceExit);
    }

    exit(exitCode);
  };
}

export function registerProcessHandlers(shutdown, proc = process) {
  const onSigint = () => shutdown('SIGINT', 0);
  const onSigterm = () => shutdown('SIGTERM', 0);
  const onUnhandledRejection = (reason) => {
    console.error('[api] unhandledRejection:', reason);
    return shutdown('unhandledRejection', 1);
  };
  const onUncaughtException = (error) => {
    console.error('[api] uncaughtException:', error);
    return shutdown('uncaughtException', 1);
  };

  proc.on('SIGINT', onSigint);
  proc.on('SIGTERM', onSigterm);
  proc.on('unhandledRejection', onUnhandledRejection);
  proc.on('uncaughtException', onUncaughtException);

  return () => {
    proc.off?.('SIGINT', onSigint);
    proc.off?.('SIGTERM', onSigterm);
    proc.off?.('unhandledRejection', onUnhandledRejection);
    proc.off?.('uncaughtException', onUncaughtException);
  };
}

export function startServer() {
  const app = createApp();

  // REST API และ Socket.IO ใช้พอร์ตเดียวกัน (แยก path กันคนละส่วน)
  const server = createServer(app);
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
  server.requestTimeout = 30_000;
  initRealtime(server);

  const cleanupTimer = setInterval(() => {
    cleanupExpiredRefreshTokens().catch((error) => {
      console.error('[auth] refresh token cleanup failed:', error);
    });
  }, REFRESH_CLEANUP_INTERVAL_MS);
  cleanupTimer.unref?.();

  const displayHost = env.HOST ?? 'localhost';
  const onListening = () => {
    console.log(`[api] listening on http://${displayHost}:${env.PORT} (${env.NODE_ENV})`);
    console.log(`[realtime] connect at ws://${displayHost}:${env.PORT}/socket.io`);
  };

  if (env.HOST) {
    server.listen(env.PORT, env.HOST, onListening);
  } else {
    server.listen(env.PORT, onListening);
  }

  const shutdown = createShutdown({
    server,
    onBeforeClose: () => clearInterval(cleanupTimer),
  });
  registerProcessHandlers(shutdown);

  return { app, server, shutdown };
}

const isEntrypoint = Boolean(
  process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === import.meta.url,
);

if (isEntrypoint) {
  startServer();
}
