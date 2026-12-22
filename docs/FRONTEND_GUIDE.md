# WA Education API — คู่มือเชื่อมต่อครบทุก Routes สำหรับ AI ฝั่ง Frontend

> **วัตถุประสงค์:** เอกสารสัญญา API ฉบับชัดเจนและครบถ้วน เพื่อให้ AI ฝั่ง Frontend (Vue/React/TypeScript/JS) อ่านแล้วเขียนโค้ดเชื่อมต่อได้ถูกต้องทันที
> ครอบคลุมทั้ง **70 endpoints**, TypeScript types ทั้ง **58 schemas**, กฎความปลอดภัย, กรณีขอบ (edge cases), การอัปโหลด/ดาวน์โหลดไฟล์ และ Socket.IO โดยอ้างอิงจากซอร์สโค้ดจริงของ Backend
> เอกสารประกอบ: [API_DOCS.md](./API_DOCS.md) (ตารางอ้างอิงภาษาไทยฉบับเต็ม), [ENDPOINTS.md](./ENDPOINTS.md) (ตารางสรุปย่อ), [REALTIME.md](./REALTIME.md) (คู่มือ Socket.IO)

## 1. ค่าตั้งต้นและสัญญาข้อมูลระดับระบบ

| รายการ | ค่า / กติกา |
| :--- | :--- |
| Base URL (dev ในเครื่อง) | `http://localhost:4000` |
| API Prefix | `/api` (ยกเว้น `GET /health`) |
| Socket.IO URL / Path | Origin เดียวกับ API, path `/socket.io` (ปิด `serveClient` — ต้องติดตั้ง `socket.io-client` เอง) |
| ตัวแปร Env ฝั่ง Frontend | `VITE_API_BASE_URL=http://<host>/api` (ตัด `/api` ท้ายสุดออกเมื่อใช้กับ Socket.IO และ `/health`) |
| Auth Header | `Authorization: Bearer <accessToken>` |
| CORS | อนุญาตตาม `CORS_ORIGIN` · เปิด `exposedHeaders: ["Content-Disposition"]` เพื่อให้อ่านชื่อไฟล์ CSV ได้ |
| ขีดจำกัด JSON Body | สูงสุด `1mb` |
| ขีดจำกัดการอัปโหลดไฟล์ | `multipart/form-data`, ชื่อฟิลด์ `file`, เฉพาะ `.csv` หรือ `.xlsx`, สูงสุด `5 MB`, `1` ไฟล์/คำขอ |
| การแบ่งหน้า (Optional) | Query `?page=1&limit=20` (`limit` 1..100) · ถ้าไม่ส่งจะคืนสูงสุด `500` รายการโดย **ไม่มี** ฟิลด์ `pagination` |
| Rate Limit | ระดับระบบ `600 ครั้ง/15 นาที` ต่อ verified access token `sub` (หรือ IP) ใต้ `/api/*` · เมื่อได้ `429` ให้เคารพ header `Retry-After` / `RateLimit` |

### โครงสร้าง Error มาตรฐาน (ทุก error แบบ JSON ที่ไม่ใช่ 2xx)
```ts
export interface ApiErrorResponse {
  error: {
    code: "BAD_REQUEST" | "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" | "PAYLOAD_TOO_LARGE" | "UNSUPPORTED_MEDIA_TYPE" | "UNPROCESSABLE_ENTITY" | "TOO_MANY_REQUESTS" | "INTERNAL_ERROR";
    message: string; // ข้อความภาษาไทยที่ปลอดภัย แสดงให้ผู้ใช้เห็นได้โดยตรง
    details?: Array<{ field?: string; row?: number; message: string }>;
  };
}
```

## 2. กฎสำคัญและข้อควรระวังของ Backend (ห้ามพลาด)

1. **Login บังคับส่ง `role`:** `POST /api/auth/login` ต้องแนบ `{ email, password, role: "TEACHER" | "STUDENT" }` เสมอ · บัญชี `ADMIN` เข้าได้ทั้งสองช่องทาง · ถ้าบทบาทไม่ตรงจะได้ `403`
2. **Single-Flight Refresh Lock (สำคัญมาก!):** refresh token ถูก rotate ทุกครั้งที่เรียก `POST /api/auth/refresh` **ถ้านำ token เก่าที่ถูก rotate ไปแล้วยิงซ้ำ ระบบจะถือว่าถูก replay และยกเลิก session ทุกเครื่อง + เพิ่ม `tokenVersion` + ตัด Socket.IO ทั้งหมดทันที** ดังนั้น HTTP client ต้องใช้ promise lock กันยิง refresh ซ้อนกันเมื่อเกิด `401` พร้อมกันหลาย request
3. **เปลี่ยน/รีเซ็ตรหัสผ่านตัด token เก่าทันที:** `PATCH /api/auth/password` คืน `{ user, accessToken, refreshToken, expiresAt }` ต้องแทนที่ token เดิมทันทีและ reconnect Socket.IO ด้วย `accessToken` ใหม่
4. **การสมัครครูใน Production:** `POST /api/auth/teacher/register` รองรับ `inviteCode` (จำเป็นใน production หากเปิดรับสมัครครู; ถ้าไม่ได้ตั้งใน env จะปิดรับสมัครสาธารณะ) · ห้ามส่ง `inviteCode` ใน endpoint สมัครนักเรียน
5. **ความยาวรหัสผ่าน (UTF-8 Bytes):** รหัสผ่านต้องยาว `8..72` ตัวอักษร **และไม่เกิน `72` bytes แบบ UTF-8** (ตัวอักษรไทยกิน 3 bytes/ตัว จึงพิมพ์ได้สูงสุดราว 24 ตัวอักษรไทย)
6. **Timer Gate ก่อนดูโจทย์สอบ (สำคัญมาก!):** `GET /api/my/exams/:examId` จะคืน `questions: []` (พร้อม `questionsCount`) หากนักเรียนยังไม่เริ่มสอบ, หมดเวลา, หรือส่งสอบแล้ว · **ต้องเรียก `POST /api/my/exams/:examId/submissions` ก่อนเสมอ แล้วค่อยเรียก `GET /api/my/exams/:examId` เพื่อนำโจทย์มาแสดง**
7. **ธง `canStart` ใน `GET /api/my/exams`:** Backend ตรวจครบทั้งสถานะข้อสอบ, ช่วงเวลาเปิด–ปิด (`availableFrom`/`availableTo`) และ `expiresAt` ของใบ `IN_PROGRESS` ให้แล้ว
8. **IP Restriction:** เมื่อ `exam.allowedIpRanges` ไม่ว่าง ระบบตรวจ IP ใน `GET /my/exams/:id`, `POST /my/exams/:id/submissions`, `GET /my/submissions/:id` (เฉพาะขณะ `IN_PROGRESS`), `PUT /my/submissions/:id/answers` และ `POST /my/submissions/:id/submit` · หลังส่งสอบแล้ว นักเรียนดูสถานะ/ผลสอบของตัวเองได้เสมอแม้เปลี่ยน IP หรือข้อสอบปิดแล้ว
9. **Anti-Leak (กันคะแนน/เฉลยรั่ว):** ฝั่งนักเรียนจะไม่ได้ `isCorrect`, `explanation`, `referenceText`, `points` หรือคะแนนใด ๆ จนกว่า `status === "RELEASED"` · `GET /api/my/results/:submissionId` คืน `403` ถ้ายังไม่ปล่อยผล
10. **ข้อจำกัดการแก้ไขข้อสอบ:** เพิ่ม/แก้/ลบ/นำเข้า/จัดลำดับข้อคำถามได้เฉพาะตอน `exam.status === "DRAFT"` (ไม่งั้น `409`) · จำกัดสูงสุด `500` ข้อต่อชุด และคะแนนรวมสูงสุด `99,999.99` · `points`, `minPercent`, `awardedPoints` รับทศนิยมไม่เกิน `2` ตำแหน่ง
11. **การปิดสอบและปิดใบหมดเวลา:** `POST /api/exams/:examId/close` จะปิดส่งและ auto-grade ใบ `IN_PROGRESS` ที่ค้างอยู่ทั้งหมดให้อัตโนมัติ · ส่วนข้อสอบที่ยังเปิดอยู่ ครูเรียก `POST /api/grading/exams/:examId/finalize-expired` เพื่อปิดส่งเฉพาะใบที่ `expiresAt <= now` ได้
12. **เกณฑ์ตัดเกรด (`PUT /api/exams/:examId/cutoffs`):** ห้ามมีทั้ง `grade` ซ้ำ และ `minPercent` ซ้ำ (`400`) · ระบบจะคำนวณเกรดใหม่ให้ทุกใบที่ส่งแล้ว และยิง `result:released` เฉพาะใบที่ `RELEASED` และเกรดเปลี่ยน
13. **กติกาการตรวจข้อสอบ:** `PATCH /api/grading/answers/:answerId` ใช้กับอัตนัย (`SHORT_ANSWER`/`LONG_ANSWER`) เท่านั้น (ส่งปรนัยจะได้ `400`) · `awardedPoints` อยู่ระหว่าง `0..question.points` (ทศนิยม ≤ 2) · ปล่อยผลรายคน (`.../submissions/:id/release`) ได้ `422` หากตรวจไม่ครบ · ปล่อยผลทั้งชุด (`.../exams/:id/release`) จะข้ามคนที่ยังตรวจไม่ครบ
14. **สิทธิ์ข้อมูลนักเรียนข้ามครู:** ครูไม่สามารถดึงหรือไล่เช็คบัญชีของครูอื่นหรือเด็กที่สมัครเองผ่าน `addStudent`/`importStudents` ได้ (ต้องให้นักเรียนเข้าห้องผ่าน `POST /api/classrooms/join` ด้วย `joinCode`) · `DELETE /api/students/:studentId` แค่นำออกจากห้องของครูคนนี้เท่านั้น (คืน `{ id, removedFromClassrooms }`)
15. **เพดานรายชื่อใน `GET /api/classrooms/:classroomId`:** ฟิลด์ `classroom.students` คืนสูงสุด `500` คน พร้อม `classroom.studentsCount` (ไม่นับ `ADMIN`) · ถ้า `studentsCount > students.length` ให้เรียก `GET /api/classrooms/:classroomId/students?page=1&limit=50` แทน
16. **การนำเข้า / ส่งออกไฟล์:**
    - **Import (`POST .../import`):** ส่ง `FormData` โดยตั้งชื่อฟิลด์ว่า `file` และ **ห้าม** ตั้ง header `Content-Type` เอง · แนะนำยิง `?dryRun=true` (ได้ `200`) ให้ครูพรีวิวก่อนบันทึกจริง (ได้ `201`) · ตรวจแบบ all-or-nothing (ผิดคืน `400` พร้อม `error.details = [{ row, message }]`)
    - **Export / Template (`GET .../export`, `GET .../template`):** ใช้ `fetch` พร้อม Bearer token → `res.blob()` แล้วอ่านชื่อไฟล์ภาษาไทยจาก header `Content-Disposition` (เน้น `filename*=UTF-8''...`)
