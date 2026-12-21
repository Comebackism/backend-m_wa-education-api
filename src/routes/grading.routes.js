import { Router } from 'express';
import { z } from 'zod';
import { validate } from '../middleware/validate.js';
import { authenticate, teacherOnly } from '../middleware/auth.js';
import { heavyActionLimiter } from '../middleware/rateLimit.js';
import { idParams, maxTwoDecimals, optionalQueryString, uuid, withPagination } from '../validators/common.js';
import * as gradingService from '../services/grading.service.js';

const router = Router();

router.use(authenticate, teacherOnly);

const submissionStatus = z.enum(['IN_PROGRESS', 'SUBMITTED', 'GRADED', 'RELEASED']);
const gradingFilterFields = {
  classroomId: uuid.optional(),
  q: optionalQueryString,
};

// รายการส่งข้อสอบของทั้งชุด
router.get(
  '/exams/:examId/submissions',
  validate({
    params: idParams('examId'),
    query: withPagination({ status: submissionStatus.optional(), ...gradingFilterFields }),
  }),
  async (req, res) => {
    const { items: submissions, pagination } = await gradingService.listExamSubmissions(
      req.user,
      req.params.examId,
      req.validatedQuery,
    );
    res.json({ submissions, ...(pagination ? { pagination } : {}) });
  },
);

// ปล่อยผลทั้งชุด (เฉพาะคนที่ตรวจครบ)
router.post('/exams/:examId/release', validate({ params: idParams('examId') }), async (req, res) => {
  const result = await gradingService.releaseExamResults(req.user, req.params.examId);
  res.json(result);
});

// ปิดและส่งใบคำตอบที่หมดเวลาทำแล้ว (IN_PROGRESS + expiresAt <= now) ของข้อสอบชุดนี้
router.post('/exams/:examId/finalize-expired', validate({ params: idParams('examId') }), async (req, res) => {
  const result = await gradingService.finalizeExpiredSubmissions(req.user, req.params.examId);
  res.json(result);
});

// สถิติภาพรวมของข้อสอบชุดนี้ (ไว้ทำ dashboard: รอตรวจ/รอปล่อยผล, คะแนนเฉลี่ย, อัตราตอบถูกต่อข้อ)
router.get(
  '/exams/:examId/stats',
  validate({ params: idParams('examId'), query: z.object(gradingFilterFields) }),
  async (req, res) => {
    const stats = await gradingService.getExamStats(req.user, req.params.examId, req.validatedQuery);
    res.json({ stats });
  },
);

// ส่งออกผลคะแนนทั้งชุดเป็น CSV (รองรับ ?status=, ?classroomId=, ?q=)
router.get(
  '/exams/:examId/export',
  heavyActionLimiter,
  validate({
    params: idParams('examId'),
    query: z.object({ status: submissionStatus.optional(), ...gradingFilterFields }),
  }),
  async (req, res) => {
    const { filename, title, content } = await gradingService.exportExamResultsCsv(
      req.user,
      req.params.examId,
      req.validatedQuery,
    );

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    // filename แบบ ASCII สำหรับ client เก่า + filename* แบบ UTF-8 ให้ชื่อไฟล์ภาษาไทยอ่านออก
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="${filename}"; filename*=UTF-8''${encodeURIComponent(`${title}-results.csv`)}`,
    );
    res.send(content);
  },
);

// รายละเอียดคำตอบทุกข้อของนักเรียน 1 คน
router.get('/submissions/:submissionId', validate({ params: idParams('submissionId') }), async (req, res) => {
  const submission = await gradingService.getSubmissionDetail(req.user, req.params.submissionId);
  res.json({ submission });
});

// ตรวจอัตนัย 1 ข้อ: ตัดสินถูก/ไม่ถูก + หมายเหตุ + (ปรับคะแนนได้)
router.patch(
  '/answers/:answerId',
  validate({
    params: idParams('answerId'),
    body: z.object({
      isCorrect: z.boolean({ error: 'ต้องระบุ isCorrect (true = ถูก, false = ไม่ถูก)' }),
      awardedPoints: maxTwoDecimals(z.coerce.number().min(0), 'คะแนนต้องมีทศนิยมไม่เกิน 2 ตำแหน่ง').optional(),
      graderComment: z.string().max(2000).nullish(),
    }),
  }),
  async (req, res) => {
    const submission = await gradingService.gradeAnswer(req.user, req.params.answerId, req.body);
    res.json({ submission });
  },
);

// ปุ่ม "ส่งผลไปให้นักเรียน"
router.post(
  '/submissions/:submissionId/release',
  validate({ params: idParams('submissionId') }),
  async (req, res) => {
    const submission = await gradingService.releaseSubmission(req.user, req.params.submissionId);
    res.json({ submission });
  },
);

export default router;
