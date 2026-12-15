import { prisma } from '../lib/prisma.js';
import { ApiError } from '../lib/errors.js';
import { getOwnedExam, getOwnedSubmission, actorId, isAdminActor } from '../lib/access.js';
import { recalculateExamSubmissions, recalculateSubmission, round2 } from '../lib/grading.js';
import { serializeTeacherSubmission, toNumber } from '../lib/serialize.js';
import { toCsv } from '../lib/csv.js';
import { emitToUser, emitToUsers } from '../realtime/emit.js';
import { RealtimeEvent } from '../realtime/events.js';
import { parsePagination, runPaginated } from '../lib/pagination.js';

const studentSelect = { select: { id: true, fullName: true, email: true, studentCode: true } };

export async function listExamSubmissions(teacherId, examId, { status, page, limit } = {}) {
  await getOwnedExam(teacherId, examId);

  const where = { examId, ...(status ? { status } : {}) };

  const { items: submissions, pagination } = await runPaginated(
    parsePagination({ page, limit }),
    (pageArgs = {}) =>
      prisma.submission.findMany({
        where,
        include: {
          student: studentSelect,
          // นับจากคำตอบที่ยังไม่ตรวจ (isCorrect = null) ไม่ใช่จาก totalScore
          // เพราะข้อผสมอาจมีคะแนนปรนัยแล้วแต่ยังเหลืออัตนัยที่ต้องตรวจ
          _count: { select: { answers: { where: { isCorrect: null } } } },
        },
        orderBy: [{ submittedAt: 'desc' }, { createdAt: 'desc' }, { id: 'asc' }],
        ...pageArgs,
      }),
    () => prisma.submission.count({ where }),
  );

  const rows = submissions.map((submission) => {
    const { _count, ...rest } = submission;
    const ungradedCount = _count.answers;
    const serialized = serializeTeacherSubmission(rest);
    return {
      ...serialized,
      ungradedCount,
      needsGrading: submission.status === 'SUBMITTED' && ungradedCount > 0,
    };
  });

  return { items: rows, pagination };
}

/** รายละเอียดการส่ง + คำตอบทุกข้อ ให้ครูตรวจ */
export async function getSubmissionDetail(teacherId, submissionId) {
  const submission = await getOwnedSubmission(teacherId, submissionId, {
    student: studentSelect,
    exam: { select: { id: true, title: true, totalsPoints: true } },
    answers: {
      include: {
        question: { include: { choices: { orderBy: { order: 'asc' } } } },
      },
      orderBy: { question: { order: 'asc' } },
    },
  });

  const ungradedCount = submission.answers.filter((answer) => answer.isCorrect === null).length;

  return {
    ...serializeTeacherSubmission(submission),
    ungradedCount,
    answers: submission.answers.map((answer) => ({
      id: answer.id,
      questionId: answer.questionId,
      type: answer.question.type,
      prompt: answer.question.prompt,
      points: toNumber(answer.question.points),
      referenceText: answer.question.referenceText,
      explanation: answer.question.explanation,
      choices: answer.question.choices,
      choiceId: answer.choiceId,
      textAnswer: answer.textAnswer,
      correctChoiceId: answer.question.choices.find((choice) => choice.isCorrect)?.id ?? null,
      isCorrect: answer.isCorrect,
      autoGraded: answer.autoGraded,
      awardedPoints: toNumber(answer.awardedPoints),
      graderComment: answer.graderComment,
    })),
  };
}

/**
 * ครูตรวจอัตนัย: ตัดสินถูก/ไม่ถูก + ใส่หมายเหตุ (และปรับคะแนนได้)
 * ปรนัยถูกตรวจอัตโนมัติแล้ว จึงไม่ให้แก้ผ่าน endpoint นี้
 */