17. **PATCH ห้ามส่ง body ว่าง:** `PATCH /api/classrooms/:classroomId` และ `PATCH /api/exams/:examId/assignments/:assignmentId` จะคืน `400` ถ้าไม่มีฟิลด์ที่จะแก้ไข
18. **Socket.IO ใช้เป็นตัวกระตุ้น refetch:** อย่าใช้ payload ของ socket เป็น state หลัก ให้ refetch REST เสมอ · จำกัด 5 connections/user, 20 events/10s, buffer 16 KB

## 3. โค้ดตัวอย่างสำหรับตั้งค่า Client (TypeScript / Fetch)

```ts
// 1) Single-flight refresh lock (ป้องกันการยิง refresh ซ้อนกันจนโดน revoke ทุกเครื่อง)
let refreshPromise: Promise<string | null> | null = null;

async function refreshAccessToken(baseUrl: string): Promise<string | null> {
  if (refreshPromise) return refreshPromise;
  const refreshToken = localStorage.getItem("refreshToken");
  if (!refreshToken) return null;

  refreshPromise = fetch(`${baseUrl}/auth/refresh`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ refreshToken }),
  })
    .then(async (res) => {
      if (!res.ok) {
        localStorage.removeItem("accessToken");
        localStorage.removeItem("refreshToken");
        return null;
      }
      const data = await res.json();
      localStorage.setItem("accessToken", data.accessToken);
      localStorage.setItem("refreshToken", data.refreshToken);
      return data.accessToken as string;
    })
    .finally(() => { refreshPromise = null; });

  return refreshPromise;
}

// 2) แปลงชื่อไฟล์ภาษาไทยจาก header Content-Disposition
export function parseDownloadFilename(header: string | null, fallback: string): string {
  if (!header) return fallback;
  const utf8Match = /filename\*=UTF-8''([^;]+)/i.exec(header);
  if (utf8Match) return decodeURIComponent(utf8Match[1]);
  const asciiMatch = /filename="([^"]+)"/i.exec(header);
  return asciiMatch ? asciiMatch[1] : fallback;
}
```

## 4. TypeScript Interfaces & Enums (สร้างตรงจาก OpenAPI)

