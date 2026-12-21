import { randomUUID } from 'node:crypto';

import { prisma } from '../lib/prisma.js';
import { ApiError } from '../lib/errors.js';
import { getExamForStudent, getOwnStudentSubmission } from '../lib/access.js';
import { isIpAllowed } from '../lib/ipAllowlist.js';
import { autoGradeAnswer, recalculateSubmission } from '../lib/grading.js';
import { serializeStudentSubmission } from '../lib/serialize.js';
import { emitToUser } from '../realtime/emit.js';
import { RealtimeEvent } from '../realtime/events.js';

const MAX_TEXT_ANSWER_LENGTH = 20000;

function assertEditable(submission) {
  if (submission.status !== 'IN_PROGRESS') {
    throw ApiError.conflict('ข้อสอบชุดนี้ถูกส่งไปแล้ว ไม่สามารถแก้ไขคำตอบได้');
  }
  if (submission.expiresAt && new Date() > submission.expiresAt) {
    throw ApiError.conflict('หมดเวลาทำข้อสอบแล้ว กรุณาส่งข้อสอบ');
  }
}

/**
 * ล็อกแถว submission ด้วย SELECT ... FOR UPDATE
 * ต้องเรียกใน transaction เดียวกับการเขียนคำตอบเสมอ
 * เพื่อไม่ให้ save ที่มาช้ากว่าการ submit เขียนทับคำตอบหลังส่งแล้ว
 */
async function lockSubmission(tx, submissionId, studentId) {
  const rows = await tx.$queryRaw`
    SELECT id, status, "expiresAt"
    FROM "submissions"
    WHERE id = ${submissionId}::uuid AND "studentId" = ${studentId}::uuid
    FOR UPDATE
  `;

  const submission = rows[0];
  if (!submission) throw ApiError.notFound('ไม่พบการส่งข้อสอบ');
  return submission;
}

function computeExpiresAt(timeLimitMinutes, availableTo) {
  const timeLimitDeadline = timeLimitMinutes ? new Date(Date.now() + timeLimitMinutes * 60_000) : null;
  if (timeLimitDeadline && availableTo) {
    return new Date(Math.min(timeLimitDeadline.getTime(), availableTo.getTime()));
  }
  return timeLimitDeadline ?? availableTo ?? null;
}

/**
 * เริ่มทำข้อสอบ — ถ้าเคยเริ่มไว้แล้วและยังไม่ส่ง จะคืนใบเดิม (ทำต่อได้)
 * กำหนด expiresAt จาก timeLimitMinutes ของข้อสอบ และจำกัดไม่ให้เกิน assignment.availableTo
 */
export async function startSubmission(examId, studentId, { displayMode, clientIp } = {}) {
  const exam = await getExamForStudent(
    examId,
    studentId,
    {
      _count: { select: { questions: true } },
    },
    { clientIp },
  );

  if (exam._count.questions === 0) throw ApiError.badRequest('ข้อสอบชุดนี้ยังไม่มีข้อคำถาม');

  const existing = await prisma.submission.findUnique({
    where: { examId_studentId: { examId, studentId } },
  });

  if (existing) {
    if (existing.status !== 'IN_PROGRESS') throw ApiError.conflict('คุณส่งข้อสอบชุดนี้แล้ว');
    return serializeStudentSubmission(existing);
  }

  try {
    const submission = await prisma.submission.create({
      data: {
        examId,
        studentId,
        displayMode: displayMode ?? exam.defaultDisplayMode,
        expiresAt: computeExpiresAt(exam.timeLimitMinutes, exam.activeAssignment?.availableTo ?? null),
      },
    });

    return serializeStudentSubmission(submission);
  } catch (error) {
    if (error?.code !== 'P2002') throw error;

    const raced = await prisma.submission.findUnique({
      where: { examId_studentId: { examId, studentId } },
    });
    if (!raced) throw error;
    if (raced.status !== 'IN_PROGRESS') throw ApiError.conflict('คุณส่งข้อสอบชุดนี้แล้ว');
    return serializeStudentSubmission(raced);
  }
}

/**
 * บันทึกคำตอบแบบ bulk (เรียกได้เรื่อย ๆ ระหว่างทำข้อสอบ)
 * answers: [{ questionId, choiceId? }] สำหรับปรนัย, [{ questionId, textAnswer? }] สำหรับอัตนัย
 */
