import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { disconnectDatabase, prisma, resetDatabase } from '../helpers/db.js';
import {
  addChoiceQuestion,
  addTextQuestion,
  createClassroom,
  createExam,
  createPublishedExam,
  createStudent,
  createSubmission,
  createTeacher,
  enroll,
} from '../helpers/fixtures.js';
import { expectApiError } from '../helpers/api-error.js';
import {
  recalculateExamSubmissions,
  recalculateExamTotals,
  recalculateSubmission,
} from '../../src/lib/grading.js';
import * as gradingService from '../../src/services/grading.service.js';
import * as submissionService from '../../src/services/submission.service.js';

/** เทสต์การตรวจข้อสอบจริง: รายการรอตรวจ / ตรวจอัตนัย / ปล่อยผล / สถิติ / ส่งออก CSV */

beforeEach(resetDatabase);
after(disconnectDatabase);

async function setupSubmitted() {
  const teacher = await createTeacher();
  const classroom = await createClassroom(teacher);
  const student = await createStudent();
  await enroll(student, classroom);
  const { exam, mc, text } = await createPublishedExam(teacher, classroom);

  const started = await submissionService.startSubmission(exam.id, student.id);
  await submissionService.saveAnswers(started.id, student.id, [
    { questionId: mc.id, choiceId: mc.choices[0].id },
  ]);
  await submissionService.submitSubmission(started.id, student.id);

  const submission = await prisma.submission.findUnique({ where: { id: started.id } });
  const textAnswer = await prisma.answer.findFirst({
    where: { submissionId: submission.id, questionId: text.id },
  });
  const mcAnswer = await prisma.answer.findFirst({
    where: { submissionId: submission.id, questionId: mc.id },
  });
  return { teacher, classroom, student, exam, mc, text, submission, textAnswer, mcAnswer };
}

describe('listExamSubmissions', () => {
  it('บอกจำนวนข้อที่ยังไม่ตรวจและ needsGrading', async () => {
    const { teacher, exam, student } = await setupSubmitted();
    const { items: list } = await gradingService.listExamSubmissions(teacher, exam.id);
    assert.equal(list.length, 1);
    assert.equal(list[0].ungradedCount, 1);
    assert.equal(list[0].needsGrading, true);
    assert.equal(list[0].student.id, student.id);
  });

  it('หลังตรวจครบ needsGrading = false', async () => {
    const { teacher, exam, textAnswer } = await setupSubmitted();
    await gradingService.gradeAnswer(teacher, textAnswer.id, { isCorrect: true, awardedPoints: 2 });

    const { items: list } = await gradingService.listExamSubmissions(teacher, exam.id);
    assert.equal(list[0].ungradedCount, 0);
    assert.equal(list[0].needsGrading, false);
  });

  it('กรองตามสถานะได้', async () => {
    const { teacher, exam } = await setupSubmitted();
    assert.equal(
      (await gradingService.listExamSubmissions(teacher, exam.id, { status: 'SUBMITTED' })).items.length,
      1,
    );
    assert.equal(
      (await gradingService.listExamSubmissions(teacher, exam.id, { status: 'RELEASED' })).items.length,
      0,
    );
  });

  it('ครูคนอื่นดูไม่ได้ → 403', async () => {
    const { exam } = await setupSubmitted();
    await expectApiError(gradingService.listExamSubmissions(await createTeacher(), exam.id), 403);
  });

  it('classroomId ของครูคนอื่น → 403 (IDOR guard)', async () => {
    const { teacher, exam } = await setupSubmitted();
    const otherTeacher = await createTeacher();
    const otherRoom = await createClassroom(otherTeacher);
    await expectApiError(
      gradingService.listExamSubmissions(teacher, exam.id, { classroomId: otherRoom.id }),
      403,
      /ไม่ใช่ของคุณ/,
    );
  });
});

describe('getSubmissionDetail', () => {
  it('แนบเฉลย/คำตอบ/คะแนน ให้ครูปรับ', async () => {
    const { teacher, submission, mc, text } = await setupSubmitted();
    const detail = await gradingService.getSubmissionDetail(teacher, submission.id);

    assert.equal(detail.answers.length, 2);
    const mcAnswer = detail.answers.find((answer) => answer.questionId === mc.id);
    assert.equal(mcAnswer.type, 'MULTIPLE_CHOICE');
    assert.equal(mcAnswer.isCorrect, true);
    assert.equal(mcAnswer.autoGraded, true);
    assert.ok(mcAnswer.correctChoiceId);

    const textAnswer = detail.answers.find((answer) => answer.questionId === text.id);
    assert.equal(textAnswer.isCorrect, null);
    assert.equal(textAnswer.referenceText, 'แนวคำตอบ');
    assert.equal(detail.ungradedCount, 1);
  });

  it('ไม่ใช่ใบของครูคนนี้ → 403', async () => {
    const { submission } = await setupSubmitted();
    await expectApiError(gradingService.getSubmissionDetail(await createTeacher(), submission.id), 403);
  });
});