```ts
export type Role = "TEACHER" | "STUDENT" | "ADMIN";

export type ExamStatus = "DRAFT" | "PUBLISHED" | "CLOSED";

export type QuestionType = "MULTIPLE_CHOICE" | "SHORT_ANSWER" | "LONG_ANSWER";

export type DisplayMode = "SINGLE_PAGE" | "PAGINATED";

export type SubmissionStatus = "IN_PROGRESS" | "SUBMITTED" | "GRADED" | "RELEASED";

export interface Pagination {
  page: number;
  limit: number;
  total: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface ErrorSchema {
  error: {
    code: string;
    message: string;
    details?: unknown | null;
  };
}

export interface User {
  id?: string;
  email?: string;
  fullName?: string;
  role?: Role;
  studentCode?: string | null;
  isActive?: boolean;
  createdAt?: string;
  updatedAt?: string;
}

export interface AuthResponse {
  user: User;
  accessToken: string;
  refreshToken: string;
  expiresAt?: string;
}

export interface TeacherRegisterInput {
  email: string;
  password: string;
  fullName: string;
  inviteCode?: string;
}

export interface StudentRegisterInput {
  email: string;
  password: string;
  fullName: string;
  studentCode?: string;
  joinCode?: string;
}

export interface LoginInput {
  email: string;
  password: string;
  role: "TEACHER" | "STUDENT";
}

export interface RefreshInput {
  refreshToken: string;
}

export interface ChangePasswordInput {
  currentPassword: string;
  newPassword: string;
}

export interface Course {
  id?: string;
  code?: string;
  title?: string;
  description?: string | null;
  teacherId?: string;
  createdAt?: string;
  updatedAt?: string;
  _count?: {
    classrooms?: number;
    exams?: number;
  } | null;
  classrooms?: Classroom[] | null;
}

export interface CourseInput {
  code: string;
  title: string;
  description?: string | null;
}

export interface CoursePatchInput {
  code?: string;
  title?: string;
  description?: string | null;
}

export interface Classroom {
  id?: string;
  name?: string;
  joinCode?: string;
  courseId?: string | null;
  teacherId?: string;
  createdAt?: string;
  updatedAt?: string;
  course?: CourseBrief;
  _count?: {
    enrollments?: number;
    examAssignments?: number;
  } | null;
}

export interface StudentClassroom {
  id?: string;
  name?: string;
  joinCode?: string;
  courseId?: string | null;
  teacherId?: string;
  createdAt?: string;
  updatedAt?: string;
  enrolledAt?: string;
  course?: CourseBrief;
  teacher?: {
    id?: string;
    fullName?: string;
  };
}

export interface ClassroomExamAssignment {
  id?: string;
  examId?: string;
  classroomId?: string;
  availableFrom?: string | null;
  availableTo?: string | null;
  createdAt?: string;
  exam?: {
    id?: string;
    title?: string;
    status?: ExamStatus;
  };
}

export interface ClassroomDetail Classroom & {
  students?: StudentInClassroom[];
  studentsCount?: number;
  examAssignments?: ClassroomExamAssignment[];
}

export interface CourseBrief {
  id?: string;
  code?: string;
  title?: string;
  description?: string | null;
}

export interface ClassroomInput {
  name: string;
  courseId?: string | null;
}

export interface StudentInClassroom User & {
  enrolledAt?: string;
}

export interface TeacherStudent User & {
  classrooms?: {
    id?: string;
    name?: string;
  }[];
}

export interface AddStudentInput {
  studentId?: string;
  email?: string;
  studentCode?: string;
  fullName?: string;
  password?: string;
}

export interface CreateStudentInput {
  email: string;
  fullName: string;
  studentCode?: string;
  password?: string;
  classroomId?: string;
}

export interface UpdateStudentInput {
  fullName?: string;
  email?: string;
  studentCode?: string | null;
  isActive?: boolean;
}

export interface Choice {
  id?: string;
  questionId?: string;
  label?: string;
  text?: string;
  isCorrect?: boolean;
  order?: number;
}

export interface ChoiceInput {
  label: string;
  text: string;
  isCorrect?: boolean;
  order?: number;
}

export interface Question {
  id?: string;
  examId?: string;
  type?: QuestionType;
  prompt?: string;
  points?: number;
  order?: number;
  referenceText?: string | null;
  explanation?: string | null;
  choices?: Choice[];
}

export interface QuestionInput {
  type: QuestionType;
  prompt: string;
  points: number;
  order?: number;
  referenceText?: string | null;
  explanation?: string | null;
  choices?: ChoiceInput[];
}

export interface QuestionPatchInput {
  type?: QuestionType;
  prompt?: string;
  points?: number;
  order?: number;
  referenceText?: string | null;
  explanation?: string | null;
  choices?: ChoiceInput[];
}

export interface GradeCutoffRule {
  grade?: string;
  minPercent?: number;
}

export interface GradeCutoff {
  id?: string;
  examId?: string;
  grade?: string;
  minPercent?: number;
}

export interface CutoffsInput {
  cutoffs: {
    grade: string;
    minPercent: number;
  }[];
}

export interface Exam {
  id?: string;
  title?: string;
  description?: string | null;
  status?: ExamStatus;
  courseId?: string | null;
  teacherId?: string;
  timeLimitMinutes?: number | null;
  allowedIpRanges?: string[];
  defaultDisplayMode?: DisplayMode;
  questionsPerPage?: number;
  totalsPoints?: number;
  createdAt?: string;
  updatedAt?: string;
  course?: CourseBrief;
  questions?: Question[] | null;
  cutoffs?: GradeCutoff[] | null;
  _count?: {
    questions?: number;
    submissions?: number;
    assignments?: number;
  } | null;
}

export interface ExamDetail Exam & {
  assignments?: ExamAssignment[];
  submissionStats?: {
    status?: SubmissionStatus;
    count?: number;
  }[];
}

export interface ExamInput {
  title: string;
  description?: string | null;
  courseId?: string | null;
  timeLimitMinutes?: number | null;
  allowedIpRanges?: string[];
  defaultDisplayMode?: DisplayMode;
  questionsPerPage?: number;
}

export interface ExamPatchInput {
  title?: string;
  description?: string | null;
  courseId?: string | null;
  timeLimitMinutes?: number | null;
  allowedIpRanges?: string[];
  defaultDisplayMode?: DisplayMode;
  questionsPerPage?: number;
}

export interface ExamAssignment {
  id?: string;
  examId?: string;
  classroomId?: string;
  availableFrom?: string | null;
  availableTo?: string | null;
  createdAt?: string;
  classroom?: {
    id?: string;
    name?: string;
    joinCode?: string;
  } | null;
}

export interface AssignmentInput {
  classroomId: string;
  availableFrom?: string | null;
  availableTo?: string | null;
}

export interface UpdateAssignmentInput {
  availableFrom?: string | null;
  availableTo?: string | null;
}

export interface Submission {
  id?: string;
  examId?: string;
  studentId?: string;
  status?: SubmissionStatus;
  displayMode?: DisplayMode;
  startedAt?: string;
  expiresAt?: string | null;
  submittedAt?: string | null;
  gradedAt?: string | null;
  releasedAt?: string | null;
  autoScore?: number;
  manualScore?: number;
  totalScore?: number;
  percent?: number;
  grade?: string | null;
  answers?: Answer[] | null;
}

export interface StudentBrief {
  id?: string;
  fullName?: string;
  email?: string;
  studentCode?: string | null;
}

export interface SubmissionListItem Submission & {
  needsGrading?: boolean;
  ungradedCount?: number;
  student?: StudentBrief;
}

export interface StudentSubmission {
  id?: string;
  examId?: string;
  studentId?: string;
  status?: SubmissionStatus;
  displayMode?: DisplayMode;
  startedAt?: string;
  expiresAt?: string | null;
  submittedAt?: string | null;
  createdAt?: string;
  updatedAt?: string;
  answers?: StudentAnswer[] | null;
  autoScore?: number;
  manualScore?: number;
  totalScore?: number;
  percent?: number;
  grade?: string | null;
  gradedAt?: string | null;
  releasedAt?: string | null;
}

export interface StudentAnswer {
  questionId?: string;
  choiceId?: string | null;
  textAnswer?: string | null;
}

export interface Answer {
  id?: string;
  submissionId?: string;
  questionId?: string;
  choiceId?: string | null;
  textAnswer?: string | null;
  isCorrect?: boolean | null;
  autoGraded?: boolean;
  awardedPoints?: number | null;
  graderComment?: string | null;
  gradedById?: string | null;
  gradedAt?: string | null;
}

export interface GradingSubmission Submission & {
  student?: StudentBrief;
  exam?: {
    id?: string;
    title?: string;
    totalsPoints?: number;
  };
  ungradedCount?: number;
  answers?: GradingAnswer[];
}

export interface GradingAnswer {
  id?: string;
  questionId?: string;
  type?: QuestionType;
  prompt?: string;
  points?: number;
  referenceText?: string | null;
  explanation?: string | null;
  choices?: Choice[];
  choiceId?: string | null;
  textAnswer?: string | null;
  correctChoiceId?: string | null;
  isCorrect?: boolean | null;
  autoGraded?: boolean;
  awardedPoints?: number | null;
  graderComment?: string | null;
}

export interface GradeAnswerInput {
  isCorrect: boolean;
  awardedPoints?: number;
  graderComment?: string | null;
}

export interface ExamStats {
  exam?: {
    id?: string;
    title?: string;
    status?: ExamStatus;
    totalsPoints?: number;
  };
  summary?: {
    submissions?: number;
    inProgress?: number;
    submitted?: number;
    graded?: number;
    released?: number;
    needsGrading?: number;
    pendingRelease?: number;
  };
  scores?: {
    scoredCount?: number;
    averageTotal?: number;
    averagePercent?: number;
    highest?: number;
    lowest?: number;
  };
  gradeDistribution?: {
    grade?: string;
    minPercent?: number;
    count?: number;
  }[];
  questions?: ({
    questionId?: string;
    order?: number;
    type?: QuestionType;
    prompt?: string;
    points?: number;
    answeredCount?: number;
    gradedCount?: number;
    correctCount?: number;
    correctRate?: number | null;
    averageAwardedPoints?: number | null;
  })[];
}

export interface StudentExamListItem {
  id?: string;
  title?: string;
  description?: string | null;
  status?: ExamStatus;
  courseId?: string | null;
  teacherId?: string;
  timeLimitMinutes?: number | null;
  allowedIpRanges?: string[];
  defaultDisplayMode?: DisplayMode;
  questionsPerPage?: number;
  totalsPoints?: number;
  createdAt?: string;
  updatedAt?: string;
  questionsCount?: number;
  course?: CourseBrief;
  assignments?: ({
    id?: string;
    classroomId?: string;
    classroom?: {
      id?: string;
      name?: string;
    };
    availableFrom?: string | null;
    availableTo?: string | null;
  })[];
  canStart?: boolean;
  mySubmission?: {
    id?: string;
    status?: SubmissionStatus;
    startedAt?: string;
    expiresAt?: string | null;
    submittedAt?: string | null;
    totalScore?: number;
    percent?: number;
    grade?: string | null;
  } | null;
}

export interface StudentExam {
  id?: string;
  title?: string;
  description?: string | null;
  status?: ExamStatus;
  timeLimitMinutes?: number | null;
  defaultDisplayMode?: DisplayMode;
  questionsPerPage?: number;
  totalsPoints?: number;
  questionsCount?: number;
  serverTime?: string;
  questions?: ({
    id?: string;
    type?: QuestionType;
    prompt?: string;
    order?: number;
    choices?: {
      id?: string;
      label?: string;
      text?: string;
      order?: number;
    }[];
    myAnswer?: {
      questionId?: string;
      choiceId?: string | null;
      textAnswer?: string | null;
    } | null;
  })[];
  mySubmission?: StudentSubmission;
}

export interface StudentResultListItem {
  submissionId?: string;
  exam?: {
    id?: string;
    title?: string;
    totalsPoints?: number;
    course?: CourseBrief;
  };
  status?: SubmissionStatus;
  submittedAt?: string | null;
  pendingTeacherAction?: boolean;
  totalPoints?: number;
  autoScore?: number;
  manualScore?: number;
  totalScore?: number;
  percent?: number;
  grade?: string | null;
  releasedAt?: string | null;
}

export interface StudentResult {
  submissionId?: string;
  exam?: {
    id?: string;
    title?: string;
    totalsPoints?: number;
    cutoffs?: GradeCutoffRule[];
  };
  status?: SubmissionStatus;
  submittedAt?: string | null;
  releasedAt?: string | null;
  summary?: {
    autoScore?: number;
    manualScore?: number;
    totalScore?: number;
    percent?: number;
    grade?: string | null;
  };
  questions?: StudentResultQuestion[];
}

export interface StudentResultQuestion {
  questionId?: string;
  type?: QuestionType;
  prompt?: string;
  points?: number;
  explanation?: string | null;
  referenceText?: string | null;
  choices?: {
    id?: string;
    label?: string;
    text?: string;
    isCorrect?: boolean;
  }[];
  myAnswer?: {
    choiceId?: string | null;
    textAnswer?: string | null;
  };
  result?: {
    isCorrect?: boolean | null;
    awardedPoints?: number | null;
    autoGraded?: boolean;
    teacherComment?: string | null;
  };
}

```

## 5. รายละเอียดครบทุก Routes (ทั้งหมด 70 Endpoints)

### Auth (7 routes)

#### `POST /api/auth/teacher/register` — ครูสมัครสมาชิก
- **สิทธิ์ (Auth):** `PUBLIC` | **Rate Limit:** registerLimiter (120 ครั้ง/1 ชม. ต่อ IP)
- **การทำงาน:** ใน production ต้องระบุ `inviteCode` ที่ตรงกับ `TEACHER_INVITE_CODE` (หากไม่ตั้งค่าใน production จะปิดการสมัครครูแบบสาธารณะ)
- **Body (`application/json`):** `email`: string [email, ยาว 0..255]; `password`: string [ยาว 8..72]; `fullName`: string [ยาว 0..200]; `inviteCode?`: string [ยาว 1..200]
- **สำเร็จ `201`:** `AuthResponse` — สมัครสำเร็จ คืนผู้ใช้ + token
- **Errors:** `400`, `403`, `409`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/auth/student/register` — นักเรียนสมัครสมาชิก
- **สิทธิ์ (Auth):** `PUBLIC` | **Rate Limit:** registerLimiter (120 ครั้ง/1 ชม. ต่อ IP)
- **การทำงาน:** ถ้าแนบ `joinCode` จะเข้าห้องเรียนให้ทันที
- **Body (`application/json`):** `email`: string [email, ยาว 0..255]; `password`: string [ยาว 8..72]; `fullName`: string [ยาว 0..200]; `studentCode?`: string [ยาว 0..50]; `joinCode?`: string [ยาว 4..20]
- **สำเร็จ `201`:** `AuthResponse` — สมัครสำเร็จ คืนผู้ใช้ + token
- **Errors:** `400`, `404`, `409`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/auth/login` — เข้าสู่ระบบ (ต้องระบุบทบาท)
- **สิทธิ์ (Auth):** `PUBLIC` | **Rate Limit:** loginLimiter (10 ครั้ง/15 นาที ต่อ IP, นับเฉพาะครั้งที่ผิด)
- **การทำงาน:** ต้องส่ง `role` ให้ตรงกับบทบาทของบัญชี ถ้าไม่ตรงจะได้ `403`
- **Body (`application/json`):** `email`: string [email]; `password`: string [ยาว 0..128]; `role`: "TEACHER" | "STUDENT" [enum(TEACHER|STUDENT)]
  - ตัวอย่าง: `{"email":"teacher@demo.local","password":"Teacher123!","role":"TEACHER"}`
