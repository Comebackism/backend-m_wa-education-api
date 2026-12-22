import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import morgan from 'morgan';
import { corsOrigins, docsEnabled, env, isProduction, trustProxy } from './config/env.js';
import { prisma } from './lib/prisma.js';
import apiRoutes from './routes/index.js';
import docsRoutes from './routes/docs.routes.js';
import { errorHandler, notFoundHandler } from './middleware/error.js';
import { globalApiLimiter } from './middleware/rateLimit.js';

export function stripQueryFromUrl(url) {
  if (typeof url !== 'string') return '';
  const qIndex = url.indexOf('?');
  return qIndex === -1 ? url : url.slice(0, qIndex);
}

morgan.token('url-no-query', (req) => stripQueryFromUrl(req.originalUrl || req.url));
morgan.token(
  'referrer-no-query',
  (req) => stripQueryFromUrl(req.headers.referer || req.headers.referrer || '') || undefined,
);

const PROD_MORGAN_FORMAT =
  ':remote-addr - :remote-user [:date[clf]] ":method :url-no-query HTTP/:http-version" :status :res[content-length] ":referrer-no-query" ":user-agent"';

function noStoreHeaders(_req, res, next) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Pragma', 'no-cache');
  next();
}

export function createApp({ checkDb = () => prisma.$queryRaw`SELECT 1` } = {}) {
  const app = express();

  app.disable('x-powered-by');
  // trust proxy ต้องตรงกับ infrastructure: ไม่ตั้งค่า → prod ใช้ 1 hop, dev ปิด
  // (ตอนรันหลัง Cloudflare Tunnel ให้ตั้ง TRUST_PROXY=loopback และ TRUST_CLOUDFLARE=true)
  app.set('trust proxy', trustProxy);

  app.use(helmet());
  // exposedHeaders: ให้ frontend (คนละ origin) อ่านชื่อไฟล์จาก Content-Disposition ได้ (ใช้ตอนดาวน์โหลด CSV)
  app.use(cors({ origin: corsOrigins, exposedHeaders: ['Content-Disposition'] }));
  app.use(express.json({ limit: '1mb' }));
  app.use(express.urlencoded({ extended: false }));

  if (env.NODE_ENV !== 'test') {
    app.use(morgan(isProduction ? PROD_MORGAN_FORMAT : 'dev'));
  }

  app.get('/health', async (req, res) => {
    let database = 'ok';
    try {
      await checkDb();
    } catch {
      database = 'error';
    }

    const healthy = database === 'ok';
    res.status(healthy ? 200 : 503).json({
      status: healthy ? 'ok' : 'degraded',
      database,
      uptime: process.uptime(),
      timestamp: new Date().toISOString(),
    });
  });

  app.use('/api', noStoreHeaders, globalApiLimiter, apiRoutes);

  // Swagger UI + OpenAPI spec (ปิดได้ด้วย DOCS_ENABLED=false)
  if (docsEnabled) {
    app.use('/api', docsRoutes);
  }

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
