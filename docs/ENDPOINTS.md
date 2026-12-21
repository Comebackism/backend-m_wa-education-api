# API Endpoints สำหรับ Frontend (`wa-education-api`)

เอกสารสรุป REST API และ Realtime สำหรับฝั่ง Frontend นำไปเชื่อมต่อ

---

## 1. ข้อมูลพื้นฐานสำหรับการเชื่อมต่อ

- **Base URL (dev default):** `http://localhost:4000` (กำหนดผ่าน `PORT`)
- **CORS:** ค่าเริ่มต้นอนุญาต `http://localhost:5173` (ตั้งค่าผ่าน `CORS_ORIGIN`) และเปิด `exposedHeaders: ['Content-Disposition']` เพื่อให้อ่านชื่อไฟล์จาก header ตอนดาวน์โหลด CSV ได้
- **Swagger UI / OpenAPI:**
  - Interactive Docs: `GET /api/docs` (เปิดเป็นค่าเริ่มต้นใน `development` / `test`, ปิดใน `production` เว้นแต่ตั้ง `DOCS_ENABLED=true`)
  - OpenAPI 3.0 JSON: `GET /api/docs/openapi.json` (นำไป import เข้า Postman หรือทำ codegen ได้)
- **Authentication:**
  - แนบ header `Authorization: Bearer <accessToken>` กับทุก endpoint ที่ต้องล็อกอิน
  - บทบาทในระบบ (`Role`): `TEACHER`, `STUDENT`, `ADMIN` (บัญชี `ADMIN` เข้าใช้งานได้ทั้งสิทธิ์ฝั่งครูและฝั่งนักเรียน)
- **รูปแบบ Error มาตรฐาน:** ทุก endpoint คืนโครงสร้างเดียวกัน
  ```json
  {
    "error": {
      "code": "NOT_FOUND",
      "message": "ข้อความอธิบาย",
      "details": null
    }
  }
  ```
- **Pagination (List Endpoints):**
  - ส่ง `?page=1&limit=20` (`limit` สูงสุด `100`) → response จะมี `pagination` เพิ่มเข้ามา:
    ```json
    {
      "page": 1,
      "limit": 20,
      "total": 42,
      "totalPages": 3,
      "hasNext": true,
      "hasPrev": false
    }
    ```
  - **ถ้าไม่ส่ง** `page` และ `limit` → ระบบคืนรายการทั้งหมด (สูงสุด 500 รายการต่อคำขอ) โดยไม่มี field `pagination`

### Enums หลักในระบบ

| Enum | ค่าที่เป็นไปได้ |
| :--- | :--- |
| `Role` | `TEACHER` \| `STUDENT` \| `ADMIN` |
| `ExamStatus` | `DRAFT` \| `PUBLISHED` \| `CLOSED` |
| `QuestionType` | `MULTIPLE_CHOICE` \| `SHORT_ANSWER` \| `LONG_ANSWER` |
| `DisplayMode` | `SINGLE_PAGE` \| `PAGINATED` |
| `SubmissionStatus` | `IN_PROGRESS` \| `SUBMITTED` \| `GRADED` \| `RELEASED` |

---

## 2. System & Docs (Public)

| Method | Path | รายละเอียด | Response หลัก |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | ตรวจสถานะเซิร์ฟเวอร์และฐานข้อมูล | `200` `{ status: 'ok', database: 'ok', uptime, timestamp }` / `503` `{ status: 'degraded', database: 'error', ... }` |
| `GET` | `/api` | แผนที่กลุ่ม endpoint ทั้งหมด | `{ name, version, docs, swagger, endpoints }` |
| `GET` | `/api/docs` | Swagger UI | HTML |
| `GET` | `/api/docs/openapi.json` | OpenAPI 3.0 specification | OpenAPI JSON |

---

## 3. Auth (`/api/auth`)

> Endpoint ที่คืน token (`register`, `login`, `refresh`, `password`) จะตอบกลับเป็น `{ user, accessToken, refreshToken, expiresAt }`