- **สำเร็จ `200`:** `AuthResponse` — เข้าสู่ระบบสำเร็จ
- **Errors:** `400`, `401`, `403`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/auth/refresh` — ต่ออายุ token (rotate refresh token)
- **สิทธิ์ (Auth):** `PUBLIC` | **Rate Limit:** refreshLimiter (30 ครั้ง/15 นาที ต่อ verified sub หรือ IP)
- **การทำงาน:** refresh token เก่าจะถูกเพิกถอนทันทีเมื่อต่ออายุสำเร็จ
- **Body (`application/json`):** `refreshToken`: string
- **สำเร็จ `200`:** `AuthResponse` — ต่ออายุสำเร็จ คืน token ชุดใหม่
- **Errors:** `400`, `401`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/auth/logout` — ออกจากระบบ (เพิกถอน refresh token)
- **สิทธิ์ (Auth):** `PUBLIC` | **Rate Limit:** logoutLimiter (30 ครั้ง/15 นาที ต่อ verified sub หรือ IP)
- **Body (`application/json`):** `refreshToken`: string
- **สำเร็จ `204`:** ไม่มี body (เพิกถอนเรียบร้อย)
- **Errors:** `400`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/auth/me` — ข้อมูลผู้ใช้ปัจจุบัน
- **สิทธิ์ (Auth):** `ทุกบทบาท (Bearer)` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **สำเร็จ `200`:** `{ user: User }` — ข้อมูลผู้ใช้
- **Errors:** `401`, `500` (รูปแบบ `ApiErrorResponse`)

#### `PATCH /api/auth/password` — เปลี่ยนรหัสผ่านของบัญชีตัวเอง
- **สิทธิ์ (Auth):** `ทุกบทบาท (Bearer)` | **Rate Limit:** changePasswordLimiter (10 ครั้ง/15 นาที ต่อ user)
- **การทำงาน:** ใช้ได้ทุกบทบาทที่เข้าสู่ระบบอยู่ (นักเรียน / ครู / ผู้ดูแล) — ต้องส่ง **รหัสผ่านปัจจุบัน** มาด้วยเสมอ เพื่อยืนยันตัวตน · เมื่อสำเร็จ refresh token ทุกตัวของบัญชีนี้จะถูกเพิกถอน (เครื่องอื่นต้องเข้าสู่ระบบใหม่) แล้วคืน token ชุดใหม่ให้เครื่องที่เรียก
- **Body (`application/json`):** `currentPassword`: string [ยาว 0..72]; `newPassword`: string [ยาว 8..72]
  - ตัวอย่าง: `{"currentPassword":"Student123!","newPassword":"NewPass1234"}`
- **สำเร็จ `200`:** `AuthResponse` — เปลี่ยนรหัสผ่านสำเร็จ คืนข้อมูลผู้ใช้ + token ชุดใหม่
- **Errors:** `400`, `401`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

### Courses (5 routes)

#### `GET /api/courses` — รายวิชาทั้งหมดของครู
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Query Params:** `q?`: string (ค้นหาจากรหัสหรือชื่อวิชา); `page?`: integer [ค่า 1..∞, ค่าเริ่มต้น=1] (ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า)); `limit?`: integer [ค่า 1..100, ค่าเริ่มต้น=20] (จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า))
- **สำเร็จ `200`:** `{ courses: Course[]; pagination?: Pagination }` — รายการรายวิชา (มี `pagination` เมื่อส่ง ?page/?limit)
- **Errors:** `400`, `401`, `403`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/courses` — สร้างรายวิชาใหม่
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Body (`application/json`):** `code`: string [ยาว 0..50]; `title`: string [ยาว 0..200]; `description?`: string | null [ยาว 0..2000]
- **สำเร็จ `201`:** `{ course: Course }` — สร้างสำเร็จ
- **Errors:** `400`, `401`, `403`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/courses/{courseId}` — รายละเอียดรายวิชา (พร้อมห้องเรียน)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `courseId` (string, uuid)
- **สำเร็จ `200`:** `{ course: Course }` — รายละเอียดรายวิชา
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `PATCH /api/courses/{courseId}` — แก้ไขรายวิชา
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `courseId` (string, uuid)
- **Body (`application/json`):** `code?`: string [ยาว 0..50]; `title?`: string [ยาว 0..200]; `description?`: string | null [ยาว 0..2000]
- **สำเร็จ `200`:** `{ course: Course }` — แก้ไขสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `DELETE /api/courses/{courseId}` — ลบรายวิชา
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ลบไม่ได้ถ้ายังมีข้อสอบผูกอยู่ → `409`
- **Path Params:** `courseId` (string, uuid)
- **สำเร็จ `200`:** `{ id?: string }` — ลบสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

### Classrooms (11 routes)

#### `POST /api/classrooms/join` — นักเรียนเข้าห้องเรียนด้วยรหัส (student)
- **สิทธิ์ (Auth):** `STUDENT | ADMIN` | **Rate Limit:** joinClassroomLimiter (10 ครั้ง/15 นาที ต่อ user, นับเฉพาะครั้งที่ผิด)
- **Body (`application/json`):** `joinCode`: string [ยาว 4..20]
- **สำเร็จ `201`:** `{ classroom: Classroom }` — เข้าห้องสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/classrooms` — ห้องเรียนทั้งหมดของครู (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Query Params:** `courseId?`: string [uuid]; `page?`: integer [ค่า 1..∞, ค่าเริ่มต้น=1] (ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า)); `limit?`: integer [ค่า 1..100, ค่าเริ่มต้น=20] (จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า))
- **สำเร็จ `200`:** `{ classrooms: Classroom[]; pagination?: Pagination }` — รายการห้องเรียน (มี `pagination` เมื่อส่ง ?page/?limit)
- **Errors:** `400`, `401`, `403`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/classrooms` — สร้างห้องเรียนใหม่ (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ระบบสร้าง `joinCode` ให้อัตโนมัติ — `courseId` ไม่บังคับ (ห้องเรียนไม่ผูกวิชาก็ได้)
- **Body (`application/json`):** `name`: string [ยาว 0..200]; `courseId?`: string | null [uuid]
- **สำเร็จ `201`:** `{ classroom: Classroom }` — สร้างสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/classrooms/{classroomId}` — รายละเอียดห้องเรียน + นักเรียน + ข้อสอบที่มอบหมาย (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `classroomId` (string, uuid)
- **สำเร็จ `200`:** `{ classroom: ClassroomDetail }` — รายละเอียดห้องเรียน
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `PATCH /api/classrooms/{classroomId}` — แก้ไขห้องเรียน (ชื่อ, รายวิชา, หรือสร้างรหัสเข้าห้องใหม่) (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `classroomId` (string, uuid)
- **Body (`application/json`):** `name?`: string [ยาว 1..200]; `courseId?`: string | null [uuid]; `regenerateJoinCode?`: boolean
- **สำเร็จ `200`:** `{ classroom: Classroom }` — แก้ไขสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `DELETE /api/classrooms/{classroomId}` — ลบห้องเรียน (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ลบไม่ได้ถ้ามีนักเรียนในห้องที่ส่งคำตอบข้อสอบที่มอบหมายให้ห้องนี้แล้ว → `409`
- **Path Params:** `classroomId` (string, uuid)
- **สำเร็จ `200`:** `{ id?: string }` — ลบสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/classrooms/{classroomId}/students` — รายชื่อนักเรียนในห้อง (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `classroomId` (string, uuid)
- **Query Params:** `page?`: integer [ค่า 1..∞, ค่าเริ่มต้น=1] (ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า)); `limit?`: integer [ค่า 1..100, ค่าเริ่มต้น=20] (จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า))
- **สำเร็จ `200`:** `{ students: StudentInClassroom[]; pagination?: Pagination }` — รายชื่อนักเรียน (มี `pagination` เมื่อส่ง ?page/?limit)
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/classrooms/{classroomId}/students` — เพิ่มนักเรียนเข้าห้อง — ปุ่ม "+" (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** heavyActionLimiter (30 ครั้ง/15 นาที ต่อ user)
- **การทำงาน:** ถ้ามีบัญชีอยู่แล้วให้ส่ง `studentId` / `email` / `studentCode` · ถ้ายังไม่มีให้ส่ง `email` + `fullName` เพื่อสร้างบัญชีใหม่ (คืน `temporaryPassword`)
- **Path Params:** `classroomId` (string, uuid)
- **Body (`application/json`):** `studentId?`: string [uuid]; `email?`: string [email]; `studentCode?`: string [ยาว 0..50]; `fullName?`: string [ยาว 0..200]; `password?`: string [ยาว 8..72]
- **สำเร็จ `201`:** `{ student?: User; temporaryPassword?: string | null }` — เพิ่มนักเรียนสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/classrooms/{classroomId}/students/export` — ส่งออกรายชื่อนักเรียนในห้องเป็น CSV (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** heavyActionLimiter (30 ครั้ง/15 นาที ต่อ user)
- **การทำงาน:** ตอบกลับเป็น `text/csv` (UTF-8 มี BOM เปิดใน Excel ได้ทันที)
- **Path Params:** `classroomId` (string, uuid)
- **สำเร็จ `200`:** `text/csv` — ไฟล์ CSV ของรายชื่อนักเรียน (Content-Disposition: attachment)
- **Errors:** `400`, `401`, `403`, `404`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/classrooms/{classroomId}/students/import` — นำเข้ารายชื่อนักเรียนจากไฟล์ CSV / Excel (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** importLimiter (10 ครั้ง/15 นาที ต่อ user)
- **การทำงาน:** อัปโหลดแบบ `multipart/form-data` ฟิลด์ชื่อ `file` (`.csv` หรือ `.xlsx`, ไม่เกิน 5 MB) · โครงไฟล์เหมือนแม่แบบจาก `GET /api/students/template` (1 แถว = 1 นักเรียน) · ตรวจทุกแถวก่อนแบบ all-or-nothing: ถ้ามีแถวผิดจะไม่นำเข้าสักคน แล้วคืน `error.details` เป็น `[{ row, message }]` ให้แก้ · คนที่มีบัญชีอยู่แล้วจะถูกผูกเข้าห้องให้ (ถ้าอยู่ในห้องนี้แล้ว = ข้าม) · คนใหม่จะถูกสร้างบัญชีพร้อมรหัสผ่าน (คืน `temporaryPassword`) · `?dryRun=true` = ตรวจและพรีวิวโดยไม่บันทึก (HTTP 200)
- **Path Params:** `classroomId` (string, uuid)
- **Query Params:** `dryRun?`: "true" | "false" [enum(true|false)] (`true` เพื่อตรวจไฟล์และพรีวิวโดยไม่บันทึก)
- **Body (`multipart/form-data`):** `file`: string [binary]
- **สำเร็จ `200`:** `{ classroomId: string; dryRun: true; total: integer; wouldCreate: integer; wouldEnroll: integer; wouldSkip: integer; students?: { row?: integer; email?: string; fullName?: string; studentCode?: string | null; status?: "created" | "enrolled" | "skipped" }[] }` — ผลการตรวจ (dryRun)
- **สำเร็จ `201`:** `{ classroomId: string; dryRun?: false; total: integer; created: integer; enrolled: integer; skipped: integer; message: string; students?: { row?: integer; email?: string; fullName?: string; studentCode?: string | null; status?: "created" | "enrolled" | "skipped"; temporaryPassword?: string | null }[] }` — นำเข้าสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

#### `DELETE /api/classrooms/{classroomId}/students/{studentId}` — เอานักเรียนออกจากห้อง (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `classroomId` (string, uuid), `studentId` (string, uuid)
- **สำเร็จ `200`:** `{ classroomId?: string; studentId?: string }` — เอาออกสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

### Students (6 routes)

#### `GET /api/students` — รายชื่อนักเรียนทั้งหมดของครู (รวมทุกห้อง)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Query Params:** `q?`: string (ค้นหาจากชื่อ / อีเมล / รหัสนักเรียน); `page?`: integer [ค่า 1..∞, ค่าเริ่มต้น=1] (ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า)); `limit?`: integer [ค่า 1..100, ค่าเริ่มต้น=20] (จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า))
- **สำเร็จ `200`:** `{ students: TeacherStudent[]; pagination?: Pagination }` — รายชื่อนักเรียน (มี `pagination` เมื่อส่ง ?page/?limit)
- **Errors:** `400`, `401`, `403`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/students` — เพิ่มนักเรียนใหม่ — ปุ่ม "+" (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** heavyActionLimiter (30 ครั้ง/15 นาที ต่อ user)
- **การทำงาน:** ถ้าแนบ `classroomId` จะเข้าห้องนั้นให้ทันที
- **Body (`application/json`):** `email`: string [email, ยาว 0..255]; `fullName`: string [ยาว 0..200]; `studentCode?`: string [ยาว 0..50]; `password?`: string [ยาว 8..72]; `classroomId?`: string [uuid]
- **สำเร็จ `201`:** `{ student?: User; temporaryPassword?: string | null }` — สร้างสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/students/template` — ดาวน์โหลดแม่แบบ CSV สำหรับนำเข้ารายชื่อนักเรียน (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ตอบกลับเป็น `text/csv` (UTF-8 มี BOM) · คอลัมน์: `รหัสนักเรียน`, `ชื่อ-นามสกุล`, `อีเมล`, `รหัสผ่าน` (รหัสนักเรียนและรหัสผ่านเว้นว่างได้)
- **สำเร็จ `200`:** `text/csv` — ไฟล์แม่แบบ CSV (Content-Disposition: attachment)
- **Errors:** `401`, `403`, `500` (รูปแบบ `ApiErrorResponse`)

#### `PATCH /api/students/{studentId}` — แก้ไขข้อมูลนักเรียน (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `studentId` (string, uuid)
- **Body (`application/json`):** `fullName?`: string [ยาว 0..200]; `email?`: string [email, ยาว 0..255]; `studentCode?`: string | null [ยาว 0..50]; `isActive?`: boolean
- **สำเร็จ `200`:** `{ student: User }` — แก้ไขสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `DELETE /api/students/{studentId}` — เอานักเรียนออกจากห้องเรียนของครูคนนี้ (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** **ไม่ลบบัญชีและไม่แตะข้อมูลของครูคนอื่น** — เอาเฉพาะ enrollment ในห้องเรียนที่ครูคนนี้เป็นเจ้าของออก ประวัติการส่งข้อสอบ/คำตอบยังอยู่ครบ · ถ้าต้องการปิดบัญชีให้ใช้ `PATCH` กับ `isActive: false`
- **Path Params:** `studentId` (string, uuid)
- **สำเร็จ `200`:** `{ id?: string; removedFromClassrooms?: integer }` — นำออกสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/students/{studentId}/reset-password` — รีเซ็ตรหัสผ่านนักเรียน (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** heavyActionLimiter (30 ครั้ง/15 นาที ต่อ user)
- **การทำงาน:** ถ้าไม่ส่ง `password` ระบบจะสุ่มให้ แล้วคืนค่ากลับมา
- **Path Params:** `studentId` (string, uuid)
- **Body (`application/json`):** `password?`: string [ยาว 8..72]
- **สำเร็จ `200`:** `{ password: string }` — รีเซ็ตสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

### Exams (20 routes)

#### `GET /api/exams` — ข้อสอบทั้งหมดของครู
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Query Params:** `status?`: "DRAFT" | "PUBLISHED" | "CLOSED" [enum(DRAFT|PUBLISHED|CLOSED)]; `courseId?`: string [uuid]; `page?`: integer [ค่า 1..∞, ค่าเริ่มต้น=1] (ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า)); `limit?`: integer [ค่า 1..100, ค่าเริ่มต้น=20] (จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า))
- **สำเร็จ `200`:** `{ exams: Exam[]; pagination?: Pagination }` — รายการข้อสอบ (มี `pagination` เมื่อส่ง ?page/?limit)
- **Errors:** `400`, `401`, `403`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/exams` — สร้างข้อสอบใหม่
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Body (`application/json`):** `title`: string [ยาว 0..200]; `description?`: string | null [ยาว 0..5000]; `courseId?`: string | null [uuid]; `timeLimitMinutes?`: integer | null [ค่า 1..1440]; `allowedIpRanges?`: string[] [จำนวน 0..50]; `defaultDisplayMode?`: DisplayMode [enum(SINGLE_PAGE|PAGINATED)]; `questionsPerPage?`: integer [ค่า 1..100]
  - ตัวอย่าง: `{"title":"สอบเก็บคะแนน บทที่ 1","timeLimitMinutes":60,"defaultDisplayMode":"PAGINATED","questionsPerPage":5,"allowedIpRanges":["203.0.113.0/24"]}`
- **สำเร็จ `201`:** `{ exam: Exam }` — สร้างสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/exams/default-cutoffs` — เกณฑ์ตัดเกรดมาตรฐาน A–F (ค่าเริ่มต้นของฟอร์ม)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **สำเร็จ `200`:** `{ cutoffs: GradeCutoffRule[] }` — เกณฑ์มาตรฐาน
- **Errors:** `401`, `403`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/exams/request-ip` — IP ปัจจุบันของผู้เรียก (teacher) — ช่วยตั้งค่า IP restriction
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** คืน `ip` (ตามที่ Express มองเห็น) + `normalizedIp` (รูปมาตรฐานที่เอาไปใส่ใน `allowedIpRanges` ได้เลย)
- **สำเร็จ `200`:** `{ ip: string; normalizedIp?: string | null; version?: 4 | 6 }` — IP ของผู้เรียก
- **Errors:** `401`, `403`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/exams/questions/import-template` — ดาวน์โหลดแม่แบบ CSV สำหรับนำเข้าข้อคำถาม (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ตอบกลับเป็น `text/csv` (UTF-8 มี BOM) · 1 แถว = 1 ข้อ ความกว้างคงที่ 10 คอลัมน์: `ประเภท`, `โจทย์`, `คะแนน`, `ตัวเลือก A`–`ตัวเลือก D`, `เฉลย`, `คำตอบอ้างอิง`, `คำอธิบาย` · คอลัมน์ `ประเภท` ใส่ `ปรนัย` / `อัตนัย` / `อัตนัยยาว` (หรือ `MULTIPLE_CHOICE` / `SHORT_ANSWER` / `LONG_ANSWER`) และเว้นว่างได้ (ระบบเดาให้จากตัวเลือกที่มี) · `เฉลย` ใส่ `A`–`D` (จำเป็นเฉพาะข้อปรนัย)
- **สำเร็จ `200`:** `text/csv` — ไฟล์แม่แบบ CSV (Content-Disposition: attachment)
- **Errors:** `401`, `403`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/exams/{examId}` — รายละเอียดข้อสอบ (พร้อมข้อคำถาม + เฉลย + เกณฑ์ + การมอบหมาย)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `examId` (string, uuid)
- **สำเร็จ `200`:** `{ exam: ExamDetail }` — รายละเอียดข้อสอบ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `PATCH /api/exams/{examId}` — แก้ไขข้อสอบ
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `examId` (string, uuid)
- **Body (`application/json`):** `title?`: string [ยาว 0..200]; `description?`: string | null [ยาว 0..5000]; `courseId?`: string | null [uuid]; `timeLimitMinutes?`: integer | null [ค่า 1..1440]; `allowedIpRanges?`: string[] [จำนวน 0..50]; `defaultDisplayMode?`: DisplayMode [enum(SINGLE_PAGE|PAGINATED)]; `questionsPerPage?`: integer [ค่า 1..100]
- **สำเร็จ `200`:** `{ exam: Exam }` — แก้ไขสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `DELETE /api/exams/{examId}` — ลบข้อสอบ
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `examId` (string, uuid)
- **Query Params:** `force?`: "true" | "false" [enum(true|false)] (`true` เพื่อลบแม้มีการส่งคำตอบแล้ว)
- **สำเร็จ `200`:** `{ id?: string }` — ลบสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/exams/{examId}/publish` — เปิดให้สอบ (PUBLISHED)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ต้องมีข้อคำถามอย่างน้อย 1 ข้อ และมอบหมายให้ห้องเรียนแล้วอย่างน้อย 1 ห้อง · ถ้ายังไม่ตั้งเกณฑ์ตัดเกรด ระบบใส่ A–F มาตรฐานให้
- **Realtime:** ยิง `exam:published` ถึงนักเรียนในห้องที่ได้รับมอบหมาย (เฉพาะครั้งแรกที่เปิดสอบ)
- **Path Params:** `examId` (string, uuid)
- **สำเร็จ `200`:** `{ exam: Exam }` — เปิดสอบสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/exams/{examId}/close` — ปิดการสอบ (CLOSED)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ปิดรับการทำข้อสอบ · หากยังมีใบคำตอบที่ทำค้างอยู่ (`IN_PROGRESS`) ระบบจะปิดและส่งให้อัตโนมัติ (ตรวจปรนัยและแจ้งครู)
- **Realtime:** ปิดส่งใบ `IN_PROGRESS` อัตโนมัติ และยิง `submission:submitted` ถึงครูเจ้าของข้อสอบ
- **Path Params:** `examId` (string, uuid)
- **สำเร็จ `200`:** `{ exam: Exam }` — ปิดสอบสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/exams/{examId}/questions` — เพิ่มข้อคำถาม
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ทำได้เฉพาะชุดข้อสอบสถานะ `DRAFT` · ข้อปรนัยต้องมีตัวเลือก ≥ 2, ป้าย (label) ไม่ซ้ำกัน, และมีเฉลย (`isCorrect = true`) 1 ตัวเลือกเท่านั้น · คะแนนเต็มของข้อสอบจะถูกคำนวณใหม่ให้อัตโนมัติ
- **Path Params:** `examId` (string, uuid)
- **Body (`application/json`):** `type`: QuestionType [enum(MULTIPLE_CHOICE|SHORT_ANSWER|LONG_ANSWER)]; `prompt`: string [ยาว 0..20000]; `points`: number [ค่า -∞..1000]; `order?`: integer [ค่า 0..∞]; `referenceText?`: string | null [ยาว 0..20000]; `explanation?`: string | null [ยาว 0..20000]; `choices?`: ChoiceInput[] [จำนวน 0..10]
- **สำเร็จ `201`:** `{ question: Question }` — เพิ่มสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `PUT /api/exams/{examId}/questions/order` — จัดลำดับข้อคำถามใหม่
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ทำได้เฉพาะชุดข้อสอบสถานะ `DRAFT` และรหัสข้อ (`id`) ต้องไม่ซ้ำกัน
- **Path Params:** `examId` (string, uuid)
- **Body (`application/json`):** `items`: { id: string; order: integer }[] [จำนวน 1..500]
- **สำเร็จ `200`:** `{ questions: { id?: string; order?: integer }[] }` — จัดลำดับสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/exams/{examId}/questions/import` — นำเข้าข้อคำถามจากไฟล์ CSV / Excel (teacher)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** importLimiter (10 ครั้ง/15 นาที ต่อ user)
- **การทำงาน:** อัปโหลดแบบ `multipart/form-data` ฟิลด์ชื่อ `file` (`.csv` หรือ `.xlsx`, ไม่เกิน 5 MB) · โครงไฟล์เหมือนแม่แบบจาก `GET /api/exams/questions/import-template` (1 แถว = 1 ข้อ) · ตรวจทุกแถวก่อนแบบ all-or-nothing: ถ้ามีแถวผิดจะไม่นำเข้าสักข้อ แล้วคืน `error.details` เป็น `[{ row, message }]` ให้แก้ · ทำได้เฉพาะชุดข้อสอบสถานะ `DRAFT` · `?dryRun=true` = ตรวจและพรีวิวโดยไม่บันทึก (HTTP 200)
- **Path Params:** `examId` (string, uuid)
- **Query Params:** `dryRun?`: "true" | "false" [enum(true|false)] (`true` เพื่อตรวจไฟล์และพรีวิวโดยไม่บันทึก)
- **Body (`multipart/form-data`):** `file`: string [binary]
- **สำเร็จ `200`:** `{ examId?: string; dryRun: true; imported?: 0; wouldImport: integer; incomingPoints?: number; totalsPoints?: number; totalsPointsAfter?: number; preview?: { index?: integer; type?: string; prompt?: string; points?: number; choices?: { label?: string; text?: string; isCorrect?: boolean }[] }[] }` — ผลการตรวจ (dryRun)
- **สำเร็จ `201`:** `{ examId: string; dryRun?: false; imported: integer; incomingPoints: number; totalsPoints: number; questions?: { id?: string; type?: string; prompt?: string; points?: number; order?: integer }[] }` — นำเข้าสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

#### `PATCH /api/exams/{examId}/questions/{questionId}` — แก้ไขข้อคำถาม
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ทำได้เฉพาะชุดข้อสอบสถานะ `DRAFT` · ถ้าส่ง `choices` มาใหม่ ตัวเลือกเดิมทั้งหมดจะถูกแทนที่ (ถ้าเปลี่ยนประเภทออกจาก `MULTIPLE_CHOICE` ตัวเลือกเดิมจะถูกลบ)
- **Path Params:** `examId` (string, uuid), `questionId` (string, uuid)
- **Body (`application/json`):** `type?`: QuestionType [enum(MULTIPLE_CHOICE|SHORT_ANSWER|LONG_ANSWER)]; `prompt?`: string [ยาว 0..20000]; `points?`: number [ค่า -∞..1000]; `order?`: integer [ค่า 0..∞]; `referenceText?`: string | null [ยาว 0..20000]; `explanation?`: string | null [ยาว 0..20000]; `choices?`: ChoiceInput[] [จำนวน 0..10]
- **สำเร็จ `200`:** `{ question: Question }` — แก้ไขสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `DELETE /api/exams/{examId}/questions/{questionId}` — ลบข้อคำถาม
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ทำได้เฉพาะชุดข้อสอบสถานะ `DRAFT`
- **Path Params:** `examId` (string, uuid), `questionId` (string, uuid)
- **สำเร็จ `200`:** `{ id?: string }` — ลบสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/exams/{examId}/cutoffs` — ดูเกณฑ์ตัดเกรดของข้อสอบ
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `examId` (string, uuid)
- **สำเร็จ `200`:** `{ cutoffs: GradeCutoff[] }` — เกณฑ์ตัดเกรด
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `PUT /api/exams/{examId}/cutoffs` — กำหนดเกณฑ์ตัดเกรดใหม่ (แทนที่ทั้งหมด)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** เกรดต้องไม่ซ้ำกัน · เมื่อเกณฑ์เปลี่ยน ระบบจะคิดเกรดของใบที่ตรวจแล้วใหม่ให้ทั้งหมด
- **Realtime:** คำนวณเกรดใหม่ และยิง `result:released` ถึงนักเรียนเจ้าของใบ `RELEASED` ที่เกรดเปลี่ยน
- **Path Params:** `examId` (string, uuid)
- **Body (`application/json`):** `cutoffs`: { grade: string; minPercent: number }[] [จำนวน 1..20]
  - ตัวอย่าง: `{"cutoffs":[{"grade":"A","minPercent":80},{"grade":"B","minPercent":70},{"grade":"F","minPercent":0}]}`
- **สำเร็จ `200`:** `{ cutoffs: GradeCutoff[] }` — บันทึกสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/exams/{examId}/assignments` — มอบหมายข้อสอบให้ห้องเรียน
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Realtime:** ถ้าข้อสอบเป็น `PUBLISHED` อยู่แล้ว จะยิง `exam:published` ถึงนักเรียนในห้องนั้น
- **Path Params:** `examId` (string, uuid)
- **Body (`application/json`):** `classroomId`: string [uuid]; `availableFrom?`: string | null [date-time]; `availableTo?`: string | null [date-time]
- **สำเร็จ `201`:** `{ assignment: ExamAssignment }` — มอบหมายสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `PATCH /api/exams/{examId}/assignments/{assignmentId}` — แก้ไขช่วงเวลาเปิด-ปิดการทำข้อสอบของการมอบหมาย
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `examId` (string, uuid), `assignmentId` (string, uuid)
- **Body (`application/json`):** `availableFrom?`: string | null [date-time]; `availableTo?`: string | null [date-time]
- **สำเร็จ `200`:** `{ assignment: ExamAssignment }` — แก้ไขสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `DELETE /api/exams/{examId}/assignments/{assignmentId}` — ยกเลิกการมอบหมาย
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `examId` (string, uuid), `assignmentId` (string, uuid)
- **สำเร็จ `200`:** `{ id?: string }` — ยกเลิกสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

### Grading (8 routes)

#### `GET /api/grading/exams/{examId}/submissions` — รายการส่งข้อสอบของทั้งชุด
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `examId` (string, uuid)
- **Query Params:** `status?`: "IN_PROGRESS" | "SUBMITTED" | "GRADED" | "RELEASED" [enum(IN_PROGRESS|SUBMITTED|GRADED|RELEASED)]; `classroomId?`: string [uuid] (กรองเฉพาะนักเรียนที่อยู่ในห้องเรียนนี้); `q?`: string (ค้นหาจากชื่อ อีเมล หรือรหัสนักเรียน); `page?`: integer [ค่า 1..∞, ค่าเริ่มต้น=1] (ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า)); `limit?`: integer [ค่า 1..100, ค่าเริ่มต้น=20] (จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า))
- **สำเร็จ `200`:** `{ submissions: SubmissionListItem[]; pagination?: Pagination }` — รายการการส่งข้อสอบ (มี `pagination` เมื่อส่ง ?page/?limit)
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/grading/exams/{examId}/release` — ปล่อยผลทั้งชุดข้อสอบ
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ปล่อยเฉพาะใบที่ตรวจครบทุกข้อแล้ว · ใบที่ยังตรวจไม่ครบจะถูกข้าม
- **Realtime:** ยิง `result:released` ถึงนักเรียนทุกคนที่ถูกปล่อยผลในรอบนี้
- **Path Params:** `examId` (string, uuid)
- **สำเร็จ `200`:** `{ released: integer; skipped: integer; message?: string }` — ผลการปล่อย
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/grading/exams/{examId}/finalize-expired` — ปิดและส่งใบคำตอบที่หมดเวลาทำแล้ว
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ค้นหาใบคำตอบสถานะ `IN_PROGRESS` ที่หมดเวลา (`expiresAt <= now`) ของข้อสอบชุดนี้ แล้วปิดส่ง + ตรวจปรนัยอัตโนมัติ (ไม่แตะใบที่ยังไม่หมดเวลาหรือไม่ได้จำกัดเวลา)
- **Realtime:** ยิง `submission:submitted` ต่อใบที่ถูกปิดส่งถึงครูเจ้าของข้อสอบ
- **Path Params:** `examId` (string, uuid)
- **สำเร็จ `200`:** `{ finalized: integer; submissionIds: string[] }` — ผลการปิดใบคำตอบที่หมดเวลา
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/grading/exams/{examId}/stats` — สถิติภาพรวมของข้อสอบ (สำหรับ dashboard)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** คะแนนนับเฉพาะใบที่ตรวจครบ (GRADED/RELEASED) · `needsGrading` = ยังมีข้อที่ไม่ถูกตรวจ · `pendingRelease` = ตรวจครบแล้วรอปล่อยผล
- **Path Params:** `examId` (string, uuid)
- **Query Params:** `classroomId?`: string [uuid] (กรองเฉพาะนักเรียนที่อยู่ในห้องเรียนนี้); `q?`: string (ค้นหาจากชื่อ อีเมล หรือรหัสนักเรียน)
- **สำเร็จ `200`:** `{ stats: ExamStats }` — สถิติของข้อสอบ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/grading/exams/{examId}/export` — ส่งออกผลคะแนนทั้งชุดเป็น CSV
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** heavyActionLimiter (30 ครั้ง/15 นาที ต่อ user)
- **การทำงาน:** ตอบกลับเป็น `text/csv` (UTF-8 มี BOM เปิดใน Excel ได้ทันที) · รองรับ `?status=`, `?classroomId=`, `?q=`
- **Path Params:** `examId` (string, uuid)
- **Query Params:** `status?`: SubmissionStatus [enum(IN_PROGRESS|SUBMITTED|GRADED|RELEASED)]; `classroomId?`: string [uuid]; `q?`: string
- **สำเร็จ `200`:** `text/csv` — ไฟล์ CSV ของผลคะแนน (Content-Disposition: attachment)
- **Errors:** `400`, `401`, `403`, `404`, `429`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/grading/submissions/{submissionId}` — รายละเอียดคำตอบทุกข้อ (สำหรับครูตรวจ)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Path Params:** `submissionId` (string, uuid)
- **สำเร็จ `200`:** `{ submission: GradingSubmission }` — รายละเอียดการส่งข้อสอบ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `PATCH /api/grading/answers/{answerId}` — ตรวจอัตนัย 1 ข้อ (ถูก/ไม่ถูก + หมายเหตุ)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ใช้กับข้ออัตนัยเท่านั้น (ปรนัยตรวจอัตโนมัติแล้ว → `400`) · ให้คะแนนเกินคะแนนเต็มไม่ได้ → `400` · ตรวจครบจะเปลี่ยนสถานะเป็น `GRADED` และคิดเกรดทันที
- **Realtime:** ยิง `submission:graded` ถึงครู (+ `result:released` ถึงนักเรียนถ้าใบนี้ปล่อยผลแล้ว)
- **Path Params:** `answerId` (string, uuid)
- **Body (`application/json`):** `isCorrect`: boolean; `awardedPoints?`: number [ค่า 0..∞]; `graderComment?`: string | null [ยาว 0..2000]
  - ตัวอย่าง: `{"isCorrect":false,"awardedPoints":1,"graderComment":"ขั้นตอนถูกแต่คำนวณตอนท้ายคลาดเคลื่อน"}`
- **สำเร็จ `200`:** `{ submission: GradingSubmission }` — ตรวจสำเร็จ คืนใบตอบที่อัปเดตแล้ว
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/grading/submissions/{submissionId}/release` — ปุ่ม "ส่งผลไปให้นักเรียน" (รายคน)
- **สิทธิ์ (Auth):** `TEACHER | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ต้องตรวจครบทุกข้อก่อน ถ้ายังเหลือจะได้ `422` (เรียกซ้ำเมื่อ RELEASED แล้วจะคืนข้อมูลเดิมโดยไม่แก้ releasedAt)
- **Realtime:** ยิง `result:released` ถึงนักเรียน (ถ้ายังไม่เคยปล่อยผลมาก่อน)
- **Path Params:** `submissionId` (string, uuid)
- **สำเร็จ `200`:** `{ submission: Submission }` — ปล่อยผลสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `422`, `500` (รูปแบบ `ApiErrorResponse`)

### Student — My (9 routes)

#### `GET /api/my/classrooms` — ห้องเรียนที่นักเรียนคนนี้อยู่ (student)
- **สิทธิ์ (Auth):** `STUDENT | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **Query Params:** `page?`: integer [ค่า 1..∞, ค่าเริ่มต้น=1] (ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า)); `limit?`: integer [ค่า 1..100, ค่าเริ่มต้น=20] (จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า))
- **สำเร็จ `200`:** `{ classrooms: StudentClassroom[]; pagination?: Pagination }` — รายการห้องเรียน (มี `pagination` เมื่อส่ง ?page/?limit)
- **Errors:** `400`, `401`, `403`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/my/exams` — ข้อสอบที่ได้รับมอบหมาย (student)
- **สิทธิ์ (Auth):** `STUDENT | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** โชว์คะแนน/เกรดของตัวเองเฉพาะเมื่อ `mySubmission.status = RELEASED`
- **Query Params:** `page?`: integer [ค่า 1..∞, ค่าเริ่มต้น=1] (ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า)); `limit?`: integer [ค่า 1..100, ค่าเริ่มต้น=20] (จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า))
- **สำเร็จ `200`:** `{ exams: StudentExamListItem[]; pagination?: Pagination }` — รายการข้อสอบ (มี `pagination` เมื่อส่ง ?page/?limit)
- **Errors:** `400`, `401`, `403`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/my/exams/{examId}` — รายละเอียดข้อสอบสำหรับนักเรียน (ไม่มีเฉลย)
- **สิทธิ์ (Auth):** `STUDENT | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ตัด `isCorrect` / `explanation` / `referenceText` / `points` ออกทั้งหมด · จะคืนรายการ `questions` เฉพาะเมื่อนักเรียนเริ่มทำ (`POST /submissions`) และใบตอบยังเป็น `IN_PROGRESS` (และยังไม่หมดเวลา) เท่านั้น — ก่อนเริ่มทำจะคืน `questions: []` พร้อม `questionsCount` · `mySubmission` ไม่มีคะแนน/เกรดจนกว่าจะ `RELEASED` · ถ้าข้อสอบตั้ง `allowedIpRanges` ไว้และ IP ผู้เรียกไม่อยู่ในรายการ จะได้ `403`
- **Path Params:** `examId` (string, uuid)
- **สำเร็จ `200`:** `{ exam: StudentExam }` — กระดาษข้อสอบ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/my/exams/{examId}/submissions` — เริ่มทำข้อสอบ (หรือทำใบเดิมต่อ)
- **สิทธิ์ (Auth):** `STUDENT | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ถ้าเคยเริ่มไว้และยังไม่ส่ง จะคืนใบเดิม · กำหนด `expiresAt` จาก `timeLimitMinutes` ของข้อสอบ (และไม่เกิน `availableTo`) · ถ้า IP ผู้เรียกไม่อยู่ใน `allowedIpRanges` ของข้อสอบ จะได้ `403`
- **Path Params:** `examId` (string, uuid)
- **Body (`application/json`):** `displayMode?`: DisplayMode [enum(SINGLE_PAGE|PAGINATED)]
- **สำเร็จ `201`:** `{ submission: StudentSubmission }` — เริ่มทำสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/my/submissions/{submissionId}` — สถานะการทำข้อสอบของตัวเอง (ไม่มีเฉลย/คะแนน)
- **สิทธิ์ (Auth):** `STUDENT | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** คะแนน/เกรดจะถูกตัดออกจนกว่าครูจะปล่อยผล (`RELEASED`)
- **Path Params:** `submissionId` (string, uuid)
- **สำเร็จ `200`:** `{ submission: StudentSubmission }` — สถานะใบตอบ
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

#### `PUT /api/my/submissions/{submissionId}/answers` — บันทึกคำตอบแบบ bulk
- **สิทธิ์ (Auth):** `STUDENT | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** เรียกซ้ำได้เรื่อย ๆ ระหว่างทำ · ข้อปรนัยส่ง `choiceId` · ข้ออัตนัยส่ง `textAnswer`
- **Path Params:** `submissionId` (string, uuid)
- **Body (`application/json`):** `answers`: { questionId: string; choiceId?: string | null; textAnswer?: string | null }[] [จำนวน 1..200]
- **สำเร็จ `200`:** `{ savedCount: integer; answers?: { questionId?: string; choiceId?: string | null; textAnswer?: string | null }[] }` — บันทึกสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `POST /api/my/submissions/{submissionId}/submit` — ส่งข้อสอบ
- **สิทธิ์ (Auth):** `STUDENT | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ปรนัยตรวจอัตโนมัติทันที แต่ **ยังไม่คืนคะแนน/เกรด** จนกว่าครูจะปล่อยผล (`RELEASED`) · สถานะเป็น `SUBMITTED` ("ส่งแล้ว รอตรวจ") · ส่งซ้ำจะได้ `409` · ตรวจ `allowedIpRanges` ด้วยหากข้อสอบตั้งไว้
- **Realtime:** ยิง `submission:submitted` ถึงครูเจ้าของข้อสอบ
- **Path Params:** `submissionId` (string, uuid)
- **Body (`application/json`):** `displayMode?`: DisplayMode [enum(SINGLE_PAGE|PAGINATED)]
- **สำเร็จ `200`:** `{ submission: StudentSubmission }` — ส่งสำเร็จ
- **Errors:** `400`, `401`, `403`, `404`, `409`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/my/results` — รายการผลสอบของตัวเอง
- **สิทธิ์ (Auth):** `STUDENT | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** ยังไม่ปล่อยผล → ไม่มีฟิลด์คะแนน/เกรด และ `pendingTeacherAction = true`
- **Query Params:** `examId?`: string [uuid]; `page?`: integer [ค่า 1..∞, ค่าเริ่มต้น=1] (ลำดับหน้า เริ่มที่ 1 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า)); `limit?`: integer [ค่า 1..100, ค่าเริ่มต้น=20] (จำนวนรายการต่อหน้า 1–100 (ส่งเฉพาะเมื่อต้องการแบ่งหน้า))
- **สำเร็จ `200`:** `{ results: StudentResultListItem[]; pagination?: Pagination }` — รายการผลสอบ (มี `pagination` เมื่อส่ง ?page/?limit)
- **Errors:** `400`, `401`, `403`, `500` (รูปแบบ `ApiErrorResponse`)