export async function gradeAnswer(teacherId, answerId, payload) {
  const answer = await prisma.answer.findUnique({
    where: { id: answerId },
    include: { question: true, submission: { include: { exam: true } } },
  });

  if (!answer) throw ApiError.notFound('ไม่พบคำตอบข้อนี้');
  if (!isAdminActor(teacherId) && answer.submission.exam.teacherId !== actorId(teacherId)) {
    throw ApiError.forbidden('คำตอบนี้ไม่อยู่ในข้อสอบของคุณ');
  }
  if (answer.question.type === 'MULTIPLE_CHOICE') {
    throw ApiError.badRequest('ข้อปรนัยถูกตรวจอัตโนมัติแล้ว ไม่ต้องตรวจเอง');
  }
  if (answer.submission.status === 'IN_PROGRESS') {
    throw ApiError.conflict('นักเรียนยังไม่ส่งข้อสอบชุดนี้');
  }

  const maxPoints = toNumber(answer.question.points);
  const awardedPoints =
    payload.awardedPoints !== undefined ? payload.awardedPoints : payload.isCorrect ? maxPoints : 0;

  if (awardedPoints < 0 || awardedPoints > maxPoints) {
    throw ApiError.badRequest(`คะแนนที่ให้ต้องอยู่ระหว่าง 0 ถึง ${maxPoints}`);
  }

  await prisma.answer.update({
    where: { id: answerId },
    data: {
      isCorrect: payload.isCorrect,
      awardedPoints: round2(awardedPoints),
      graderComment: payload.graderComment ?? null,
      gradedById: actorId(teacherId),
      gradedAt: new Date(),
    },
  });

  // คิดคะแนน + สถานะใหม่ทันที (ตรวจครบเมื่อไรก็เป็น GRADED + ได้เกรดเลย)
  await recalculateSubmission(answer.submissionId);

  // แจ้งครูด้วยกันเอง (แท็บ/อุปกรณ์อื่น) ให้รีเฟรชความคืบหน้าการตรวจ
  emitToUser(actorId(teacherId), RealtimeEvent.SUBMISSION_GRADED, {
    examId: answer.submission.examId,
    submissionId: answer.submissionId,
    answerId,
  });

  return getSubmissionDetail(teacherId, answer.submissionId);
}

/** ปุ่ม "ส่งผลไปให้นักเรียน" */
export async function releaseSubmission(teacherId, submissionId) {
  const submission = await getOwnedSubmission(teacherId, submissionId);
  if (submission.status === 'IN_PROGRESS') throw ApiError.conflict('นักเรียนยังไม่ส่งข้อสอบชุดนี้');

  const ungraded = await prisma.answer.count({ where: { submissionId, isCorrect: null } });
  if (ungraded > 0) throw ApiError.unprocessable(`ยังตรวจไม่ครบ เหลืออีก ${ungraded} ข้อ`);

  await recalculateSubmission(submissionId);

  const released = serializeTeacherSubmission(
    await prisma.submission.update({
      where: { id: submissionId },
      data: { status: 'RELEASED', releasedAt: new Date() },
    }),
  );

  // แจ้งนักเรียนทันทีว่าดูผลได้แล้ว (ก่อนหน้านี้จะถูกซ่อนไว้)
  emitToUser(submission.studentId, RealtimeEvent.RESULT_RELEASED, {
    examId: submission.examId,
    submissionId,
  });

  return released;
}

/** ปล่อยผลทั้งชุดข้อสอบ (เฉพาะคนที่ตรวจครบแล้ว) */
export async function releaseExamResults(teacherId, examId) {
  await getOwnedExam(teacherId, examId);

  // หาใบที่ "ตรวจครบ" ด้วย 1 query — ไม่ดึงคำตอบทุกแถวเข้ามาใน Node
  const candidates = await prisma.$queryRaw`
    SELECT s."id", s."studentId",
           EXISTS (
             SELECT 1 FROM "answers" AS a
             WHERE a."submissionId" = s."id" AND a."isCorrect" IS NULL
           ) AS "hasUngraded"
    FROM "submissions" AS s
    WHERE s."examId" = ${examId}::uuid
      AND s."status" IN ('SUBMITTED'::"SubmissionStatus", 'GRADED'::"SubmissionStatus")
  `;

  const ready = candidates.filter((submission) => !submission.hasUngraded);
  const skipped = candidates.length - ready.length;

  await recalculateExamSubmissions(examId, { submissionIds: ready.map((submission) => submission.id) });

  const result = await prisma.submission.updateMany({
    where: { id: { in: ready.map((submission) => submission.id) } },
    data: { status: 'RELEASED', releasedAt: new Date() },
  });

  // แจ้งนักเรียนทุกคนที่ถูกปล่อยผลในรอบนี้
  emitToUsers(
    ready.map((submission) => submission.studentId),
    RealtimeEvent.RESULT_RELEASED,
    { examId },
  );

  return {
    released: result.count,
    skipped,
    message:
      skipped > 0
        ? `ปล่อยผลแล้ว ${result.count} คน (ข้าม ${skipped} คนที่ยังตรวจไม่ครบ)`
        : `ปล่อยผลแล้ว ${result.count} คน`,
  };
}