| Method | Path | Auth | Request Body / Params | Response / หมายเหตุ |
| :--- | :--- | :--- | :--- | :--- |
| `POST` | `/api/auth/teacher/register` | Public | `{ email, password, fullName, inviteCode? }` (`password` 8–72 chars/bytes; `inviteCode` จำเป็นใน production) | **201** `{ user, accessToken, refreshToken, expiresAt }` |
| `POST` | `/api/auth/student/register` | Public | `{ email, password, fullName, studentCode?, joinCode? }` | **201** `{ user, accessToken, refreshToken, expiresAt }` (แนบ `joinCode` เพื่อเข้าห้องทันที) |
| `POST` | `/api/auth/login` | Public | `{ email, password, role }` (`role`: `'TEACHER'` \| `'STUDENT'`) | **200** `{ user, accessToken, refreshToken, expiresAt }` (role ไม่ตรง → `403`) |
| `POST` | `/api/auth/refresh` | Public | `{ refreshToken }` | **200** `{ user, accessToken, refreshToken, expiresAt }` (refresh token เก่าถูก rotate ทิ้งทุกครั้ง) |
| `POST` | `/api/auth/logout` | Public | `{ refreshToken }` | **204** No Content (เพิกถอน refresh token) |
| `GET` | `/api/auth/me` | Bearer | — | **200** `{ user }` |
| `PATCH` | `/api/auth/password` | Bearer | `{ currentPassword, newPassword }` | **200** `{ user, accessToken, refreshToken, expiresAt }` (เพิกถอน refresh token เครื่องอื่นทั้งหมด) |

---

## 4. Courses (`/api/courses`) — Teacher Only

| Method | Path | Query / Body | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/courses` | Query: `q?` (ค้นหารหัส/ชื่อวิชา), `page?`, `limit?` | **200** `{ courses, pagination? }` |
| `POST` | `/api/courses` | Body: `{ code, title, description? }` | **201** `{ course }` |
| `GET` | `/api/courses/:courseId` | Param: `courseId` (UUID) | **200** `{ course }` (พร้อม `classrooms`) |
| `PATCH` | `/api/courses/:courseId` | Body: `{ code?, title?, description? }` | **200** `{ course }` |
| `DELETE` | `/api/courses/:courseId` | Param: `courseId` | **200** `{ id }` (ลบไม่ได้ถ้ามีข้อสอบผูกอยู่ → `409`) |

---

## 5. Classrooms (`/api/classrooms`)

### ฝั่งนักเรียน (Student Only)

| Method | Path | Request Body | Response |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/classrooms/join` | `{ joinCode }` (4–20 ตัวอักษร) | **201** `{ classroom }` |

### ฝั่งครู (Teacher Only)