#### `GET /api/my/results/{submissionId}` — ผลสอบ + เฉลย + หมายเหตุครู
- **สิทธิ์ (Auth):** `STUDENT | ADMIN` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** **ต้องเป็น `RELEASED` เท่านั้น** ไม่งั้นได้ `403` · เห็นเฉพาะผลของตัวเอง
- **Path Params:** `submissionId` (string, uuid)
- **สำเร็จ `200`:** `{ result: StudentResult }` — ผลสอบฉบับเต็ม
- **Errors:** `400`, `401`, `403`, `404`, `500` (รูปแบบ `ApiErrorResponse`)

### System (4 routes)

#### `GET /health` — ตรวจสอบสถานะเซิร์ฟเวอร์และฐานข้อมูล
- **สิทธิ์ (Auth):** `PUBLIC` | **Rate Limit:** ไม่มี
- **สำเร็จ `200`:** `{ status?: string; database?: "ok" | "error"; uptime?: number; timestamp?: string }` — เซิร์ฟเวอร์และฐานข้อมูลทำงานปกติ
- **Error `503`:** `{ status: "degraded", database: "error", uptime: number, timestamp: string }` (ไม่ใช่ `ApiErrorResponse`)

#### `GET /api` — รายการ endpoint ทั้งหมด
- **สิทธิ์ (Auth):** `PUBLIC` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **สำเร็จ `200`:** `object` — แผนที่ endpoint

