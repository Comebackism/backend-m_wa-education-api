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
import * as classroomService from '../../src/services/classroom.service.js';
import * as examService from '../../src/services/exam.service.js';
import * as gradingService from '../../src/services/grading.service.js';
import * as submissionService from '../../src/services/submission.service.js';
import { uniqueEmail } from '../helpers/fixtures.js';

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

  it('updateStudent ชนกับ joinClassroom ข้ามครูพร้อมกัน → ไม่เกิด deadlock และสอดคล้องกัน', async () => {
    const teacher1 = await createTeacher();
    const teacher2 = await createTeacher();
    const classroom1 = await createClassroom(teacher1);
    const classroom2 = await createClassroom(teacher2, { joinCode: 'JOIN99' });
    const student = await createStudent({ fullName: 'เดิม' });
    await enroll(student, classroom1);

    const [updateOutcome, joinOutcome] = await Promise.allSettled([
      classroomService.updateStudent(teacher1, student.id, { fullName: 'ใหม่' }),
      classroomService.joinClassroom(student.id, 'JOIN99'),
    ]);

    assert.equal(joinOutcome.status, 'fulfilled', 'joinClassroom ต้องสำเร็จ');
    assert.equal(
      await prisma.enrollment.count({ where: { studentId: student.id } }),
      2,
      'นักเรียนต้องอยู่ในทั้ง 2 ห้อง',
    );

    const stored = await prisma.user.findUnique({ where: { id: student.id } });
    if (updateOutcome.status === 'fulfilled') {
      assert.equal(stored.fullName, 'ใหม่');
    } else {
      assert.equal(updateOutcome.reason?.statusCode, 403);
      assert.equal(stored.fullName, 'เดิม');
    }
    assert.equal(
      await prisma.enrollment.count({ where: { classroomId: classroom2.id, studentId: student.id } }),
      1,
    );
  });

  it('resetStudentPassword ชนกับ joinClassroom ข้ามครูพร้อมกัน → ไม่เกิด deadlock และสอดคล้องกัน', async () => {
    const teacher1 = await createTeacher();
    const teacher2 = await createTeacher();
    const classroom1 = await createClassroom(teacher1);
    await createClassroom(teacher2, { joinCode: 'JOIN88' });
    const student = await createStudent();
    await enroll(student, classroom1);

    const [resetOutcome, joinOutcome] = await Promise.allSettled([
      classroomService.resetStudentPassword(teacher1, student.id, 'NewPass123!'),
      classroomService.joinClassroom(student.id, 'JOIN88'),
    ]);

    assert.equal(joinOutcome.status, 'fulfilled', 'joinClassroom ต้องสำเร็จ');
    assert.equal(await prisma.enrollment.count({ where: { studentId: student.id } }), 2);

    const stored = await prisma.user.findUnique({ where: { id: student.id } });
    if (resetOutcome.status === 'fulfilled') {
      assert.equal(stored.tokenVersion, 1);
    } else {
      assert.equal(resetOutcome.reason?.statusCode, 403);
      assert.equal(stored.tokenVersion, 0);
    }
  });

  it('publishExam พร้อมกัน 2 ครั้ง → ไม่เกิด P2002 และสร้างเกณฑ์ตัดเกรดครบ 8 ระดับ', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const exam = await createExam(teacher, { status: 'DRAFT' });
    await addTextQuestion(exam);
    await assignClassroom(exam, classroom);

    const [first, second] = await Promise.all([
      examService.publishExam(teacher, exam.id),
      examService.publishExam(teacher, exam.id),
    ]);

    assert.equal(first.status, 'PUBLISHED');
    assert.equal(second.status, 'PUBLISHED');
    assert.equal(await prisma.gradeCutoff.count({ where: { examId: exam.id } }), 8);
  });

  it('addQuestion ชนกับ publishExam พร้อมกัน → สถานะสอดคล้องกัน (ไม่มีคำถามหลุดหลัง publish)', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const exam = await createExam(teacher, { status: 'DRAFT' });
    await addTextQuestion(exam, { points: 2, order: 1 });
    await assignClassroom(exam, classroom);

    const [addOutcome, pubOutcome] = await Promise.allSettled([
      examService.addQuestion(teacher, exam.id, {
        type: 'SHORT_ANSWER',
        prompt: 'ข้อแทรก',
        points: 3,
      }),
      examService.publishExam(teacher, exam.id),
    ]);

    assert.equal(pubOutcome.status, 'fulfilled');
    const storedExam = await prisma.exam.findUnique({ where: { id: exam.id } });
    assert.equal(storedExam.status, 'PUBLISHED');

    const questionCount = await prisma.question.count({ where: { examId: exam.id } });
    if (addOutcome.status === 'fulfilled') {
      assert.equal(questionCount, 2);
      assert.equal(Number(storedExam.totalsPoints), 5);
    } else {
      assert.equal(addOutcome.reason?.statusCode, 409);
      assert.equal(questionCount, 1);
      assert.equal(Number(storedExam.totalsPoints), 2);
    }
  });

  it('addStudentToClassroom พร้อมกัน (คนใหม่ / คนเดิม) → สำเร็จ 1 และอีก 1 ได้ 409 Conflict', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const email = uniqueEmail('race-kid');

    const newOutcomes = await Promise.allSettled([
      classroomService.addStudentToClassroom(teacher, classroom.id, {
        email,
        fullName: 'นักเรียนแข่งกัน',
      }),
      classroomService.addStudentToClassroom(teacher, classroom.id, {
        email,
        fullName: 'นักเรียนแข่งกัน',
      }),
    ]);

    assert.equal(newOutcomes.filter((o) => o.status === 'fulfilled').length, 1);
    const rejectedNew = newOutcomes.filter((o) => o.status === 'rejected');
    assert.equal(rejectedNew.length, 1);
    assert.equal(rejectedNew[0].reason?.statusCode, 409);
    assert.match(rejectedNew[0].reason?.message ?? '', /ไม่สามารถใช้อีเมลหรือรหัสนักเรียนนี้ได้/);

    const existing = await createStudent({ createdById: teacher.id });
    const existingOutcomes = await Promise.allSettled([
      classroomService.addStudentToClassroom(teacher, classroom.id, { studentId: existing.id }),
      classroomService.addStudentToClassroom(teacher, classroom.id, { studentId: existing.id }),
    ]);

    assert.equal(existingOutcomes.filter((o) => o.status === 'fulfilled').length, 1);
    const rejectedExisting = existingOutcomes.filter((o) => o.status === 'rejected');
    assert.equal(rejectedExisting.length, 1);
    assert.equal(rejectedExisting[0].reason?.statusCode, 409);
    assert.match(rejectedExisting[0].reason?.message ?? '', /นักเรียนคนนี้อยู่ในห้องเรียนนี้แล้ว/);
  });
});
