import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { disconnectDatabase, prisma, resetDatabase } from '../helpers/db.js';
import {
  addChoiceQuestion,
  addDefaultCutoffs,
  addTextQuestion,
  assignClassroom,
  createClassroom,
  createExam,
  createPublishedExam,
  createStudent,
  createTeacher,
  enroll,
} from '../helpers/fixtures.js';
import * as gradingService from '../../src/services/grading.service.js';
import * as submissionService from '../../src/services/submission.service.js';

/**
 * เทสต์การทำงานพร้อมกัน (Concurrency / Race Conditions) ด้วย Promise.all
 * ครอบคลุม: startSubmission พร้อมกัน, saveAnswers ชน submitSubmission,
 * submitSubmission ซ้ำพร้อมกัน, และ gradeAnswer หลายข้อในใบเดียวกันพร้อมกัน
 */

beforeEach(resetDatabase);
after(disconnectDatabase);

describe('concurrency (Promise.all)', () => {
  it('startSubmission พร้อมกันหลายคำขอ → คืนใบเดิมเพียง 1 ใบในฐานข้อมูล', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const { exam } = await createPublishedExam(teacher, classroom);

    const results = await Promise.all(
      Array.from({ length: 5 }, () => submissionService.startSubmission(exam.id, student.id)),
    );

    const ids = new Set(results.map((item) => item.id));
    assert.equal(ids.size, 1);
    assert.equal(await prisma.submission.count({ where: { examId: exam.id, studentId: student.id } }), 1);
  });

  it('saveAnswers ชน submitSubmission พร้อมกัน → คะแนน/คำตอบไม่เพี้ยนและไม่มี error 500', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const { exam, mc, text } = await createPublishedExam(teacher, classroom);

    const started = await submissionService.startSubmission(exam.id, student.id);

    const [saveOutcome, submitOutcome] = await Promise.allSettled([
      submissionService.saveAnswers(started.id, student.id, [
        { questionId: mc.id, choiceId: mc.choices[0].id },
        { questionId: text.id, textAnswer: 'คำตอบทันเวลา' },
      ]),
      submissionService.submitSubmission(started.id, student.id),
    ]);

    assert.equal(submitOutcome.status, 'fulfilled', 'submitSubmission ต้องสำเร็จ');

    const stored = await prisma.submission.findUnique({
      where: { id: started.id },
      include: { answers: true },
    });
    assert.equal(stored.status, 'SUBMITTED');
    assert.equal(stored.answers.length, 2);

    const mcAnswer = stored.answers.find((item) => item.questionId === mc.id);
    if (saveOutcome.status === 'fulfilled') {
      assert.equal(mcAnswer.choiceId, mc.choices[0].id);
      assert.equal(Number(stored.autoScore), 2);
      assert.equal(Number(stored.totalScore), 2);
    } else {
      assert.equal(saveOutcome.reason?.statusCode, 409);
      assert.equal(mcAnswer.choiceId, null);
      assert.equal(Number(stored.autoScore), 0);
      assert.equal(Number(stored.totalScore), 0);
    }
  });

  it('submitSubmission ซ้ำพร้อมกัน 2 คำขอ → สำเร็จ 1 และอีก 1 ได้ 409 Conflict', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const { exam, mc } = await createPublishedExam(teacher, classroom, { withText: false });

    const started = await submissionService.startSubmission(exam.id, student.id);
    await submissionService.saveAnswers(started.id, student.id, [
      { questionId: mc.id, choiceId: mc.choices[0].id },
    ]);

    const outcomes = await Promise.allSettled([
      submissionService.submitSubmission(started.id, student.id),
      submissionService.submitSubmission(started.id, student.id),
    ]);

    const fulfilled = outcomes.filter((item) => item.status === 'fulfilled');
    const rejected = outcomes.filter((item) => item.status === 'rejected');
    assert.equal(fulfilled.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason?.statusCode, 409);
  });

  it('gradeAnswer หลายข้ออัตนัยในใบเดียวพร้อมกัน → คะแนนรวมและสถานะ GRADED ถูกต้องครบถ้วน', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);

    const exam = await createExam(teacher, { status: 'DRAFT', title: 'ข้อสอบหลายอัตนัย' });
    const mc = await addChoiceQuestion(exam, { points: 2, order: 1 });
    const shortQ = await addTextQuestion(exam, { type: 'SHORT_ANSWER', points: 2, order: 2 });
    const longQ = await addTextQuestion(exam, { type: 'LONG_ANSWER', points: 2, order: 3 });
    await assignClassroom(exam, classroom);
    await addDefaultCutoffs(exam);
    await prisma.exam.update({ where: { id: exam.id }, data: { status: 'PUBLISHED', totalsPoints: 6 } });

    const started = await submissionService.startSubmission(exam.id, student.id);
    await submissionService.saveAnswers(started.id, student.id, [
      { questionId: mc.id, choiceId: mc.choices[0].id },
      { questionId: shortQ.id, textAnswer: 'สั้น' },
      { questionId: longQ.id, textAnswer: 'ยาว' },
    ]);
    await submissionService.submitSubmission(started.id, student.id);

    const shortAns = await prisma.answer.findFirst({
      where: { submissionId: started.id, questionId: shortQ.id },
    });
    const longAns = await prisma.answer.findFirst({
      where: { submissionId: started.id, questionId: longQ.id },
    });

    await Promise.all([
      gradingService.gradeAnswer(teacher, shortAns.id, {
        isCorrect: true,
        awardedPoints: 2,
        graderComment: 'ดี',
      }),
      gradingService.gradeAnswer(teacher, longAns.id, {
        isCorrect: true,
        awardedPoints: 1.5,
        graderComment: 'พอใช้',
      }),
    ]);

    const finalSubmission = await prisma.submission.findUnique({ where: { id: started.id } });
    assert.equal(finalSubmission.status, 'GRADED');
    assert.equal(Number(finalSubmission.autoScore), 2);
    assert.equal(Number(finalSubmission.manualScore), 3.5);
    assert.equal(Number(finalSubmission.totalScore), 5.5);
  });
});