#### `GET /api/docs/openapi.json` — OpenAPI spec (JSON)
- **สิทธิ์ (Auth):** `PUBLIC` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **สำเร็จ `200`:** `object` — OpenAPI 3.0 document

#### `GET /api/docs` — Swagger UI (HTML)
- **สิทธิ์ (Auth):** `PUBLIC` | **Rate Limit:** globalApiLimiter (600 ครั้ง/15 นาที)
- **การทำงาน:** หน้าเว็บทดลองยิง API แบบโต้ตอบ · ปิดอัตโนมัติใน production เว้นแต่ตั้ง DOCS_ENABLED=true
- **สำเร็จ `200`:** `text/html` — หน้า HTML ของ Swagger UI

## 6. สัญญา Realtime (Socket.IO)

```ts
import { io, Socket } from "socket.io-client";

const socket: Socket = io(ORIGIN_WITHOUT_API_PREFIX, {
  auth: { token: accessToken }, // JWT access token
  path: "/socket.io",
});

// Event จาก Server -> Client
socket.on("connected", (p: { userId: string; role: Role; room: string; serverTime: string }) => {});
socket.on("exam:published", (p: { examId: string; title: string; serverTime: string }) => { /* นักเรียน: refetch GET /api/my/exams */ });
socket.on("submission:submitted", (p: { examId: string; submissionId: string; studentId: string; serverTime: string }) => { /* ครู: refetch รายการส่ง/สถิติ */ });
socket.on("submission:graded", (p: { examId: string; submissionId: string; answerId: string; serverTime: string }) => { /* ครู: refetch รายละเอียดใบตอบ */ });
socket.on("result:released", (p: { examId: string; submissionId?: string; serverTime: string }) => { /* นักเรียน: refetch GET /api/my/results */ });

// Event จาก Client -> Server
socket.emit("ping", (ack: { pong: true; serverTime: string }) => {});

// การจัดการ Error
socket.on("connect_error", (err) => {
  // ข้อความอาจมี UNAUTHORIZED หรือ TOO_MANY_CONNECTIONS
  // ถ้าเป็น UNAUTHORIZED: ให้ refresh accessToken แล้วอัปเดต socket.auth = { token } ก่อน reconnect
});
```