/**
 * สถิติภาพรวมของข้อสอบ 1 ชุด (สำหรับหน้าตรวจ/dashboard ของครู) — read-only
 * ครอบคลุม: จำนวนใบตามสถานะ, งานที่ยังต้องตรวจ/รอปล่อยผล,
 * คะแนนเฉลี่ย–สูงสุด–ต่ำสุด, การกระจายเกรด และอัตราตอบถูกของแต่ละข้อ
 */
export async function getExamStats(teacherId, examId) {
  const exam = await getOwnedExam(teacherId, examId, {
    questions: {
      orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
      select: { id: true, type: true, prompt: true, points: true, order: true },
    },
    cutoffs: { orderBy: { minPercent: 'desc' } },
  });

  // รวมสถิติใน DB ทั้งหมด — ไม่โหลด submission/answer ทุกแถวเข้ามาใน Node
  const [statusRows, needsGradingRow, scoreRow, gradeRows, questionRows] = await Promise.all([
    prisma.$queryRaw`
      SELECT s."status", COUNT(*)::int AS "count"
      FROM "submissions" AS s
      WHERE s."examId" = ${examId}::uuid
      GROUP BY s."status"
    `,
    prisma.$queryRaw`
      SELECT COUNT(*)::int AS "count"
      FROM "submissions" AS s
      WHERE s."examId" = ${examId}::uuid
        AND s."status" = 'SUBMITTED'::"SubmissionStatus"
        AND EXISTS (
          SELECT 1 FROM "answers" AS a
          WHERE a."submissionId" = s."id" AND a."isCorrect" IS NULL
        )
    `,
    prisma.$queryRaw`
      SELECT COUNT(*)::int AS "scoredCount",
             COALESCE(AVG(s."totalScore"), 0)::float8 AS "averageTotal",
             COALESCE(AVG(s."percent"), 0)::float8 AS "averagePercent",
             COALESCE(MAX(s."totalScore"), 0)::float8 AS "highest",
             COALESCE(MIN(s."totalScore"), 0)::float8 AS "lowest"
      FROM "submissions" AS s
      WHERE s."examId" = ${examId}::uuid
        AND s."status" IN ('GRADED'::"SubmissionStatus", 'RELEASED'::"SubmissionStatus")
    `,
    prisma.$queryRaw`
      SELECT s."grade", COUNT(*)::int AS "count"
      FROM "submissions" AS s
      WHERE s."examId" = ${examId}::uuid
        AND s."status" IN ('GRADED'::"SubmissionStatus", 'RELEASED'::"SubmissionStatus")
        AND s."grade" IS NOT NULL
      GROUP BY s."grade"
    `,
    prisma.$queryRaw`
      SELECT a."questionId",
             (COUNT(*) FILTER (
               WHERE a."choiceId" IS NOT NULL
                  OR (a."textAnswer" IS NOT NULL AND a."textAnswer" <> '')
             ))::int AS "answeredCount",
             (COUNT(*) FILTER (WHERE a."isCorrect" IS NOT NULL))::int AS "gradedCount",
             (COUNT(*) FILTER (WHERE a."isCorrect" = true))::int AS "correctCount",
             COALESCE(SUM(CASE WHEN a."awardedPoints" IS NOT NULL THEN a."awardedPoints" ELSE 0 END), 0)::float8
               AS "awardedSum"
      FROM "answers" AS a
      JOIN "submissions" AS s ON s."id" = a."submissionId"
      WHERE s."examId" = ${examId}::uuid
      GROUP BY a."questionId"
    `,
  ]);

  const counts = { IN_PROGRESS: 0, SUBMITTED: 0, GRADED: 0, RELEASED: 0 };
  let totalSubmissions = 0;
  for (const row of statusRows) {
    counts[row.status] = row.count;
    totalSubmissions += row.count;
  }
  const needsGrading = needsGradingRow[0].count;
  const scores = scoreRow[0];
  const gradeCounts = new Map(gradeRows.map((row) => [row.grade, row.count]));
  const questionStats = new Map(questionRows.map((row) => [row.questionId, row]));

  return {
    exam: {
      id: exam.id,
      title: exam.title,
      status: exam.status,
      totalsPoints: toNumber(exam.totalsPoints),
    },
    summary: {
      submissions: totalSubmissions,
      inProgress: counts.IN_PROGRESS,
      submitted: counts.SUBMITTED,
      graded: counts.GRADED,
      released: counts.RELEASED,
      needsGrading, /// ยังมีคำตอบที่ isCorrect = null (ต้องตรวจอัตนัยต่อ)
      pendingRelease: counts.GRADED, /// ตรวจครบแล้ว รอครูปล่อยผล
    },
    scores: {
      scoredCount: scores.scoredCount,
      averageTotal: round2(Number(scores.averageTotal)),
      averagePercent: round2(Number(scores.averagePercent)),
      highest: round2(Number(scores.highest)),
      lowest: round2(Number(scores.lowest)),
    },
    gradeDistribution: exam.cutoffs.map((cutoff) => ({
      grade: cutoff.grade,
      minPercent: toNumber(cutoff.minPercent),
      count: gradeCounts.get(cutoff.grade) ?? 0,
    })),
    questions: exam.questions.map((question) => {
      const stats = questionStats.get(question.id);
      const gradedCount = stats?.gradedCount ?? 0;
      const correctCount = stats?.correctCount ?? 0;
      return {
        questionId: question.id,
        order: question.order,
        type: question.type,
        prompt: question.prompt,
        points: toNumber(question.points),
        answeredCount: stats?.answeredCount ?? 0,
        gradedCount,
        correctCount,
        correctRate: gradedCount > 0 ? round2((correctCount / gradedCount) * 100) : null,
        averageAwardedPoints: gradedCount > 0 ? round2(Number(stats.awardedSum) / gradedCount) : null,
      };
    }),
  };
}