export async function saveAnswers(submissionId, studentId, answers, { clientIp } = {}) {
  const submission = await getOwnStudentSubmission(studentId, submissionId);
  assertEditable(submission);

  const exam = await getExamForStudent(
    submission.examId,
    studentId,
    { questions: { include: { choices: true } } },
    { clientIp },
  );
  const questionMap = new Map(exam.questions.map((question) => [question.id, question]));

  for (const item of answers) {
    const question = questionMap.get(item.questionId);
    if (!question) throw ApiError.badRequest(`ไม่พบข้อ ${item.questionId} ในข้อสอบชุดนี้`);

    if (question.type === 'MULTIPLE_CHOICE') {
      if (item.choiceId && !question.choices.some((choice) => choice.id === item.choiceId)) {
        throw ApiError.badRequest('ตัวเลือกที่ส่งมาไม่ตรงกับข้อนี้');
      }
    } else if (item.choiceId) {
      throw ApiError.badRequest('ข้ออัตนัยไม่ต้องส่ง choiceId');
    }
    if (item.textAnswer && item.textAnswer.length > MAX_TEXT_ANSWER_LENGTH) {
      throw ApiError.badRequest(`คำตอบยาวเกินไป (สูงสุด ${MAX_TEXT_ANSWER_LENGTH} ตัวอักษร)`);
    }
  }

  const saved = await prisma.$transaction(async (tx) => {
    // ตรวจสถานะซ้ำหลังล็อกแถว: ถ้า submit ทำงานไปก่อนแล้ว จะไม่เขียนทับคำตอบ
    assertEditable(await lockSubmission(tx, submissionId, studentId));

    // กัน questionId ซ้ำในชุดเดียว: PostgreSQL ไม่อนุญาตให้ ON CONFLICT อัปเดตแถวเดิมสองครั้ง
    // ในคำสั่งเดียว (พฤติกรรมเดิมเขียนทีละรายการ → ค่าสุดท้ายชนะ)
    const answerByQuestion = new Map();
    for (const item of answers) {
      answerByQuestion.set(item.questionId, {
        id: randomUUID(),
        submissionId,
        questionId: item.questionId,
        choiceId: item.choiceId ?? null,
        textAnswer: item.textAnswer ?? null,
      });
    }
    const rows = [...answerByQuestion.values()];

    // upsert ทั้งชุดใน 1 statement (เดิมวนทีละรายการ = N round-trip ระหว่างสอบ)
    await tx.$executeRaw`
      INSERT INTO "answers" ("id", "submissionId", "questionId", "choiceId", "textAnswer", "updatedAt")
      SELECT v."id", v."submissionId", v."questionId", v."choiceId", v."textAnswer", (NOW() AT TIME ZONE 'UTC')
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS v(
        id uuid,
        "submissionId" uuid,
        "questionId" uuid,
        "choiceId" uuid,
        "textAnswer" text
      )
      ON CONFLICT ("submissionId", "questionId") DO UPDATE
      SET "choiceId" = EXCLUDED."choiceId",
          "textAnswer" = EXCLUDED."textAnswer",
          "updatedAt" = (NOW() AT TIME ZONE 'UTC')
    `;

    return tx.answer.findMany({
      where: { submissionId, questionId: { in: rows.map((row) => row.questionId) } },
    });
  });

  return {
    savedCount: saved.length,
    answers: saved.map((answer) => ({
      questionId: answer.questionId,
      choiceId: answer.choiceId,
      textAnswer: answer.textAnswer,
    })),
  };
}

/**
 * ปิดการส่งข้อสอบภายใน transaction ที่ล็อกใบส่งไว้แล้ว:
 * สร้าง/อัปเดต Answer ครบทุกข้อ + ตรวจปรนัยอัตโนมัติ + อัปเดตสถานะเป็น SUBMITTED + คำนวณคะแนนใหม่
 */
export async function finalizeSubmissionInTx(
  tx,
  exam,
  submission,
  { submittedAt = new Date(), displayMode } = {},
) {
  const savedAnswers = await tx.answer.findMany({ where: { submissionId: submission.id } });
  const answerMap = new Map(savedAnswers.map((answer) => [answer.questionId, answer]));

  // สร้าง Answer ครบทุกข้อ (ข้อที่ไม่ได้ตอบก็ให้มี record → ครูเห็นว่าเว้นว่าง)
  // upsert ทั้งชุดใน 1 statement — ใบที่มีอยู่แล้วอัปเดตแค่ผลตรวจอัตโนมัติ
  // (choiceId/textAnswer เดิมของนักเรียนต้องคงไว้)
  const rows = exam.questions.map((question) => {
    const answer = answerMap.get(question.id) ?? { choiceId: null, textAnswer: null };
    const auto = autoGradeAnswer(question, answer);
    return {
      id: randomUUID(),
      submissionId: submission.id,
      questionId: question.id,
      choiceId: answer.choiceId ?? null,
      textAnswer: answer.textAnswer ?? null,
      isCorrect: auto.isCorrect,
      autoGraded: auto.autoGraded,
      awardedPoints: auto.awardedPoints,
    };
  });

  if (rows.length > 0) {
    await tx.$executeRaw`
      INSERT INTO "answers" ("id", "submissionId", "questionId", "choiceId", "textAnswer",
                             "isCorrect", "autoGraded", "awardedPoints", "updatedAt")
      SELECT v."id", v."submissionId", v."questionId", v."choiceId", v."textAnswer",
             v."isCorrect", v."autoGraded", v."awardedPoints", (NOW() AT TIME ZONE 'UTC')
      FROM jsonb_to_recordset(${JSON.stringify(rows)}::jsonb) AS v(
        id uuid,
        "submissionId" uuid,
        "questionId" uuid,
        "choiceId" uuid,
        "textAnswer" text,
        "isCorrect" boolean,
        "autoGraded" boolean,
        "awardedPoints" numeric
      )
      ON CONFLICT ("submissionId", "questionId") DO UPDATE
      SET "isCorrect" = EXCLUDED."isCorrect",
          "autoGraded" = EXCLUDED."autoGraded",
          "awardedPoints" = EXCLUDED."awardedPoints",
          "updatedAt" = (NOW() AT TIME ZONE 'UTC')
    `;
  }

  await tx.submission.update({
    where: { id: submission.id },
    data: {
      status: 'SUBMITTED',
      submittedAt,
      ...(displayMode ? { displayMode } : {}),
    },
  });

  return recalculateSubmission(submission.id, { tx });
}