## 7. Checklist การเชื่อมต่อสำหรับ AI ฝั่ง Frontend

- [ ] สร้าง HTTP client กลางที่แนบ `Authorization: Bearer <accessToken>` และทำ single-flight `POST /api/auth/refresh` เมื่อเจอ `401`
- [ ] ฟอร์ม Login ส่ง `role` (`"TEACHER"` หรือ `"STUDENT"`) เสมอ
- [ ] หน้าสมัครครูรองรับช่อง `inviteCode` (optional)
- [ ] ตรวจรหัสผ่านฝั่ง client ให้ยาว `8..72` ตัวอักษร **และ** ไม่เกิน `72` UTF-8 bytes
- [ ] Flow ทำข้อสอบของนักเรียน **ต้องเรียก `POST /api/my/exams/:examId/submissions` ก่อน `GET /api/my/exams/:examId`** เพื่อรับ `questions`
- [ ] Auto-save คำตอบผ่าน `PUT /api/my/submissions/:submissionId/answers` (1–200 ข้อ/ครั้ง) และห้ามส่ง `choiceId` ในข้ออัตนัย
- [ ] หน้าผลสอบนักเรียนแสดงคะแนน/เฉลย/หมายเหตุครูเฉพาะเมื่อ `status === "RELEASED"`
- [ ] หน้าตรวจของครูเรียก `PATCH /api/grading/answers/:answerId` เฉพาะข้ออัตนัย (`SHORT_ANSWER`/`LONG_ANSWER`, ทศนิยม ≤ 2 ตำแหน่ง)
- [ ] หน้านำเข้า CSV/XLSX รองรับ `?dryRun=true` และแสดง error รายแถวจาก `error.details` (`row`, `message`)
- [ ] ปุ่มดาวน์โหลด CSV Export / Template ใช้ `fetch` พร้อม token → `Blob` และแปลงชื่อไฟล์ไทยด้วย `parseDownloadFilename`
- [ ] หน้า `GET /api/classrooms/:classroomId` เทียบ `classroom.studentsCount` กับ `classroom.students.length` ถ้าเกิน `500` ให้เรียก `GET /api/classrooms/:classroomId/students` แบบแบ่งหน้า
- [ ] Socket.IO แนบ `auth: { token }`, reconnect เมื่อได้ token ใหม่ และใช้ event เพื่อ refetch REST ครบทั้ง 4 event