const CSV_STATUS_LABEL = {
  IN_PROGRESS: 'กำลังทำ',
  SUBMITTED: 'ส่งแล้ว รอตรวจ',
  GRADED: 'ตรวจแล้ว รอปล่อยผล',
  RELEASED: 'ปล่อยผลแล้ว',
};

const CSV_HEADERS = [
  'ลำดับ',
  'รหัสนักเรียน',
  'ชื่อ-นามสกุล',
  'อีเมล',
  'สถานะ',
  'ข้อที่ยังไม่ตรวจ',
  'คะแนนปรนัย',
  'คะแนนอัตนัย',
  'คะแนนรวม',
  'คะแนนเต็ม',
  'เปอร์เซ็นต์',
  'เกรด',
  'ส่งเมื่อ',
  'ปล่อยผลเมื่อ',
];

/**
 * ส่งออกผลคะแนนทั้งชุดเป็น CSV (สำหรับครู) — เปิดใน Excel ได้ทันที (UTF-8 BOM)
 * รองรับ ?status= เพื่อกรองเฉพาะสถานะ (เช่น RELEASED อย่างเดียว)
 */
export async function exportExamResultsCsv(teacherId, examId, { status } = {}) {
  const exam = await getOwnedExam(teacherId, examId);

  const submissions = await prisma.submission.findMany({
    where: { examId, ...(status ? { status } : {}) },
    include: {
      student: { select: { fullName: true, email: true, studentCode: true } },
      _count: { select: { answers: { where: { isCorrect: null } } } },
    },
    orderBy: [{ student: { studentCode: 'asc' } }, { student: { fullName: 'asc' } }],
  });

  const totalsPoints = toNumber(exam.totalsPoints);

  const rows = submissions.map((submission, index) => {
    const started = submission.status !== 'IN_PROGRESS';
    const finished = submission.status === 'GRADED' || submission.status === 'RELEASED';

    return [
      index + 1,
      submission.student.studentCode,
      submission.student.fullName,
      submission.student.email,
      CSV_STATUS_LABEL[submission.status] ?? submission.status,
      submission._count.answers,
      started ? toNumber(submission.autoScore) : '',
      started ? toNumber(submission.manualScore) : '',
      started ? toNumber(submission.totalScore) : '',
      totalsPoints,
      started ? toNumber(submission.percent) : '',
      finished ? submission.grade : '',
      submission.submittedAt ? submission.submittedAt.toISOString() : '',
      submission.releasedAt ? submission.releasedAt.toISOString() : '',
    ];
  });

  return {
    title: exam.title,
    filename: `exam-results-${exam.id}.csv`,
    count: submissions.length,
    content: toCsv(CSV_HEADERS, rows),
  };
}