describe('gradeAnswer', () => {
  it('ตรวจอัตนัยถูก → ได้คะแนนเต็ม และสถานะเป็น GRADED', async () => {
    const { teacher, submission, textAnswer } = await setupSubmitted();
    const detail = await gradingService.gradeAnswer(teacher, textAnswer.id, {
      isCorrect: true,
      awardedPoints: 2,
      graderComment: 'อธิบายครบ',
    });

    assert.equal(detail.status, 'GRADED');
    assert.equal(Number(detail.autoScore), 2);
    assert.equal(Number(detail.manualScore), 2);
    assert.equal(Number(detail.totalScore), 4);
    assert.equal(Number(detail.percent), 100);
    assert.equal(detail.grade, 'A');

    const stored = await prisma.submission.findUnique({ where: { id: submission.id } });
    assert.equal(stored.gradedAt instanceof Date, true);
  });

  it('ไม่ใส่ awardedPoints → ใช้คะแนนเต็มถ้าถูก / 0 ถ้าผิด', async () => {
    const { teacher, textAnswer } = await setupSubmitted();
    const detail = await gradingService.gradeAnswer(teacher, textAnswer.id, { isCorrect: false });
    const graded = detail.answers.find((answer) => answer.questionId === textAnswer.questionId);
    assert.equal(graded.awardedPoints, 0);
    assert.equal(graded.graderComment, null);
  });

  it('คะแนนเกินเต็ม → 400', async () => {
    const { teacher, textAnswer } = await setupSubmitted();
    await expectApiError(
      gradingService.gradeAnswer(teacher, textAnswer.id, { isCorrect: true, awardedPoints: 99 }),
      400,
      /ต้องอยู่ระหว่าง/,
    );
  });

  it('ตรวจข้อปรนัย → 400', async () => {
    const { teacher, mcAnswer } = await setupSubmitted();
    await expectApiError(
      gradingService.gradeAnswer(teacher, mcAnswer.id, { isCorrect: false }),
      400,
      /ตรวจอัตโนมัติ/,
    );
  });

  it('นักเรียนยังไม่ส่ง → 409', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const { exam, text } = await createPublishedExam(teacher, classroom);
    const started = await submissionService.startSubmission(exam.id, student.id);
    const textAnswer = await prisma.answer.create({
      data: { submissionId: started.id, questionId: text.id, textAnswer: 'ร่าง' },
    });

    await expectApiError(
      gradingService.gradeAnswer(teacher, textAnswer.id, { isCorrect: true }),
      409,
      /ยังไม่ส่ง/,
    );
  });

  it('ครูคนอื่นตรวจไม่ได้ → 403', async () => {
    const { textAnswer } = await setupSubmitted();
    await expectApiError(
      gradingService.gradeAnswer(await createTeacher(), textAnswer.id, { isCorrect: true }),
      403,
    );
  });

  it('ไม่พบคำตอบ → 404', async () => {
    const teacher = await createTeacher();
    await expectApiError(
      gradingService.gradeAnswer(teacher, '11111111-1111-1111-1111-111111111111', { isCorrect: true }),
      404,
    );
  });
});

describe('releaseSubmission', () => {
  it('ยังตรวจไม่ครบ → 422', async () => {
    const { teacher, submission } = await setupSubmitted();
    await expectApiError(gradingService.releaseSubmission(teacher, submission.id), 422, /ยังตรวจไม่ครบ/);
  });

  it('ตรวจครบแล้วปล่อยผลได้ → RELEASED', async () => {
    const { teacher, submission, textAnswer } = await setupSubmitted();
    await gradingService.gradeAnswer(teacher, textAnswer.id, { isCorrect: true, awardedPoints: 2 });

    const released = await gradingService.releaseSubmission(teacher, submission.id);
    assert.equal(released.status, 'RELEASED');
    assert.ok(released.releasedAt instanceof Date);
  });

  it('นักเรียนยังไม่ส่ง → 409', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const { exam } = await createPublishedExam(teacher, classroom);
    const started = await submissionService.startSubmission(exam.id, student.id);
    await expectApiError(gradingService.releaseSubmission(teacher, started.id), 409, /ยังไม่ส่ง/);
  });
});