| Method | Path | Query / Body | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/classrooms` | Query: `courseId?`, `page?`, `limit?` | **200** `{ classrooms, pagination? }` |
| `POST` | `/api/classrooms` | Body: `{ name, courseId? }` (`courseId` ไม่บังคับ) | **201** `{ classroom }` (ระบบสุ่ม `joinCode` ให้อัตโนมัติ) |
| `GET` | `/api/classrooms/:classroomId` | Param: `classroomId` (UUID) | **200** `{ classroom }` (พร้อม `students`, `studentsCount`, `examAssignments`) |
| `PATCH` | `/api/classrooms/:classroomId` | Body: `{ name?, courseId?, regenerateJoinCode? }` (อย่างน้อย 1 ฟิลด์) | **200** `{ classroom }` |
| `DELETE` | `/api/classrooms/:classroomId` | Param: `classroomId` | **200** `{ id }` (ลบไม่ได้ถ้ามีคำตอบที่ส่งแล้วในห้อง → `409`) |
| `GET` | `/api/classrooms/:classroomId/students` | Query: `page?`, `limit?` | **200** `{ students, pagination? }` |
| `GET` | `/api/classrooms/:classroomId/students/export` | Param: `classroomId` | **200** ไฟล์ `text/csv` (UTF-8 BOM) |
| `POST` | `/api/classrooms/:classroomId/students/import` | Query: `dryRun?` (`true` \| `false`), Body: `multipart/form-data` ฟิลด์ `file` (`.csv`/`.xlsx` ≤ 5 MB) | **200** (เมื่อ `dryRun=true`) `{ classroomId, dryRun, total, wouldCreate, wouldEnroll, wouldSkip, students }` / **201** `{ classroomId, dryRun: false, total, created, enrolled, skipped, message, students }` |
| `POST` | `/api/classrooms/:classroomId/students` | Body: `{ studentId?, email?, studentCode?, fullName?, password? }` (ต้องมี `studentId`, `email` หรือ `studentCode` อย่างน้อย 1 อย่าง) | **201** `{ student, temporaryPassword? }` |
| `DELETE` | `/api/classrooms/:classroomId/students/:studentId` | Params: `classroomId`, `studentId` | **200** `{ classroomId, studentId }` |

---

## 6. Students (`/api/students`) — Teacher Only

| Method | Path | Query / Body | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/students/template` | — | **200** แม่แบบไฟล์ `text/csv` (UTF-8 BOM) สำหรับนำเข้ารายชื่อนักเรียน |
| `GET` | `/api/students` | Query: `q?` (ชื่อ/อีเมล/รหัสนักเรียน), `page?`, `limit?` | **200** `{ students, pagination? }` |
| `POST` | `/api/students` | Body: `{ email, fullName, studentCode?, password?, classroomId? }` | **201** `{ student, temporaryPassword? }` |
| `PATCH` | `/api/students/:studentId` | Body: `{ fullName?, email?, studentCode?, isActive? }` | **200** `{ student }` |
| `DELETE` | `/api/students/:studentId` | Param: `studentId` (เอาออกจากห้องของครูคนนี้เท่านั้น ไม่ลบบัญชี) | **200** `{ id, removedFromClassrooms }` |
| `POST` | `/api/students/:studentId/reset-password` | Body: `{ password? }` (ไม่ส่ง = ระบบสุ่มให้) | **200** `{ password }` |

---

## 7. Exams (`/api/exams`) — Teacher Only

### ชุดข้อสอบ & Helper

