import 'dotenv/config';
import { z } from 'zod';
import { isTrustProxyEnabled, isValidTrustProxy, resolveTrustProxy } from '../lib/trustProxy.js';

const JWT_EXPIRES_IN_PATTERN =
  /^(?:\d+(?:\.\d+)?)\s*(?:milliseconds?|msecs?|ms|seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|w|years?|yrs?|y)?$/i;

export function isValidJwtExpiresIn(value) {
  if (typeof value !== 'string') return false;
  const text = value.trim();
  if (!JWT_EXPIRES_IN_PATTERN.test(text)) return false;
  const amount = Number.parseFloat(text);
  return Number.isFinite(amount) && amount > 0;
}

export function isValidCorsOriginEntry(entry) {
  if (entry === '*') return true;
  try {
    const url = new URL(entry);
    return (url.protocol === 'http:' || url.protocol === 'https:') && url.origin === entry;
  } catch {
    return false;
  }
}

export function isValidCorsOrigin(raw) {
  if (typeof raw !== 'string') return false;
  const entries = raw
    .split(',')
    .map((origin) => origin.trim())
    .filter(Boolean);
  return entries.length > 0 && entries.every(isValidCorsOriginEntry);
}

/**
 * อ่านและตรวจค่า environment variables ครั้งเดียวตอนบูต
 * ถ้าค่าไหนผิด/ขาด แอปจะไม่ start เพื่อไม่ให้พังตอน runtime
 */
const envSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    PORT: z.coerce.number().int().positive().default(4000),
    HOST: z.string().trim().min(1).optional(),
    DATABASE_URL: z.string().min(1, 'DATABASE_URL is required'),
    JWT_ACCESS_SECRET: z.string().min(16, 'JWT_ACCESS_SECRET must be at least 16 chars'),
    JWT_REFRESH_SECRET: z.string().min(16, 'JWT_REFRESH_SECRET must be at least 16 chars'),
    JWT_ACCESS_EXPIRES_IN: z
      .string()
      .default('15m')
      .refine(isValidJwtExpiresIn, { message: 'JWT_ACCESS_EXPIRES_IN ต้องเป็นช่วงเวลาที่มากกว่า 0 (เช่น 15m, 1h)' }),
    JWT_REFRESH_EXPIRES_IN: z.string().default('7d').refine(isValidJwtExpiresIn, {
      message: 'JWT_REFRESH_EXPIRES_IN ต้องเป็นช่วงเวลาที่มากกว่า 0 (เช่น 7d, 24h)',
    }),
    BCRYPT_ROUNDS: z.coerce.number().int().min(4).max(15).default(10),
    CORS_ORIGIN: z
      .string()
      .default('http://localhost:5173')
      .refine(isValidCorsOrigin, { message: 'CORS_ORIGIN ต้องเป็น "*" หรือ URL แบบ http/https ที่ถูกต้องคั่นด้วย ,' }),
    /// ตั้งเมื่อรันหลัง reverse proxy / Cloudflare Tunnel (ดู src/lib/trustProxy.js)
    TRUST_PROXY: z
      .string()
      .optional()
      .refine((value) => value === undefined || isValidTrustProxy(value), {
        message: 'TRUST_PROXY ต้องเป็น true / false / จำนวน hop (0-10) / "loopback" หรือรายการ IP-CIDR คั่นด้วย ,',
      }),
    /// ไว้ใจ header CF-Connecting-IP ของ Cloudflare หรือไม่ (ปิดเป็นค่าเริ่มต้นจนกว่าจะตั้ง TRUST_CLOUDFLARE=true)
    TRUST_CLOUDFLARE: z.enum(['true', 'false']).optional(),
    /// รหัสเชิญสำหรับสมัครครูแบบสาธารณะ (จำเป็นใน production)
    TEACHER_INVITE_CODE: z.string().trim().min(1).optional(),
    /// เปิด Swagger UI — ไม่ใส่ = เปิดใน dev/test, ปิดใน production
    DOCS_ENABLED: z.enum(['true', 'false']).optional(),
    /// เพดาน rate limit ตอน dev/test (production ตรึงค่าจริงไว้ใน middleware/rateLimit.js)
    GLOBAL_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(600),
    LOGIN_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
    REGISTER_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(20),
    CHANGE_PASSWORD_RATE_LIMIT_MAX: z.coerce.number().int().positive().default(10),
    /// "true" = ปิด rate limit ทั้งหมด (มีผลเฉพาะเมื่อไม่ใช่ production)
    RATE_LIMIT_DISABLED: z.enum(['true', 'false']).optional(),
  })
  .superRefine((data, ctx) => {
    if (data.JWT_ACCESS_SECRET === data.JWT_REFRESH_SECRET) {
      ctx.addIssue({
        code: 'custom',
        path: ['JWT_REFRESH_SECRET'],
        message: 'JWT_REFRESH_SECRET must differ from JWT_ACCESS_SECRET',
      });
    }

    if (data.NODE_ENV === 'production') {
      if (data.JWT_ACCESS_SECRET.length < 32 || /change-me/i.test(data.JWT_ACCESS_SECRET)) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_ACCESS_SECRET'],
          message: 'ใน production ค่า JWT_ACCESS_SECRET ต้องยาวอย่างน้อย 32 ตัวอักษร และห้ามใช้ค่าตัวอย่าง change-me',
        });
      }
      if (data.JWT_REFRESH_SECRET.length < 32 || /change-me/i.test(data.JWT_REFRESH_SECRET)) {
        ctx.addIssue({
          code: 'custom',
          path: ['JWT_REFRESH_SECRET'],
          message: 'ใน production ค่า JWT_REFRESH_SECRET ต้องยาวอย่างน้อย 32 ตัวอักษร และห้ามใช้ค่าตัวอย่าง change-me',
        });
      }
      if (data.BCRYPT_ROUNDS < 10) {
        ctx.addIssue({
          code: 'custom',
          path: ['BCRYPT_ROUNDS'],
          message: 'ใน production ค่า BCRYPT_ROUNDS ต้องไม่น้อยกว่า 10',
        });
      }
      if (data.CORS_ORIGIN.split(',').some((o) => o.trim() === '*')) {
        ctx.addIssue({
          code: 'custom',
          path: ['CORS_ORIGIN'],
          message: 'ใน production ห้ามตั้ง CORS_ORIGIN เป็น "*"',
        });
      }
    }
  });