describe('releaseExamResults', () => {
  it('ปล่อยเฉพาะคนที่ตรวจครบ และรายงานจำนวนที่ข้าม', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const { exam, mc, text } = await createPublishedExam(teacher, classroom);

    // นักเรียน A ตรวจครบแล้ว
    const a = await createStudent();
    await enroll(a, classroom);
    const startedA = await submissionService.startSubmission(exam.id, a.id);
    await submissionService.saveAnswers(startedA.id, a.id, [
      { questionId: mc.id, choiceId: mc.choices[0].id },
    ]);
    await submissionService.submitSubmission(startedA.id, a.id);
    const textAnswerA = await prisma.answer.findFirst({
      where: { submissionId: startedA.id, questionId: text.id },
    });
    await gradingService.gradeAnswer(teacher, textAnswerA.id, { isCorrect: true, awardedPoints: 2 });

    // นักเรียน B ยังไม่ได้ตรวจอัตนัย
    const b = await createStudent();
    await enroll(b, classroom);
    const startedB = await submissionService.startSubmission(exam.id, b.id);
    await submissionService.submitSubmission(startedB.id, b.id);

    const result = await gradingService.releaseExamResults(teacher, exam.id);
    assert.equal(result.released, 1);
    assert.equal(result.skipped, 1);

    const released = await prisma.submission.findUnique({ where: { id: startedA.id } });
    assert.equal(released.status, 'RELEASED');
    const pending = await prisma.submission.findUnique({ where: { id: startedB.id } });
    assert.equal(pending.status, 'SUBMITTED');
  });

  it('ยังไม่มีใครตรวจครบ → ปล่อย 0 คน ข้ามทั้งหมด', async () => {
    const { teacher, exam } = await setupSubmitted();

    const result = await gradingService.releaseExamResults(teacher, exam.id);
    assert.equal(result.released, 0);
    assert.equal(result.skipped, 1);
    assert.match(result.message, /ข้าม 1 คน/);
  });

  it('ยังไม่มีใบส่งเลย → ปล่อย 0 คน ไม่มีอะไรข้าม', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const { exam } = await createPublishedExam(teacher, classroom);

    const result = await gradingService.releaseExamResults(teacher, exam.id);
    assert.equal(result.released, 0);
    assert.equal(result.skipped, 0);
    assert.equal(result.message, 'ปล่อยผลแล้ว 0 คน');
  });

  it('ใบที่เริ่มทำแต่ยังไม่ส่ง (IN_PROGRESS) ไม่อยู่ในรายการ', async () => {
    const { teacher, exam, student } = await setupSubmitted();
    const other = await createStudent({ fullName: 'ยังทำอยู่' });
    await createSubmission(exam, other, { status: 'IN_PROGRESS' });

    const result = await gradingService.releaseExamResults(teacher, exam.id);
    assert.equal(result.released, 0);
    assert.equal(result.skipped, 1);

    const stored = await prisma.submission.findFirst({
      where: { examId: exam.id, studentId: student.id },
    });
    assert.equal(stored.status, 'SUBMITTED');
  });
});