/**
 * ส่งข้อสอบ → ปรนัยตรวจอัตโนมัติ, อัตนัยรอครูตรวจ
 * สถานะ: SUBMITTED ("ส่งแล้ว รอตรวจ") หรือ GRADED ถ้าตรวจครบแล้วทุกข้อ
 */
export async function submitSubmission(submissionId, studentId, { displayMode, clientIp } = {}) {
  const submission = await getOwnStudentSubmission(studentId, submissionId);
  if (submission.status !== 'IN_PROGRESS') throw ApiError.conflict('ข้อสอบชุดนี้ถูกส่งไปแล้ว');

  const exam = await prisma.exam.findUnique({
    where: { id: submission.examId },
    include: {
      questions: { include: { choices: true } },
      assignments: {
        where: { classroom: { enrollments: { some: { studentId } } } },
        select: { id: true },
      },
    },
  });
  if (!exam) throw ApiError.notFound('ไม่พบข้อสอบ');
  if (exam.status !== 'PUBLISHED') throw ApiError.forbidden('ข้อสอบนี้ยังไม่เปิดให้ทำ');
  if (exam.assignments.length === 0) {
    throw ApiError.forbidden('คุณไม่ได้อยู่ในห้องเรียนที่ได้รับมอบหมายข้อสอบนี้');
  }
  if (!isIpAllowed(clientIp, exam.allowedIpRanges)) {
    throw ApiError.forbidden('เครื่องนี้ไม่ได้รับอนุญาตให้ทำข้อสอบชุดนี้ (จำกัด IP) กรุณาเชื่อมต่อผ่านเครือข่ายที่กำหนด');
  }

  const result = await prisma.$transaction(async (tx) => {
    // ล็อกแถวก่อน: save ที่วิ่งมาทีหลังจะต้องรอ แล้วเห็นสถานะ SUBMITTED ไม่ใช่ IN_PROGRESS
    const locked = await lockSubmission(tx, submissionId, studentId);
    if (locked.status !== 'IN_PROGRESS') throw ApiError.conflict('ข้อสอบชุดนี้ถูกส่งไปแล้ว');

    // หมายเหตุ: ไม่เช็ค expiresAt ตอน submit — ใบที่เริ่มทำไว้แล้วยังส่งได้แม้หมดเวลา
    // เพื่อไม่ให้นักเรียนเสียคำตอบที่ทำไว้ (การเริ่มใหม่/บันทึกเพิ่มยังถูกบล็อกตามเวลา)

    return finalizeSubmissionInTx(tx, exam, locked, { displayMode });
  });

  // แจ้งครูเจ้าของข้อสอบว่ามีงานส่งเข้ามาใหม่ (ไว้ทำ dashboard "รอตรวจ")
  emitToUser(exam.teacherId, RealtimeEvent.SUBMISSION_SUBMITTED, {
    examId: exam.id,
    submissionId,
    studentId,
  });

  return serializeStudentSubmission(result);
}

/** สถานะการทำข้อสอบของตัวเอง (ไม่มีเฉลย/คะแนนจนกว่าจะปล่อยผล) */
export async function getStudentSubmission(studentId, submissionId, { clientIp } = {}) {
  const submission = await getOwnStudentSubmission(studentId, submissionId, {
    answers: { select: { questionId: true, choiceId: true, textAnswer: true } },
  });
  if (submission.status === 'IN_PROGRESS') {
    await getExamForStudent(submission.examId, studentId, undefined, { clientIp });
  }
  return serializeStudentSubmission(submission);
}
