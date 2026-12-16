import { after, before, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';

import authRoutes from '../../src/routes/auth.routes.js';
import classroomRoutes from '../../src/routes/classroom.routes.js';
import courseRoutes from '../../src/routes/course.routes.js';
import docsRoutes from '../../src/routes/docs.routes.js';
import examRoutes from '../../src/routes/exam.routes.js';
import gradingRoutes from '../../src/routes/grading.routes.js';
import myRoutes from '../../src/routes/my.routes.js';
import studentRoutes from '../../src/routes/student.routes.js';

/**
 * เทสต์เส้นทางเอกสาร API (Swagger UI + OpenAPI JSON) และตรวจ OpenAPI spec drift
 * เทสต์นี้ไม่แตะฐานข้อมูล — เมานต์ router ตรง ๆ เพราะในโหมดเทสต์ app.js ปิด docs ไว้
 */

let server;
let baseUrl;

const MOUNTED_ROUTERS = [
  ['/api/auth', authRoutes],
  ['/api/courses', courseRoutes],
  ['/api/classrooms', classroomRoutes],
  ['/api/students', studentRoutes],
  ['/api/exams', examRoutes],
  ['/api/grading', gradingRoutes],
  ['/api/my', myRoutes],
  ['/api', docsRoutes],
];

const PARTIAL_PATCH_PATHS = [
  '/api/courses/{courseId}',
  '/api/classrooms/{classroomId}',
  '/api/students/{studentId}',
  '/api/exams/{examId}',
  '/api/exams/{examId}/questions/{questionId}',
];

function toOpenApiPath(prefix, routePath) {
  const joined = `${prefix}${routePath === '/' ? '' : routePath}`.replace(/:([A-Za-z0-9_]+)/g, '{$1}');
  return joined.length > 1 ? joined.replace(/\/+$/, '') : joined;
}

function collectMountedEndpoints() {
  const endpoints = new Set(['GET /health', 'GET /api']);
  for (const [prefix, router] of MOUNTED_ROUTERS) {
    for (const layer of router.stack) {
      if (!layer.route) continue;
      const openApiPath = toOpenApiPath(prefix, layer.route.path);
      for (const method of Object.keys(layer.route.methods)) {
        if (method === '_all') continue;
        endpoints.add(`${method.toUpperCase()} ${openApiPath}`);
      }
    }
  }
  return endpoints;
}

function resolveSchema(spec, schema, seen = new Set()) {
  if (!schema || typeof schema !== 'object') return schema;
  if (schema.$ref) {
    assert.ok(!seen.has(schema.$ref), `circular $ref detected: ${schema.$ref}`);
    const match = schema.$ref.match(/^#\/components\/schemas\/(.+)$/);
    assert.ok(match, `unsupported $ref format: ${schema.$ref}`);
    const target = spec.components?.schemas?.[match[1]];
    assert.ok(target, `missing schema for $ref: ${schema.$ref}`);
    return resolveSchema(spec, target, new Set([...seen, schema.$ref]));
  }
  return schema;
}

function collectAllRefs(node, refs = []) {
  if (!node || typeof node !== 'object') return refs;
  if (Array.isArray(node)) {
    for (const item of node) collectAllRefs(item, refs);
    return refs;
  }
  if (typeof node.$ref === 'string') refs.push(node.$ref);
  for (const value of Object.values(node)) collectAllRefs(value, refs);
  return refs;
}

before(async () => {
  const app = express();
  app.use('/api', docsRoutes);
  server = app.listen(0);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

describe('docs routes', () => {
  it('GET /api/docs/openapi.json → คืน OpenAPI spec', async () => {
    const res = await fetch(`${baseUrl}/api/docs/openapi.json`);
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(typeof body.openapi, 'string');
    assert.match(body.openapi, /^3\./);
    assert.ok(body.info?.title);
    assert.ok(body.paths && Object.keys(body.paths).length > 0);
  });

  it('GET /api/docs → เสิร์ฟหน้า Swagger UI (HTML)', async () => {
    const res = await fetch(`${baseUrl}/api/docs/`);
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.match(html, /swagger/i);
  });

  it('OpenAPI spec ตรงกับ route และ HTTP method จริงทุกตัว (ไม่มี drift)', async () => {
    const res = await fetch(`${baseUrl}/api/docs/openapi.json`);
    const spec = await res.json();

    const actualEndpoints = collectMountedEndpoints();
    const specEndpoints = new Set();
    const httpMethods = new Set(['get', 'post', 'put', 'patch', 'delete']);

    for (const [pathKey, pathItem] of Object.entries(spec.paths)) {
      for (const method of Object.keys(pathItem)) {
        if (httpMethods.has(method.toLowerCase())) {
          specEndpoints.add(`${method.toUpperCase()} ${pathKey}`);
        }
      }
    }

    const missingInSpec = [...actualEndpoints].filter((ep) => !specEndpoints.has(ep));
    const extraInSpec = [...specEndpoints].filter((ep) => !actualEndpoints.has(ep));

    assert.deepEqual(missingInSpec, [], `route ที่มีใน Express แต่ขาดใน OpenAPI: ${missingInSpec.join(', ')}`);
    assert.deepEqual(extraInSpec, [], `route ที่อยู่ใน OpenAPI แต่ไม่มีใน Express: ${extraInSpec.join(', ')}`);
  });

  it('PATCH endpoint สำหรับแก้ไขบางส่วนต้องไม่บังคับฟิลด์ครบเหมือนตอนสร้าง (POST)', async () => {
    const res = await fetch(`${baseUrl}/api/docs/openapi.json`);
    const spec = await res.json();

    const patchPaths = [...PARTIAL_PATCH_PATHS];
    if (spec.paths['/api/exams/{examId}/assignments/{assignmentId}']?.patch) {
      patchPaths.push('/api/exams/{examId}/assignments/{assignmentId}');
    }

    for (const pathKey of patchPaths) {
      const op = spec.paths[pathKey]?.patch;
      assert.ok(op, `missing PATCH operation for ${pathKey}`);
      const jsonSchema = op.requestBody?.content?.['application/json']?.schema;
      assert.ok(jsonSchema, `missing JSON requestBody schema for PATCH ${pathKey}`);

      const resolved = resolveSchema(spec, jsonSchema);
      const requiredFields = resolved.required ?? [];
      assert.equal(
        requiredFields.length,
        0,
        `PATCH ${pathKey} ไม่ควรบังคับฟิลด์ครบ (พบ required: ${requiredFields.join(', ')})`,
      );
    }
  });

  it('ไม่มี $ref ที่ชี้ไปยัง schema ที่ไม่มีอยู่จริงใน OpenAPI spec', async () => {
    const res = await fetch(`${baseUrl}/api/docs/openapi.json`);
    const spec = await res.json();
    const refs = collectAllRefs(spec);
    assert.ok(refs.length > 0);
    for (const refPath of refs) {
      const match = refPath.match(/^#\/components\/schemas\/(.+)$/);
      assert.ok(match, `unexpected $ref format: ${refPath}`);
      assert.ok(spec.components?.schemas?.[match[1]], `broken $ref target: ${refPath}`);
    }
  });
});
