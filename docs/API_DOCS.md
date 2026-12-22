# WA Education API — เอกสารอ้างอิงทุก Routes อย่างละเอียด

> สร้างและตรวจสอบตรงกับซอร์สโค้ดจริง (`src/routes/*.js`, `src/middleware/rateLimit.js`, `src/docs/openapi.js`, `src/realtime/events.js`)
> สำหรับเอกสารสรุปแบบย่อดูได้ที่ [ENDPOINTS.md](./ENDPOINTS.md) และรายละเอียด Socket.IO ฉบับเต็มดูได้ที่ [REALTIME.md](./REALTIME.md)

## สารบัญ

1. [ข้อมูลพื้นฐานและการเชื่อมต่อ](#1-ข้อมูลพื้นฐานและการเชื่อมต่อ)
2. [Rate Limiting](#2-rate-limiting)
3. [รูปแบบ Error มาตรฐาน](#3-รูปแบบ-error-มาตรฐาน)
4. [สารบัญ Route ทั้งหมด (70 endpoints)](#4-สารบัญ-route-ทั้งหมด-70-endpoints)
5. [Auth (7)](#5-auth-7)
6. [Courses (5)](#6-courses-5)
7. [Classrooms (11)](#7-classrooms-11)
8. [Students (6)](#8-students-6)
9. [Exams (20)](#9-exams-20)
10. [Grading (8)](#10-grading-8)
11. [Student — My (9)](#11-student-my-9)
12. [System (4)](#12-system-4)
13. [Data Schemas & Enums](#13-data-schemas--enums)
14. [Realtime Events (Socket.IO)](#14-realtime-events-socketio)

## 1. ข้อมูลพื้นฐานและการเชื่อมต่อ

| หัวข้อ | รายละเอียด |
| :--- | :--- |
| **Base URL (dev)** | `http://localhost:4000` (เปลี่ยนได้ด้วย `PORT`) |
| **API Prefix** | `/api` (ยกเว้น `GET /health`) |
| **Swagger UI** | `GET /api/docs` (เปิดใน dev/test, ปิดใน production เว้นแต่ `DOCS_ENABLED=true`) |
| **OpenAPI JSON** | `GET /api/docs/openapi.json` |
| **Authentication** | Header `Authorization: Bearer <accessToken>` (JWT `HS256`, issuer `wa-education-api`) |
| **Access / Refresh Token** | ค่าเริ่มต้น `15m` / `7d` · Refresh token ถูก rotate ทุกครั้งและเก็บใน DB แบบ SHA-256 hash · มี `tokenVersion` เพื่อตัด session เก่าทันทีเมื่อเปลี่ยน/รีเซ็ตรหัสผ่าน ระงับบัญชี หรือตรวจพบ replay |
| **Roles (`Role`)** | `TEACHER`, `STUDENT`, `ADMIN` (`ADMIN` เข้าได้ทั้งฝั่งครูและนักเรียน และข้าม ownership check) |
| **CORS** | กำหนดผ่าน `CORS_ORIGIN` (คั่นหลายค่าด้วย `,`; production ห้าม `*`) · เปิด `exposedHeaders: ["Content-Disposition"]` เพื่อให้อ่านชื่อไฟล์ดาวน์โหลด CSV |
| **Request Body Limit** | JSON สูงสุด `1mb` · Multipart upload (`.csv` / `.xlsx`) สูงสุด `5 MB`, `1` ไฟล์/คำขอ |
| **Pagination (Optional)** | ส่ง `?page=1&limit=20` (`limit` 1–100) จะคืน `{ pagination: { page, limit, total, totalPages, hasNext, hasPrev } }` · **ไม่ส่ง** `page`/`limit` จะคืนรายการสูงสุด `500` แถว (`UNPAGINATED_MAX_ROWS`) โดยไม่มี field `pagination` |
| **CSV Export Safety** | คืน `Content-Type: text/csv; charset=utf-8` พร้อม UTF-8 BOM (เปิดภาษาไทยใน Excel ได้ทันที) และป้องกัน CSV Formula Injection · สูงสุด `5,000` แถว |
| **XLSX/CSV Import Safety** | ตรวจทั้งนามสกุล + magic bytes (ZIP / non-binary) + ZIP64/Zip Slip/Zip Bomb/CD-LFH consistency/XXE (UTF-8 & UTF-16) ก่อนเข้า ExcelJS · ตรวจ all-or-nothing (มีแถวผิดจะไม่บันทึกเลย) |
| **Exam Anti-Leak & Timer Gate** | `GET /api/my/exams/:examId` คืน `questions` เฉพาะเมื่อมีใบ `IN_PROGRESS` และยังไม่หมดเวลา (`expiresAt`) · ฝั่งนักเรียนตัด `isCorrect`, `explanation`, `referenceText`, `points` ออกทั้งหมด และแสดงคะแนน/เกรดเฉพาะเมื่อ `status === "RELEASED"` |
| **Proxy / Cloudflare Tunnel** | ตั้ง `TRUST_PROXY=loopback` (หรือจำนวน hop / CIDR) และตั้ง `TRUST_CLOUDFLARE=true` เฉพาะเมื่อทราฟฟิกผ่าน Cloudflare จริงเท่านั้น เพื่อให้อ่าน `CF-Connecting-IP` ได้อย่างปลอดภัย |

### 1.1 คู่มือและ Flow สำคัญสำหรับ Frontend

1. **Auth & Token Refresh Flow:**
   - เก็บ `accessToken` (อายุ 15 นาที) และ `refreshToken` (อายุ 7 วัน) แยกกัน
   - แนบ `Authorization: Bearer <accessToken>` ในทุก request ที่ต้องล็อกอิน
   - เมื่อเจอ `401` ให้เรียก `POST /api/auth/refresh` ด้วย `{ refreshToken }` **เพียงครั้งเดียว** (ใช้ mutex/promise queue กันยิงซ้ำพร้อมกัน เพราะ refresh token ถูก rotate ทุกครั้ง — ถ้าส่ง token เก่าซ้ำระบบจะถือว่าเป็น replay และ **ยกเลิก session ทุกเครื่องทันที**)
   - เมื่อเปลี่ยนรหัสผ่าน (`PATCH /api/auth/password`) ให้แทนที่ token ชุดเดิมด้วยชุดใหม่ที่ได้จาก response และ reconnect Socket.IO ด้วย `accessToken` ใหม่
2. **Student Exam-Taking Flow (สำคัญ!):**
   - รายการข้อสอบ: `GET /api/my/exams` → เช็ค `canStart` (ระบบเช็คทั้ง `status`, ช่วงเวลาเปิด–ปิด, และ `expiresAt` ของใบ `IN_PROGRESS` ให้แล้ว)
   - **ต้องเรียก `POST /api/my/exams/:examId/submissions` ก่อน** เพื่อเริ่มจับเวลา (หรือทำต่อจากใบเดิม)
   - จากนั้นค่อยเรียก `GET /api/my/exams/:examId` เพื่อรับ `questions` (ถ้ายังไม่เริ่มสอบ, หมดเวลา, หรือส่งสอบแล้ว `questions` จะเป็น `[]` แต่ยังคืน `questionsCount`)
   - บันทึกคำตอบระหว่างทำ: `PUT /api/my/submissions/:submissionId/answers` (auto-save / bulk 1–200 ข้อ/ครั้ง)
   - กดส่งข้อสอบ: `POST /api/my/submissions/:submissionId/submit` (ส่งแล้วจะยังไม่คืนคะแนน/เฉลย)
   - ดูผลสอบ: `GET /api/my/results` (ถ้า `pendingTeacherAction: true` ให้แสดงว่า "รอครูตรวจ/ประกาศผล") และ `GET /api/my/results/:submissionId` (เปิดได้เฉพาะเมื่อ `status === "RELEASED"`)
3. **Upload / Import ไฟล์ (`.csv` / `.xlsx` ≤ 5 MB):**
   - ใช้ `FormData` ส่งฟิลด์ชื่อ `file` (**อย่า** ตั้ง header `Content-Type` เอง ให้ browser ใส่ `multipart/form-data; boundary=...` ให้อัตโนมัติ)
   - แนะนำเรียก `?dryRun=true` ก่อนเพื่อแสดงพรีวิว และแสดง error รายแถวจาก `error.details = [{ row, message }]`
4. **Download CSV Export / Template:**
   - ใช้ `fetch` พร้อม `Authorization: Bearer <accessToken>` แล้วแปลงเป็น `Blob` เพื่อสั่งดาวน์โหลด
   - อ่านชื่อไฟล์ภาษาไทยจาก header `Content-Disposition` (รองรับ UTF-8 `filename*=` — Backend เปิด `exposedHeaders: ["Content-Disposition"]` ไว้ให้แล้ว)
5. **Realtime (Socket.IO):**
   - เชื่อมต่อด้วย `io(ORIGIN, { auth: { token: accessToken } })` ที่ path `/socket.io`
   - ใช้ event เป็นตัวสะกิดให้ refetch REST เท่านั้น (ดูรายละเอียดใน Section 14 และ [REALTIME.md](./REALTIME.md))
   - เมื่อ refresh token ใหม่สำเร็จ ให้ reconnect socket ด้วย `accessToken` ใหม่

## 2. Rate Limiting

header มาตรฐาน: `RateLimit` / `RateLimit-Policy` (`standardHeaders: "draft-8"`, `legacyHeaders: false`)
เมื่อเกินโควตาจะคืน `429 Too Many Requests` ในรูปแบบ `{ "error": { "code": "TOO_MANY_REQUESTS", "message": "..." } }`

| Limiter | เพดาน (Production) | หน้าต่างเวลา | Key ที่ใช้นับโควตา | หมายเหตุ |
| :--- | :---: | :---: | :--- | :--- |
| `globalApiLimiter` | `600` | 15 นาที | Verified Access Token `sub` (`user:<sub>`) หรือ IP จริง | ครอบทุก route ใต้ `/api` (ไม่ครอบ `/health`) · ปรับได้ใน dev/test ด้วย `GLOBAL_RATE_LIMIT_MAX` |
| `loginLimiter` | `10` | 15 นาที | IP จริง (IPv6 `/56`) | นับเฉพาะคำขอที่ล็อกอินไม่สำเร็จ · ปรับได้ใน dev/test ด้วย `LOGIN_RATE_LIMIT_MAX` |
| `registerLimiter` | `120` | 1 ชั่วโมง | IP จริง (IPv6 `/56`) | รองรับห้องเรียนสมัครพร้อมกันหลัง NAT · ปรับได้ใน dev/test ด้วย `REGISTER_RATE_LIMIT_MAX` |
| `changePasswordLimiter` | `10` | 15 นาที | `user:<id>` หรือ IP จริง | ปรับได้ใน dev/test ด้วย `CHANGE_PASSWORD_RATE_LIMIT_MAX` |
| `refreshLimiter` | `30` | 15 นาที | Verified Refresh Token `sub` (`user:<sub>`) หรือ IP จริง | รองรับห้องสอบ NAT ที่ refresh พร้อมกันเมื่อครบ 15 นาที |
| `logoutLimiter` | `30` | 15 นาที | Verified Refresh Token `sub` (`user:<sub>`) หรือ IP จริง | — |
| `joinClassroomLimiter` | `10` | 15 นาที | `user:<id>` หรือ IP จริง | นับเฉพาะครั้งที่กรอก `joinCode` ผิด |
| `importLimiter` | `10` | 15 นาที | `user:<id>` หรือ IP จริง | ใช้กับ `/students/import` และ `/questions/import` |
| `heavyActionLimiter` | `30` | 15 นาที | `user:<id>` หรือ IP จริง | ใช้กับ export CSV, add/create student และ reset-password |

> ปิด limiter ทั้งหมดชั่วคราวได้เฉพาะในโหมด `development` / `test` ด้วย `RATE_LIMIT_DISABLED=true` (ไม่มีผลใน `production`)

## 3. รูปแบบ Error มาตรฐาน

ทุก error จากระบบ (`ApiError`, Zod validation, Prisma error, Multer error, body parser error, 404, 500) คืนรูปแบบเดียวกัน:

```json
{
  "error": {
    "code": "BAD_REQUEST",
    "message": "ข้อมูลที่ส่งมาไม่ถูกต้อง",
    "details": [
      {
        "field": "body.email",
        "message": "Invalid email address"
      }
    ]
  }
}
```

| HTTP | `error.code` | กรณีที่เกิด |
| :---: | :--- | :--- |
| `400` | `BAD_REQUEST` | ข้อมูล input/ไฟล์ไม่ถูกต้อง (`details` ระบุฟิลด์หรือเลขแถวที่ผิด) |
| `401` | `UNAUTHORIZED` | ไม่ได้ส่ง token, token ผิด/หมดอายุ, บัญชีถูกระงับ, หรือ `tokenVersion` ไม่ตรง |
| `403` | `FORBIDDEN` | บทบาทไม่ตรง, ไม่ใช่เจ้าของข้อมูล, ข้อสอบยังไม่เปิด/เลยเวลา, ผลสอบยังไม่ปล่อย, หรือติด IP restriction |
| `404` | `NOT_FOUND` | ไม่พบ endpoint หรือ resource ที่ระบุ |
| `409` | `CONFLICT` | ข้อมูลซ้ำ (email/code/enrollment), แก้ข้อสอบที่ไม่ใช่ `DRAFT`, หรือส่งข้อสอบไปแล้ว |
| `413` | `PAYLOAD_TOO_LARGE` | JSON body เกิน `1mb` |
| `415` | `UNSUPPORTED_MEDIA_TYPE` | encoding ของคำขอไม่รองรับ |
| `422` | `UNPROCESSABLE_ENTITY` | พยายามปล่อยผลรายคนที่ยังตรวจอัตนัยไม่ครบ |
| `429` | `TOO_MANY_REQUESTS` | เกิน rate limit |
| `500` | `INTERNAL_ERROR` | ข้อผิดพลาดภายในระบบ (production จะไม่ส่ง stack trace) |
| `503` | — | `GET /health` เมื่อฐานข้อมูลเชื่อมต่อไม่ได้ (`{ status: "degraded", database: "error", ... }`) |

## 4. สารบัญ Route ทั้งหมด (70 endpoints)

| # | Method | Path | Tag | สิทธิ์ / Auth | สรุป |
| :---: | :---: | :--- | :--- | :--- | :--- |
| 1 | `POST` | [`/api/auth/teacher/register`](#post-apiauthteacherregister) | Auth | Public | ครูสมัครสมาชิก |
| 2 | `POST` | [`/api/auth/student/register`](#post-apiauthstudentregister) | Auth | Public | นักเรียนสมัครสมาชิก |
| 3 | `POST` | [`/api/auth/login`](#post-apiauthlogin) | Auth | Public | เข้าสู่ระบบ (ต้องระบุบทบาท) |
| 4 | `POST` | [`/api/auth/refresh`](#post-apiauthrefresh) | Auth | Public | ต่ออายุ token (rotate refresh token) |
| 5 | `POST` | [`/api/auth/logout`](#post-apiauthlogout) | Auth | Public | ออกจากระบบ (เพิกถอน refresh token) |
| 6 | `GET` | [`/api/auth/me`](#get-apiauthme) | Auth | Bearer | ข้อมูลผู้ใช้ปัจจุบัน |
| 7 | `PATCH` | [`/api/auth/password`](#patch-apiauthpassword) | Auth | Bearer | เปลี่ยนรหัสผ่านของบัญชีตัวเอง |
| 8 | `GET` | [`/api/courses`](#get-apicourses) | Courses | Bearer | รายวิชาทั้งหมดของครู |
| 9 | `POST` | [`/api/courses`](#post-apicourses) | Courses | Bearer | สร้างรายวิชาใหม่ |
| 10 | `GET` | [`/api/courses/{courseId}`](#get-apicoursescourseid) | Courses | Bearer | รายละเอียดรายวิชา (พร้อมห้องเรียน) |
| 11 | `PATCH` | [`/api/courses/{courseId}`](#patch-apicoursescourseid) | Courses | Bearer | แก้ไขรายวิชา |
| 12 | `DELETE` | [`/api/courses/{courseId}`](#delete-apicoursescourseid) | Courses | Bearer | ลบรายวิชา |
| 13 | `POST` | [`/api/classrooms/join`](#post-apiclassroomsjoin) | Classrooms | Bearer | นักเรียนเข้าห้องเรียนด้วยรหัส (student) |
| 14 | `GET` | [`/api/classrooms`](#get-apiclassrooms) | Classrooms | Bearer | ห้องเรียนทั้งหมดของครู (teacher) |
| 15 | `POST` | [`/api/classrooms`](#post-apiclassrooms) | Classrooms | Bearer | สร้างห้องเรียนใหม่ (teacher) |
| 16 | `GET` | [`/api/classrooms/{classroomId}`](#get-apiclassroomsclassroomid) | Classrooms | Bearer | รายละเอียดห้องเรียน + นักเรียน + ข้อสอบที่มอบหมาย (teacher) |
| 17 | `PATCH` | [`/api/classrooms/{classroomId}`](#patch-apiclassroomsclassroomid) | Classrooms | Bearer | แก้ไขห้องเรียน (ชื่อ, รายวิชา, หรือสร้างรหัสเข้าห้องใหม่) (teacher) |
| 18 | `DELETE` | [`/api/classrooms/{classroomId}`](#delete-apiclassroomsclassroomid) | Classrooms | Bearer | ลบห้องเรียน (teacher) |
| 19 | `GET` | [`/api/classrooms/{classroomId}/students`](#get-apiclassroomsclassroomidstudents) | Classrooms | Bearer | รายชื่อนักเรียนในห้อง (teacher) |
| 20 | `POST` | [`/api/classrooms/{classroomId}/students`](#post-apiclassroomsclassroomidstudents) | Classrooms | Bearer | เพิ่มนักเรียนเข้าห้อง — ปุ่ม "+" (teacher) |
| 21 | `GET` | [`/api/classrooms/{classroomId}/students/export`](#get-apiclassroomsclassroomidstudentsexport) | Classrooms | Bearer | ส่งออกรายชื่อนักเรียนในห้องเป็น CSV (teacher) |
| 22 | `POST` | [`/api/classrooms/{classroomId}/students/import`](#post-apiclassroomsclassroomidstudentsimport) | Classrooms | Bearer | นำเข้ารายชื่อนักเรียนจากไฟล์ CSV / Excel (teacher) |
| 23 | `DELETE` | [`/api/classrooms/{classroomId}/students/{studentId}`](#delete-apiclassroomsclassroomidstudentsstudentid) | Classrooms | Bearer | เอานักเรียนออกจากห้อง (teacher) |
| 24 | `GET` | [`/api/students`](#get-apistudents) | Students | Bearer | รายชื่อนักเรียนทั้งหมดของครู (รวมทุกห้อง) |
| 25 | `POST` | [`/api/students`](#post-apistudents) | Students | Bearer | เพิ่มนักเรียนใหม่ — ปุ่ม "+" (teacher) |
| 26 | `GET` | [`/api/students/template`](#get-apistudentstemplate) | Students | Bearer | ดาวน์โหลดแม่แบบ CSV สำหรับนำเข้ารายชื่อนักเรียน (teacher) |
| 27 | `PATCH` | [`/api/students/{studentId}`](#patch-apistudentsstudentid) | Students | Bearer | แก้ไขข้อมูลนักเรียน (teacher) |
| 28 | `DELETE` | [`/api/students/{studentId}`](#delete-apistudentsstudentid) | Students | Bearer | เอานักเรียนออกจากห้องเรียนของครูคนนี้ (teacher) |
| 29 | `POST` | [`/api/students/{studentId}/reset-password`](#post-apistudentsstudentidreset-password) | Students | Bearer | รีเซ็ตรหัสผ่านนักเรียน (teacher) |
| 30 | `GET` | [`/api/exams`](#get-apiexams) | Exams | Bearer | ข้อสอบทั้งหมดของครู |
| 31 | `POST` | [`/api/exams`](#post-apiexams) | Exams | Bearer | สร้างข้อสอบใหม่ |
| 32 | `GET` | [`/api/exams/default-cutoffs`](#get-apiexamsdefault-cutoffs) | Exams | Bearer | เกณฑ์ตัดเกรดมาตรฐาน A–F (ค่าเริ่มต้นของฟอร์ม) |
| 33 | `GET` | [`/api/exams/request-ip`](#get-apiexamsrequest-ip) | Exams | Bearer | IP ปัจจุบันของผู้เรียก (teacher) — ช่วยตั้งค่า IP restriction |
| 34 | `GET` | [`/api/exams/questions/import-template`](#get-apiexamsquestionsimport-template) | Exams | Bearer | ดาวน์โหลดแม่แบบ CSV สำหรับนำเข้าข้อคำถาม (teacher) |
| 35 | `GET` | [`/api/exams/{examId}`](#get-apiexamsexamid) | Exams | Bearer | รายละเอียดข้อสอบ (พร้อมข้อคำถาม + เฉลย + เกณฑ์ + การมอบหมาย) |
| 36 | `PATCH` | [`/api/exams/{examId}`](#patch-apiexamsexamid) | Exams | Bearer | แก้ไขข้อสอบ |
| 37 | `DELETE` | [`/api/exams/{examId}`](#delete-apiexamsexamid) | Exams | Bearer | ลบข้อสอบ |
| 38 | `POST` | [`/api/exams/{examId}/publish`](#post-apiexamsexamidpublish) | Exams | Bearer | เปิดให้สอบ (PUBLISHED) |
| 39 | `POST` | [`/api/exams/{examId}/close`](#post-apiexamsexamidclose) | Exams | Bearer | ปิดการสอบ (CLOSED) |
| 40 | `POST` | [`/api/exams/{examId}/questions`](#post-apiexamsexamidquestions) | Exams | Bearer | เพิ่มข้อคำถาม |
| 41 | `PUT` | [`/api/exams/{examId}/questions/order`](#put-apiexamsexamidquestionsorder) | Exams | Bearer | จัดลำดับข้อคำถามใหม่ |
| 42 | `POST` | [`/api/exams/{examId}/questions/import`](#post-apiexamsexamidquestionsimport) | Exams | Bearer | นำเข้าข้อคำถามจากไฟล์ CSV / Excel (teacher) |
| 43 | `PATCH` | [`/api/exams/{examId}/questions/{questionId}`](#patch-apiexamsexamidquestionsquestionid) | Exams | Bearer | แก้ไขข้อคำถาม |
| 44 | `DELETE` | [`/api/exams/{examId}/questions/{questionId}`](#delete-apiexamsexamidquestionsquestionid) | Exams | Bearer | ลบข้อคำถาม |
| 45 | `GET` | [`/api/exams/{examId}/cutoffs`](#get-apiexamsexamidcutoffs) | Exams | Bearer | ดูเกณฑ์ตัดเกรดของข้อสอบ |
| 46 | `PUT` | [`/api/exams/{examId}/cutoffs`](#put-apiexamsexamidcutoffs) | Exams | Bearer | กำหนดเกณฑ์ตัดเกรดใหม่ (แทนที่ทั้งหมด) |
| 47 | `POST` | [`/api/exams/{examId}/assignments`](#post-apiexamsexamidassignments) | Exams | Bearer | มอบหมายข้อสอบให้ห้องเรียน |
| 48 | `PATCH` | [`/api/exams/{examId}/assignments/{assignmentId}`](#patch-apiexamsexamidassignmentsassignmentid) | Exams | Bearer | แก้ไขช่วงเวลาเปิด-ปิดการทำข้อสอบของการมอบหมาย |
| 49 | `DELETE` | [`/api/exams/{examId}/assignments/{assignmentId}`](#delete-apiexamsexamidassignmentsassignmentid) | Exams | Bearer | ยกเลิกการมอบหมาย |
| 50 | `GET` | [`/api/grading/exams/{examId}/submissions`](#get-apigradingexamsexamidsubmissions) | Grading | Bearer | รายการส่งข้อสอบของทั้งชุด |
| 51 | `POST` | [`/api/grading/exams/{examId}/release`](#post-apigradingexamsexamidrelease) | Grading | Bearer | ปล่อยผลทั้งชุดข้อสอบ |
| 52 | `POST` | [`/api/grading/exams/{examId}/finalize-expired`](#post-apigradingexamsexamidfinalize-expired) | Grading | Bearer | ปิดและส่งใบคำตอบที่หมดเวลาทำแล้ว |
| 53 | `GET` | [`/api/grading/exams/{examId}/stats`](#get-apigradingexamsexamidstats) | Grading | Bearer | สถิติภาพรวมของข้อสอบ (สำหรับ dashboard) |
| 54 | `GET` | [`/api/grading/exams/{examId}/export`](#get-apigradingexamsexamidexport) | Grading | Bearer | ส่งออกผลคะแนนทั้งชุดเป็น CSV |
| 55 | `GET` | [`/api/grading/submissions/{submissionId}`](#get-apigradingsubmissionssubmissionid) | Grading | Bearer | รายละเอียดคำตอบทุกข้อ (สำหรับครูตรวจ) |
| 56 | `PATCH` | [`/api/grading/answers/{answerId}`](#patch-apigradinganswersanswerid) | Grading | Bearer | ตรวจอัตนัย 1 ข้อ (ถูก/ไม่ถูก + หมายเหตุ) |
| 57 | `POST` | [`/api/grading/submissions/{submissionId}/release`](#post-apigradingsubmissionssubmissionidrelease) | Grading | Bearer | ปุ่ม "ส่งผลไปให้นักเรียน" (รายคน) |
| 58 | `GET` | [`/api/my/classrooms`](#get-apimyclassrooms) | Student — My | Bearer | ห้องเรียนที่นักเรียนคนนี้อยู่ (student) |
| 59 | `GET` | [`/api/my/exams`](#get-apimyexams) | Student — My | Bearer | ข้อสอบที่ได้รับมอบหมาย (student) |
| 60 | `GET` | [`/api/my/exams/{examId}`](#get-apimyexamsexamid) | Student — My | Bearer | รายละเอียดข้อสอบสำหรับนักเรียน (ไม่มีเฉลย) |
| 61 | `POST` | [`/api/my/exams/{examId}/submissions`](#post-apimyexamsexamidsubmissions) | Student — My | Bearer | เริ่มทำข้อสอบ (หรือทำใบเดิมต่อ) |
| 62 | `GET` | [`/api/my/submissions/{submissionId}`](#get-apimysubmissionssubmissionid) | Student — My | Bearer | สถานะการทำข้อสอบของตัวเอง (ไม่มีเฉลย/คะแนน) |
| 63 | `PUT` | [`/api/my/submissions/{submissionId}/answers`](#put-apimysubmissionssubmissionidanswers) | Student — My | Bearer | บันทึกคำตอบแบบ bulk |
| 64 | `POST` | [`/api/my/submissions/{submissionId}/submit`](#post-apimysubmissionssubmissionidsubmit) | Student — My | Bearer | ส่งข้อสอบ |
| 65 | `GET` | [`/api/my/results`](#get-apimyresults) | Student — My | Bearer | รายการผลสอบของตัวเอง |
| 66 | `GET` | [`/api/my/results/{submissionId}`](#get-apimyresultssubmissionid) | Student — My | Bearer | ผลสอบ + เฉลย + หมายเหตุครู |
| 67 | `GET` | [`/health`](#get-health) | System | Public | ตรวจสอบสถานะเซิร์ฟเวอร์และฐานข้อมูล |
| 68 | `GET` | [`/api`](#get-api) | System | Public | รายการ endpoint ทั้งหมด |
| 69 | `GET` | [`/api/docs/openapi.json`](#get-apidocsopenapijson) | System | Public | OpenAPI spec (JSON) |
| 70 | `GET` | [`/api/docs`](#get-apidocs) | System | Public | Swagger UI (Interactive API Docs) |

## 5. Auth (7)

สมัคร / เข้าสู่ระบบ / ต่ออายุ token

### POST `/api/auth/teacher/register`

**ครูสมัครสมาชิก**

ใน production ต้องระบุ `inviteCode` ที่ตรงกับ `TEACHER_INVITE_CODE` (หากไม่ตั้งค่าใน production จะปิดการสมัครครูแบบสาธารณะ)

- **Auth / สิทธิ์:** Public (production ต้องส่ง `inviteCode` ที่ตรงกับ `TEACHER_INVITE_CODE`)
- **Rate Limit:** `registerLimiter` — 120 ครั้ง / 1 ชั่วโมง ต่อ IP (dev/test ปรับด้วย `REGISTER_RATE_LIMIT_MAX`) + `globalApiLimiter`

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `email` | string (email) | ✅ | maxLen: 255 |
| `password` | string | ✅ | minLen: 8, maxLen: 72 |
| `fullName` | string | ✅ | maxLen: 200 |
| `inviteCode` | string | — | รหัสเชิญสำหรับสมัครครู (จำเป็นใน production เมื่อเปิดรับสมัครครู) — minLen: 1, maxLen: 200 |

**Responses:**

- **`201`** — สมัครสำเร็จ คืนผู้ใช้ + token
  - Content-Type: `application/json`
  ```text
  { user: User, accessToken: string, refreshToken: string, expiresAt?: string<date-time> }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/auth/student/register`

**นักเรียนสมัครสมาชิก**

ถ้าแนบ `joinCode` จะเข้าห้องเรียนให้ทันที

- **Auth / สิทธิ์:** Public
- **Rate Limit:** `registerLimiter` — 120 ครั้ง / 1 ชั่วโมง ต่อ IP (dev/test ปรับด้วย `REGISTER_RATE_LIMIT_MAX`) + `globalApiLimiter`

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `email` | string (email) | ✅ | maxLen: 255 |
| `password` | string | ✅ | minLen: 8, maxLen: 72 |
| `fullName` | string | ✅ | maxLen: 200 |
| `studentCode` | string | — | รหัสนักเรียน (ไม่บังคับ, ต้องไม่ซ้ำ) — maxLen: 50 |
| `joinCode` | string | — | รหัสห้องเรียนเพื่อเข้าห้องทันที — minLen: 4, maxLen: 20 |

**Responses:**

- **`201`** — สมัครสำเร็จ คืนผู้ใช้ + token
  - Content-Type: `application/json`
  ```text
  { user: User, accessToken: string, refreshToken: string, expiresAt?: string<date-time> }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/auth/login`

**เข้าสู่ระบบ (ต้องระบุบทบาท)**

ต้องส่ง `role` ให้ตรงกับบทบาทของบัญชี ถ้าไม่ตรงจะได้ `403`

- **Auth / สิทธิ์:** Public
- **Rate Limit:** `loginLimiter` — 10 ครั้ง / 15 นาที ต่อ IP (นับเฉพาะครั้งที่ไม่สำเร็จ) + `globalApiLimiter`

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `email` | string (email) | ✅ |  |
| `password` | string | ✅ | maxLen: 128 |
| `role` | `"TEACHER"` \| `"STUDENT"` | ✅ |  |

ตัวอย่าง Request:
```json
{
  "email": "teacher@demo.local",
  "password": "Teacher123!",
  "role": "TEACHER"
}
```

**Responses:**

- **`200`** — เข้าสู่ระบบสำเร็จ
  - Content-Type: `application/json`
  ```text
  { user: User, accessToken: string, refreshToken: string, expiresAt?: string<date-time> }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/auth/refresh`

**ต่ออายุ token (rotate refresh token)**

refresh token เก่าจะถูกเพิกถอนทันทีเมื่อต่ออายุสำเร็จ

- **Auth / สิทธิ์:** Public (ต้องมี `refreshToken` ที่ยังไม่หมดอายุ/ไม่ถูกเพิกถอน)
- **Rate Limit:** `refreshLimiter` — 30 ครั้ง / 15 นาที ต่อ verified refresh token `sub` (fallback เป็น IP) + `globalApiLimiter`

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `refreshToken` | string | ✅ |  |

**Responses:**

- **`200`** — ต่ออายุสำเร็จ คืน token ชุดใหม่
  - Content-Type: `application/json`
  ```text
  { user: User, accessToken: string, refreshToken: string, expiresAt?: string<date-time> }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/auth/logout`

**ออกจากระบบ (เพิกถอน refresh token)**

- **Auth / สิทธิ์:** Public
- **Rate Limit:** `logoutLimiter` — 30 ครั้ง / 15 นาที ต่อ verified refresh token `sub` (fallback เป็น IP) + `globalApiLimiter`

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `refreshToken` | string | ✅ |  |

**Responses:**

- **`204`** — เพิกถอนเรียบร้อย
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/auth/me`

**ข้อมูลผู้ใช้ปัจจุบัน**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `STUDENT` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Responses:**

- **`200`** — ข้อมูลผู้ใช้
  - Content-Type: `application/json`
  ```text
  {
    user: {
        id?: string<uuid>,
        email?: string<email>,
        fullName?: string,
        role?: "TEACHER" | "STUDENT" | "ADMIN",
        studentCode?: string | null,
        isActive?: boolean,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>
      }
  }
  ```
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### PATCH `/api/auth/password`

**เปลี่ยนรหัสผ่านของบัญชีตัวเอง**

ใช้ได้ทุกบทบาทที่เข้าสู่ระบบอยู่ (นักเรียน / ครู / ผู้ดูแล) — ต้องส่ง **รหัสผ่านปัจจุบัน** มาด้วยเสมอ เพื่อยืนยันตัวตน · เมื่อสำเร็จ refresh token ทุกตัวของบัญชีนี้จะถูกเพิกถอน (เครื่องอื่นต้องเข้าสู่ระบบใหม่) แล้วคืน token ชุดใหม่ให้เครื่องที่เรียก

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `STUDENT` | `ADMIN`)
- **Rate Limit:** `changePasswordLimiter` — 10 ครั้ง / 15 นาที ต่อ `user.id` + `globalApiLimiter`

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `currentPassword` | string | ✅ | รหัสผ่านที่ใช้อยู่ตอนนี้ — maxLen: 72 |
| `newPassword` | string | ✅ | รหัสผ่านใหม่ (ต้องไม่ซ้ำกับรหัสผ่านปัจจุบัน) — minLen: 8, maxLen: 72 |

ตัวอย่าง Request:
```json
{
  "currentPassword": "Student123!",
  "newPassword": "NewPass1234"
}
```

**Responses:**

- **`200`** — เปลี่ยนรหัสผ่านสำเร็จ คืนข้อมูลผู้ใช้ + token ชุดใหม่
  - Content-Type: `application/json`
  ```text
  { user: User, accessToken: string, refreshToken: string, expiresAt?: string<date-time> }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

## 6. Courses (5)

รายวิชา (ครู)

### GET `/api/courses`

**รายวิชาทั้งหมดของครู**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `q` | `query` | string | — | ค้นหาจากรหัสหรือชื่อวิชา |
| `page` | `query` | integer | — | ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, default: `1` |
| `limit` | `query` | integer | — | จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, max: 100, default: `20` |

**Responses:**

- **`200`** — รายการรายวิชา (มี `pagination` เมื่อส่ง ?page/?limit)
  - Content-Type: `application/json`
  ```text
  {
    courses: [Course],
    pagination?: {
        page: integer,
        limit: integer,
        total: integer,
        totalPages: integer,
        hasNext: boolean,
        hasPrev: boolean
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/courses`

**สร้างรายวิชาใหม่**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `code` | string | ✅ | maxLen: 50, ตัวอย่าง: `MATH-M4` |
| `title` | string | ✅ | maxLen: 200 |
| `description` | string \| null | — | maxLen: 2000 |

**Responses:**

- **`201`** — สร้างสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    course: {
        id?: string<uuid>,
        code?: string,
        title?: string,
        description?: string | null,
        teacherId?: string<uuid>,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        _count?: { classrooms?: integer, exams?: integer },
        classrooms?: [Classroom]
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/courses/{courseId}`

**รายละเอียดรายวิชา (พร้อมห้องเรียน)**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `courseId` | `path` | string (uuid) | ✅ | รหัสรายวิชา |

**Responses:**

- **`200`** — รายละเอียดรายวิชา
  - Content-Type: `application/json`
  ```text
  {
    course: {
        id?: string<uuid>,
        code?: string,
        title?: string,
        description?: string | null,
        teacherId?: string<uuid>,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        _count?: { classrooms?: integer, exams?: integer },
        classrooms?: [Classroom]
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### PATCH `/api/courses/{courseId}`

**แก้ไขรายวิชา**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `courseId` | `path` | string (uuid) | ✅ | รหัสรายวิชา |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `code` | string | — | maxLen: 50, ตัวอย่าง: `MATH-M4` |
| `title` | string | — | maxLen: 200 |
| `description` | string \| null | — | maxLen: 2000 |

**Responses:**

- **`200`** — แก้ไขสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    course: {
        id?: string<uuid>,
        code?: string,
        title?: string,
        description?: string | null,
        teacherId?: string<uuid>,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        _count?: { classrooms?: integer, exams?: integer },
        classrooms?: [Classroom]
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### DELETE `/api/courses/{courseId}`

**ลบรายวิชา**

ลบไม่ได้ถ้ายังมีข้อสอบผูกอยู่ → `409`

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `courseId` | `path` | string (uuid) | ✅ | รหัสรายวิชา |

**Responses:**

- **`200`** — ลบสำเร็จ
  - Content-Type: `application/json`
  ```text
  { id?: string<uuid> }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

## 7. Classrooms (11)

ห้องเรียน + การเข้าเรียน (ครู & นักเรียน)

### POST `/api/classrooms/join`

**นักเรียนเข้าห้องเรียนด้วยรหัส (student)**

- **Auth / สิทธิ์:** Bearer (`STUDENT` | `ADMIN`)
- **Rate Limit:** `joinClassroomLimiter` — 10 ครั้ง / 15 นาที ต่อ `user.id` (นับเฉพาะครั้งที่ไม่สำเร็จ) + `globalApiLimiter`

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `joinCode` | string | ✅ | minLen: 4, maxLen: 20, ตัวอย่าง: `MATH41` |

**Responses:**

- **`201`** — เข้าห้องสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    classroom: {
        id?: string<uuid>,
        name?: string,
        joinCode?: string,
        courseId?: string<uuid> | null,
        teacherId?: string<uuid>,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        course?: { id?: string<uuid>, code?: string, title?: string, description?: string | null },
        _count?: { enrollments?: integer, examAssignments?: integer }
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/classrooms`

**ห้องเรียนทั้งหมดของครู (teacher)**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `courseId` | `query` | string (uuid) | — |  |
| `page` | `query` | integer | — | ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, default: `1` |
| `limit` | `query` | integer | — | จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, max: 100, default: `20` |

**Responses:**

- **`200`** — รายการห้องเรียน (มี `pagination` เมื่อส่ง ?page/?limit)
  - Content-Type: `application/json`
  ```text
  {
    classrooms: [Classroom],
    pagination?: {
        page: integer,
        limit: integer,
        total: integer,
        totalPages: integer,
        hasNext: boolean,
        hasPrev: boolean
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/classrooms`

**สร้างห้องเรียนใหม่ (teacher)**

ระบบสร้าง `joinCode` ให้อัตโนมัติ — `courseId` ไม่บังคับ (ห้องเรียนไม่ผูกวิชาก็ได้)

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `name` | string | ✅ | maxLen: 200, ตัวอย่าง: `ม.4/1` |
| `courseId` | string (uuid) \| null | — | ไม่บังคับ — ห้องเรียนไม่จำเป็นต้องผูกกับรายวิชา |

**Responses:**

- **`201`** — สร้างสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    classroom: {
        id?: string<uuid>,
        name?: string,
        joinCode?: string,
        courseId?: string<uuid> | null,
        teacherId?: string<uuid>,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        course?: { id?: string<uuid>, code?: string, title?: string, description?: string | null },
        _count?: { enrollments?: integer, examAssignments?: integer }
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/classrooms/{classroomId}`

**รายละเอียดห้องเรียน + นักเรียน + ข้อสอบที่มอบหมาย (teacher)**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `classroomId` | `path` | string (uuid) | ✅ | รหัสห้องเรียน |

**Responses:**

- **`200`** — รายละเอียดห้องเรียน
  - Content-Type: `application/json`
  ```text
  {
    classroom: {
        id?: string<uuid>,
        name?: string,
        joinCode?: string,
        courseId?: string<uuid> | null,
        teacherId?: string<uuid>,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        course?: { id?: string<uuid>, code?: string, title?: string, description?: string | null },
        _count?: { enrollments?: integer, examAssignments?: integer },
        students?: [any],
        studentsCount?: integer,
        examAssignments?: [ClassroomExamAssignment]
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### PATCH `/api/classrooms/{classroomId}`

**แก้ไขห้องเรียน (ชื่อ, รายวิชา, หรือสร้างรหัสเข้าห้องใหม่) (teacher)**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `classroomId` | `path` | string (uuid) | ✅ | รหัสห้องเรียน |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `name` | string | — | minLen: 1, maxLen: 200 |
| `courseId` | string (uuid) \| null | — |  |
| `regenerateJoinCode` | boolean | — | ส่ง true เพื่อสุ่ม joinCode ใหม่ |

**Responses:**

- **`200`** — แก้ไขสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    classroom: {
        id?: string<uuid>,
        name?: string,
        joinCode?: string,
        courseId?: string<uuid> | null,
        teacherId?: string<uuid>,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        course?: { id?: string<uuid>, code?: string, title?: string, description?: string | null },
        _count?: { enrollments?: integer, examAssignments?: integer }
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### DELETE `/api/classrooms/{classroomId}`

**ลบห้องเรียน (teacher)**

ลบไม่ได้ถ้ามีนักเรียนในห้องที่ส่งคำตอบข้อสอบที่มอบหมายให้ห้องนี้แล้ว → `409`

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `classroomId` | `path` | string (uuid) | ✅ | รหัสห้องเรียน |

**Responses:**

- **`200`** — ลบสำเร็จ
  - Content-Type: `application/json`
  ```text
  { id?: string<uuid> }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/classrooms/{classroomId}/students`

**รายชื่อนักเรียนในห้อง (teacher)**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `classroomId` | `path` | string (uuid) | ✅ | รหัสห้องเรียน |
| `page` | `query` | integer | — | ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, default: `1` |
| `limit` | `query` | integer | — | จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, max: 100, default: `20` |

**Responses:**

- **`200`** — รายชื่อนักเรียน (มี `pagination` เมื่อส่ง ?page/?limit)
  - Content-Type: `application/json`
  ```text
  {
    students: [{
          id?: string<uuid>,
          email?: string<email>,
          fullName?: string,
          role?: "TEACHER" | "STUDENT" | "ADMIN",
          studentCode?: string | null,
          isActive?: boolean,
          createdAt?: string<date-time>,
          updatedAt?: string<date-time>,
          enrolledAt?: string<date-time>
        }],
    pagination?: {
        page: integer,
        limit: integer,
        total: integer,
        totalPages: integer,
        hasNext: boolean,
        hasPrev: boolean
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/classrooms/{classroomId}/students`

**เพิ่มนักเรียนเข้าห้อง — ปุ่ม "+" (teacher)**

ถ้ามีบัญชีอยู่แล้วให้ส่ง `studentId` / `email` / `studentCode` · ถ้ายังไม่มีให้ส่ง `email` + `fullName` เพื่อสร้างบัญชีใหม่ (คืน `temporaryPassword`)

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `heavyActionLimiter` — 30 ครั้ง / 15 นาที ต่อ `user.id` + `globalApiLimiter`

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `classroomId` | `path` | string (uuid) | ✅ | รหัสห้องเรียน |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `studentId` | string (uuid) | — |  |
| `email` | string (email) | — |  |
| `studentCode` | string | — | maxLen: 50 |
| `fullName` | string | — | maxLen: 200 |
| `password` | string | — | ไม่ส่ง = ระบบสุ่มให้ (ห้ามซ้ำกับ studentCode) — minLen: 8, maxLen: 72 |

**Responses:**

- **`201`** — เพิ่มนักเรียนสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    student?: {
        id?: string<uuid>,
        email?: string<email>,
        fullName?: string,
        role?: "TEACHER" | "STUDENT" | "ADMIN",
        studentCode?: string | null,
        isActive?: boolean,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>
      },
    temporaryPassword?: string | null
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/classrooms/{classroomId}/students/export`

**ส่งออกรายชื่อนักเรียนในห้องเป็น CSV (teacher)**

ตอบกลับเป็น `text/csv` (UTF-8 มี BOM เปิดใน Excel ได้ทันที)

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `heavyActionLimiter` — 30 ครั้ง / 15 นาที ต่อ `user.id` + `globalApiLimiter`

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `classroomId` | `path` | string (uuid) | ✅ | รหัสห้องเรียน |

**Responses:**

- **`200`** — ไฟล์ CSV ของรายชื่อนักเรียน (Content-Disposition: attachment)
  - Content-Type: `text/csv`
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/classrooms/{classroomId}/students/import`

**นำเข้ารายชื่อนักเรียนจากไฟล์ CSV / Excel (teacher)**

อัปโหลดแบบ `multipart/form-data` ฟิลด์ชื่อ `file` (`.csv` หรือ `.xlsx`, ไม่เกิน 5 MB) · โครงไฟล์เหมือนแม่แบบจาก `GET /api/students/template` (1 แถว = 1 นักเรียน) · ตรวจทุกแถวก่อนแบบ all-or-nothing: ถ้ามีแถวผิดจะไม่นำเข้าสักคน แล้วคืน `error.details` เป็น `[{ row, message }]` ให้แก้ · คนที่มีบัญชีอยู่แล้วจะถูกผูกเข้าห้องให้ (ถ้าอยู่ในห้องนี้แล้ว = ข้าม) · คนใหม่จะถูกสร้างบัญชีพร้อมรหัสผ่าน (คืน `temporaryPassword`) · `?dryRun=true` = ตรวจและพรีวิวโดยไม่บันทึก (HTTP 200)

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `importLimiter` — 10 ครั้ง / 15 นาที ต่อ `user.id` + `globalApiLimiter`

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `classroomId` | `path` | string (uuid) | ✅ | รหัสห้องเรียน |
| `dryRun` | `query` | `"true"` \| `"false"` | — | `true` เพื่อตรวจไฟล์และพรีวิวโดยไม่บันทึก |

**Request Body** (`multipart/form-data`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `file` | string (binary) | ✅ | ไฟล์ .csv หรือ .xlsx (UTF-8 หรือ Excel ANSI/CP874 ก็ได้) |

**Responses:**

- **`200`** — ผลการตรวจ (dryRun)
  - Content-Type: `application/json`
  ```text
  {
    classroomId: string<uuid>,
    dryRun: true,
    total: integer,
    wouldCreate: integer,
    wouldEnroll: integer,
    wouldSkip: integer,
    students?: [{
        row?: integer,
        email?: string,
        fullName?: string,
        studentCode?: string | null,
        status?: "created" | "enrolled" | "skipped"
      }]
  }
  ```
- **`201`** — นำเข้าสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    classroomId: string<uuid>,
    dryRun?: false,
    total: integer,
    created: integer,
    enrolled: integer,
    skipped: integer,
    message: string,
    students?: [{
        row?: integer,
        email?: string,
        fullName?: string,
        studentCode?: string | null,
        status?: "created" | "enrolled" | "skipped",
        temporaryPassword?: string | null
      }]
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### DELETE `/api/classrooms/{classroomId}/students/{studentId}`

**เอานักเรียนออกจากห้อง (teacher)**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `classroomId` | `path` | string (uuid) | ✅ | รหัสห้องเรียน |
| `studentId` | `path` | string (uuid) | ✅ | รหัสนักเรียน |

**Responses:**

- **`200`** — เอาออกสำเร็จ
  - Content-Type: `application/json`
  ```text
  { classroomId?: string<uuid>, studentId?: string<uuid> }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

## 8. Students (6)

จัดการบัญชีนักเรียน (ครู)

### GET `/api/students`

**รายชื่อนักเรียนทั้งหมดของครู (รวมทุกห้อง)**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `q` | `query` | string | — | ค้นหาจากชื่อ / อีเมล / รหัสนักเรียน |
| `page` | `query` | integer | — | ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, default: `1` |
| `limit` | `query` | integer | — | จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, max: 100, default: `20` |

**Responses:**

- **`200`** — รายชื่อนักเรียน (มี `pagination` เมื่อส่ง ?page/?limit)
  - Content-Type: `application/json`
  ```text
  {
    students: [{
          id?: string<uuid>,
          email?: string<email>,
          fullName?: string,
          role?: "TEACHER" | "STUDENT" | "ADMIN",
          studentCode?: string | null,
          isActive?: boolean,
          createdAt?: string<date-time>,
          updatedAt?: string<date-time>,
          classrooms?: [any]
        }],
    pagination?: {
        page: integer,
        limit: integer,
        total: integer,
        totalPages: integer,
        hasNext: boolean,
        hasPrev: boolean
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/students`

**เพิ่มนักเรียนใหม่ — ปุ่ม "+" (teacher)**

ถ้าแนบ `classroomId` จะเข้าห้องนั้นให้ทันที

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `heavyActionLimiter` — 30 ครั้ง / 15 นาที ต่อ `user.id` + `globalApiLimiter`

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `email` | string (email) | ✅ | maxLen: 255 |
| `fullName` | string | ✅ | maxLen: 200 |
| `studentCode` | string | — | maxLen: 50 |
| `password` | string | — | minLen: 8, maxLen: 72 |
| `classroomId` | string (uuid) | — | แนบเพื่อเข้าห้องทันที |

**Responses:**

- **`201`** — สร้างสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    student?: {
        id?: string<uuid>,
        email?: string<email>,
        fullName?: string,
        role?: "TEACHER" | "STUDENT" | "ADMIN",
        studentCode?: string | null,
        isActive?: boolean,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>
      },
    temporaryPassword?: string | null
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/students/template`

**ดาวน์โหลดแม่แบบ CSV สำหรับนำเข้ารายชื่อนักเรียน (teacher)**

ตอบกลับเป็น `text/csv` (UTF-8 มี BOM) · คอลัมน์: `รหัสนักเรียน`, `ชื่อ-นามสกุล`, `อีเมล`, `รหัสผ่าน` (รหัสนักเรียนและรหัสผ่านเว้นว่างได้)

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Responses:**

- **`200`** — ไฟล์แม่แบบ CSV (Content-Disposition: attachment)
  - Content-Type: `text/csv`
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### PATCH `/api/students/{studentId}`

**แก้ไขข้อมูลนักเรียน (teacher)**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `studentId` | `path` | string (uuid) | ✅ | รหัสนักเรียน |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `fullName` | string | — | maxLen: 200 |
| `email` | string (email) | — | maxLen: 255 |
| `studentCode` | string \| null | — | maxLen: 50 |
| `isActive` | boolean | — |  |

**Responses:**

- **`200`** — แก้ไขสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    student: {
        id?: string<uuid>,
        email?: string<email>,
        fullName?: string,
        role?: "TEACHER" | "STUDENT" | "ADMIN",
        studentCode?: string | null,
        isActive?: boolean,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### DELETE `/api/students/{studentId}`

**เอานักเรียนออกจากห้องเรียนของครูคนนี้ (teacher)**

**ไม่ลบบัญชีและไม่แตะข้อมูลของครูคนอื่น** — เอาเฉพาะ enrollment ในห้องเรียนที่ครูคนนี้เป็นเจ้าของออก ประวัติการส่งข้อสอบ/คำตอบยังอยู่ครบ · ถ้าต้องการปิดบัญชีให้ใช้ `PATCH` กับ `isActive: false`

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `studentId` | `path` | string (uuid) | ✅ | รหัสนักเรียน |

**Responses:**

- **`200`** — นำออกสำเร็จ
  - Content-Type: `application/json`
  ```text
  { id?: string<uuid>, removedFromClassrooms?: integer }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/students/{studentId}/reset-password`

**รีเซ็ตรหัสผ่านนักเรียน (teacher)**

ถ้าไม่ส่ง `password` ระบบจะสุ่มให้ แล้วคืนค่ากลับมา

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `heavyActionLimiter` — 30 ครั้ง / 15 นาที ต่อ `user.id` + `globalApiLimiter`

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `studentId` | `path` | string (uuid) | ✅ | รหัสนักเรียน |

**Request Body** (`application/json`):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `password` | string | — | minLen: 8, maxLen: 72 |

**Responses:**

- **`200`** — รีเซ็ตสำเร็จ
  - Content-Type: `application/json`
  ```text
  { password: string }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

## 9. Exams (20)

สร้างข้อสอบ / คำถาม / เกณฑ์ตัดเกรด / มอบหมาย (ครู)

### GET `/api/exams`

**ข้อสอบทั้งหมดของครู**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `status` | `query` | `"DRAFT"` \| `"PUBLISHED"` \| `"CLOSED"` | — |  |
| `courseId` | `query` | string (uuid) | — |  |
| `page` | `query` | integer | — | ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, default: `1` |
| `limit` | `query` | integer | — | จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, max: 100, default: `20` |

**Responses:**

- **`200`** — รายการข้อสอบ (มี `pagination` เมื่อส่ง ?page/?limit)
  - Content-Type: `application/json`
  ```text
  {
    exams: [Exam],
    pagination?: {
        page: integer,
        limit: integer,
        total: integer,
        totalPages: integer,
        hasNext: boolean,
        hasPrev: boolean
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/exams`

**สร้างข้อสอบใหม่**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `title` | string | ✅ | maxLen: 200 |
| `description` | string \| null | — | maxLen: 5000 |
| `courseId` | string (uuid) \| null | — |  |
| `timeLimitMinutes` | integer \| null | — | min: 1, max: 1440 |
| `allowedIpRanges` | array<string> | — | จำกัด IP ที่เข้าทำข้อสอบได้ — รับ IPv4/IPv6 และ CIDR เช่น `203.0.113.0/24`, `2001:db8::/32` (ส่ง `[]` = ไม่จำกัด) — maxItems: 50 |
| `defaultDisplayMode` | [`DisplayMode`](#schema-displaymode) | — |  |
| `questionsPerPage` | integer | — | min: 1, max: 100 |

ตัวอย่าง Request:
```json
{
  "title": "สอบเก็บคะแนน บทที่ 1",
  "timeLimitMinutes": 60,
  "defaultDisplayMode": "PAGINATED",
  "questionsPerPage": 5,
  "allowedIpRanges": [
    "203.0.113.0/24"
  ]
}
```

**Responses:**

- **`201`** — สร้างสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    exam: {
        id?: string<uuid>,
        title?: string,
        description?: string | null,
        status?: "DRAFT" | "PUBLISHED" | "CLOSED",
        courseId?: string<uuid> | null,
        teacherId?: string<uuid>,
        timeLimitMinutes?: integer | null,
        allowedIpRanges?: [string],
        defaultDisplayMode?: "SINGLE_PAGE" | "PAGINATED",
        questionsPerPage?: integer,
        totalsPoints?: number,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        course?: { id?: string<uuid>, code?: string, title?: string, description?: string | null },
        questions?: [Question],
        cutoffs?: [GradeCutoff],
        _count?: { questions?: integer, submissions?: integer, assignments?: integer }
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/exams/default-cutoffs`

**เกณฑ์ตัดเกรดมาตรฐาน A–F (ค่าเริ่มต้นของฟอร์ม)**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Responses:**

- **`200`** — เกณฑ์มาตรฐาน
  - Content-Type: `application/json`
  ```text
  { cutoffs: [GradeCutoffRule] }
  ```
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/exams/request-ip`

**IP ปัจจุบันของผู้เรียก (teacher) — ช่วยตั้งค่า IP restriction**

คืน `ip` (ตามที่ Express มองเห็น) + `normalizedIp` (รูปมาตรฐานที่เอาไปใส่ใน `allowedIpRanges` ได้เลย)

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Responses:**

- **`200`** — IP ของผู้เรียก
  - Content-Type: `application/json`
  ```text
  { ip: string, normalizedIp?: string | null, version?: 4 | 6 }
  ```
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/exams/questions/import-template`

**ดาวน์โหลดแม่แบบ CSV สำหรับนำเข้าข้อคำถาม (teacher)**

ตอบกลับเป็น `text/csv` (UTF-8 มี BOM) · 1 แถว = 1 ข้อ ความกว้างคงที่ 10 คอลัมน์: `ประเภท`, `โจทย์`, `คะแนน`, `ตัวเลือก A`–`ตัวเลือก D`, `เฉลย`, `คำตอบอ้างอิง`, `คำอธิบาย` · คอลัมน์ `ประเภท` ใส่ `ปรนัย` / `อัตนัย` / `อัตนัยยาว` (หรือ `MULTIPLE_CHOICE` / `SHORT_ANSWER` / `LONG_ANSWER`) และเว้นว่างได้ (ระบบเดาให้จากตัวเลือกที่มี) · `เฉลย` ใส่ `A`–`D` (จำเป็นเฉพาะข้อปรนัย)

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Responses:**

- **`200`** — ไฟล์แม่แบบ CSV (Content-Disposition: attachment)
  - Content-Type: `text/csv`
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/exams/{examId}`

**รายละเอียดข้อสอบ (พร้อมข้อคำถาม + เฉลย + เกณฑ์ + การมอบหมาย)**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Responses:**

- **`200`** — รายละเอียดข้อสอบ
  - Content-Type: `application/json`
  ```text
  {
    exam: {
        id?: string<uuid>,
        title?: string,
        description?: string | null,
        status?: "DRAFT" | "PUBLISHED" | "CLOSED",
        courseId?: string<uuid> | null,
        teacherId?: string<uuid>,
        timeLimitMinutes?: integer | null,
        allowedIpRanges?: [string],
        defaultDisplayMode?: "SINGLE_PAGE" | "PAGINATED",
        questionsPerPage?: integer,
        totalsPoints?: number,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        course?: { id?: string<uuid>, code?: string, title?: string, description?: string | null },
        questions?: [Question],
        cutoffs?: [GradeCutoff],
        _count?: { questions?: integer, submissions?: integer, assignments?: integer },
        assignments?: [ExamAssignment],
        submissionStats?: [{ status?: any, count?: any }]
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### PATCH `/api/exams/{examId}`

**แก้ไขข้อสอบ**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `title` | string | — | maxLen: 200 |
| `description` | string \| null | — | maxLen: 5000 |
| `courseId` | string (uuid) \| null | — |  |
| `timeLimitMinutes` | integer \| null | — | min: 1, max: 1440 |
| `allowedIpRanges` | array<string> | — | maxItems: 50 |
| `defaultDisplayMode` | [`DisplayMode`](#schema-displaymode) | — |  |
| `questionsPerPage` | integer | — | min: 1, max: 100 |

**Responses:**

- **`200`** — แก้ไขสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    exam: {
        id?: string<uuid>,
        title?: string,
        description?: string | null,
        status?: "DRAFT" | "PUBLISHED" | "CLOSED",
        courseId?: string<uuid> | null,
        teacherId?: string<uuid>,
        timeLimitMinutes?: integer | null,
        allowedIpRanges?: [string],
        defaultDisplayMode?: "SINGLE_PAGE" | "PAGINATED",
        questionsPerPage?: integer,
        totalsPoints?: number,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        course?: { id?: string<uuid>, code?: string, title?: string, description?: string | null },
        questions?: [Question],
        cutoffs?: [GradeCutoff],
        _count?: { questions?: integer, submissions?: integer, assignments?: integer }
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### DELETE `/api/exams/{examId}`

**ลบข้อสอบ**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |
| `force` | `query` | `"true"` \| `"false"` | — | `true` เพื่อลบแม้มีการส่งคำตอบแล้ว |

**Responses:**

- **`200`** — ลบสำเร็จ
  - Content-Type: `application/json`
  ```text
  { id?: string<uuid> }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/exams/{examId}/publish`

**เปิดให้สอบ (PUBLISHED)**

ต้องมีข้อคำถามอย่างน้อย 1 ข้อ และมอบหมายให้ห้องเรียนแล้วอย่างน้อย 1 ห้อง · ถ้ายังไม่ตั้งเกณฑ์ตัดเกรด ระบบใส่ A–F มาตรฐานให้

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง
- **Realtime Event:** `exam:published` → นักเรียนทุกคนในห้องที่ได้รับมอบหมาย (เฉพาะการเปิดสอบครั้งแรก)

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Responses:**

- **`200`** — เปิดสอบสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    exam: {
        id?: string<uuid>,
        title?: string,
        description?: string | null,
        status?: "DRAFT" | "PUBLISHED" | "CLOSED",
        courseId?: string<uuid> | null,
        teacherId?: string<uuid>,
        timeLimitMinutes?: integer | null,
        allowedIpRanges?: [string],
        defaultDisplayMode?: "SINGLE_PAGE" | "PAGINATED",
        questionsPerPage?: integer,
        totalsPoints?: number,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        course?: { id?: string<uuid>, code?: string, title?: string, description?: string | null },
        questions?: [Question],
        cutoffs?: [GradeCutoff],
        _count?: { questions?: integer, submissions?: integer, assignments?: integer }
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/exams/{examId}/close`

**ปิดการสอบ (CLOSED)**

ปิดรับการทำข้อสอบ · หากยังมีใบคำตอบที่ทำค้างอยู่ (`IN_PROGRESS`) ระบบจะปิดและส่งให้อัตโนมัติ (ตรวจปรนัยและแจ้งครู)

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง
- **Realtime Event:** `submission:submitted` → ครูเจ้าของข้อสอบ (สำหรับใบ `IN_PROGRESS` ที่ถูก auto-finalize)

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Responses:**

- **`200`** — ปิดสอบสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    exam: {
        id?: string<uuid>,
        title?: string,
        description?: string | null,
        status?: "DRAFT" | "PUBLISHED" | "CLOSED",
        courseId?: string<uuid> | null,
        teacherId?: string<uuid>,
        timeLimitMinutes?: integer | null,
        allowedIpRanges?: [string],
        defaultDisplayMode?: "SINGLE_PAGE" | "PAGINATED",
        questionsPerPage?: integer,
        totalsPoints?: number,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        course?: { id?: string<uuid>, code?: string, title?: string, description?: string | null },
        questions?: [Question],
        cutoffs?: [GradeCutoff],
        _count?: { questions?: integer, submissions?: integer, assignments?: integer }
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/exams/{examId}/questions`

**เพิ่มข้อคำถาม**

ทำได้เฉพาะชุดข้อสอบสถานะ `DRAFT` · ข้อปรนัยต้องมีตัวเลือก ≥ 2, ป้าย (label) ไม่ซ้ำกัน, และมีเฉลย (`isCorrect = true`) 1 ตัวเลือกเท่านั้น · คะแนนเต็มของข้อสอบจะถูกคำนวณใหม่ให้อัตโนมัติ

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `type` | [`QuestionType`](#schema-questiontype) | ✅ |  |
| `prompt` | string | ✅ | maxLen: 20000 |
| `points` | number | ✅ | มากกว่า 0 สูงสุด 1000 (ทศนิยมไม่เกิน 2 ตำแหน่ง) — max: 1000 |
| `order` | integer | — | min: 0 |
| `referenceText` | string \| null | — | maxLen: 20000 |
| `explanation` | string \| null | — | maxLen: 20000 |
| `choices` | array<[`ChoiceInput`](#schema-choiceinput)> | — | บังคับเมื่อ type = MULTIPLE_CHOICE (≥ 2 ตัวเลือก, label ไม่ซ้ำ, เฉลย 1 ตัว) — maxItems: 10 |

**Responses:**

- **`201`** — เพิ่มสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    question: {
        id?: string<uuid>,
        examId?: string<uuid>,
        type?: "MULTIPLE_CHOICE" | "SHORT_ANSWER" | "LONG_ANSWER",
        prompt?: string,
        points?: number,
        order?: integer,
        referenceText?: string | null,
        explanation?: string | null,
        choices?: [Choice]
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### PUT `/api/exams/{examId}/questions/order`

**จัดลำดับข้อคำถามใหม่**

ทำได้เฉพาะชุดข้อสอบสถานะ `DRAFT` และรหัสข้อ (`id`) ต้องไม่ซ้ำกัน

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `items` | array<object> | ✅ | minItems: 1, maxItems: 500 |

**Responses:**

- **`200`** — จัดลำดับสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    questions: [{ id?: string<uuid>, order?: integer }]
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/exams/{examId}/questions/import`

**นำเข้าข้อคำถามจากไฟล์ CSV / Excel (teacher)**

อัปโหลดแบบ `multipart/form-data` ฟิลด์ชื่อ `file` (`.csv` หรือ `.xlsx`, ไม่เกิน 5 MB) · โครงไฟล์เหมือนแม่แบบจาก `GET /api/exams/questions/import-template` (1 แถว = 1 ข้อ) · ตรวจทุกแถวก่อนแบบ all-or-nothing: ถ้ามีแถวผิดจะไม่นำเข้าสักข้อ แล้วคืน `error.details` เป็น `[{ row, message }]` ให้แก้ · ทำได้เฉพาะชุดข้อสอบสถานะ `DRAFT` · `?dryRun=true` = ตรวจและพรีวิวโดยไม่บันทึก (HTTP 200)

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `importLimiter` — 10 ครั้ง / 15 นาที ต่อ `user.id` + `globalApiLimiter`

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |
| `dryRun` | `query` | `"true"` \| `"false"` | — | `true` เพื่อตรวจไฟล์และพรีวิวโดยไม่บันทึก |

**Request Body** (`multipart/form-data`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `file` | string (binary) | ✅ | ไฟล์ .csv หรือ .xlsx (UTF-8 หรือ Excel ANSI/CP874 ก็ได้) |

**Responses:**

- **`200`** — ผลการตรวจ (dryRun)
  - Content-Type: `application/json`
  ```text
  {
    examId?: string<uuid>,
    dryRun: true,
    imported?: 0,
    wouldImport: integer,
    incomingPoints?: number,
    totalsPoints?: number,
    totalsPointsAfter?: number,
    preview?: [{
        index?: integer,
        type?: string,
        prompt?: string,
        points?: number,
        choices?: [{ label?: any, text?: any, isCorrect?: any }]
      }]
  }
  ```
- **`201`** — นำเข้าสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    examId: string<uuid>,
    dryRun?: false,
    imported: integer,
    incomingPoints: number,
    totalsPoints: number,
    questions?: [{
        id?: string<uuid>,
        type?: string,
        prompt?: string,
        points?: number,
        order?: integer
      }]
  }
  ```
- **`400`** — ไฟล์ไม่ถูกต้อง / มีแถวผิด (ดูรายละเอียดใน `error.details`) / ไม่ได้แนบไฟล์
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### PATCH `/api/exams/{examId}/questions/{questionId}`

**แก้ไขข้อคำถาม**

ทำได้เฉพาะชุดข้อสอบสถานะ `DRAFT` · ถ้าส่ง `choices` มาใหม่ ตัวเลือกเดิมทั้งหมดจะถูกแทนที่ (ถ้าเปลี่ยนประเภทออกจาก `MULTIPLE_CHOICE` ตัวเลือกเดิมจะถูกลบ)

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |
| `questionId` | `path` | string (uuid) | ✅ | รหัสข้อคำถาม |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `type` | [`QuestionType`](#schema-questiontype) | — |  |
| `prompt` | string | — | maxLen: 20000 |
| `points` | number | — | มากกว่า 0 สูงสุด 1000 (ทศนิยมไม่เกิน 2 ตำแหน่ง) — max: 1000 |
| `order` | integer | — | min: 0 |
| `referenceText` | string \| null | — | maxLen: 20000 |
| `explanation` | string \| null | — | maxLen: 20000 |
| `choices` | array<[`ChoiceInput`](#schema-choiceinput)> | — | ถ้าส่งมาจะแทนที่ตัวเลือกเดิมทั้งหมด — maxItems: 10 |

**Responses:**

- **`200`** — แก้ไขสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    question: {
        id?: string<uuid>,
        examId?: string<uuid>,
        type?: "MULTIPLE_CHOICE" | "SHORT_ANSWER" | "LONG_ANSWER",
        prompt?: string,
        points?: number,
        order?: integer,
        referenceText?: string | null,
        explanation?: string | null,
        choices?: [Choice]
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### DELETE `/api/exams/{examId}/questions/{questionId}`

**ลบข้อคำถาม**

ทำได้เฉพาะชุดข้อสอบสถานะ `DRAFT`

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |
| `questionId` | `path` | string (uuid) | ✅ | รหัสข้อคำถาม |

**Responses:**

- **`200`** — ลบสำเร็จ
  - Content-Type: `application/json`
  ```text
  { id?: string<uuid> }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/exams/{examId}/cutoffs`

**ดูเกณฑ์ตัดเกรดของข้อสอบ**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Responses:**

- **`200`** — เกณฑ์ตัดเกรด
  - Content-Type: `application/json`
  ```text
  { cutoffs: [GradeCutoff] }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### PUT `/api/exams/{examId}/cutoffs`

**กำหนดเกณฑ์ตัดเกรดใหม่ (แทนที่ทั้งหมด)**

เกรดต้องไม่ซ้ำกัน · เมื่อเกณฑ์เปลี่ยน ระบบจะคิดเกรดของใบที่ตรวจแล้วใหม่ให้ทั้งหมด

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง
- **Realtime Event:** `result:released` → นักเรียนเจ้าของใบ `RELEASED` ที่เกรดเปลี่ยนแปลง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `cutoffs` | array<object> | ✅ | minItems: 1, maxItems: 20 |

ตัวอย่าง Request:
```json
{
  "cutoffs": [
    {
      "grade": "A",
      "minPercent": 80
    },
    {
      "grade": "B",
      "minPercent": 70
    },
    {
      "grade": "F",
      "minPercent": 0
    }
  ]
}
```

**Responses:**

- **`200`** — บันทึกสำเร็จ
  - Content-Type: `application/json`
  ```text
  { cutoffs: [GradeCutoff] }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/exams/{examId}/assignments`

**มอบหมายข้อสอบให้ห้องเรียน**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง
- **Realtime Event:** `exam:published` → นักเรียนในห้องที่เพิ่งมอบหมาย (ถ้าข้อสอบเป็น `PUBLISHED` อยู่แล้ว)

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `classroomId` | string (uuid) | ✅ |  |
| `availableFrom` | string (date-time) \| null | — |  |
| `availableTo` | string (date-time) \| null | — |  |

**Responses:**

- **`201`** — มอบหมายสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    assignment: {
        id?: string<uuid>,
        examId?: string<uuid>,
        classroomId?: string<uuid>,
        availableFrom?: string<date-time> | null,
        availableTo?: string<date-time> | null,
        createdAt?: string<date-time>,
        classroom?: { id?: string<uuid>, name?: string, joinCode?: string }
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### PATCH `/api/exams/{examId}/assignments/{assignmentId}`

**แก้ไขช่วงเวลาเปิด-ปิดการทำข้อสอบของการมอบหมาย**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |
| `assignmentId` | `path` | string (uuid) | ✅ | รหัสการมอบหมาย |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `availableFrom` | string (date-time) \| null | — |  |
| `availableTo` | string (date-time) \| null | — |  |

**Responses:**

- **`200`** — แก้ไขสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    assignment: {
        id?: string<uuid>,
        examId?: string<uuid>,
        classroomId?: string<uuid>,
        availableFrom?: string<date-time> | null,
        availableTo?: string<date-time> | null,
        createdAt?: string<date-time>,
        classroom?: { id?: string<uuid>, name?: string, joinCode?: string }
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### DELETE `/api/exams/{examId}/assignments/{assignmentId}`

**ยกเลิกการมอบหมาย**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |
| `assignmentId` | `path` | string (uuid) | ✅ | รหัสการมอบหมาย |

**Responses:**

- **`200`** — ยกเลิกสำเร็จ
  - Content-Type: `application/json`
  ```text
  { id?: string<uuid> }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

## 10. Grading (8)

ตรวจอัตนัย + ปล่อยผลสอบ (ครู)

### GET `/api/grading/exams/{examId}/submissions`

**รายการส่งข้อสอบของทั้งชุด**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |
| `status` | `query` | `"IN_PROGRESS"` \| `"SUBMITTED"` \| `"GRADED"` \| `"RELEASED"` | — |  |
| `classroomId` | `query` | string (uuid) | — | กรองเฉพาะนักเรียนที่อยู่ในห้องเรียนนี้ |
| `q` | `query` | string | — | ค้นหาจากชื่อ อีเมล หรือรหัสนักเรียน |
| `page` | `query` | integer | — | ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, default: `1` |
| `limit` | `query` | integer | — | จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, max: 100, default: `20` |

**Responses:**

- **`200`** — รายการการส่งข้อสอบ (มี `pagination` เมื่อส่ง ?page/?limit)
  - Content-Type: `application/json`
  ```text
  {
    submissions: [{
          id?: string<uuid>,
          examId?: string<uuid>,
          studentId?: string<uuid>,
          status?: "IN_PROGRESS" | "SUBMITTED" | "GRADED" | "RELEASED",
          displayMode?: "SINGLE_PAGE" | "PAGINATED",
          startedAt?: string<date-time>,
          expiresAt?: string<date-time> | null,
          submittedAt?: string<date-time> | null,
          gradedAt?: string<date-time> | null,
          releasedAt?: string<date-time> | null,
          autoScore?: number,
          manualScore?: number,
          totalScore?: number,
          percent?: number,
          grade?: string | null,
          answers?: [any],
          needsGrading?: boolean,
          ungradedCount?: integer,
          student?: StudentBrief
        }],
    pagination?: {
        page: integer,
        limit: integer,
        total: integer,
        totalPages: integer,
        hasNext: boolean,
        hasPrev: boolean
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/grading/exams/{examId}/release`

**ปล่อยผลทั้งชุดข้อสอบ**

ปล่อยเฉพาะใบที่ตรวจครบทุกข้อแล้ว · ใบที่ยังตรวจไม่ครบจะถูกข้าม

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง
- **Realtime Event:** `result:released` → นักเรียนทุกคนที่ถูกปล่อยผลในรอบนี้

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Responses:**

- **`200`** — ผลการปล่อย
  - Content-Type: `application/json`
  ```text
  { released: integer, skipped: integer, message?: string }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/grading/exams/{examId}/finalize-expired`

**ปิดและส่งใบคำตอบที่หมดเวลาทำแล้ว**

ค้นหาใบคำตอบสถานะ `IN_PROGRESS` ที่หมดเวลา (`expiresAt <= now`) ของข้อสอบชุดนี้ แล้วปิดส่ง + ตรวจปรนัยอัตโนมัติ (ไม่แตะใบที่ยังไม่หมดเวลาหรือไม่ได้จำกัดเวลา)

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง
- **Realtime Event:** `submission:submitted` → ครูเจ้าของข้อสอบ (สำหรับแต่ละใบที่ถูกปิดส่ง)

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Responses:**

- **`200`** — ผลการปิดใบคำตอบที่หมดเวลา
  - Content-Type: `application/json`
  ```text
  { finalized: integer, submissionIds: [string<uuid>] }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/grading/exams/{examId}/stats`

**สถิติภาพรวมของข้อสอบ (สำหรับ dashboard)**

คะแนนนับเฉพาะใบที่ตรวจครบ (GRADED/RELEASED) · `needsGrading` = ยังมีข้อที่ไม่ถูกตรวจ · `pendingRelease` = ตรวจครบแล้วรอปล่อยผล

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |
| `classroomId` | `query` | string (uuid) | — | กรองเฉพาะนักเรียนที่อยู่ในห้องเรียนนี้ |
| `q` | `query` | string | — | ค้นหาจากชื่อ อีเมล หรือรหัสนักเรียน |

**Responses:**

- **`200`** — สถิติของข้อสอบ
  - Content-Type: `application/json`
  ```text
  {
    stats: {
        exam?: {
          id?: string<uuid>,
          title?: string,
          status?: "DRAFT" | "PUBLISHED" | "CLOSED",
          totalsPoints?: number
        },
        summary?: {
          submissions?: integer,
          inProgress?: integer,
          submitted?: integer,
          graded?: integer,
          released?: integer,
          needsGrading?: integer,
          pendingRelease?: integer
        },
        scores?: {
          scoredCount?: integer,
          averageTotal?: number,
          averagePercent?: number,
          highest?: number,
          lowest?: number
        },
        gradeDistribution?: [{ grade?: any, minPercent?: any, count?: any }],
        questions?: [{
            questionId?: any,
            order?: any,
            type?: any,
            prompt?: any,
            points?: any,
            answeredCount?: any,
            gradedCount?: any,
            correctCount?: any,
            correctRate?: any,
            averageAwardedPoints?: any
          }]
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/grading/exams/{examId}/export`

**ส่งออกผลคะแนนทั้งชุดเป็น CSV**

ตอบกลับเป็น `text/csv` (UTF-8 มี BOM เปิดใน Excel ได้ทันที) · รองรับ `?status=`, `?classroomId=`, `?q=`

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `heavyActionLimiter` — 30 ครั้ง / 15 นาที ต่อ `user.id` + `globalApiLimiter`

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |
| `status` | `query` | [`SubmissionStatus`](#schema-submissionstatus) | — |  |
| `classroomId` | `query` | string (uuid) | — |  |
| `q` | `query` | string | — |  |

**Responses:**

- **`200`** — ไฟล์ CSV ของผลคะแนน (Content-Disposition: attachment)
  - Content-Type: `text/csv`
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`429`** — เรียกบ่อยเกินกำหนด (rate limit)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/grading/submissions/{submissionId}`

**รายละเอียดคำตอบทุกข้อ (สำหรับครูตรวจ)**

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `submissionId` | `path` | string (uuid) | ✅ | รหัสการส่งข้อสอบ |

**Responses:**

- **`200`** — รายละเอียดการส่งข้อสอบ
  - Content-Type: `application/json`
  ```text
  {
    submission: {
        id?: string<uuid>,
        examId?: string<uuid>,
        studentId?: string<uuid>,
        status?: "IN_PROGRESS" | "SUBMITTED" | "GRADED" | "RELEASED",
        displayMode?: "SINGLE_PAGE" | "PAGINATED",
        startedAt?: string<date-time>,
        expiresAt?: string<date-time> | null,
        submittedAt?: string<date-time> | null,
        gradedAt?: string<date-time> | null,
        releasedAt?: string<date-time> | null,
        autoScore?: number,
        manualScore?: number,
        totalScore?: number,
        percent?: number,
        grade?: string | null,
        answers?: [GradingAnswer],
        student?: StudentBrief,
        exam?: { id?: string<uuid>, title?: string, totalsPoints?: number },
        ungradedCount?: integer
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### PATCH `/api/grading/answers/{answerId}`

**ตรวจอัตนัย 1 ข้อ (ถูก/ไม่ถูก + หมายเหตุ)**

ใช้กับข้ออัตนัยเท่านั้น (ปรนัยตรวจอัตโนมัติแล้ว → `400`) · ให้คะแนนเกินคะแนนเต็มไม่ได้ → `400` · ตรวจครบจะเปลี่ยนสถานะเป็น `GRADED` และคิดเกรดทันที

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง
- **Realtime Event:** `submission:graded` → ครูเจ้าของข้อสอบ (และ `result:released` → นักเรียน หากใบนี้ปล่อยผลไปแล้ว)

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `answerId` | `path` | string (uuid) | ✅ | รหัสคำตอบ |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `isCorrect` | boolean | ✅ | true = ถูก, false = ไม่ถูก |
| `awardedPoints` | number | — | ไม่ส่ง = เต็มเมื่อถูก / 0 เมื่อผิด — min: 0 |
| `graderComment` | string \| null | — | อธิบายว่าผิดหรือถูกเพราะอะไร — maxLen: 2000 |

ตัวอย่าง Request:
```json
{
  "isCorrect": false,
  "awardedPoints": 1,
  "graderComment": "ขั้นตอนถูกแต่คำนวณตอนท้ายคลาดเคลื่อน"
}
```

**Responses:**

- **`200`** — ตรวจสำเร็จ คืนใบตอบที่อัปเดตแล้ว
  - Content-Type: `application/json`
  ```text
  {
    submission: {
        id?: string<uuid>,
        examId?: string<uuid>,
        studentId?: string<uuid>,
        status?: "IN_PROGRESS" | "SUBMITTED" | "GRADED" | "RELEASED",
        displayMode?: "SINGLE_PAGE" | "PAGINATED",
        startedAt?: string<date-time>,
        expiresAt?: string<date-time> | null,
        submittedAt?: string<date-time> | null,
        gradedAt?: string<date-time> | null,
        releasedAt?: string<date-time> | null,
        autoScore?: number,
        manualScore?: number,
        totalScore?: number,
        percent?: number,
        grade?: string | null,
        answers?: [GradingAnswer],
        student?: StudentBrief,
        exam?: { id?: string<uuid>, title?: string, totalsPoints?: number },
        ungradedCount?: integer
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/grading/submissions/{submissionId}/release`

**ปุ่ม "ส่งผลไปให้นักเรียน" (รายคน)**

ต้องตรวจครบทุกข้อก่อน ถ้ายังเหลือจะได้ `422` (เรียกซ้ำเมื่อ RELEASED แล้วจะคืนข้อมูลเดิมโดยไม่แก้ releasedAt)

- **Auth / สิทธิ์:** Bearer (`TEACHER` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง
- **Realtime Event:** `result:released` → นักเรียนเจ้าของใบสอบ (ถ้ายังไม่เคยปล่อยมาก่อน)

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `submissionId` | `path` | string (uuid) | ✅ | รหัสการส่งข้อสอบ |

**Responses:**

- **`200`** — ปล่อยผลสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    submission: {
        id?: string<uuid>,
        examId?: string<uuid>,
        studentId?: string<uuid>,
        status?: "IN_PROGRESS" | "SUBMITTED" | "GRADED" | "RELEASED",
        displayMode?: "SINGLE_PAGE" | "PAGINATED",
        startedAt?: string<date-time>,
        expiresAt?: string<date-time> | null,
        submittedAt?: string<date-time> | null,
        gradedAt?: string<date-time> | null,
        releasedAt?: string<date-time> | null,
        autoScore?: number,
        manualScore?: number,
        totalScore?: number,
        percent?: number,
        grade?: string | null,
        answers?: [Answer]
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`422`** — ข้อมูลถูกต้องแต่ยังประมวลผลไม่ได้ (เช่น ตรวจไม่ครบ)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

## 11. Student — My (9)

ฝั่งนักเรียน: ข้อสอบที่ได้รับ / ทำข้อสอบ / ผลสอบ

### GET `/api/my/classrooms`

**ห้องเรียนที่นักเรียนคนนี้อยู่ (student)**

- **Auth / สิทธิ์:** Bearer (`STUDENT` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `page` | `query` | integer | — | ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, default: `1` |
| `limit` | `query` | integer | — | จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, max: 100, default: `20` |

**Responses:**

- **`200`** — รายการห้องเรียน (มี `pagination` เมื่อส่ง ?page/?limit)
  - Content-Type: `application/json`
  ```text
  {
    classrooms: [StudentClassroom],
    pagination?: {
        page: integer,
        limit: integer,
        total: integer,
        totalPages: integer,
        hasNext: boolean,
        hasPrev: boolean
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/my/exams`

**ข้อสอบที่ได้รับมอบหมาย (student)**

โชว์คะแนน/เกรดของตัวเองเฉพาะเมื่อ `mySubmission.status = RELEASED`

- **Auth / สิทธิ์:** Bearer (`STUDENT` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `page` | `query` | integer | — | ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, default: `1` |
| `limit` | `query` | integer | — | จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, max: 100, default: `20` |

**Responses:**

- **`200`** — รายการข้อสอบ (มี `pagination` เมื่อส่ง ?page/?limit)
  - Content-Type: `application/json`
  ```text
  {
    exams: [StudentExamListItem],
    pagination?: {
        page: integer,
        limit: integer,
        total: integer,
        totalPages: integer,
        hasNext: boolean,
        hasPrev: boolean
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/my/exams/{examId}`

**รายละเอียดข้อสอบสำหรับนักเรียน (ไม่มีเฉลย)**

ตัด `isCorrect` / `explanation` / `referenceText` / `points` ออกทั้งหมด · จะคืนรายการ `questions` เฉพาะเมื่อนักเรียนเริ่มทำ (`POST /submissions`) และใบตอบยังเป็น `IN_PROGRESS` (และยังไม่หมดเวลา) เท่านั้น — ก่อนเริ่มทำจะคืน `questions: []` พร้อม `questionsCount` · `mySubmission` ไม่มีคะแนน/เกรดจนกว่าจะ `RELEASED` · ถ้าข้อสอบตั้ง `allowedIpRanges` ไว้และ IP ผู้เรียกไม่อยู่ในรายการ จะได้ `403`

- **Auth / สิทธิ์:** Bearer (`STUDENT` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Responses:**

- **`200`** — กระดาษข้อสอบ
  - Content-Type: `application/json`
  ```text
  {
    exam: {
        id?: string<uuid>,
        title?: string,
        description?: string | null,
        status?: "DRAFT" | "PUBLISHED" | "CLOSED",
        timeLimitMinutes?: integer | null,
        defaultDisplayMode?: "SINGLE_PAGE" | "PAGINATED",
        questionsPerPage?: integer,
        totalsPoints?: number,
        questionsCount?: integer,
        serverTime?: string<date-time>,
        questions?: [{
            id?: any,
            type?: any,
            prompt?: any,
            order?: any,
            choices?: any,
            myAnswer?: any
          }],
        mySubmission?: {
          id?: string<uuid>,
          examId?: string<uuid>,
          studentId?: string<uuid>,
          status?: "IN_PROGRESS" | "SUBMITTED" | "GRADED" | "RELEASED",
          displayMode?: "SINGLE_PAGE" | "PAGINATED",
          startedAt?: string<date-time>,
          expiresAt?: string<date-time> | null,
          submittedAt?: string<date-time> | null,
          createdAt?: string<date-time>,
          updatedAt?: string<date-time>,
          answers?: [any],
          autoScore?: number,
          manualScore?: number,
          totalScore?: number,
          percent?: number,
          grade?: string | null,
          gradedAt?: string<date-time> | null,
          releasedAt?: string<date-time> | null
        }
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/my/exams/{examId}/submissions`

**เริ่มทำข้อสอบ (หรือทำใบเดิมต่อ)**

ถ้าเคยเริ่มไว้และยังไม่ส่ง จะคืนใบเดิม · กำหนด `expiresAt` จาก `timeLimitMinutes` ของข้อสอบ (และไม่เกิน `availableTo`) · ถ้า IP ผู้เรียกไม่อยู่ใน `allowedIpRanges` ของข้อสอบ จะได้ `403`

- **Auth / สิทธิ์:** Bearer (`STUDENT` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `path` | string (uuid) | ✅ | รหัสข้อสอบ |

**Request Body** (`application/json`):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `displayMode` | [`DisplayMode`](#schema-displaymode) | — |  |

**Responses:**

- **`201`** — เริ่มทำสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    submission: {
        id?: string<uuid>,
        examId?: string<uuid>,
        studentId?: string<uuid>,
        status?: "IN_PROGRESS" | "SUBMITTED" | "GRADED" | "RELEASED",
        displayMode?: "SINGLE_PAGE" | "PAGINATED",
        startedAt?: string<date-time>,
        expiresAt?: string<date-time> | null,
        submittedAt?: string<date-time> | null,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        answers?: [StudentAnswer],
        autoScore?: number,
        manualScore?: number,
        totalScore?: number,
        percent?: number,
        grade?: string | null,
        gradedAt?: string<date-time> | null,
        releasedAt?: string<date-time> | null
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/my/submissions/{submissionId}`

**สถานะการทำข้อสอบของตัวเอง (ไม่มีเฉลย/คะแนน)**

คะแนน/เกรดจะถูกตัดออกจนกว่าครูจะปล่อยผล (`RELEASED`)

- **Auth / สิทธิ์:** Bearer (`STUDENT` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `submissionId` | `path` | string (uuid) | ✅ | รหัสการส่งข้อสอบ |

**Responses:**

- **`200`** — สถานะใบตอบ
  - Content-Type: `application/json`
  ```text
  {
    submission: {
        id?: string<uuid>,
        examId?: string<uuid>,
        studentId?: string<uuid>,
        status?: "IN_PROGRESS" | "SUBMITTED" | "GRADED" | "RELEASED",
        displayMode?: "SINGLE_PAGE" | "PAGINATED",
        startedAt?: string<date-time>,
        expiresAt?: string<date-time> | null,
        submittedAt?: string<date-time> | null,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        answers?: [StudentAnswer],
        autoScore?: number,
        manualScore?: number,
        totalScore?: number,
        percent?: number,
        grade?: string | null,
        gradedAt?: string<date-time> | null,
        releasedAt?: string<date-time> | null
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### PUT `/api/my/submissions/{submissionId}/answers`

**บันทึกคำตอบแบบ bulk**

เรียกซ้ำได้เรื่อย ๆ ระหว่างทำ · ข้อปรนัยส่ง `choiceId` · ข้ออัตนัยส่ง `textAnswer`

- **Auth / สิทธิ์:** Bearer (`STUDENT` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `submissionId` | `path` | string (uuid) | ✅ | รหัสการส่งข้อสอบ |

**Request Body** (`application/json`, จำเป็น):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `answers` | array<object> | ✅ | minItems: 1, maxItems: 200 |

**Responses:**

- **`200`** — บันทึกสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    savedCount: integer,
    answers?: [{ questionId?: string<uuid>, choiceId?: string | null, textAnswer?: string | null }]
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### POST `/api/my/submissions/{submissionId}/submit`

**ส่งข้อสอบ**

ปรนัยตรวจอัตโนมัติทันที แต่ **ยังไม่คืนคะแนน/เกรด** จนกว่าครูจะปล่อยผล (`RELEASED`) · สถานะเป็น `SUBMITTED` ("ส่งแล้ว รอตรวจ") · ส่งซ้ำจะได้ `409` · ตรวจ `allowedIpRanges` ด้วยหากข้อสอบตั้งไว้

- **Auth / สิทธิ์:** Bearer (`STUDENT` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง
- **Realtime Event:** `submission:submitted` → ครูเจ้าของข้อสอบ

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `submissionId` | `path` | string (uuid) | ✅ | รหัสการส่งข้อสอบ |

**Request Body** (`application/json`):

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `displayMode` | [`DisplayMode`](#schema-displaymode) | — |  |

**Responses:**

- **`200`** — ส่งสำเร็จ
  - Content-Type: `application/json`
  ```text
  {
    submission: {
        id?: string<uuid>,
        examId?: string<uuid>,
        studentId?: string<uuid>,
        status?: "IN_PROGRESS" | "SUBMITTED" | "GRADED" | "RELEASED",
        displayMode?: "SINGLE_PAGE" | "PAGINATED",
        startedAt?: string<date-time>,
        expiresAt?: string<date-time> | null,
        submittedAt?: string<date-time> | null,
        createdAt?: string<date-time>,
        updatedAt?: string<date-time>,
        answers?: [StudentAnswer],
        autoScore?: number,
        manualScore?: number,
        totalScore?: number,
        percent?: number,
        grade?: string | null,
        gradedAt?: string<date-time> | null,
        releasedAt?: string<date-time> | null
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`409`** — ข้อมูลขัดแย้ง/ซ้ำกับที่มีอยู่
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/my/results`

**รายการผลสอบของตัวเอง**

ยังไม่ปล่อยผล → ไม่มีฟิลด์คะแนน/เกรด และ `pendingTeacherAction = true`

- **Auth / สิทธิ์:** Bearer (`STUDENT` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `examId` | `query` | string (uuid) | — |  |
| `page` | `query` | integer | — | ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, default: `1` |
| `limit` | `query` | integer | — | จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า) — min: 1, max: 100, default: `20` |

**Responses:**

- **`200`** — รายการผลสอบ (มี `pagination` เมื่อส่ง ?page/?limit)
  - Content-Type: `application/json`
  ```text
  {
    results: [StudentResultListItem],
    pagination?: {
        page: integer,
        limit: integer,
        total: integer,
        totalPages: integer,
        hasNext: boolean,
        hasPrev: boolean
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

### GET `/api/my/results/{submissionId}`

**ผลสอบ + เฉลย + หมายเหตุครู**

**ต้องเป็น `RELEASED` เท่านั้น** ไม่งั้นได้ `403` · เห็นเฉพาะผลของตัวเอง

- **Auth / สิทธิ์:** Bearer (`STUDENT` | `ADMIN`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Parameters:**

| ชื่อ | ตำแหน่ง | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :---: | :--- | :---: | :--- |
| `submissionId` | `path` | string (uuid) | ✅ | รหัสการส่งข้อสอบ |

**Responses:**

- **`200`** — ผลสอบฉบับเต็ม
  - Content-Type: `application/json`
  ```text
  {
    result: {
        submissionId?: string<uuid>,
        exam?: { id?: string<uuid>, title?: string, totalsPoints?: number, cutoffs?: [any] },
        status?: "IN_PROGRESS" | "SUBMITTED" | "GRADED" | "RELEASED",
        submittedAt?: string<date-time> | null,
        releasedAt?: string<date-time> | null,
        summary?: {
          autoScore?: number,
          manualScore?: number,
          totalScore?: number,
          percent?: number,
          grade?: string | null
        },
        questions?: [StudentResultQuestion]
      }
  }
  ```
- **`400`** — คำขอไม่ถูกต้อง (validation ล้มเหลว)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`401`** — ไม่ได้เข้าสู่ระบบ / token ไม่ถูกต้องหรือหมดอายุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`403`** — ไม่มีสิทธิ์ (บทบาทไม่ตรง หรือไม่ใช่เจ้าของข้อมูล)
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`404`** — ไม่พบข้อมูลที่ระบุ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)
- **`500`** — ข้อผิดพลาดภายในระบบ
  - Content-Type: `application/json` — Schema: [`Error`](#schema-error)

---

## 12. System (4)

health check + เอกสาร API

### GET `/health`

**ตรวจสอบสถานะเซิร์ฟเวอร์และฐานข้อมูล**

- **Auth / สิทธิ์:** Public (ไม่ผ่าน `globalApiLimiter`)
- **Rate Limit:** ไม่มี (`globalApiLimiter` ครอบเฉพาะ `/api`)

**Responses:**

- **`200`** — เซิร์ฟเวอร์และฐานข้อมูลทำงานปกติ
  - Content-Type: `application/json`
  ```text
  { status?: string, database?: "ok" | "error", uptime?: number, timestamp?: string<date-time> }
  ```
- **`503`** — เชื่อมต่อฐานข้อมูลไม่สำเร็จ (degraded)
  - Content-Type: `application/json`
  ```text
  { status?: string, database?: "ok" | "error", uptime?: number, timestamp?: string<date-time> }
  ```

---

### GET `/api`

**รายการ endpoint ทั้งหมด**

- **Auth / สิทธิ์:** Public
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Responses:**

- **`200`** — แผนที่ endpoint
  - Content-Type: `application/json`
  ```text
  object
  ```

---

### GET `/api/docs/openapi.json`

**OpenAPI spec (JSON)**

- **Auth / สิทธิ์:** Public (เปิดเมื่อ `DOCS_ENABLED=true` หรือไม่ใช่ `production`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Responses:**

- **`200`** — OpenAPI 3.0 document
  - Content-Type: `application/json`
  ```text
  object
  ```

---

### GET `/api/docs`

**Swagger UI (Interactive API Docs)**

หน้าเว็บทดลองยิง API แบบโต้ตอบ · เปิดเป็นค่าเริ่มต้นใน `development` / `test` และปิดอัตโนมัติใน `production` (ควบคุมด้วย env `DOCS_ENABLED=true|false`)

- **Auth / สิทธิ์:** Public (เปิดเมื่อ `DOCS_ENABLED=true` หรือไม่ใช่ `production`)
- **Rate Limit:** `globalApiLimiter` — 600 ครั้ง / 15 นาที ต่อ verified access token `sub` หรือ IP จริง

**Responses:**

- **`200`** — หน้า HTML ของ Swagger UI
  - Content-Type: `text/html`

---

## 13. Data Schemas & Enums

### Schema: `Role`

Enum: `TEACHER` \| `STUDENT` \| `ADMIN`

### Schema: `ExamStatus`

Enum: `DRAFT` \| `PUBLISHED` \| `CLOSED`

### Schema: `QuestionType`

Enum: `MULTIPLE_CHOICE` \| `SHORT_ANSWER` \| `LONG_ANSWER`

### Schema: `DisplayMode`

Enum: `SINGLE_PAGE` \| `PAGINATED`

### Schema: `SubmissionStatus`

Enum: `IN_PROGRESS` \| `SUBMITTED` \| `GRADED` \| `RELEASED`

### Schema: `Pagination`

meta การแบ่งหน้า — ปรากฏเฉพาะเมื่อส่ง `?page` หรือ `?limit` มาเท่านั้น (ไม่ส่ง = ได้ทั้งหมด ไม่มี field นี้)

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `page` | integer | ✅ | ตัวอย่าง: `1` |
| `limit` | integer | ✅ | ตัวอย่าง: `20` |
| `total` | integer | ✅ | จำนวนทั้งหมดที่ตรงเงื่อนไข (ไม่ใช่แค่ในหน้านี้) — ตัวอย่าง: `42` |
| `totalPages` | integer | ✅ | ตัวอย่าง: `3` |
| `hasNext` | boolean | ✅ | ตัวอย่าง: `true` |
| `hasPrev` | boolean | ✅ | ตัวอย่าง: `false` |

### Schema: `Error`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `error` | object | ✅ |  |

### Schema: `User`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `email` | string (email) | — |  |
| `fullName` | string | — |  |
| `role` | [`Role`](#schema-role) | — |  |
| `studentCode` | string \| null | — |  |
| `isActive` | boolean | — |  |
| `createdAt` | string (date-time) | — |  |
| `updatedAt` | string (date-time) | — |  |

### Schema: `AuthResponse`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `user` | [`User`](#schema-user) | ✅ |  |
| `accessToken` | string | ✅ | แนบเป็น `Authorization: Bearer ...` |
| `refreshToken` | string | ✅ | ใช้ต่ออายุที่ `POST /api/auth/refresh` |
| `expiresAt` | string (date-time) | — | เวลาหมดอายุของ refresh token |

### Schema: `TeacherRegisterInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `email` | string (email) | ✅ | maxLen: 255 |
| `password` | string | ✅ | minLen: 8, maxLen: 72 |
| `fullName` | string | ✅ | maxLen: 200 |
| `inviteCode` | string | — | รหัสเชิญสำหรับสมัครครู (จำเป็นใน production เมื่อเปิดรับสมัครครู) — minLen: 1, maxLen: 200 |

### Schema: `StudentRegisterInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `email` | string (email) | ✅ | maxLen: 255 |
| `password` | string | ✅ | minLen: 8, maxLen: 72 |
| `fullName` | string | ✅ | maxLen: 200 |
| `studentCode` | string | — | รหัสนักเรียน (ไม่บังคับ, ต้องไม่ซ้ำ) — maxLen: 50 |
| `joinCode` | string | — | รหัสห้องเรียนเพื่อเข้าห้องทันที — minLen: 4, maxLen: 20 |

### Schema: `LoginInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `email` | string (email) | ✅ |  |
| `password` | string | ✅ | maxLen: 128 |
| `role` | `"TEACHER"` \| `"STUDENT"` | ✅ |  |

### Schema: `RefreshInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `refreshToken` | string | ✅ |  |

### Schema: `ChangePasswordInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `currentPassword` | string | ✅ | รหัสผ่านที่ใช้อยู่ตอนนี้ — maxLen: 72 |
| `newPassword` | string | ✅ | รหัสผ่านใหม่ (ต้องไม่ซ้ำกับรหัสผ่านปัจจุบัน) — minLen: 8, maxLen: 72 |

### Schema: `Course`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `code` | string | — | ตัวอย่าง: `MATH-M4` |
| `title` | string | — |  |
| `description` | string \| null | — |  |
| `teacherId` | string (uuid) | — |  |
| `createdAt` | string (date-time) | — |  |
| `updatedAt` | string (date-time) | — |  |
| `_count` | object \| null | — |  |
| `classrooms` | array<[`Classroom`](#schema-classroom)> | — | มีเฉพาะในรายละเอียดรายวิชา |

### Schema: `CourseInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `code` | string | ✅ | maxLen: 50, ตัวอย่าง: `MATH-M4` |
| `title` | string | ✅ | maxLen: 200 |
| `description` | string \| null | — | maxLen: 2000 |

### Schema: `CoursePatchInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `code` | string | — | maxLen: 50, ตัวอย่าง: `MATH-M4` |
| `title` | string | — | maxLen: 200 |
| `description` | string \| null | — | maxLen: 2000 |

### Schema: `Classroom`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `name` | string | — | ตัวอย่าง: `ม.4/1 ห้อง 2` |
| `joinCode` | string | — | ตัวอย่าง: `MATH41` |
| `courseId` | string (uuid) \| null | — |  |
| `teacherId` | string (uuid) | — |  |
| `createdAt` | string (date-time) | — |  |
| `updatedAt` | string (date-time) | — |  |
| `course` | object \| null | — |  |
| `_count` | object \| null | — |  |

### Schema: `StudentClassroom`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `name` | string | — | ตัวอย่าง: `ม.4/1 ห้อง 2` |
| `joinCode` | string | — | ตัวอย่าง: `MATH41` |
| `courseId` | string (uuid) \| null | — |  |
| `teacherId` | string (uuid) | — |  |
| `createdAt` | string (date-time) | — |  |
| `updatedAt` | string (date-time) | — |  |
| `enrolledAt` | string (date-time) | — |  |
| `course` | object \| null | — |  |
| `teacher` | object | — |  |

### Schema: `ClassroomExamAssignment`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `examId` | string (uuid) | — |  |
| `classroomId` | string (uuid) | — |  |
| `availableFrom` | string (date-time) \| null | — |  |
| `availableTo` | string (date-time) \| null | — |  |
| `createdAt` | string (date-time) | — |  |
| `exam` | object | — |  |

### Schema: `ClassroomDetail`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `name` | string | — | ตัวอย่าง: `ม.4/1 ห้อง 2` |
| `joinCode` | string | — | ตัวอย่าง: `MATH41` |
| `courseId` | string (uuid) \| null | — |  |
| `teacherId` | string (uuid) | — |  |
| `createdAt` | string (date-time) | — |  |
| `updatedAt` | string (date-time) | — |  |
| `course` | object \| null | — |  |
| `_count` | object \| null | — |  |
| `students` | array<[`StudentInClassroom`](#schema-studentinclassroom)> | — |  |
| `studentsCount` | integer | — | จำนวนนักเรียนทั้งหมดในห้อง (รายการ students จำกัดสูงสุด 500 คน หากเกินให้ใช้ GET /api/classrooms/{classroomId}/students แบบแบ่งหน้า) |
| `examAssignments` | array<[`ClassroomExamAssignment`](#schema-classroomexamassignment)> | — |  |

### Schema: `CourseBrief`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `code` | string | — |  |
| `title` | string | — |  |
| `description` | string \| null | — |  |

### Schema: `ClassroomInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `name` | string | ✅ | maxLen: 200, ตัวอย่าง: `ม.4/1` |
| `courseId` | string (uuid) \| null | — | ไม่บังคับ — ห้องเรียนไม่จำเป็นต้องผูกกับรายวิชา |

### Schema: `StudentInClassroom`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `email` | string (email) | — |  |
| `fullName` | string | — |  |
| `role` | [`Role`](#schema-role) | — |  |
| `studentCode` | string \| null | — |  |
| `isActive` | boolean | — |  |
| `createdAt` | string (date-time) | — |  |
| `updatedAt` | string (date-time) | — |  |
| `enrolledAt` | string (date-time) | — |  |

### Schema: `TeacherStudent`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `email` | string (email) | — |  |
| `fullName` | string | — |  |
| `role` | [`Role`](#schema-role) | — |  |
| `studentCode` | string \| null | — |  |
| `isActive` | boolean | — |  |
| `createdAt` | string (date-time) | — |  |
| `updatedAt` | string (date-time) | — |  |
| `classrooms` | array<object> | — |  |

### Schema: `AddStudentInput`

ต้องระบุอย่างน้อย 1 อย่าง: `studentId`, `email` หรือ `studentCode` · ถ้ายังไม่มีบัญชี ต้องมี `email` + `fullName`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `studentId` | string (uuid) | — |  |
| `email` | string (email) | — |  |
| `studentCode` | string | — | maxLen: 50 |
| `fullName` | string | — | maxLen: 200 |
| `password` | string | — | ไม่ส่ง = ระบบสุ่มให้ (ห้ามซ้ำกับ studentCode) — minLen: 8, maxLen: 72 |

### Schema: `CreateStudentInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `email` | string (email) | ✅ | maxLen: 255 |
| `fullName` | string | ✅ | maxLen: 200 |
| `studentCode` | string | — | maxLen: 50 |
| `password` | string | — | minLen: 8, maxLen: 72 |
| `classroomId` | string (uuid) | — | แนบเพื่อเข้าห้องทันที |

### Schema: `UpdateStudentInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `fullName` | string | — | maxLen: 200 |
| `email` | string (email) | — | maxLen: 255 |
| `studentCode` | string \| null | — | maxLen: 50 |
| `isActive` | boolean | — |  |

### Schema: `Choice`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `questionId` | string (uuid) | — |  |
| `label` | string | — | ตัวอย่าง: `A` |
| `text` | string | — |  |
| `isCorrect` | boolean | — | เฉลย — ไม่ส่งให้ฝั่งนักเรียนระหว่างสอบ |
| `order` | integer | — |  |

### Schema: `ChoiceInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `label` | string | ✅ | maxLen: 10, ตัวอย่าง: `A` |
| `text` | string | ✅ | maxLen: 2000 |
| `isCorrect` | boolean | — | default: `false` |
| `order` | integer | — | min: 0 |

### Schema: `Question`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `examId` | string (uuid) | — |  |
| `type` | [`QuestionType`](#schema-questiontype) | — |  |
| `prompt` | string | — |  |
| `points` | number | — | ตัวอย่าง: `2` |
| `order` | integer | — |  |
| `referenceText` | string \| null | — | แนวคำตอบของครู (อัตนัย) |
| `explanation` | string \| null | — | คำอธิบายเฉลย — แสดงหลังปล่อยผล |
| `choices` | array<[`Choice`](#schema-choice)> | — |  |

### Schema: `QuestionInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `type` | [`QuestionType`](#schema-questiontype) | ✅ |  |
| `prompt` | string | ✅ | maxLen: 20000 |
| `points` | number | ✅ | มากกว่า 0 สูงสุด 1000 (ทศนิยมไม่เกิน 2 ตำแหน่ง) — max: 1000 |
| `order` | integer | — | min: 0 |
| `referenceText` | string \| null | — | maxLen: 20000 |
| `explanation` | string \| null | — | maxLen: 20000 |
| `choices` | array<[`ChoiceInput`](#schema-choiceinput)> | — | บังคับเมื่อ type = MULTIPLE_CHOICE (≥ 2 ตัวเลือก, label ไม่ซ้ำ, เฉลย 1 ตัว) — maxItems: 10 |

### Schema: `QuestionPatchInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `type` | [`QuestionType`](#schema-questiontype) | — |  |
| `prompt` | string | — | maxLen: 20000 |
| `points` | number | — | มากกว่า 0 สูงสุด 1000 (ทศนิยมไม่เกิน 2 ตำแหน่ง) — max: 1000 |
| `order` | integer | — | min: 0 |
| `referenceText` | string \| null | — | maxLen: 20000 |
| `explanation` | string \| null | — | maxLen: 20000 |
| `choices` | array<[`ChoiceInput`](#schema-choiceinput)> | — | ถ้าส่งมาจะแทนที่ตัวเลือกเดิมทั้งหมด — maxItems: 10 |

### Schema: `GradeCutoffRule`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `grade` | string | — | ตัวอย่าง: `B` |
| `minPercent` | number | — | ขอบล่างแบบรวม (inclusive) ของเปอร์เซ็นต์ — ตัวอย่าง: `70` |

### Schema: `GradeCutoff`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `examId` | string (uuid) | — |  |
| `grade` | string | — | ตัวอย่าง: `B` |
| `minPercent` | number | — | ขอบล่างแบบรวม (inclusive) ของเปอร์เซ็นต์ — ตัวอย่าง: `70` |

### Schema: `CutoffsInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `cutoffs` | array<object> | ✅ | minItems: 1, maxItems: 20 |

### Schema: `Exam`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `title` | string | — |  |
| `description` | string \| null | — |  |
| `status` | [`ExamStatus`](#schema-examstatus) | — |  |
| `courseId` | string (uuid) \| null | — |  |
| `teacherId` | string (uuid) | — |  |
| `timeLimitMinutes` | integer \| null | — | null = ไม่จำกัดเวลา |
| `allowedIpRanges` | array<string> | — | รายการ IP/CIDR ที่อนุญาตให้เข้าทำข้อสอบ (ว่าง = ไม่จำกัด) — ตรวจตอนดึงข้อสอบ/เริ่มทำ |
| `defaultDisplayMode` | [`DisplayMode`](#schema-displaymode) | — |  |
| `questionsPerPage` | integer | — |  |
| `totalsPoints` | number | — | คะแนนเต็มรวม (คำนวณอัตโนมัติ) |
| `createdAt` | string (date-time) | — |  |
| `updatedAt` | string (date-time) | — |  |
| `course` | object \| null | — |  |
| `questions` | array<[`Question`](#schema-question)> | — |  |
| `cutoffs` | array<[`GradeCutoff`](#schema-gradecutoff)> | — |  |
| `_count` | object \| null | — |  |

### Schema: `ExamDetail`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `title` | string | — |  |
| `description` | string \| null | — |  |
| `status` | [`ExamStatus`](#schema-examstatus) | — |  |
| `courseId` | string (uuid) \| null | — |  |
| `teacherId` | string (uuid) | — |  |
| `timeLimitMinutes` | integer \| null | — | null = ไม่จำกัดเวลา |
| `allowedIpRanges` | array<string> | — | รายการ IP/CIDR ที่อนุญาตให้เข้าทำข้อสอบ (ว่าง = ไม่จำกัด) — ตรวจตอนดึงข้อสอบ/เริ่มทำ |
| `defaultDisplayMode` | [`DisplayMode`](#schema-displaymode) | — |  |
| `questionsPerPage` | integer | — |  |
| `totalsPoints` | number | — | คะแนนเต็มรวม (คำนวณอัตโนมัติ) |
| `createdAt` | string (date-time) | — |  |
| `updatedAt` | string (date-time) | — |  |
| `course` | object \| null | — |  |
| `questions` | array<[`Question`](#schema-question)> | — |  |
| `cutoffs` | array<[`GradeCutoff`](#schema-gradecutoff)> | — |  |
| `_count` | object \| null | — |  |
| `assignments` | array<[`ExamAssignment`](#schema-examassignment)> | — |  |
| `submissionStats` | array<object> | — |  |

### Schema: `ExamInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `title` | string | ✅ | maxLen: 200 |
| `description` | string \| null | — | maxLen: 5000 |
| `courseId` | string (uuid) \| null | — |  |
| `timeLimitMinutes` | integer \| null | — | min: 1, max: 1440 |
| `allowedIpRanges` | array<string> | — | จำกัด IP ที่เข้าทำข้อสอบได้ — รับ IPv4/IPv6 และ CIDR เช่น `203.0.113.0/24`, `2001:db8::/32` (ส่ง `[]` = ไม่จำกัด) — maxItems: 50 |
| `defaultDisplayMode` | [`DisplayMode`](#schema-displaymode) | — |  |
| `questionsPerPage` | integer | — | min: 1, max: 100 |

### Schema: `ExamPatchInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `title` | string | — | maxLen: 200 |
| `description` | string \| null | — | maxLen: 5000 |
| `courseId` | string (uuid) \| null | — |  |
| `timeLimitMinutes` | integer \| null | — | min: 1, max: 1440 |
| `allowedIpRanges` | array<string> | — | maxItems: 50 |
| `defaultDisplayMode` | [`DisplayMode`](#schema-displaymode) | — |  |
| `questionsPerPage` | integer | — | min: 1, max: 100 |

### Schema: `ExamAssignment`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `examId` | string (uuid) | — |  |
| `classroomId` | string (uuid) | — |  |
| `availableFrom` | string (date-time) \| null | — |  |
| `availableTo` | string (date-time) \| null | — |  |
| `createdAt` | string (date-time) | — |  |
| `classroom` | object \| null | — |  |

### Schema: `AssignmentInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `classroomId` | string (uuid) | ✅ |  |
| `availableFrom` | string (date-time) \| null | — |  |
| `availableTo` | string (date-time) \| null | — |  |

### Schema: `UpdateAssignmentInput`

อย่างน้อย 1 ฟิลด์ (availableFrom ต้องน้อยกว่า availableTo)

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `availableFrom` | string (date-time) \| null | — |  |
| `availableTo` | string (date-time) \| null | — |  |

### Schema: `Submission`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `examId` | string (uuid) | — |  |
| `studentId` | string (uuid) | — |  |
| `status` | [`SubmissionStatus`](#schema-submissionstatus) | — |  |
| `displayMode` | [`DisplayMode`](#schema-displaymode) | — |  |
| `startedAt` | string (date-time) | — |  |
| `expiresAt` | string (date-time) \| null | — |  |
| `submittedAt` | string (date-time) \| null | — |  |
| `gradedAt` | string (date-time) \| null | — |  |
| `releasedAt` | string (date-time) \| null | — |  |
| `autoScore` | number | — | คะแนนปรนัย (ตรวจอัตโนมัติ) |
| `manualScore` | number | — | คะแนนอัตนัย (ครูตรวจ) |
| `totalScore` | number | — |  |
| `percent` | number | — | ตัวอย่าง: `70` |
| `grade` | string \| null | — | ตัวอย่าง: `B` |
| `answers` | array<[`Answer`](#schema-answer)> | — | มีเฉพาะบาง endpoint |

### Schema: `StudentBrief`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `fullName` | string | — |  |
| `email` | string (email) | — |  |
| `studentCode` | string \| null | — |  |

### Schema: `SubmissionListItem`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `examId` | string (uuid) | — |  |
| `studentId` | string (uuid) | — |  |
| `status` | [`SubmissionStatus`](#schema-submissionstatus) | — |  |
| `displayMode` | [`DisplayMode`](#schema-displaymode) | — |  |
| `startedAt` | string (date-time) | — |  |
| `expiresAt` | string (date-time) \| null | — |  |
| `submittedAt` | string (date-time) \| null | — |  |
| `gradedAt` | string (date-time) \| null | — |  |
| `releasedAt` | string (date-time) \| null | — |  |
| `autoScore` | number | — | คะแนนปรนัย (ตรวจอัตโนมัติ) |
| `manualScore` | number | — | คะแนนอัตนัย (ครูตรวจ) |
| `totalScore` | number | — |  |
| `percent` | number | — | ตัวอย่าง: `70` |
| `grade` | string \| null | — | ตัวอย่าง: `B` |
| `answers` | array<[`Answer`](#schema-answer)> | — | มีเฉพาะบาง endpoint |
| `needsGrading` | boolean | — | true = ยังมีคำตอบที่ isCorrect = null |
| `ungradedCount` | integer | — | จำนวนข้อที่ยังไม่ได้ตรวจ |
| `student` | [`StudentBrief`](#schema-studentbrief) | — |  |

### Schema: `StudentSubmission`

ใบตอบที่ส่งให้นักเรียน — ฟิลด์คะแนน/เกรดมีเฉพาะเมื่อ status = RELEASED

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `examId` | string (uuid) | — |  |
| `studentId` | string (uuid) | — |  |
| `status` | [`SubmissionStatus`](#schema-submissionstatus) | — |  |
| `displayMode` | [`DisplayMode`](#schema-displaymode) | — |  |
| `startedAt` | string (date-time) | — |  |
| `expiresAt` | string (date-time) \| null | — |  |
| `submittedAt` | string (date-time) \| null | — |  |
| `createdAt` | string (date-time) | — |  |
| `updatedAt` | string (date-time) | — |  |
| `answers` | array<[`StudentAnswer`](#schema-studentanswer)> | — | มีเฉพาะบาง endpoint |
| `autoScore` | number | — | มีเฉพาะเมื่อ RELEASED |
| `manualScore` | number | — | มีเฉพาะเมื่อ RELEASED |
| `totalScore` | number | — | มีเฉพาะเมื่อ RELEASED |
| `percent` | number | — | มีเฉพาะเมื่อ RELEASED |
| `grade` | string \| null | — | มีเฉพาะเมื่อ RELEASED |
| `gradedAt` | string (date-time) \| null | — | มีเฉพาะเมื่อ RELEASED |
| `releasedAt` | string (date-time) \| null | — | มีเฉพาะเมื่อ RELEASED |

### Schema: `StudentAnswer`

คำตอบของนักเรียน — ไม่มีผลตรวจ/คะแนนรายข้อ

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `questionId` | string (uuid) | — |  |
| `choiceId` | string (uuid) \| null | — |  |
| `textAnswer` | string \| null | — |  |

### Schema: `Answer`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `submissionId` | string (uuid) | — |  |
| `questionId` | string (uuid) | — |  |
| `choiceId` | string (uuid) \| null | — |  |
| `textAnswer` | string \| null | — |  |
| `isCorrect` | boolean \| null | — | null = ยังไม่ตรวจ |
| `autoGraded` | boolean | — |  |
| `awardedPoints` | number \| null | — |  |
| `graderComment` | string \| null | — | หมายเหตุของครู: ผิด/ถูกเพราะอะไร |
| `gradedById` | string (uuid) \| null | — |  |
| `gradedAt` | string (date-time) \| null | — |  |

### Schema: `GradingSubmission`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `examId` | string (uuid) | — |  |
| `studentId` | string (uuid) | — |  |
| `status` | [`SubmissionStatus`](#schema-submissionstatus) | — |  |
| `displayMode` | [`DisplayMode`](#schema-displaymode) | — |  |
| `startedAt` | string (date-time) | — |  |
| `expiresAt` | string (date-time) \| null | — |  |
| `submittedAt` | string (date-time) \| null | — |  |
| `gradedAt` | string (date-time) \| null | — |  |
| `releasedAt` | string (date-time) \| null | — |  |
| `autoScore` | number | — | คะแนนปรนัย (ตรวจอัตโนมัติ) |
| `manualScore` | number | — | คะแนนอัตนัย (ครูตรวจ) |
| `totalScore` | number | — |  |
| `percent` | number | — | ตัวอย่าง: `70` |
| `grade` | string \| null | — | ตัวอย่าง: `B` |
| `answers` | array<[`GradingAnswer`](#schema-gradinganswer)> | — |  |
| `student` | [`StudentBrief`](#schema-studentbrief) | — |  |
| `exam` | object | — |  |
| `ungradedCount` | integer | — | จำนวนข้อที่ยังไม่ได้ตรวจ |

### Schema: `GradingAnswer`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `questionId` | string (uuid) | — |  |
| `type` | [`QuestionType`](#schema-questiontype) | — |  |
| `prompt` | string | — |  |
| `points` | number | — |  |
| `referenceText` | string \| null | — |  |
| `explanation` | string \| null | — |  |
| `choices` | array<[`Choice`](#schema-choice)> | — |  |
| `choiceId` | string (uuid) \| null | — |  |
| `textAnswer` | string \| null | — |  |
| `correctChoiceId` | string (uuid) \| null | — |  |
| `isCorrect` | boolean \| null | — |  |
| `autoGraded` | boolean | — |  |
| `awardedPoints` | number \| null | — |  |
| `graderComment` | string \| null | — |  |

### Schema: `GradeAnswerInput`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `isCorrect` | boolean | ✅ | true = ถูก, false = ไม่ถูก |
| `awardedPoints` | number | — | ไม่ส่ง = เต็มเมื่อถูก / 0 เมื่อผิด — min: 0 |
| `graderComment` | string \| null | — | อธิบายว่าผิดหรือถูกเพราะอะไร — maxLen: 2000 |

### Schema: `ExamStats`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `exam` | object | — |  |
| `summary` | object | — |  |
| `scores` | object | — | คำนวณจากใบที่ตรวจครบแล้วเท่านั้น (GRADED/RELEASED) |
| `gradeDistribution` | array<object> | — |  |
| `questions` | array<object> | — |  |

### Schema: `StudentExamListItem`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `title` | string | — |  |
| `description` | string \| null | — |  |
| `status` | [`ExamStatus`](#schema-examstatus) | — |  |
| `courseId` | string (uuid) \| null | — |  |
| `teacherId` | string (uuid) | — |  |
| `timeLimitMinutes` | integer \| null | — |  |
| `allowedIpRanges` | array<string> | — |  |
| `defaultDisplayMode` | [`DisplayMode`](#schema-displaymode) | — |  |
| `questionsPerPage` | integer | — |  |
| `totalsPoints` | number | — |  |
| `createdAt` | string (date-time) | — |  |
| `updatedAt` | string (date-time) | — |  |
| `questionsCount` | integer | — |  |
| `course` | object \| null | — |  |
| `assignments` | array<object> | — |  |
| `canStart` | boolean | — | true = ยังไม่ส่ง และอยู่ในช่วงเวลาเปิดสอบ |
| `mySubmission` | object \| null | — |  |

### Schema: `StudentExam`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `id` | string (uuid) | — |  |
| `title` | string | — |  |
| `description` | string \| null | — |  |
| `status` | [`ExamStatus`](#schema-examstatus) | — |  |
| `timeLimitMinutes` | integer \| null | — |  |
| `defaultDisplayMode` | [`DisplayMode`](#schema-displaymode) | — |  |
| `questionsPerPage` | integer | — |  |
| `totalsPoints` | number | — |  |
| `questionsCount` | integer | — |  |
| `serverTime` | string (date-time) | — | ใช้คำนวณเวลาที่เหลือ |
| `questions` | array<object> | — |  |
| `mySubmission` | object \| null | — |  |

### Schema: `StudentResultListItem`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `submissionId` | string (uuid) | — |  |
| `exam` | object | — |  |
| `status` | [`SubmissionStatus`](#schema-submissionstatus) | — |  |
| `submittedAt` | string (date-time) \| null | — |  |
| `pendingTeacherAction` | boolean | — | true = ครูยังไม่ปล่อยผล |
| `totalPoints` | number | — | มีเฉพาะเมื่อ RELEASED |
| `autoScore` | number | — | มีเฉพาะเมื่อ RELEASED |
| `manualScore` | number | — | มีเฉพาะเมื่อ RELEASED |
| `totalScore` | number | — | มีเฉพาะเมื่อ RELEASED |
| `percent` | number | — | มีเฉพาะเมื่อ RELEASED |
| `grade` | string \| null | — | มีเฉพาะเมื่อ RELEASED |
| `releasedAt` | string (date-time) \| null | — |  |

### Schema: `StudentResult`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `submissionId` | string (uuid) | — |  |
| `exam` | object | — |  |
| `status` | [`SubmissionStatus`](#schema-submissionstatus) | — |  |
| `submittedAt` | string (date-time) \| null | — |  |
| `releasedAt` | string (date-time) \| null | — |  |
| `summary` | object | — |  |
| `questions` | array<[`StudentResultQuestion`](#schema-studentresultquestion)> | — |  |

### Schema: `StudentResultQuestion`

| ฟิลด์ | ชนิด | บังคับ | ข้อจำกัด / คำอธิบาย |
| :--- | :--- | :---: | :--- |
| `questionId` | string (uuid) | — |  |
| `type` | [`QuestionType`](#schema-questiontype) | — |  |
| `prompt` | string | — |  |
| `points` | number | — |  |
| `explanation` | string \| null | — |  |
| `referenceText` | string \| null | — |  |
| `choices` | array<object> | — |  |
| `myAnswer` | object | — |  |
| `result` | object | — |  |

## 14. Realtime Events (Socket.IO)

- **Endpoint:** Origin เดียวกับ REST API, path `/socket.io` (ปิด `serveClient` — ฝั่ง frontend ใช้ `socket.io-client`)
- **Authentication:** ส่ง `auth: { token: accessToken }` หรือ header `Authorization: Bearer <accessToken>` ตอน handshake
- **ข้อจำกัดความปลอดภัย:** `maxHttpBufferSize: 16 KB`, สูงสุด `5` connections/user, event rate limit `20` events / `10` วินาทีต่อ socket, ตรวจ `isActive` + `tokenVersion` ซ้ำทุก `30` วินาที และตัด socket ทันทีเมื่อเปลี่ยน/รีเซ็ตรหัสผ่าน ระงับบัญชี หรือตรวจพบ refresh replay
- **Rooms:** ระบบใส่ socket เข้าห้อง `user:<userId>` อัตโนมัติ (รองรับหลายแท็บ/อุปกรณ์)

| ทิศทาง | Event | ผู้รับ / คำอธิบาย | Payload |
| :---: | :--- | :--- | :--- |
| S → C | `connected` | ส่งทันทีเมื่อเชื่อมต่อสำเร็จ | `{ userId, role, room, serverTime }` |
| S → C | `exam:published` | นักเรียนในห้องที่ถูกมอบหมาย | `{ examId, title, serverTime }` |
| S → C | `submission:submitted` | ครูเจ้าของข้อสอบ (รวม auto-finalize ตอนปิดสอบ / `finalize-expired`) | `{ examId, submissionId, studentId, serverTime }` |
| S → C | `submission:graded` | ครูเจ้าของข้อสอบ | `{ examId, submissionId, answerId, serverTime }` |
| S → C | `result:released` | นักเรียนเจ้าของผลสอบ (รวมกรณีแก้คะแนน/ตัดเกรดใบ `RELEASED` แล้ว) | `{ examId, submissionId?, serverTime }` |
| C → S | `ping` | ทดสอบการเชื่อมต่อ (รองรับ ack callback หรือตอบ event `pong`) | `{ pong: true, serverTime }` |

