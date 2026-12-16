/**
 * Jenkinsfile — CI ของ backend WA Education API (รันบน agent Windows)
 *
 * ลำดับงาน
 *   1. ตรวจเครื่องมือ (Node >= .nvmrc, npm, git)             → scripts/ci-check.mjs
 *   2. npm ci + prisma generate                           → เตรียม dependency
 *   3. ตรวจ schema Prisma (validate)                      → กันสคีมาผิดรูปแบบ
 *   4. lint + format check                                 → ESLint + Prettier
 *   5. unit test (เร็ว ไม่ใช้ DB)                          → ด่านแรกก่อนแตะ DB
 *   6. เตรียมฐานข้อมูลเทสต์ (migrate deploy)               → scripts/test-db.mjs
 *   7. ตรวจ migration drift                                → prisma migrate diff --exit-code
 *   8. ทดสอบ seed ข้อมูลตัวอย่าง (smoke check)             → npm run seed
 *   9. รันชุดเทสต์รวม (unit + integration) + coverage gate → scripts/ci-test.mjs (LINE >= 95%, BRANCH >= 85%)
 *  10. รัน API test ด้วย Playwright + ออก JUnit XML         → npm run test:api
 *  11. ตรวจช่องโหว่ dependency (ไม่บล็อก build)            → npm audit
 *
 * สิ่งที่ต้องเตรียมบน Jenkins
 *   - Credential ชนิด Secret text ชื่อ "wa-education-test-db-url"
 *     เก็บ connection string ของฐานข้อมูลที่ชื่อลงท้าย "_test"
 *     (ใช้ทั้ง TEST_DATABASE_URL และ DATABASE_URL ให้ Prisma CLI)
 *   - Agent ต้องเป็น Windows (สเต็ปใช้ `bat`) — ปรับ `agent { label ... }` ให้ตรงเครื่อง
 *   - (ตัวเลือก) ตั้ง env `JENKINS_NPM_CACHE` บน agent เพื่อชี้ cache ของ npm นอก workspace
 *
 * หมายเหตุ
 *   - เทสต์ใช้ฐานข้อมูลร่วมกัน (TRUNCATE) จึงปิดการรันซ้อนด้วย disableConcurrentBuilds()
 *   - trigger เป็นแบบกดเอง (ไม่มี webhook/poll) — กรณีต้องการอัตโนมัติให้เพิ่ม pollSCM หรือ webhook
 */