| Method | Path | Query / Body | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/exams` | Query: `status?` (`DRAFT` \| `PUBLISHED` \| `CLOSED`), `courseId?`, `page?`, `limit?` | **200** `{ exams, pagination? }` |
| `POST` | `/api/exams` | Body: `{ title, description?, courseId?, timeLimitMinutes?, defaultDisplayMode?, questionsPerPage?, allowedIpRanges? }` | **201** `{ exam }` |
| `GET` | `/api/exams/default-cutoffs` | — | **200** `{ cutoffs }` (เกณฑ์มาตรฐาน A–F สำหรับเป็นค่าเริ่มต้นในฟอร์ม) |
| `GET` | `/api/exams/request-ip` | — | **200** `{ ip, normalizedIp, version }` (ช่วยปุ่ม "ใช้ IP นี้" ในการตั้งค่า IP restriction) |
| `GET` | `/api/exams/questions/import-template` | — | **200** แม่แบบไฟล์ `text/csv` (UTF-8 BOM) สำหรับนำเข้าข้อคำถาม |
| `GET` | `/api/exams/:examId` | Param: `examId` | **200** `{ exam }` (พร้อม `questions`, `cutoffs`, `assignments`, `submissionStats`) |
| `PATCH` | `/api/exams/:examId` | Body: ฟิลด์เดียวกับ `POST /api/exams` (partial) | **200** `{ exam }` |
| `DELETE` | `/api/exams/:examId` | Query: `force?` (`true` \| `false` — ลบแม้มีการส่งคำตอบแล้ว) | **200** `{ id }` |
| `POST` | `/api/exams/:examId/publish` | Param: `examId` (ต้องมี ≥ 1 ข้อ และมอบหมาย ≥ 1 ห้อง) | **200** `{ exam }` |
| `POST` | `/api/exams/:examId/close` | Param: `examId` (ปิดสอบ และส่งใบ `IN_PROGRESS` ที่ค้างอยู่ให้อัตโนมัติ) | **200** `{ exam }` |

### ข้อคำถาม (แก้ไขได้เฉพาะชุดข้อสอบสถานะ `DRAFT`)

| Method | Path | Query / Body | Response |
| :--- | :--- | :--- | :--- |
| `POST` | `/api/exams/:examId/questions` | Body: `{ type, prompt, points, order?, referenceText?, explanation?, choices? }` (`choices`: `[{ label, text, isCorrect?, order? }]` บังคับสำหรับ `MULTIPLE_CHOICE`) | **201** `{ question }` |
| `PUT` | `/api/exams/:examId/questions/order` | Body: `{ items: [{ id, order }] }` (1–500 รายการ, `order` 0–10000) | **200** `{ questions }` |
| `POST` | `/api/exams/:examId/questions/import` | Query: `dryRun?` (`true` \| `false`), Body: `multipart/form-data` ฟิลด์ `file` (`.csv`/`.xlsx` ≤ 5 MB) | **200** (เมื่อ `dryRun=true`) `{ examId, dryRun, imported: 0, wouldImport, incomingPoints, totalsPoints, totalsPointsAfter, preview }` / **201** `{ examId, dryRun: false, imported, incomingPoints, totalsPoints, questions }` |
| `PATCH` | `/api/exams/:examId/questions/:questionId` | Body: ฟิลด์เดียวกับเพิ่มข้อคำถาม (partial; ส่ง `choices` = แทนที่ของเดิมทั้งหมด) | **200** `{ question }` |
| `DELETE` | `/api/exams/:examId/questions/:questionId` | Params: `examId`, `questionId` | **200** `{ id }` |

### เกณฑ์ตัดเกรด & การมอบหมายห้องเรียน

| Method | Path | Body | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/exams/:examId/cutoffs` | — | **200** `{ cutoffs }` |
| `PUT` | `/api/exams/:examId/cutoffs` | `{ cutoffs: [{ grade, minPercent }] }` (แทนที่ทั้งหมด และคำนวณเกรดใหม่ให้ใบที่ตรวจแล้ว) | **200** `{ cutoffs }` |
| `POST` | `/api/exams/:examId/assignments` | `{ classroomId, availableFrom?, availableTo? }` | **201** `{ assignment }` |
| `PATCH` | `/api/exams/:examId/assignments/:assignmentId` | `{ availableFrom?, availableTo? }` (อย่างน้อย 1 ฟิลด์ และ `availableFrom < availableTo`) | **200** `{ assignment }` |
| `DELETE` | `/api/exams/:examId/assignments/:assignmentId` | — | **200** `{ id }` |

---

## 8. Grading (`/api/grading`) — Teacher Only