describe('getExamStats', () => {
  it('สรุปจำนวน/คะแนน/เกรด และอัตราตอบถูกต่อข้อ', async () => {
    const { teacher, exam, textAnswer } = await setupSubmitted();
    await gradingService.gradeAnswer(teacher, textAnswer.id, { isCorrect: true, awardedPoints: 2 });

    const stats = await gradingService.getExamStats(teacher, exam.id);
    assert.equal(stats.summary.submissions, 1);
    assert.equal(stats.summary.graded, 1);
    assert.equal(stats.summary.needsGrading, 0);
    assert.equal(stats.scores.scoredCount, 1);
    assert.equal(stats.scores.averagePercent, 100);
    assert.equal(stats.scores.highest, 4);
    assert.equal(stats.gradeDistribution.find((row) => row.grade === 'A').count, 1);
    assert.equal(stats.questions.length, 2);
    const mc = stats.questions.find((question) => question.type === 'MULTIPLE_CHOICE');
    assert.equal(mc.correctCount, 1);
    assert.equal(mc.correctRate, 100);
  });

  it('มีใบกำลังทำ + คำตอบที่ชี้ข้อของชุดอื่น → นับถูกและไม่พัง', async () => {
    const { teacher, exam, student } = await setupSubmitted();

    const other = await createStudent({ fullName: 'กำลังทำ' });
    await createSubmission(exam, other, { status: 'IN_PROGRESS' });

    // จำลอง "ข้อถูกลบหลังส่ง" — คำตอบชี้ไปยังข้อที่ไม่อยู่ในชุดนี้
    const otherExam = await createExam(teacher);
    const orphan = await prisma.question.create({
      data: { examId: otherExam.id, type: 'SHORT_ANSWER', prompt: 'orphan', points: 1, order: 1 },
    });
    const target = await prisma.submission.findUnique({
      where: { examId_studentId: { examId: exam.id, studentId: student.id } },
    });
    await prisma.answer.create({
      data: { submissionId: target.id, questionId: orphan.id, choiceId: null, textAnswer: 'x' },
    });

    const stats = await gradingService.getExamStats(teacher, exam.id);
    assert.equal(stats.summary.inProgress, 1);
    assert.equal(stats.questions.length, 2);
    assert.equal(stats.scores.highest, 0);
  });

  it('สรุปคะแนนสูงสุด/ต่ำสุด/เฉลี่ย และข้อที่ยังไม่มีใครตอบ', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const { exam, mc, text } = await createPublishedExam(teacher, classroom);
    const extra = await addTextQuestion(exam, { points: 1, order: 3 });

    // A: 4/4 = 100% → A
    const a = await createStudent({ fullName: 'คนที่หนึ่ง' });
    await enroll(a, classroom);
    const submissionA = await createSubmission(exam, a, {
      status: 'GRADED',
      submittedAt: new Date(),
      autoScore: 2,
      manualScore: 2,
      totalScore: 4,
      percent: 100,
      grade: 'A',
    });
    await prisma.answer.createMany({
      data: [
        {
          submissionId: submissionA.id,
          questionId: mc.id,
          choiceId: mc.choices[0].id,
          isCorrect: true,
          autoGraded: true,
          awardedPoints: 2,
        },
        {
          submissionId: submissionA.id,
          questionId: text.id,
          textAnswer: 'ตอบถูก',
          isCorrect: true,
          autoGraded: false,
          awardedPoints: 2,
        },
      ],
    });

    // B: 2/4 = 50% → D (ปล่อยผลแล้ว)
    const b = await createStudent({ fullName: 'คนที่สอง' });
    await enroll(b, classroom);
    const submissionB = await createSubmission(exam, b, {
      status: 'RELEASED',
      submittedAt: new Date(),
      releasedAt: new Date(),
      autoScore: 2,
      manualScore: 0,
      totalScore: 2,
      percent: 50,
      grade: 'D',
    });
    await prisma.answer.createMany({
      data: [
        {
          submissionId: submissionB.id,
          questionId: mc.id,
          choiceId: mc.choices[0].id,
          isCorrect: true,
          autoGraded: true,
          awardedPoints: 2,
        },
        {
          submissionId: submissionB.id,
          questionId: text.id,
          textAnswer: 'ตอบผิด',
          isCorrect: false,
          autoGraded: false,
          awardedPoints: 0,
        },
      ],
    });

    const stats = await gradingService.getExamStats(teacher, exam.id);

    assert.equal(stats.summary.submissions, 2);
    assert.equal(stats.summary.graded, 1);
    assert.equal(stats.summary.released, 1);
    assert.equal(stats.scores.scoredCount, 2);
    assert.equal(stats.scores.highest, 4);
    assert.equal(stats.scores.lowest, 2);
    assert.equal(stats.scores.averageTotal, 3);
    assert.equal(stats.scores.averagePercent, 75);

    assert.equal(stats.gradeDistribution.find((row) => row.grade === 'A').count, 1);
    assert.equal(stats.gradeDistribution.find((row) => row.grade === 'D').count, 1);
    assert.equal(stats.gradeDistribution.find((row) => row.grade === 'C').count, 0);

    const unanswered = stats.questions.find((question) => question.questionId === extra.id);
    assert.equal(unanswered.answeredCount, 0);
    assert.equal(unanswered.gradedCount, 0);
    assert.equal(unanswered.correctRate, null);
    assert.equal(unanswered.averageAwardedPoints, null);
  });

  it('getExamStats: classroomId ของครูคนอื่น → 403 และ q ที่มี % / _ ถูก escape ใน ILIKE', async () => {
    const { teacher, exam } = await setupSubmitted();
    const otherRoom = await createClassroom(await createTeacher());
    await expectApiError(
      gradingService.getExamStats(teacher, exam.id, { classroomId: otherRoom.id }),
      403,
      /ไม่ใช่ของคุณ/,
    );

    const wildcardStats = await gradingService.getExamStats(teacher, exam.id, { q: '100%_test' });
    assert.equal(wildcardStats.summary.submissions, 0);
  });
});