pipeline {
  agent { label 'windows' }

  options {
    timestamps()
    // เทสต์ TRUNCATE ฐานข้อมูลเทสต์ร่วมกัน — ห้ามรันซ้อนกัน
    disableConcurrentBuilds()
    buildDiscarder(logRotator(numToKeepStr: '20', artifactNumToKeepStr: '20'))
    timeout(time: 30, unit: 'MINUTES')
  }

  environment {
    // บังคับโหมดเทสต์ให้ทุกสคริปต์ที่รันในไปป์ไลน์นี้
    NODE_ENV = 'test'
    // ดึงจาก Jenkins Credentials (ถูก mask ใน log) — ไม่ต้องมีไฟล์ .env บน agent
    TEST_DATABASE_URL = credentials('wa-education-test-db-url')
    DATABASE_URL = credentials('wa-education-test-db-url')
    // ใช้ path ภายใน workspace เป็นค่าเริ่มต้น หรือ override ด้วย JENKINS_NPM_CACHE บน agent
    NPM_CONFIG_CACHE = "${env.JENKINS_NPM_CACHE ?: "${WORKSPACE}\\.npm-cache"}"
    // ลด noise ของ npm ใน log
    NPM_CONFIG_AUDIT = 'false'
    NPM_CONFIG_FUND = 'false'
  }

  stages {
    stage('ตรวจสอบเครื่องมือ') {
      steps {
        // chcp 65001 = ให้ process ลูกส่งออกเป็น UTF-8
        // (ถ้าอยากให้ log ไทยอ่านได้ครบ ต้องรีสตาร์ต Jenkins ด้วย -Dfile.encoding=UTF-8 — ดู README)
        bat 'chcp 65001 >nul & node scripts/ci-check.mjs'
        bat 'chcp 65001 >nul & git rev-parse --short HEAD'
      }
    }

    stage('ติดตั้ง dependencies') {
      steps {
        bat 'chcp 65001 >nul & npm ci'
        // Prisma v7 ไม่ generate client ให้อัตโนมัติหลังติดตั้ง
        bat 'chcp 65001 >nul & npm run generate'
      }
    }

    stage('ตรวจ schema Prisma') {
      steps {
        bat 'chcp 65001 >nul & node node_modules/prisma/build/index.js validate'
      }
    }

    stage('Lint + format') {
      steps {
        bat 'chcp 65001 >nul & npm run lint'
        bat 'chcp 65001 >nul & npm run format:check'
      }
    }

    stage('Unit test') {
      steps {
        // unit ไม่แตะ DB — พังเร็วโดยไม่ต้องรอ stage ฐานข้อมูล
        bat 'chcp 65001 >nul & npm run test:unit'
      }
    }

    stage('เตรียมฐานข้อมูลเทสต์') {
      steps {
        bat 'chcp 65001 >nul & npm run test:db'
      }
    }

    stage('ตรวจ migration drift') {
      steps {
        // ผ่าน = สถานะ DB (DATABASE_URL) หลัง migrate deploy ตรงกับ prisma/schema.prisma
        // exit 2 = schema ถูกแก้แต่ยังไม่มี migration → ให้ build แดง
        bat 'chcp 65001 >nul & node node_modules/prisma/build/index.js migrate diff --from-config-datasource --to-schema prisma/schema.prisma --exit-code'
      }
    }

    stage('ทดสอบ seed ข้อมูลตัวอย่าง') {
      steps {
        // smoke check ว่า prisma/seed.js รันกับ schema ปัจจุบันได้จริง (เทสต์ถัดไปจะ TRUNCATE ก่อนแต่ละเคส)
        bat 'chcp 65001 >nul & npm run seed'
      }
    }

    stage('Test suite + coverage') {
      steps {
        // scripts/ci-test.mjs รัน unit + integration เพื่อคำนวณ coverage รวมทั้ง src/**
        // และบังคับทั้ง LINE >= 95% และ BRANCH >= 85% ด้วยตัวเอง (ไม่พึ่งพา plugin ฝั่ง Jenkins)
        bat 'chcp 65001 >nul & npm run test:ci'
      }
    }

    stage('API test (Playwright)') {
      steps {
        // ยิง HTTP จริงจากนอกโปรเซสเทสต์ (black-box) — ใช้ฐานข้อมูลเทสต์ตัวเดียวกับ stage ก่อนหน้า
        // โหมด API ล้วน: ไม่เปิดเบราว์เซอร์ จึงไม่ต้อง `npx playwright install` (npm ci ไม่โหลดเบราว์เซอร์)
        // set CI=true → Playwright ไม่ไปหยิบเซิร์ฟเวอร์ที่ค้างอยู่ที่พอร์ต 4100 (สตาร์ทใหม่ทุกรอบ)
        // ผลรายเคสออกที่ reports/playwright-junit.xml ให้ junit step ด้านล่างเก็บ
        bat 'chcp 65001 >nul & set "CI=true" && npm run test:api'
      }
    }

    stage('ตรวจช่องโหว่ dependencies') {
      steps {
        // รายงานไว้ก่อน — ยังไม่บล็อก build (เปลี่ยนเป็น fail ได้เมื่อพร้อม)
        bat 'chcp 65001 >nul & npm audit --omit=dev --audit-level=high || exit /b 0'
      }
    }
  }

  post {
    always {
      // ผลทดสอบรายเคส — junit.xml (node:test) + playwright-junit.xml (Playwright)
      // ต้องมี JUnit plugin (มาพร้อม Jenkins อยู่แล้ว)
      junit allowEmptyResults: true, testResults: 'reports/*.xml'

      // เผยแพร่กราฟ coverage บน Jenkins UI (Coverage plugin, parser LCOV)
      // หมายเหตุ: quality gate จริง (LINE >= 95%, BRANCH >= 85%) ถูกบังคับใน scripts/ci-test.mjs แล้ว
      // ดังนั้นต่อให้ Jenkins ไม่มี Coverage plugin ก็ไม่ข้าม gate
      script {
        try {
          recordCoverage(
            tools: [[parser: 'LCOV', pattern: 'coverage/lcov.info']],
            qualityGates: [
              [threshold: 95.0, metric: 'LINE', unstable: false],
            ],
          )
        } catch (err) {
          echo "ข้ามการแสดงกราฟ coverage บน Jenkins UI (ยังไม่ได้ติดตั้ง Coverage plugin; gate ถูกตรวจใน test:ci แล้ว): ${err.message}"
        }
      }

      // เก็บไฟล์ผลลัพธ์ทั้งโฟลเดอร์ไว้ให้ดาวน์โหลดจากหน้า build
      archiveArtifacts artifacts: 'reports/**,coverage/**', allowEmptyArchive: true
    }

    success {
      echo 'ผ่านทุกขั้นตอน: lint, เทสต์, coverage และ schema เรียบร้อย'
    }

    failure {
      echo 'ไม่ผ่าน: ดู stage ที่แดงและ log ของสเต็ปนั้น (ผลทดสอบอยู่ใน reports/junit.xml)'
    }

    cleanup {
      // ล้าง workspace กัน node_modules ค้าง/ปนกันข้ามบิลด์ (ถ้าตั้ง JENKINS_NPM_CACHE นอก workspace จะไม่หาย)
      script {
        try {
          deleteDir()
        } catch (err) {
          echo "ล้าง workspace ไม่สำเร็จ: ${err.message}"
        }
      }
    }
  }
}
