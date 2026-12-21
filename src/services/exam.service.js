import { randomUUID } from 'node:crypto';

import { prisma } from '../lib/prisma.js';
import { ApiError } from '../lib/errors.js';
import {
  getExamForStudent,
  getOwnedClassroom,
  getOwnedCourse,
  getOwnedExam,
  actorId,
  isAdminActor,
} from '../lib/access.js';
import { recalculateExamSubmissions, recalculateExamTotals, round2 } from '../lib/grading.js';
import {
  serializeCutoff,
  serializeExam,
  serializeQuestion,
  serializeStudentSubmission,
  toNumber,
} from '../lib/serialize.js';
import { parsePagination, runPaginated } from '../lib/pagination.js';
import { toCsv } from '../lib/csv.js';
import { normalizeIpRules } from '../lib/ipAllowlist.js';
import { QUESTION_IMPORT_HEADERS, readQuestionImportFile } from '../lib/questionImport.js';
import { emitToUser, emitToUsers } from '../realtime/emit.js';
import { RealtimeEvent } from '../realtime/events.js';
import { finalizeSubmissionInTx } from './submission.service.js';

export const MAX_QUESTIONS_PER_EXAM = 500;
export const MAX_EXAM_TOTAL_POINTS = 99999.99;

/** เกณฑ์ตัดเกรดมาตรฐาน A–F (เปอร์เซ็นต์) — ใช้เมื่อครูไม่ได้กำหนดเอง */
export const DEFAULT_CUTOFFS = [
  { grade: 'A', minPercent: 80 },
  { grade: 'B+', minPercent: 75 },
  { grade: 'B', minPercent: 70 },
  { grade: 'C+', minPercent: 65 },
  { grade: 'C', minPercent: 60 },
  { grade: 'D+', minPercent: 55 },
  { grade: 'D', minPercent: 50 },
  { grade: 'F', minPercent: 0 },
];

const questionInclude = {
  choices: { orderBy: { order: 'asc' } },
};

export async function createExam(teacherId, payload) {
  if (payload.courseId) await getOwnedCourse(teacherId, payload.courseId);

  const exam = await prisma.exam.create({
    data: {
      title: payload.title,
      description: payload.description ?? null,
      courseId: payload.courseId ?? null,
      teacherId: actorId(teacherId),
      timeLimitMinutes: payload.timeLimitMinutes ?? null,
      defaultDisplayMode: payload.defaultDisplayMode ?? 'SINGLE_PAGE',
      questionsPerPage: payload.questionsPerPage ?? 10,
      allowedIpRanges: normalizeIpRules(payload.allowedIpRanges ?? []),
    },
    include: { questions: true, cutoffs: true, course: true },
  });
  return serializeExam(exam);
}