describe('exportExamResultsCsv', () => {
  it('สร้าง CSV พร้อมหัวตารางและข้อมูลนักเรียน', async () => {
    const { teacher, exam, submission } = await setupSubmitted();
    await prisma.submission.update({
      where: { id: submission.id },
      data: { status: 'RELEASED', releasedAt: new Date() },
    });

    const result = await gradingService.exportExamResultsCsv(teacher, exam.id);
    assert.equal(result.filename, `exam-results-${exam.id}.csv`);
    assert.equal(result.count, 1);
    assert.equal(result.content.charCodeAt(0), 0xfeff); // BOM
    assert.ok(result.content.includes('ปล่อยผลแล้ว'));
    assert.ok(result.content.includes('เกรด'));
  });

  it('กรองตามสถานะได้', async () => {
    const { teacher, exam } = await setupSubmitted();
    const releasedOnly = await gradingService.exportExamResultsCsv(teacher, exam.id, { status: 'RELEASED' });
    assert.equal(releasedOnly.count, 0);
  });

  it('ใบที่ยังทำอยู่ (IN_PROGRESS) → ช่องคะแนน/วันที่เว้นว่าง', async () => {
    const { teacher, exam } = await setupSubmitted();
    const inProgress = await createStudent({ fullName: 'ยังไม่ส่ง' });
    await createSubmission(exam, inProgress, { status: 'IN_PROGRESS' });

    const result = await gradingService.exportExamResultsCsv(teacher, exam.id);
    assert.equal(result.count, 2);
    assert.ok(result.content.includes('กำลังทำ'));
  });

  it('classroomId ของครูคนอื่น → 403 (IDOR guard)', async () => {
    const { teacher, exam } = await setupSubmitted();
    const otherRoom = await createClassroom(await createTeacher());
    await expectApiError(
      gradingService.exportExamResultsCsv(teacher, exam.id, { classroomId: otherRoom.id }),
      403,
      /ไม่ใช่ของคุณ/,
    );
  });
});

describe('recalculateSubmission', () => {
  it('ไม่พบใบส่ง → 404', async () => {
    await expectApiError(recalculateSubmission('11111111-1111-1111-1111-111111111111'), 404);
  });

  it('ข้อสอบที่ยังไม่มีข้อคำถาม → คะแนนเต็ม 0 และเปอร์เซ็นต์ 0', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const student = await createStudent();
    const submission = await createSubmission(exam, student, {
      status: 'SUBMITTED',
      submittedAt: new Date(),
    });

    const updated = await recalculateSubmission(submission.id);
    assert.equal(Number(updated.percent), 0);
    assert.equal(Number(updated.totalScore), 0);
    assert.equal(updated.grade, null);
  });

  it('ใบที่ปล่อยผลแล้ว → คงสถานะ RELEASED ไว้', async () => {
    const { exam, student } = await setupSubmitted();
    const released = await prisma.submission.update({
      where: { examId_studentId: { examId: exam.id, studentId: student.id } },
      data: { status: 'RELEASED', releasedAt: new Date() },
    });

    const updated = await recalculateSubmission(released.id);
    assert.equal(updated.status, 'RELEASED');
  });

  it('รับ tx → คิดคะแนนในทรานแซกชันเดียวกับผู้เรียก', async () => {
    const { submission, textAnswer } = await setupSubmitted();
    await prisma.answer.update({
      where: { id: textAnswer.id },
      data: { isCorrect: true, awardedPoints: 2 },
    });

    const updated = await prisma.$transaction((tx) => recalculateSubmission(submission.id, { tx }));
    assert.equal(updated.status, 'GRADED');
    assert.equal(Number(updated.totalScore), 4);
  });
});