const parsed = envSchema.safeParse(process.env);

if (!parsed.success) {
  const details = parsed.error.issues
    .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
    .join('\n');
  console.error(`\n[env] invalid environment configuration:\n${details}\n`);
  process.exit(1);
}

export const env = parsed.data;

/** comma separated origins → array, สำหรับ config ของ cors */
export const corsOrigins = env.CORS_ORIGIN.split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

export const isProduction = env.NODE_ENV === 'production';

/**
 * ค่าที่ใช้ตั้ง `app.set('trust proxy', ...)`
 * ไม่ตั้งค่า → production ใช้ 1 hop (เหมือนเดิม), โหมดอื่นปิดไว้ก่อน
 * เปิด tunnel/reverse proxy ในเครื่อง dev → ตั้ง `TRUST_PROXY=loopback` และ `TRUST_CLOUDFLARE=true` ใน `.env`
 */
export const trustProxy = resolveTrustProxy(env.TRUST_PROXY, { isProduction });

/** ไว้ใจ header ที่ proxy แนบมาได้หรือไม่ (ระดับ Express trust proxy) */
export const trustProxyEnabled = isTrustProxyEnabled(trustProxy);

/**
 * ไว้ใจ header `CF-Connecting-IP` ของ Cloudflare หรือไม่ (fail-closed: ต้องตั้ง TRUST_CLOUDFLARE=true และเปิด TRUST_PROXY ด้วย)
 */
export const trustCloudflare = env.TRUST_CLOUDFLARE === 'true' && trustProxyEnabled;

/** เปิดเอกสาร Swagger UI หรือไม่ (ค่าเริ่มต้น: เปิดทุกโหมดยกเว้น production) */
export const docsEnabled = env.DOCS_ENABLED ? env.DOCS_ENABLED === 'true' : !isProduction;
