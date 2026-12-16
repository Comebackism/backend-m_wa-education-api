/**
 * รันชุดเทสต์ทั้งหมดสำหรับ CI (Jenkins) — `npm run test:ci`
 *
 * สิ่งที่ต่างจาก `npm test`:
 *   1. สร้างโฟลเดอร์ผลลัพธ์ (reports/, coverage/) ก่อน เพราะ Node จะไม่สร้างให้
 *   2. ออกรายงาน JUnit XML (ให้ Jenkins เก็บผลทดสอบรายเคส) → reports/junit.xml
 *   3. ออกรายงาน coverage แบบ LCOV → coverage/lcov.info
 *      พร้อมแปลง path ในรายงานเป็น "/" เพราะบน Windows Node เขียนเป็น "\"
 *      ซึ่งตัวอ่าน LCOV ของ Jenkins ไม่รับ
 *   4. บังคับทั้ง line coverage (COVERAGE_MIN_LINE, ค่าเริ่มต้น 95%)
 *      และ branch coverage (COVERAGE_MIN_BRANCH, ค่าเริ่มต้น 85%)
 *      เพื่อไม่ให้ gate ถูกข้ามแม้ไม่มี Coverage plugin บน Jenkins
 *   5. ยังพิมพ์ตารางสรุปออก stdout ตามปกติ
 *
 * ใช้ spawnSync เพื่อส่ง argument ตรง ๆ (ไม่ผ่าน shell) จึงไม่ต้องกังวลเรื่อง quoting/glob
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const JUNIT_PATH = 'reports/junit.xml';
const LCOV_PATH = 'coverage/lcov.info';

function parseThreshold(envName, fallback) {
  const raw = process.env[envName];
  if (raw === undefined) return fallback;
  const trimmed = String(raw).trim();
  if (trimmed === '') {
    console.error(`[ci-test] ${envName} ต้องไม่เป็นค่าว่าง`);
    process.exit(1);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value) || value < 0 || value > 100) {
    console.error(`[ci-test] ${envName} ไม่ถูกต้อง ("${raw}") — ต้องเป็นตัวเลข 0–100`);
    process.exit(1);
  }
  return value;
}

const MIN_LINE = parseThreshold('COVERAGE_MIN_LINE', 95);
const MIN_BRANCH = parseThreshold('COVERAGE_MIN_BRANCH', 85);

mkdirSync('reports', { recursive: true });
mkdirSync('coverage', { recursive: true });

const args = [
  '--import',
  './tests/setup-env.js',
  '--test',
  '--test-concurrency=1',
  '--experimental-test-coverage',
  '--test-coverage-include=src/**',
  '--test-reporter=spec',
  '--test-reporter=junit',
  '--test-reporter=lcov',
  '--test-reporter-destination=stdout',
  `--test-reporter-destination=${JUNIT_PATH}`,
  `--test-reporter-destination=${LCOV_PATH}`,
  'tests/unit/**/*.test.js',
  'tests/integration/**/*.test.js',
];

const result = spawnSync(process.execPath, args, { stdio: 'inherit' });

if (result.error) {
  console.error('[ci-test] รันเทสต์ไม่สำเร็จ:', result.error.message);
  process.exit(1);
}

let exitCode = result.status ?? 1;

// แปลง path ใน lcov ให้เป็น forward slash (มาตรฐาน LCOV) + ตรวจ line & branch coverage
try {
  const lcov = readFileSync(LCOV_PATH, 'utf8');
  if (!lcov.trim()) {
    console.error(`[ci-test] ไฟล์ ${LCOV_PATH} ว่างเปล่า — ไม่ผ่าน coverage gate`);
    process.exit(1);
  }

  const normalized = lcov.replace(/^SF:(.+)$/gm, (_line, filePath) => `SF:${filePath.replace(/\\/g, '/')}`);
  if (normalized !== lcov) {
    writeFileSync(LCOV_PATH, normalized);
    console.log(`[ci-test] แปลง path ใน ${LCOV_PATH} เป็น "/" เรียบร้อย`);
  }

  let linesFound = 0;
  let linesHit = 0;
  for (const match of normalized.matchAll(/^LF:(\d+)$/gm)) linesFound += Number(match[1]);
  for (const match of normalized.matchAll(/^LH:(\d+)$/gm)) linesHit += Number(match[1]);

  if (linesFound > 0) {
    const linePercent = (linesHit / linesFound) * 100;
    console.log(
      `[ci-test] line coverage  : ${linePercent.toFixed(2)}% (${linesHit}/${linesFound}) — ขั้นต่ำ ${MIN_LINE}%`,
    );
    if (linePercent < MIN_LINE) {
      console.error(`[ci-test] line coverage ต่ำกว่าขั้นต่ำ (${linePercent.toFixed(2)}% < ${MIN_LINE}%)`);
      exitCode = 1;
    }
  } else {
    console.error('[ci-test] ไม่พบข้อมูล line (LF/LH) ใน lcov — ไม่ผ่าน coverage gate');
    exitCode = 1;
  }

  // รวม BRF/BRH ทุกไฟล์เป็น branch coverage ของทั้งโปรเจกต์
  let branchesFound = 0;
  let branchesHit = 0;
  for (const match of normalized.matchAll(/^BRF:(\d+)$/gm)) branchesFound += Number(match[1]);
  for (const match of normalized.matchAll(/^BRH:(\d+)$/gm)) branchesHit += Number(match[1]);

  if (branchesFound > 0) {
    const branchPercent = (branchesHit / branchesFound) * 100;
    console.log(
      `[ci-test] branch coverage: ${branchPercent.toFixed(2)}% (${branchesHit}/${branchesFound}) — ขั้นต่ำ ${MIN_BRANCH}%`,
    );
    if (branchPercent < MIN_BRANCH) {
      console.error(`[ci-test] branch coverage ต่ำกว่าขั้นต่ำ (${branchPercent.toFixed(2)}% < ${MIN_BRANCH}%)`);
      exitCode = 1;
    }
  } else {
    console.error('[ci-test] ไม่พบข้อมูล branch (BRF/BRH) ใน lcov — ไม่ผ่าน coverage gate');
    exitCode = 1;
  }
} catch (error) {
  console.error(`[ci-test] อ่าน/ตรวจ coverage ใน ${LCOV_PATH} ไม่สำเร็จ: ${error.message}`);
  exitCode = 1;
}

process.exit(exitCode);