describe('recalculateExamSubmissions', () => {
  it('คิดคะแนนทุกใบที่ส่งแล้ว + ตั้ง gradedAt เมื่อตรวจครบ', async () => {
    const { exam, textAnswer } = await setupSubmitted();
    await prisma.answer.update({
      where: { id: textAnswer.id },
      data: { isCorrect: true, awardedPoints: 2 },
    });

    const results = await recalculateExamSubmissions(exam.id);
    assert.equal(results.length, 1);
    assert.equal(results[0].status, 'GRADED');
    assert.equal(results[0].totalScore, 4);

    const stored = await prisma.submission.findUnique({ where: { id: results[0].id } });
    assert.equal(stored.status, 'GRADED');
    assert.equal(Number(stored.totalScore), 4);
    assert.equal(Number(stored.percent), 100);
    assert.equal(stored.grade, 'A');
    assert.equal(stored.gradedAt instanceof Date, true);
  });

  it('ไม่ส่ง submissionIds → ข้ามใบที่ยังทำอยู่ (IN_PROGRESS)', async () => {
    const { exam, submission } = await setupSubmitted();
    const other = await createStudent({ fullName: 'ยังทำอยู่' });
    await createSubmission(exam, other, { status: 'IN_PROGRESS' });

    const results = await recalculateExamSubmissions(exam.id);
    assert.equal(results.length, 1);
    assert.equal(results[0].id, submission.id);
    assert.equal(results[0].status, 'SUBMITTED');
    assert.equal(results[0].autoScore, 2);
    assert.equal(results[0].manualScore, 0);
  });

  it('คละสถานะในชุดเดียว → คง RELEASED / ตั้ง GRADED / คง SUBMITTED ตามการตรวจของแต่ละใบ', async () => {
    const { classroom, exam, mc, text, submission } = await setupSubmitted();
    // ใบของ setupSubmitted ยังไม่ตรวจอัตนัย → ต้องคง SUBMITTED

    const gradedStudent = await createStudent({ fullName: 'ตรวจครบแล้ว' });
    await enroll(gradedStudent, classroom);
    const graded = await createSubmission(exam, gradedStudent, {
      status: 'SUBMITTED',
      submittedAt: new Date(),
    });
    await prisma.answer.createMany({
      data: [
        {
          submissionId: graded.id,
          questionId: mc.id,
          choiceId: mc.choices[0].id,
          isCorrect: true,
          autoGraded: true,
          awardedPoints: 2,
        },
        {
          submissionId: graded.id,
          questionId: text.id,
          textAnswer: 'ตอบถูก',
          isCorrect: true,
          autoGraded: false,
          awardedPoints: 2,
        },
      ],
    });

    const releasedStudent = await createStudent({ fullName: 'ปล่อยผลแล้ว' });
    await enroll(releasedStudent, classroom);
    const released = await createSubmission(exam, releasedStudent, {
      status: 'RELEASED',
      submittedAt: new Date(),
      releasedAt: new Date(),
    });
    await prisma.answer.createMany({
      data: [
        {
          submissionId: released.id,
          questionId: mc.id,
          choiceId: mc.choices[0].id,
          isCorrect: true,
          autoGraded: true,
          awardedPoints: 2,
        },
        {
          submissionId: released.id,
          questionId: text.id,
          textAnswer: 'ตอบถูก',
          isCorrect: true,
          autoGraded: false,
          awardedPoints: 2,
        },
      ],
    });

    const results = await recalculateExamSubmissions(exam.id);
    const byId = new Map(results.map((row) => [row.id, row]));

    assert.equal(results.length, 3);
    assert.equal(byId.get(submission.id).status, 'SUBMITTED');
    assert.equal(byId.get(graded.id).status, 'GRADED');
    assert.equal(byId.get(graded.id).manualScore, 2);
    assert.equal(byId.get(released.id).status, 'RELEASED');
    assert.equal(byId.get(released.id).totalScore, 4);
  });

  it('ส่ง submissionIds → จำกัดเฉพาะใบที่ระบุ', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const { exam, mc } = await createPublishedExam(teacher, classroom, { withText: false });

    const a = await createStudent();
    await enroll(a, classroom);
    const startedA = await submissionService.startSubmission(exam.id, a.id);
    await submissionService.saveAnswers(startedA.id, a.id, [
      { questionId: mc.id, choiceId: mc.choices[0].id },
    ]);
    await submissionService.submitSubmission(startedA.id, a.id);

    const b = await createStudent();
    await enroll(b, classroom);
    const startedB = await submissionService.startSubmission(exam.id, b.id);
    await submissionService.submitSubmission(startedB.id, b.id);

    const results = await recalculateExamSubmissions(exam.id, { submissionIds: [startedA.id] });
    assert.equal(results.length, 1);
    assert.equal(results[0].id, startedA.id);
    assert.equal(results[0].autoScore, 2);

    // ใบของ b ไม่ถูกแก้ไขโดย submissionIds filter
    const storedB = await prisma.submission.findUnique({ where: { id: startedB.id } });
    assert.equal(storedB.status, 'GRADED');
    assert.equal(Number(storedB.autoScore), 0);
  });

  it('submissionIds เป็นอาร์เรย์ว่าง → ไม่แตะใครเลย', async () => {
    const { exam } = await setupSubmitted();
    const results = await recalculateExamSubmissions(exam.id, { submissionIds: [] });
    assert.deepEqual(results, []);
  });

  it('ไม่มีใบที่ส่งแล้ว → คืนอาร์เรย์ว่าง', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const results = await recalculateExamSubmissions(exam.id);
    assert.deepEqual(results, []);
  });

  it('ส่ง totalPoints มาเอง → ใช้ค่านั้นคิดเปอร์เซ็นต์', async () => {
    const { exam, textAnswer } = await setupSubmitted();
    await prisma.answer.update({
      where: { id: textAnswer.id },
      data: { isCorrect: true, awardedPoints: 2 },
    });

    const results = await recalculateExamSubmissions(exam.id, { totalPoints: 8 });
    assert.equal(results[0].percent, 50);
  });

  it('ใบที่ไม่มีคำตอบเลย → คะแนน 0 และถือว่าตรวจครบ', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const { exam } = await createPublishedExam(teacher, classroom);
    const student = await createStudent();
    await createSubmission(exam, student, { status: 'SUBMITTED', submittedAt: new Date() });

    const results = await recalculateExamSubmissions(exam.id);
    assert.equal(results.length, 1);
    assert.equal(results[0].totalScore, 0);
    assert.equal(results[0].status, 'GRADED');
  });

  it('ไม่มีเกณฑ์ตัดเกรด → เกรดเป็น null', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const question = await addChoiceQuestion(exam, { points: 2 });
    const student = await createStudent();
    const submission = await createSubmission(exam, student, {
      status: 'SUBMITTED',
      submittedAt: new Date(),
    });
    await prisma.answer.create({
      data: {
        submissionId: submission.id,
        questionId: question.id,
        choiceId: question.choices[0].id,
        isCorrect: true,
        autoGraded: true,
        awardedPoints: 2,
      },
    });

    const results = await recalculateExamSubmissions(exam.id);
    assert.equal(results[0].grade, null);
    assert.equal(results[0].status, 'GRADED');
  });

  it('ใบที่ปล่อยผลแล้ว → คงสถานะ RELEASED', async () => {
    const { exam, student } = await setupSubmitted();
    await prisma.submission.update({
      where: { examId_studentId: { examId: exam.id, studentId: student.id } },
      data: { status: 'RELEASED', releasedAt: new Date() },
    });

    const results = await recalculateExamSubmissions(exam.id);
    assert.equal(results[0].status, 'RELEASED');
  });

  it('gradedAt เดิมคงอยู่ ไม่ถูกเขียนทับ', async () => {
    const { exam, submission, textAnswer } = await setupSubmitted();
    const past = new Date('2020-01-01T00:00:00.000Z');
    await prisma.answer.update({
      where: { id: textAnswer.id },
      data: { isCorrect: true, awardedPoints: 2 },
    });
    await prisma.submission.update({ where: { id: submission.id }, data: { gradedAt: past } });

    await recalculateExamSubmissions(exam.id);
    const stored = await prisma.submission.findUnique({ where: { id: submission.id } });
    assert.equal(stored.gradedAt.getTime(), past.getTime());
  });

  it('รับ tx → อัปเดตภายในทรานแซกชันเดียวกับผู้เรียก', async () => {
    const { exam, textAnswer } = await setupSubmitted();
    await prisma.answer.update({
      where: { id: textAnswer.id },
      data: { isCorrect: true, awardedPoints: 2 },
    });

    const results = await prisma.$transaction((tx) => recalculateExamSubmissions(exam.id, { tx }));
    assert.equal(results.length, 1);
    const stored = await prisma.submission.findUnique({ where: { id: results[0].id } });
    assert.equal(stored.status, 'GRADED');
  });
});