| Method | Path | Query / Body | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/grading/exams/:examId/submissions` | Query: `status?`, `classroomId?`, `q?`, `page?`, `limit?` | **200** `{ submissions, pagination? }` |
| `POST` | `/api/grading/exams/:examId/release` | — (ปล่อยผลทั้งชุดเฉพาะใบที่ตรวจครบแล้ว) | **200** `{ released, skipped, message }` |
| `POST` | `/api/grading/exams/:examId/finalize-expired` | Param: `examId` (ปิดส่งใบ `IN_PROGRESS` ที่หมดเวลา `expiresAt <= now` แล้ว) | **200** `{ finalized, submissionIds }` |
| `GET` | `/api/grading/exams/:examId/stats` | Query: `classroomId?`, `q?` | **200** `{ stats }` (`exam`, `summary`, `scores`, `gradeDistribution`, `questions`) |
| `GET` | `/api/grading/exams/:examId/export` | Query: `status?`, `classroomId?`, `q?` | **200** ไฟล์ `text/csv` (UTF-8 BOM) ผลคะแนน |
| `GET` | `/api/grading/submissions/:submissionId` | Param: `submissionId` | **200** `{ submission }` (คำตอบทุกข้อ + เฉลย/แนวคำตอบ) |
| `PATCH` | `/api/grading/answers/:answerId` | Body: `{ isCorrect, awardedPoints?, graderComment? }` (ใช้ตรวจข้ออัตนัย) | **200** `{ submission }` |
| `POST` | `/api/grading/submissions/:submissionId/release` | Param: `submissionId` (ปล่อยผลรายคน; ต้องตรวจครบแล้ว ไม่งั้น `422`) | **200** `{ submission }` |

---

## 9. Student Portal (`/api/my`) — Student Only

> **Anti-leak:** ข้อสอบฝั่งนักเรียนจะตัดเฉลย (`isCorrect`, `explanation`, `referenceText`, `points`) ออกทั้งหมด และคะแนน/เกรดจะเปิดเผยเฉพาะเมื่อ `status = RELEASED` เท่านั้น

| Method | Path | Query / Body | Response |
| :--- | :--- | :--- | :--- |
| `GET` | `/api/my/classrooms` | Query: `page?`, `limit?` | **200** `{ classrooms, pagination? }` |
| `GET` | `/api/my/exams` | Query: `page?`, `limit?` | **200** `{ exams, pagination? }` |
| `GET` | `/api/my/exams/:examId` | Param: `examId` (ตรวจ `allowedIpRanges` ถ้าข้อสอบตั้งไว้) | **200** `{ exam }` (`questionsCount` และ `questions` เมื่อเริ่มทำ `IN_PROGRESS` และยังไม่หมดเวลา, `serverTime`, `mySubmission`) |
| `POST` | `/api/my/exams/:examId/submissions` | Body: `{ displayMode? }` (`SINGLE_PAGE` \| `PAGINATED`) — เริ่มทำหรือทำใบเดิมต่อ (ตรวจ `allowedIpRanges`) | **201** `{ submission }` |
| `GET` | `/api/my/submissions/:submissionId` | Param: `submissionId` (ตรวจ `allowedIpRanges` ถ้าข้อสอบตั้งไว้) | **200** `{ submission }` |
| `PUT` | `/api/my/submissions/:submissionId/answers` | Body: `{ answers: [{ questionId, choiceId?, textAnswer? }] }` (1–200 ข้อ/ครั้ง) | **200** `{ savedCount, answers }` |
| `POST` | `/api/my/submissions/:submissionId/submit` | Body: `{ displayMode? }` (ตรวจ `allowedIpRanges` ถ้าข้อสอบตั้งไว้) | **200** `{ submission }` (ส่งแล้วได้สถานะ `SUBMITTED` ยังไม่คืนคะแนน) |
| `GET` | `/api/my/results` | Query: `examId?`, `page?`, `limit?` | **200** `{ results, pagination? }` (`pendingTeacherAction: true` ถ้ายังไม่ปล่อยผล) |
| `GET` | `/api/my/results/:submissionId` | Param: `submissionId` (ต้องเป็น `RELEASED` เท่านั้น ไม่งั้น `403`) | **200** `{ result }` (คะแนน, เกรด, เฉลย, คำอธิบาย, หมายเหตุครู) |

---

## 10. Realtime (Socket.IO 4)

รายละเอียดฉบับเต็มดูที่ [docs/REALTIME.md](./REALTIME.md)

- เชื่อมต่อที่ origin เดียวกับ REST API (path `/socket.io`) ด้วย `socket.io-client`:
  ```js
  import { io } from 'socket.io-client';

  const socket = io('http://localhost:4000', {
    auth: { token: accessToken },
  });
  ```
- **Server → Client Events (ใช้ trigger ให้ frontend ไป refetch REST):**
  - `connected` → `{ userId, role, room, serverTime }`
  - `exam:published` (ถึงนักเรียนในห้องที่ได้รับมอบหมาย) → `{ examId, title, serverTime }`
  - `submission:submitted` (ถึงครูเจ้าของข้อสอบ) → `{ examId, submissionId, studentId, serverTime }`
  - `submission:graded` (ถึงครูเจ้าของข้อสอบ) → `{ examId, submissionId, answerId, serverTime }`
  - `result:released` (ถึงนักเรียนเจ้าของผลสอบ) → `{ examId, submissionId?, serverTime }`
- **Client → Server Events:**
  - `ping` → ส่ง callback มารับ `{ pong: true, serverTime }`