export async function listExams(teacherId, { status, courseId, page, limit } = {}) {
  const where = {
    ...(isAdminActor(teacherId) ? {} : { teacherId: actorId(teacherId) }),
    ...(status ? { status } : {}),
    ...(courseId ? { courseId } : {}),
  };

  const result = await runPaginated(
    parsePagination({ page, limit }),
    (pageArgs = {}) =>
      prisma.exam.findMany({
        where,
        include: {
          course: { select: { id: true, code: true, title: true } },
          _count: { select: { questions: true, submissions: true, assignments: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...pageArgs,
      }),
    () => prisma.exam.count({ where }),
  );
  return { ...result, items: result.items.map(serializeExam) };
}

export async function getExamDetail(teacherId, examId) {
  const exam = await getOwnedExam(teacherId, examId, {
    course: true,
    questions: { include: questionInclude, orderBy: [{ order: 'asc' }, { createdAt: 'asc' }] },
    cutoffs: { orderBy: { minPercent: 'desc' } },
    assignments: {
      include: {
        classroom: {
          select: { id: true, name: true, joinCode: true, _count: { select: { enrollments: true } } },
        },
      },
      orderBy: { createdAt: 'desc' },
    },
    _count: { select: { submissions: true } },
  });

  const statusCounts = await prisma.submission.groupBy({
    by: ['status'],
    where: { examId },
    _count: { _all: true },
  });

  return serializeExam({
    ...exam,
    submissionStats: statusCounts.map((row) => ({ status: row.status, count: row._count._all })),
  });
}

export async function updateExam(teacherId, examId, payload) {
  await getOwnedExam(teacherId, examId);
  if (payload.courseId) await getOwnedCourse(teacherId, payload.courseId);

  const updated = await prisma.exam.update({
    where: { id: examId },
    data: {
      ...(payload.title !== undefined ? { title: payload.title } : {}),
      ...(payload.description !== undefined ? { description: payload.description } : {}),
      ...(payload.courseId !== undefined ? { courseId: payload.courseId } : {}),
      ...(payload.timeLimitMinutes !== undefined ? { timeLimitMinutes: payload.timeLimitMinutes } : {}),
      ...(payload.defaultDisplayMode !== undefined ? { defaultDisplayMode: payload.defaultDisplayMode } : {}),
      ...(payload.questionsPerPage !== undefined ? { questionsPerPage: payload.questionsPerPage } : {}),
      ...(payload.allowedIpRanges !== undefined
        ? { allowedIpRanges: normalizeIpRules(payload.allowedIpRanges) }
        : {}),
    },
  });
  return serializeExam(updated);
}

export async function deleteExam(teacherId, examId, { force = false } = {}) {
  await getOwnedExam(teacherId, examId);

  await prisma.$transaction(async (tx) => {
    await lockExam(tx, examId);
    const submissionCount = await tx.submission.count({ where: { examId } });

    if (submissionCount > 0 && !force) {
      throw ApiError.conflict(`ข้อสอบนี้มีการส่งคำตอบแล้ว ${submissionCount} ครั้ง — ถ้าต้องการลบจริงให้ส่ง force = true`);
    }

    await tx.exam.delete({ where: { id: examId } });
  });

  return { id: examId };
}

// ---------------------------------------------------------------------------
// questions
// ---------------------------------------------------------------------------

async function lockExam(tx, examId) {
  const rows = await tx.$queryRaw`
    SELECT id, status, "teacherId", title
    FROM "exams"
    WHERE id = ${examId}::uuid
    FOR UPDATE
  `;
  const exam = rows[0];
  if (!exam) throw ApiError.notFound('ไม่พบข้อสอบ');
  return exam;
}

async function getExamQuestionSummary(tx, examId) {
  const agg = await tx.question.aggregate({
    where: { examId },
    _count: { _all: true },
    _sum: { points: true },
  });
  return {
    currentCount: agg._count._all,
    currentPoints: toNumber(agg._sum.points ?? 0),
  };
}

function assertExamQuestionLimits({ currentCount = 0, addCount = 0, currentPoints = 0, deltaPoints = 0 }) {
  if (currentCount + addCount > MAX_QUESTIONS_PER_EXAM) {
    throw ApiError.badRequest(`ชุดข้อสอบมีข้อคำถามได้สูงสุด ${MAX_QUESTIONS_PER_EXAM} ข้อ`);
  }
  if (round2(currentPoints + deltaPoints) > MAX_EXAM_TOTAL_POINTS) {
    throw ApiError.badRequest(`คะแนนรวมของข้อสอบต้องไม่เกิน ${MAX_EXAM_TOTAL_POINTS} คะแนน`);
  }
}

function assertDraftExam(exam) {
  if (exam.status !== 'DRAFT') {
    throw ApiError.conflict('แก้ไขข้อคำถามได้เฉพาะชุดข้อสอบสถานะ DRAFT เท่านั้น');
  }
}

function validateQuestionPayload(type, choices) {
  if (type !== 'MULTIPLE_CHOICE') return;

  if (!choices || choices.length < 2) {
    throw ApiError.badRequest('ข้อปรนัยต้องมีตัวเลือกอย่างน้อย 2 ตัวเลือก');
  }
  const labels = choices.map((choice) => choice.label);
  if (new Set(labels).size !== labels.length) {
    throw ApiError.badRequest('ป้ายตัวเลือก (label) ต้องไม่ซ้ำกัน');
  }
  const correctCount = choices.filter((choice) => choice.isCorrect).length;
  if (correctCount !== 1) {
    throw ApiError.badRequest('ข้อปรนัยต้องมีเฉลยที่ถูกต้อง 1 ตัวเลือกเท่านั้น');
  }
}

export async function addQuestion(teacherId, examId, payload) {
  await getOwnedExam(teacherId, examId);
  validateQuestionPayload(payload.type, payload.choices);

  const question = await prisma.$transaction(async (tx) => {
    const locked = await lockExam(tx, examId);
    assertDraftExam(locked);

    const { currentCount, currentPoints } = await getExamQuestionSummary(tx, examId);
    assertExamQuestionLimits({
      currentCount,
      addCount: 1,
      currentPoints,
      deltaPoints: payload.points,
    });

    const last = await tx.question.findFirst({
      where: { examId },
      orderBy: { order: 'desc' },
      select: { order: true },
    });

    const created = await tx.question.create({
      data: {
        examId,
        type: payload.type,
        prompt: payload.prompt,
        points: payload.points,
        order: payload.order ?? (last?.order ?? 0) + 1,
        referenceText: payload.referenceText ?? null,
        explanation: payload.explanation ?? null,
        ...(payload.type === 'MULTIPLE_CHOICE'
          ? {
              choices: {
                create: payload.choices.map((choice, index) => ({
                  label: choice.label,
                  text: choice.text,
                  isCorrect: choice.isCorrect,
                  order: choice.order ?? index,
                })),
              },
            }
          : {}),
      },
      include: questionInclude,
    });

    await recalculateExamTotals(examId, { tx });
    return created;
  });

  return serializeQuestion(question);
}

export async function updateQuestion(teacherId, examId, questionId, payload) {
  await getOwnedExam(teacherId, examId);

  const question = await prisma.$transaction(async (tx) => {
    const locked = await lockExam(tx, examId);
    assertDraftExam(locked);

    const existing = await tx.question.findFirst({
      where: { id: questionId, examId },
      include: questionInclude,
    });
    if (!existing) throw ApiError.notFound('ไม่พบข้อสอบข้อนี้');

    const nextType = payload.type ?? existing.type;
    const nextChoices = payload.choices;
    validateQuestionPayload(
      nextType,
      nextType === 'MULTIPLE_CHOICE' ? (nextChoices ?? existing.choices) : undefined,
    );

    if (payload.points !== undefined) {
      const { currentCount, currentPoints } = await getExamQuestionSummary(tx, examId);
      assertExamQuestionLimits({
        currentCount,
        currentPoints,
        deltaPoints: payload.points - toNumber(existing.points),
      });
    }

    if (nextType !== 'MULTIPLE_CHOICE' || nextChoices !== undefined) {
      await tx.choice.deleteMany({ where: { questionId } });
    }

    const updated = await tx.question.update({
      where: { id: questionId },
      data: {
        ...(payload.type !== undefined ? { type: payload.type } : {}),
        ...(payload.prompt !== undefined ? { prompt: payload.prompt } : {}),
        ...(payload.points !== undefined ? { points: payload.points } : {}),
        ...(payload.order !== undefined ? { order: payload.order } : {}),
        ...(payload.referenceText !== undefined ? { referenceText: payload.referenceText } : {}),
        ...(payload.explanation !== undefined ? { explanation: payload.explanation } : {}),
        ...(nextType === 'MULTIPLE_CHOICE' && nextChoices !== undefined
          ? {
              choices: {
                create: nextChoices.map((choice, index) => ({
                  label: choice.label,
                  text: choice.text,
                  isCorrect: choice.isCorrect,
                  order: choice.order ?? index,
                })),
              },
            }
          : {}),
      },
      include: questionInclude,
    });

    await recalculateExamTotals(examId, { tx });
    return updated;
  });

  return serializeQuestion(question);
}

export async function deleteQuestion(teacherId, examId, questionId) {
  await getOwnedExam(teacherId, examId);

  await prisma.$transaction(async (tx) => {
    const locked = await lockExam(tx, examId);
    assertDraftExam(locked);

    const result = await tx.question.deleteMany({ where: { id: questionId, examId } });
    if (result.count === 0) throw ApiError.notFound('ไม่พบข้อสอบข้อนี้');

    await recalculateExamTotals(examId, { tx });
  });

  return { id: questionId };
}

/** ไฟล์แม่แบบ CSV สำหรับนำเข้าข้อคำถาม (คอลัมน์ตรงกับ readQuestionImportFile) */
export function buildQuestionImportTemplateCsv() {
  return {
    filename: 'exam-questions-template.csv',
    content: toCsv(QUESTION_IMPORT_HEADERS, []),
  };
}

/**
 * นำเข้าข้อคำถามจากไฟล์ CSV / .xlsx
 * - เฉพาะชุดข้อสอบสถานะ DRAFT (กันแก้ชุดที่กำลังสอบอยู่)
 * - ตรวจทุกแถวก่อน: ถ้ามีแถวผิดจะไม่นำเข้าสักข้อ (all-or-nothing) แล้วคืนเลขแถวที่ผิดให้แก้
 * - dryRun = true → ตรวจและสรุปผลโดยไม่บันทึก (ให้ครูตรวจไฟล์ก่อน)
 */
export async function importQuestionsFromFile(
  teacherId,
  examId,
  { buffer, filename },
  { dryRun = false } = {},
) {
  const exam = await getOwnedExam(teacherId, examId);

  if (exam.status !== 'DRAFT') {
    throw ApiError.conflict('นำเข้าข้อคำถามได้เฉพาะชุดข้อสอบสถานะ DRAFT — กรุณานำเข้าให้เสร็จก่อนเผยแพร่');
  }

  const { questions, errors } = await readQuestionImportFile(buffer, filename);
  if (errors.length > 0) {
    throw ApiError.badRequest(`ไฟล์มีข้อผิดพลาด ${errors.length} แถว — ยังไม่นำเข้าข้อใดเลย`, errors);
  }

  const incomingPoints = round2(questions.reduce((sum, question) => sum + question.points, 0));

  if (dryRun) {
    const { currentCount, currentPoints } = await getExamQuestionSummary(prisma, examId);
    assertExamQuestionLimits({
      currentCount,
      addCount: questions.length,
      currentPoints,
      deltaPoints: incomingPoints,
    });

    return {
      examId,
      dryRun: true,
      imported: 0,
      wouldImport: questions.length,
      incomingPoints,
      totalsPoints: currentPoints,
      totalsPointsAfter: round2(currentPoints + incomingPoints),
      preview: questions.map((question, index) => ({
        index: index + 1,
        type: question.type,
        prompt: question.prompt,
        points: question.points,
        choices:
          question.choices?.map((choice) => ({
            label: choice.label,
            text: choice.text,
            isCorrect: choice.isCorrect,
          })) ?? [],
      })),
    };
  }

  const { questionRows, totalsPoints } = await prisma.$transaction(async (tx) => {
    const locked = await lockExam(tx, examId);
    if (locked.status !== 'DRAFT') {
      throw ApiError.conflict('นำเข้าข้อคำถามได้เฉพาะชุดข้อสอบสถานะ DRAFT — กรุณานำเข้าให้เสร็จก่อนเผยแพร่');
    }

    const { currentCount, currentPoints } = await getExamQuestionSummary(tx, examId);
    assertExamQuestionLimits({
      currentCount,
      addCount: questions.length,
      currentPoints,
      deltaPoints: incomingPoints,
    });

    // ต่อลำดับจากข้อสุดท้ายของชุดนี้
    const last = await tx.question.findFirst({
      where: { examId },
      orderBy: { order: 'desc' },
      select: { order: true },
    });
    const startOrder = (last?.order ?? 0) + 1;

    // เตรียม id/order เอง เพื่อ insert ทั้งชุดด้วย createMany (เดิม create ทีละข้อ)
    const rows = questions.map((question, index) => ({
      id: randomUUID(),
      examId,
      type: question.type,
      prompt: question.prompt,
      points: question.points,
      order: startOrder + index,
      referenceText: question.referenceText ?? null,
      explanation: question.explanation ?? null,
    }));

    const choiceRows = questions.flatMap((question, index) =>
      (question.choices ?? []).map((choice, choiceIndex) => ({
        questionId: rows[index].id,
        label: choice.label,
        text: choice.text,
        isCorrect: choice.isCorrect,
        order: choice.order ?? choiceIndex,
      })),
    );

    await tx.question.createMany({ data: rows });
    if (choiceRows.length > 0) await tx.choice.createMany({ data: choiceRows });

    const nextTotals = await recalculateExamTotals(examId, { tx });
    return { questionRows: rows, totalsPoints: nextTotals };
  });

  const created = questionRows.map((row) => ({
    id: row.id,
    type: row.type,
    prompt: row.prompt,
    points: toNumber(row.points),
    order: row.order,
  }));

  return {
    examId,
    dryRun: false,
    imported: created.length,
    incomingPoints,
    totalsPoints: toNumber(totalsPoints),
    questions: created,
  };
}

export async function reorderQuestions(teacherId, examId, items) {
  await getOwnedExam(teacherId, examId);

  const ids = items.map((item) => item.id);
  if (new Set(ids).size !== ids.length) {
    throw ApiError.badRequest('มีรหัสข้อคำถามซ้ำกันในรายการจัดลำดับ');
  }

  return prisma.$transaction(async (tx) => {
    const locked = await lockExam(tx, examId);
    assertDraftExam(locked);

    const owned = await tx.question.findMany({ where: { examId, id: { in: ids } }, select: { id: true } });
    if (owned.length !== ids.length) throw ApiError.badRequest('มีข้อสอบบางข้อที่ไม่ได้อยู่ในชุดนี้');

    await tx.$executeRaw`
      UPDATE "questions" AS q
      SET "order" = v."order",
          "updatedAt" = (NOW() AT TIME ZONE 'UTC')
      FROM jsonb_to_recordset(${JSON.stringify(items)}::jsonb) AS v(id uuid, "order" int)
      WHERE q."id" = v."id"
        AND q."examId" = ${examId}::uuid
    `;

    return tx.question.findMany({
      where: { examId },
      orderBy: { order: 'asc' },
      select: { id: true, order: true },
    });
  });
}

// ---------------------------------------------------------------------------
// grade cutoffs & assignments
// ---------------------------------------------------------------------------

export async function replaceCutoffs(teacherId, examId, cutoffs) {
  await getOwnedExam(teacherId, examId);

  const grades = cutoffs.map((cutoff) => cutoff.grade);
  if (new Set(grades).size !== grades.length) {
    throw ApiError.badRequest('มีเกรดซ้ำกันในเกณฑ์ตัดเกรด');
  }

  const minPercents = cutoffs.map((cutoff) => round2(cutoff.minPercent));
  if (new Set(minPercents).size !== minPercents.length) {
    throw ApiError.badRequest('มีค่า minPercent ซ้ำกันในเกณฑ์ตัดเกรด');
  }

  const { rows, updatedReleased } = await prisma.$transaction(async (tx) => {
    await lockExam(tx, examId);

    const lockedSubmissions = await tx.$queryRaw`
      SELECT id, "studentId", status, grade
      FROM "submissions"
      WHERE "examId" = ${examId}::uuid
        AND status IN ('SUBMITTED'::"SubmissionStatus", 'GRADED'::"SubmissionStatus", 'RELEASED'::"SubmissionStatus")
      ORDER BY id ASC
      FOR UPDATE
    `;

    const releasedBefore = new Map();
    for (const sub of lockedSubmissions) {
      if (sub.status === 'RELEASED') {
        releasedBefore.set(sub.id, { studentId: sub.studentId, grade: sub.grade });
      }
    }

    await tx.gradeCutoff.deleteMany({ where: { examId } });
    await tx.gradeCutoff.createMany({
      data: cutoffs.map((cutoff) => ({
        examId,
        grade: cutoff.grade,
        minPercent: round2(cutoff.minPercent),
      })),
    });

    // เกณฑ์เปลี่ยน → คะแนนเกรดของคนที่ตรวจแล้วต้องคิดใหม่ในทรานแซกชันเดียว
    const recalculated = await recalculateExamSubmissions(examId, { tx });

    const changedReleased = [];
    for (const next of recalculated) {
      const prev = releasedBefore.get(next.id);
      if (prev && prev.grade !== next.grade) {
        changedReleased.push({ submissionId: next.id, studentId: prev.studentId });
      }
    }

    const nextCutoffs = await tx.gradeCutoff.findMany({ where: { examId }, orderBy: { minPercent: 'desc' } });
    return { rows: nextCutoffs, updatedReleased: changedReleased };
  });

  for (const item of updatedReleased) {
    emitToUser(item.studentId, RealtimeEvent.RESULT_RELEASED, {
      examId,
      submissionId: item.submissionId,
    });
  }

  return rows.map(serializeCutoff);
}

export async function assignClassroom(teacherId, examId, payload) {
  const exam = await getOwnedExam(teacherId, examId);
  await getOwnedClassroom(teacherId, payload.classroomId);

  if (payload.availableFrom && payload.availableTo && payload.availableFrom >= payload.availableTo) {
    throw ApiError.badRequest('เวลาสิ้นสุด (availableTo) ต้องมากกว่าเวลาเริ่มต้น (availableFrom)');
  }

  const existing = await prisma.examAssignment.findUnique({
    where: { examId_classroomId: { examId, classroomId: payload.classroomId } },
  });
  if (existing) throw ApiError.conflict('มอบหมายข้อสอบให้ห้องเรียนนี้แล้ว');

  const assignment = await prisma.examAssignment.create({
    data: {
      examId,
      classroomId: payload.classroomId,
      availableFrom: payload.availableFrom ?? null,
      availableTo: payload.availableTo ?? null,
    },
    include: { classroom: { select: { id: true, name: true } } },
  });

  if (exam.status === 'PUBLISHED') {
    const enrollments = await prisma.enrollment.findMany({
      where: { classroomId: payload.classroomId },
      select: { studentId: true },
    });
    emitToUsers(
      enrollments.map((enrollment) => enrollment.studentId),
      RealtimeEvent.EXAM_PUBLISHED,
      { examId, title: exam.title },
    );
  }

  return assignment;
}

export async function updateAssignment(teacherId, examId, assignmentId, payload) {
  await getOwnedExam(teacherId, examId);
  const existing = await prisma.examAssignment.findFirst({
    where: { id: assignmentId, examId },
  });
  if (!existing) throw ApiError.notFound('ไม่พบการมอบหมายนี้');

  const nextFrom = payload.availableFrom !== undefined ? payload.availableFrom : existing.availableFrom;
  const nextTo = payload.availableTo !== undefined ? payload.availableTo : existing.availableTo;
  if (nextFrom && nextTo && nextFrom >= nextTo) {
    throw ApiError.badRequest('เวลาสิ้นสุด (availableTo) ต้องมากกว่าเวลาเริ่มต้น (availableFrom)');
  }

  return prisma.examAssignment.update({
    where: { id: assignmentId },
    data: {
      ...(payload.availableFrom !== undefined ? { availableFrom: payload.availableFrom } : {}),
      ...(payload.availableTo !== undefined ? { availableTo: payload.availableTo } : {}),
    },
    include: { classroom: { select: { id: true, name: true } } },
  });
}

export async function unassignClassroom(teacherId, examId, assignmentId) {
  await getOwnedExam(teacherId, examId);
  const result = await prisma.examAssignment.deleteMany({ where: { id: assignmentId, examId } });
  if (result.count === 0) throw ApiError.notFound('ไม่พบการมอบหมายนี้');
  return { id: assignmentId };
}

export async function getCutoffs(teacherId, examId) {
  await getOwnedExam(teacherId, examId);
  const cutoffs = await prisma.gradeCutoff.findMany({ where: { examId }, orderBy: { minPercent: 'desc' } });
  return cutoffs.map(serializeCutoff);
}

// ---------------------------------------------------------------------------
// publishing
// ---------------------------------------------------------------------------

export async function publishExam(teacherId, examId) {
  await getOwnedExam(teacherId, examId);

  const { published, wasAlreadyPublished } = await prisma.$transaction(async (tx) => {
    const locked = await lockExam(tx, examId);
    const questionCount = await tx.question.count({ where: { examId } });
    const assignmentCount = await tx.examAssignment.count({ where: { examId } });
    if (questionCount === 0) throw ApiError.badRequest('ยังไม่มีข้อสอบในชุดนี้');
    if (assignmentCount === 0) throw ApiError.badRequest('ยังไม่ได้มอบหมายข้อสอบให้ห้องเรียนใดเลย');

    // ยังไม่ตั้งเกณฑ์ตัดเกรด → ใส่ A–F มาตรฐานให้ก่อน
    const cutoffCount = await tx.gradeCutoff.count({ where: { examId } });
    if (cutoffCount === 0) {
      await tx.gradeCutoff.createMany({
        data: DEFAULT_CUTOFFS.map((cutoff) => ({ examId, ...cutoff })),
        skipDuplicates: true,
      });
    }

    const updated = await tx.exam.update({ where: { id: examId }, data: { status: 'PUBLISHED' } });
    return { published: updated, wasAlreadyPublished: locked.status === 'PUBLISHED' };
  });

  // แจ้งนักเรียนที่อยู่ในห้องซึ่งถูกมอบหมาย (เฉพาะตอนเปิดสอบครั้งแรก)
  if (!wasAlreadyPublished) {
    const assignments = await prisma.examAssignment.findMany({
      where: { examId },
      select: { classroom: { select: { enrollments: { select: { studentId: true } } } } },
    });
    const studentIds = assignments.flatMap((assignment) =>
      assignment.classroom.enrollments.map((enrollment) => enrollment.studentId),
    );
    emitToUsers(studentIds, RealtimeEvent.EXAM_PUBLISHED, { examId, title: published.title });
  }

  return serializeExam(published);
}

export async function closeExam(teacherId, examId) {
  await getOwnedExam(teacherId, examId);
  const now = new Date();

  const { closed, finalizedSubs } = await prisma.$transaction(
    async (tx) => {
      await lockExam(tx, examId);
      const updated = await tx.exam.update({ where: { id: examId }, data: { status: 'CLOSED' } });

      const inProgress = await tx.$queryRaw`
      SELECT id, "studentId", status
      FROM "submissions"
      WHERE "examId" = ${examId}::uuid
        AND status = 'IN_PROGRESS'::"SubmissionStatus"
      ORDER BY id ASC
      FOR UPDATE
    `;

      if (inProgress.length > 0) {
        const questions = await tx.question.findMany({
          where: { examId },
          include: { choices: true },
        });
        for (const sub of inProgress) {
          await finalizeSubmissionInTx(tx, { id: examId, questions }, sub, { submittedAt: now });
        }
      }

      return { closed: updated, finalizedSubs: inProgress };
    },
    { timeout: 30_000 },
  );

  for (const sub of finalizedSubs) {
    emitToUser(closed.teacherId, RealtimeEvent.SUBMISSION_SUBMITTED, {
      examId: closed.id,
      submissionId: sub.id,
      studentId: sub.studentId,
    });
  }

  return serializeExam(closed);
}

// ---------------------------------------------------------------------------
// student side
// ---------------------------------------------------------------------------

export async function listStudentExams(studentId, { page, limit } = {}) {
  const where = {
    status: 'PUBLISHED',
    assignments: { some: { classroom: { enrollments: { some: { studentId } } } } },
  };

  const { items: exams, pagination } = await runPaginated(
    parsePagination({ page, limit }),
    (pageArgs = {}) =>
      prisma.exam.findMany({
        where,
        include: {
          course: { select: { id: true, code: true, title: true } },
          _count: { select: { questions: true } },
          assignments: {
            where: { classroom: { enrollments: { some: { studentId } } } },
            select: {
              id: true,
              classroomId: true,
              availableFrom: true,
              availableTo: true,
              classroom: { select: { id: true, name: true } },
            },
            orderBy: { createdAt: 'asc' },
          },
          submissions: {
            where: { studentId },
            select: {
              id: true,
              status: true,
              startedAt: true,
              expiresAt: true,
              submittedAt: true,
              totalScore: true,
              percent: true,
              grade: true,
            },
          },
        },
        orderBy: [{ updatedAt: 'desc' }, { id: 'asc' }],
        ...pageArgs,
      }),
    () => prisma.exam.count({ where }),
  );

  const now = new Date();
  const rows = exams.map((exam) => {
    const { submissions, _count, assignments, ...rest } = exam;
    const raw = submissions[0] ?? null;
    // "ไม่รั่ว": โชว์คะแนน/เกรดเฉพาะเมื่อครูกดปล่อยผลแล้วเท่านั้น
    const released = raw?.status === 'RELEASED';
    const mySubmission = raw
      ? {
          id: raw.id,
          status: raw.status,
          startedAt: raw.startedAt,
          expiresAt: raw.expiresAt,
          submittedAt: raw.submittedAt,
          ...(released
            ? { totalScore: Number(raw.totalScore), percent: Number(raw.percent), grade: raw.grade }
            : {}),
        }
      : null;

    const hasOpenWindow = assignments.some(
      (assignment) =>
        (!assignment.availableFrom || now >= assignment.availableFrom) &&
        (!assignment.availableTo || now <= assignment.availableTo),
    );

    return {
      ...rest,
      totalsPoints: toNumber(rest.totalsPoints),
      questionsCount: _count.questions,
      assignments: assignments.map((assignment) => ({
        id: assignment.id,
        classroomId: assignment.classroomId,
        classroom: assignment.classroom,
        availableFrom: assignment.availableFrom,
        availableTo: assignment.availableTo,
      })),
      mySubmission,
      canStart:
        (!raw || (raw.status === 'IN_PROGRESS' && (!raw.expiresAt || now <= raw.expiresAt))) && hasOpenWindow,
    };
  });

  return { items: rows, pagination };
}

/**
 * รายละเอียดข้อสอบสำหรับนักเรียน — "ไม่รั่ว": ไม่มีเฉลย/คำอธิบาย/คะแนนของข้อ
 */
export async function getStudentExamDetail(examId, studentId, { clientIp } = {}) {
  const exam = await getExamForStudent(
    examId,
    studentId,
    {
      _count: { select: { questions: true } },
    },
    { clientIp },
  );

  const submission = await prisma.submission.findUnique({
    where: { examId_studentId: { examId, studentId } },
    include: { answers: { select: { questionId: true, choiceId: true, textAnswer: true } } },
  });

  const now = new Date();
  const canViewQuestions = Boolean(
    submission &&
    submission.status === 'IN_PROGRESS' &&
    (!submission.expiresAt || now <= submission.expiresAt),
  );

  const questions = canViewQuestions
    ? await prisma.question.findMany({
        where: { examId },
        orderBy: [{ order: 'asc' }, { createdAt: 'asc' }],
        include: {
          choices: {
            orderBy: { order: 'asc' },
            select: { id: true, label: true, text: true, order: true },
          },
        },
      })
    : [];

  const answered = new Map((submission?.answers ?? []).map((answer) => [answer.questionId, answer]));
  const mySubmission = submission
    ? (() => {
        const { answers: _answers, ...rest } = submission;
        return serializeStudentSubmission(rest);
      })()
    : null;

  return {
    id: exam.id,
    title: exam.title,
    description: exam.description,
    status: exam.status,
    timeLimitMinutes: exam.timeLimitMinutes,
    defaultDisplayMode: exam.defaultDisplayMode,
    questionsPerPage: exam.questionsPerPage,
    totalsPoints: Number(exam.totalsPoints),
    questionsCount: exam._count.questions,
    serverTime: now,
    questions: questions.map((question) => ({
      id: question.id,
      type: question.type,
      prompt: question.prompt,
      order: question.order,
      choices: question.choices,
      myAnswer: answered.get(question.id) ?? null,
    })),
    mySubmission,
  };
}