describe('recalculateExamTotals', () => {
  it('ตั้ง totalsPoints และคิดคะแนนทุกใบที่ส่งแล้ว (ข้าม IN_PROGRESS, คง RELEASED)', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const { exam, mc } = await createPublishedExam(teacher, classroom);

    // ใบที่ส่งแล้ว ตอบปรนัยถูก 2/4 คะแนน
    const submittedStudent = await createStudent({ fullName: 'ส่งแล้ว' });
    const submitted = await createSubmission(exam, submittedStudent, {
      status: 'SUBMITTED',
      submittedAt: new Date(),
    });
    await prisma.answer.create({
      data: {
        submissionId: submitted.id,
        questionId: mc.id,
        choiceId: mc.choices[0].id,
        isCorrect: true,
        autoGraded: true,
        awardedPoints: 2,
      },
    });

    // ใบที่ยังทำอยู่ — ต้องไม่ถูกแตะ
    const inProgressStudent = await createStudent({ fullName: 'กำลังทำ' });
    const inProgress = await createSubmission(exam, inProgressStudent, { status: 'IN_PROGRESS' });

    // ใบที่ปล่อยผลแล้ว — คะแนนใหม่แต่คงสถานะ RELEASED
    const releasedStudent = await createStudent({ fullName: 'ปล่อยผลแล้ว' });
    const released = await createSubmission(exam, releasedStudent, {
      status: 'RELEASED',
      submittedAt: new Date(),
      releasedAt: new Date(),
    });
    await prisma.answer.create({
      data: {
        submissionId: released.id,
        questionId: mc.id,
        choiceId: mc.choices[0].id,
        isCorrect: true,
        autoGraded: true,
        awardedPoints: 2,
      },
    });

    const totalsPoints = await recalculateExamTotals(exam.id);
    assert.equal(totalsPoints, 4);

    const storedExam = await prisma.exam.findUnique({ where: { id: exam.id } });
    assert.equal(Number(storedExam.totalsPoints), 4);

    const storedSubmitted = await prisma.submission.findUnique({ where: { id: submitted.id } });
    assert.equal(storedSubmitted.status, 'GRADED');
    assert.equal(Number(storedSubmitted.totalScore), 2);
    assert.equal(Number(storedSubmitted.percent), 50);

    const storedInProgress = await prisma.submission.findUnique({ where: { id: inProgress.id } });
    assert.equal(storedInProgress.status, 'IN_PROGRESS');
    assert.equal(Number(storedInProgress.percent), 0);

    const storedReleased = await prisma.submission.findUnique({ where: { id: released.id } });
    assert.equal(storedReleased.status, 'RELEASED');
    assert.equal(Number(storedReleased.totalScore), 2);
  });

  it('ข้อสอบยังไม่มีข้อคำถาม → totalsPoints 0 และเปอร์เซ็นต์เป็น 0', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const student = await createStudent();
    const submission = await createSubmission(exam, student, {
      status: 'SUBMITTED',
      submittedAt: new Date(),
    });

    const totalsPoints = await recalculateExamTotals(exam.id);
    assert.equal(totalsPoints, 0);

    const stored = await prisma.submission.findUnique({ where: { id: submission.id } });
    assert.equal(Number(stored.percent), 0);
    assert.equal(Number(stored.totalScore), 0);
  });

  it('คะแนนเต็มที่มีเศษทศนิยม → totalsPoints ถูกปัด 2 ตำแหน่ง', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    await addChoiceQuestion(exam, { points: 0.1, order: 1 });
    await addChoiceQuestion(exam, { points: 0.2, order: 2 });

    const totalsPoints = await recalculateExamTotals(exam.id);
    assert.equal(totalsPoints, 0.3);

    const stored = await prisma.exam.findUnique({ where: { id: exam.id } });
    assert.equal(Number(stored.totalsPoints), 0.3);
  });
});

