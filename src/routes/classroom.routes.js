import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { authenticate, studentOnly, teacherOnly } from '../middleware/auth.js';
import { heavyActionLimiter, importLimiter, joinClassroomLimiter } from '../middleware/rateLimit.js';
import { uploadSingleFile } from '../middleware/upload.js';
import { idParams, uuid, booleanQuery, withPagination, passwordSchema } from '../validators/common.js';
import { ApiError } from '../lib/errors.js';
import * as classroomService from '../services/classroom.service.js';

const router = Router();

router.use(authenticate);

const createClassroomBody = z.object({
  name: z.string().trim().min(1).max(200),
  courseId: uuid.optional(), /// ไม่บังคับ — ห้องเรียนไม่จำเป็นต้องมีรายวิชา
});

// นักเรียน: เข้าห้องเรียนด้วยรหัส
router.post(
  '/join',
  studentOnly,
  joinClassroomLimiter,
  validate({ body: z.object({ joinCode: z.string().trim().min(4).max(20) }) }),
  async (req, res) => {
    const classroom = await classroomService.joinClassroom(req.user.id, req.body.joinCode);
    res.status(201).json({ classroom });
  },
);

// ครู: จัดการห้องเรียน
router.use(teacherOnly);

const addStudentBody = z.object({
  studentId: uuid.optional(),
  email: z.email().optional(),
  studentCode: z.string().trim().min(1).max(50).optional(),
  fullName: z.string().trim().min(1).max(200).optional(),
  password: passwordSchema.optional(),
});

const classroomIdParams = idParams('classroomId');

router.get('/', validate({ query: withPagination({ courseId: uuid.optional() }) }), async (req, res) => {
  const { items: classrooms, pagination } = await classroomService.listClassrooms(
    req.user,
    req.validatedQuery,
  );
  res.json({ classrooms, ...(pagination ? { pagination } : {}) });
});

router.post('/', validate({ body: createClassroomBody }), async (req, res) => {
  const classroom = await classroomService.createClassroom(req.user, req.body);
  res.status(201).json({ classroom });
});

router.get('/:classroomId', validate({ params: classroomIdParams }), async (req, res) => {
  const classroom = await classroomService.getClassroomDetail(req.user, req.params.classroomId);
  res.json({ classroom });
});

const updateClassroomBody = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    courseId: uuid.nullish(),
    regenerateJoinCode: z.boolean().optional(),
  })
  .refine(
    (data) => data.name !== undefined || data.courseId !== undefined || data.regenerateJoinCode === true,
    { message: 'ต้องระบุข้อมูลที่ต้องการแก้ไขอย่างน้อย 1 ฟิลด์' },
  );

router.patch(
  '/:classroomId',
  validate({ params: classroomIdParams, body: updateClassroomBody }),
  async (req, res) => {
    const classroom = await classroomService.updateClassroom(req.user, req.params.classroomId, req.body);
    res.json({ classroom });
  },
);

router.delete('/:classroomId', validate({ params: classroomIdParams }), async (req, res) => {
  const result = await classroomService.deleteClassroom(req.user, req.params.classroomId);
  res.json(result);
});

// รายชื่อนักเรียนในห้อง
router.get(
  '/:classroomId/students',
  validate({ params: classroomIdParams, query: withPagination() }),
  async (req, res) => {
    await classroomService.ensureOwned(req.user, req.params.classroomId);
    const { items: students, pagination } = await classroomService.listStudents(
      req.params.classroomId,
      req.validatedQuery,
    );
    res.json({ students, ...(pagination ? { pagination } : {}) });
  },
);

// ส่งออกรายชื่อนักเรียนในห้องเป็น CSV
router.get(
  '/:classroomId/students/export',
  heavyActionLimiter,
  validate({ params: classroomIdParams }),
  async (req, res) => {
    const { filename, classroomName, content } = await classroomService.exportClassroomStudentsCsv(
      req.user,
      req.params.classroomId,
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(`${classroomName}-students.csv`)}`,
    );
    res.send(content);
  },
);

// นำเข้ารายชื่อนักเรียนจากไฟล์ CSV / .xlsx (multipart, ฟิลด์ชื่อ "file")
// ?dryRun=true → ตรวจไฟล์และพรีวิวโดยไม่บันทึก
router.post(
  '/:classroomId/students/import',
  importLimiter,
  validate({ params: classroomIdParams, query: z.object({ dryRun: booleanQuery }) }),
  uploadSingleFile('file'),
  async (req, res) => {
    if (!req.file) throw ApiError.badRequest('ต้องแนบไฟล์ในฟิลด์ "file" (.csv หรือ .xlsx)');

    const result = await classroomService.importStudentsFromFile(
      req.user,
      req.params.classroomId,
      { buffer: req.file.buffer, filename: req.file.originalname },
      { dryRun: req.validatedQuery?.dryRun === true },
    );

    res.status(result.dryRun ? 200 : 201).json(result);
  },
);

// เพิ่มนักเรียนเข้าห้อง (ปุ่ม "+")
router.post(
  '/:classroomId/students',
  heavyActionLimiter,
  validate({
    params: classroomIdParams,
    body: addStudentBody.refine((data) => Boolean(data.studentId || data.email || data.studentCode), {
      message: 'ต้องระบุ studentId, email หรือ studentCode อย่างใดอย่างหนึ่ง',
    }),
  }),
  async (req, res) => {
    const result = await classroomService.addStudentToClassroom(req.user, req.params.classroomId, req.body);
    res.status(201).json(result);
  },
);

// เอานักเรียนออกจากห้อง
router.delete(
  '/:classroomId/students/:studentId',
  validate({ params: z.object({ classroomId: uuid, studentId: uuid }) }),
  async (req, res) => {
    const result = await classroomService.removeStudentFromClassroom(
      req.user,
      req.params.classroomId,
      req.params.studentId,
    );
    res.json(result);
  },
);

export default router;
