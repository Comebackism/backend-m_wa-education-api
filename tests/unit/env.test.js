import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  corsOrigins,
  docsEnabled,
  env,
  isProduction,
  isValidCorsOrigin,
  isValidJwtExpiresIn,
  trustCloudflare,
  trustProxy,
  trustProxyEnabled,
} from '../../src/config/env.js';

/** เทสต์ค่าที่อ่านจาก environment (เทสต์รันด้วย node --import ./tests/setup-env.js) */

const projectRoot = fileURLToPath(new URL('../../', import.meta.url));
const nonexistentDotenvPath = path.join(tmpdir(), 'wa-edu-nonexistent.env');

function runEnvSubprocess(extraEnv, script = "import './src/config/env.js';") {
  return new Promise((resolve, reject) => {
    const proc = spawn(process.execPath, ['--input-type=module', '-e', script], {
      cwd: projectRoot,
      env: {
        DOTENV_CONFIG_PATH: nonexistentDotenvPath,
        NODE_ENV: 'test',
        DATABASE_URL: 'postgresql://postgres:postgres@localhost:5432/wa_education_test?schema=public',
        JWT_ACCESS_SECRET: 'test-access-secret-0123456789abcdef',
        JWT_REFRESH_SECRET: 'test-refresh-secret-0123456789abcdef',
        JWT_ACCESS_EXPIRES_IN: '15m',
        JWT_REFRESH_EXPIRES_IN: '7d',
        CORS_ORIGIN: 'http://localhost:5173',
        ...extraEnv,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    proc.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    const timer = setTimeout(() => {
      proc.kill();
      reject(new Error('env subprocess timed out'));
    }, 15_000);
    proc.on('exit', (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    proc.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

describe('env', () => {
  it('โหมดเทสต์ถูกบังคับ และค่าปลอดภัยของเทสต์ถูกใช้', () => {
    assert.equal(env.NODE_ENV, 'test');
    assert.equal(env.BCRYPT_ROUNDS, 4);
    assert.equal(env.RATE_LIMIT_DISABLED, 'true');
  });

  it('แปลงชนิดข้อมูลให้ถูกต้อง', () => {
    assert.equal(typeof env.PORT, 'number');
    assert.equal(typeof env.LOGIN_RATE_LIMIT_MAX, 'number');
  });

  it('DATABASE_URL ชี้ฐานข้อมูลเทสต์ (_test)', () => {
    assert.match(env.DATABASE_URL, /_test(\?|$)/);
  });
});

describe('ค่าที่คำนวณจาก env', () => {
  it('corsOrigins เป็น array ของ origin', () => {
    assert.ok(Array.isArray(corsOrigins));
    assert.ok(corsOrigins.includes('http://localhost:5173'));
  });

  it('isProduction = false ในโหมดเทสต์', () => {
    assert.equal(isProduction, false);
  });

  it('docsEnabled = false เมื่อ DOCS_ENABLED=false', () => {
    assert.equal(docsEnabled, false);
  });

  it('trustProxy ตาม TRUST_PROXY ของเทสต์ (true) และเปิดใช้ header จาก proxy', () => {
    assert.equal(trustProxy, true);
    assert.equal(trustProxyEnabled, true);
    assert.equal(trustCloudflare, true);
  });
});

describe('ตัวตรวจรูปแบบ JWT expiresIn และ CORS_ORIGIN', () => {
  it('isValidJwtExpiresIn ยอมรับช่วงเวลาที่เป็นบวก และปฏิเสธค่าที่ผิด/ไม่เป็นบวก', () => {
    for (const valid of ['15m', '7d', '60s', '1h', '2 days', '900', '1.5h']) {
      assert.equal(isValidJwtExpiresIn(valid), true, valid);
    }
    for (const invalid of ['', '   ', '0', '0s', '-5m', 'abc', '15x', null, 15]) {
      assert.equal(isValidJwtExpiresIn(invalid), false, String(invalid));
    }
  });

  it('isValidCorsOrigin ยอมรับ * และ URL แบบ http/https เท่านั้น', () => {
    for (const valid of [
      '*',
      'http://localhost:5173',
      'https://app.example.com, https://admin.example.com',
    ]) {
      assert.equal(isValidCorsOrigin(valid), true, valid);
    }
    for (const invalid of [
      '',
      '   ',
      ',,,',
      'not-a-url',
      'ftp://example.com',
      'javascript:alert(1)',
      'http://localhost:5173/',
      'http://localhost:5173/path',
      'http://localhost:5173?q=1',
      'http://localhost:5173#hash',
      'http://user:pass@localhost:5173',
      null,
    ]) {
      assert.equal(isValidCorsOrigin(invalid), false, String(invalid));
    }
  });
});

describe('env validation ตอนบูต (subprocess)', () => {
  it('ปฏิเสธเมื่อ JWT_ACCESS_SECRET ซ้ำกับ JWT_REFRESH_SECRET', async () => {
    const res = await runEnvSubprocess({
      JWT_ACCESS_SECRET: 'same-secret-0123456789abcdef',
      JWT_REFRESH_SECRET: 'same-secret-0123456789abcdef',
    });
    assert.equal(res.code, 1);
    assert.match(res.stderr, /JWT_REFRESH_SECRET/);
  });

  it('ปฏิเสธ JWT_ACCESS_EXPIRES_IN และ CORS_ORIGIN ที่รูปแบบผิด', async () => {
    const badJwt = await runEnvSubprocess({ JWT_ACCESS_EXPIRES_IN: 'not-a-duration' });
    assert.equal(badJwt.code, 1);
    assert.match(badJwt.stderr, /JWT_ACCESS_EXPIRES_IN/);

    const badCors = await runEnvSubprocess({ CORS_ORIGIN: 'ftp://invalid.local' });
    assert.equal(badCors.code, 1);
    assert.match(badCors.stderr, /CORS_ORIGIN/);
  });

  it('production ที่ไม่ได้ตั้ง TRUST_PROXY/TRUST_CLOUDFLARE → trustCloudflare=false (กัน header spoofing)', async () => {
    const emptyRes = await runEnvSubprocess(
      { NODE_ENV: 'production', TRUST_PROXY: '', TRUST_CLOUDFLARE: '' },
      "import * as e from './src/config/env.js'; console.log(JSON.stringify({ isProduction: e.isProduction }));",
    );
    assert.equal(emptyRes.code, 1);

    const cleanRes = await runEnvSubprocess(
      { NODE_ENV: 'production' },
      "import * as e from './src/config/env.js'; console.log(JSON.stringify({ isProduction: e.isProduction, trustProxy: e.trustProxy, trustCloudflare: e.trustCloudflare, docsEnabled: e.docsEnabled }));",
    );
    assert.equal(cleanRes.code, 0, cleanRes.stderr);
    const data = JSON.parse(cleanRes.stdout.trim());
    assert.deepEqual(data, {
      isProduction: true,
      trustProxy: 1,
      trustCloudflare: false,
      docsEnabled: false,
    });
  });

  it('production + TRUST_CLOUDFLARE=true → เปิด trustCloudflare และ TRUST_PROXY=true อย่างเดียวไม่เปิด trustCloudflare', async () => {
    const res = await runEnvSubprocess(
      { NODE_ENV: 'production', TRUST_CLOUDFLARE: 'true' },
      "import * as e from './src/config/env.js'; console.log(JSON.stringify({ trustCloudflare: e.trustCloudflare }));",
    );
    assert.equal(res.code, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout.trim()), { trustCloudflare: true });

    const proxyOnly = await runEnvSubprocess(
      { NODE_ENV: 'production', TRUST_PROXY: 'true' },
      "import * as e from './src/config/env.js'; console.log(JSON.stringify({ trustProxy: e.trustProxy, trustCloudflare: e.trustCloudflare }));",
    );
    assert.equal(proxyOnly.code, 0, proxyOnly.stderr);
    assert.deepEqual(JSON.parse(proxyOnly.stdout.trim()), { trustProxy: true, trustCloudflare: false });

    const cfWithoutProxy = await runEnvSubprocess(
      { NODE_ENV: 'production', TRUST_PROXY: 'false', TRUST_CLOUDFLARE: 'true' },
      "import * as e from './src/config/env.js'; console.log(JSON.stringify({ trustProxy: e.trustProxy, trustProxyEnabled: e.trustProxyEnabled, trustCloudflare: e.trustCloudflare }));",
    );
    assert.equal(cfWithoutProxy.code, 0, cfWithoutProxy.stderr);
    assert.deepEqual(JSON.parse(cfWithoutProxy.stdout.trim()), {
      trustProxy: false,
      trustProxyEnabled: false,
      trustCloudflare: false,
    });
  });

  it('HOST env รองรับค่าที่ระบุ และปฏิเสธค่าว่าง', async () => {
    const withHost = await runEnvSubprocess(
      { HOST: ' 127.0.0.1 ' },
      "import * as e from './src/config/env.js'; console.log(JSON.stringify({ host: e.env.HOST }));",
    );
    assert.equal(withHost.code, 0, withHost.stderr);
    assert.deepEqual(JSON.parse(withHost.stdout.trim()), { host: '127.0.0.1' });

    const blankHost = await runEnvSubprocess({ HOST: '   ' });
    assert.equal(blankHost.code, 1);
    assert.match(blankHost.stderr, /HOST/);
  });

  it('production ปฏิเสธ secret อ่อน/สั้น, BCRYPT_ROUNDS < 10 และ CORS_ORIGIN=*', async () => {
    const shortAccess = await runEnvSubprocess({
      NODE_ENV: 'production',
      JWT_ACCESS_SECRET: 'short-secret-16ch',
    });
    assert.equal(shortAccess.code, 1);
    assert.match(shortAccess.stderr, /JWT_ACCESS_SECRET/);

    const defaultRefresh = await runEnvSubprocess({
      NODE_ENV: 'production',
      JWT_REFRESH_SECRET: 'change-me-please-0123456789abcdef',
    });
    assert.equal(defaultRefresh.code, 1);
    assert.match(defaultRefresh.stderr, /JWT_REFRESH_SECRET/);

    const lowRounds = await runEnvSubprocess({
      NODE_ENV: 'production',
      BCRYPT_ROUNDS: '4',
    });
    assert.equal(lowRounds.code, 1);
    assert.match(lowRounds.stderr, /BCRYPT_ROUNDS/);

    const wildcardCors = await runEnvSubprocess({
      NODE_ENV: 'production',
      CORS_ORIGIN: 'https://app.example.com,*',
    });
    assert.equal(wildcardCors.code, 1);
    assert.match(wildcardCors.stderr, /CORS_ORIGIN/);

    const blankInvite = await runEnvSubprocess({
      TEACHER_INVITE_CODE: '   ',
    });
    assert.equal(blankInvite.code, 1);
    assert.match(blankInvite.stderr, /TEACHER_INVITE_CODE/);
  });
});