describe('finalizeExpiredSubmissions', () => {
  it('ปิดเฉพาะใบที่ IN_PROGRESS และหมดเวลาแล้ว โดยไม่แตะใบที่ยังไม่หมดเวลาหรือ expiresAt = null', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const { exam, mc } = await createPublishedExam(teacher, classroom, { withText: false });

    const expiredStudent = await createStudent({ fullName: 'หมดเวลา' });
    const activeStudent = await createStudent({ fullName: 'ยังไม่หมดเวลา' });
    const noLimitStudent = await createStudent({ fullName: 'ไม่จำกัดเวลา' });
    const submittedStudent = await createStudent({ fullName: 'ส่งแล้ว' });

    const past = new Date(Date.now() - 60_000);
    const future = new Date(Date.now() + 60_000);

    const expiredSub = await createSubmission(exam, expiredStudent, {
      status: 'IN_PROGRESS',
      expiresAt: past,
    });
    await prisma.answer.create({
      data: { submissionId: expiredSub.id, questionId: mc.id, choiceId: mc.choices[0].id },
    });

    const activeSub = await createSubmission(exam, activeStudent, {
      status: 'IN_PROGRESS',
      expiresAt: future,
    });
    const noLimitSub = await createSubmission(exam, noLimitStudent, {
      status: 'IN_PROGRESS',
      expiresAt: null,
    });
    const submittedSub = await createSubmission(exam, submittedStudent, {
      status: 'SUBMITTED',
      submittedAt: past,
      expiresAt: past,
    });

    const result = await gradingService.finalizeExpiredSubmissions(teacher, exam.id);
    assert.equal(result.finalized, 1);
    assert.deepEqual(result.submissionIds, [expiredSub.id]);

    const storedExpired = await prisma.submission.findUnique({ where: { id: expiredSub.id } });
    assert.equal(storedExpired.status, 'GRADED');
    assert.equal(Number(storedExpired.totalScore), 2);
    assert.ok(storedExpired.submittedAt instanceof Date);

    assert.equal((await prisma.submission.findUnique({ where: { id: activeSub.id } })).status, 'IN_PROGRESS');
    assert.equal(
      (await prisma.submission.findUnique({ where: { id: noLimitSub.id } })).status,
      'IN_PROGRESS',
    );
    assert.equal(
      (await prisma.submission.findUnique({ where: { id: submittedSub.id } })).status,
      'SUBMITTED',
    );
  });

  it('ครูคนอื่นเรียก finalizeExpiredSubmissions → 403', async () => {
    const { exam } = await setupSubmitted();
    await expectApiError(
      gradingService.finalizeExpiredSubmissions(await createTeacher(), exam.id),
      403,
      /ไม่ใช่ของคุณ/,
    );
  });
});
