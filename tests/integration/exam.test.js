import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { disconnectDatabase, prisma, resetDatabase } from '../helpers/db.js';
import {
  addChoiceQuestion,
  addTextQuestion,
  assignClassroom,
  createClassroom,
  createCourse,
  createExam,
  createPublishedExam,
  createStudent,
  createSubmission,
  createTeacher,
  enroll,
} from '../helpers/fixtures.js';
import { expectApiError } from '../helpers/api-error.js';
import { toCsvRows } from '../helpers/csv.js';
import { QUESTION_IMPORT_HEADERS } from '../../src/lib/questionImport.js';
import { recalculateExamTotals } from '../../src/lib/grading.js';
import * as examService from '../../src/services/exam.service.js';

/** เทสต์ exam service กับฐานข้อมูลจริง: CRUD, ข้อคำถาม, นำเข้าไฟล์, เกณฑ์เกรด, เผยแพร่, ฝั่งนักเรียน */

beforeEach(resetDatabase);
after(disconnectDatabase);

const Q_HEADER = [...QUESTION_IMPORT_HEADERS];
const mcRow = ['ปรนัย', 'ข้อใดถูก?', '2', 'ก', 'ข', 'ค', 'ง', 'A', '', 'อธิบาย'];

describe('createExam / listExams / getExamDetail', () => {
  it('สร้างชุดข้อสอบและ normalize allowedIpRanges', async () => {
    const teacher = await createTeacher();
    const exam = await examService.createExam(teacher, {
      title: 'สอบปลายภาค',
      allowedIpRanges: ['  10.0.0.1 ', '10.0.0.1', ''],
    });
    assert.equal(exam.title, 'สอบปลายภาค');
    assert.equal(exam.status, 'DRAFT');
    assert.deepEqual(exam.allowedIpRanges, ['10.0.0.1']);
    assert.equal(exam.teacherId, teacher.id);
  });

  it('ผูก courseId ที่ไม่ใช่ของครู → 403', async () => {
    const owner = await createTeacher();
    const other = await createTeacher();
    const course = await createCourse(owner);

    await expectApiError(
      examService.createExam(other, { title: 'x', courseId: course.id }),
      403,
      /ไม่ใช่ของคุณ/,
    );
  });

  it('listExams กรองตามสถานะและเจ้าของ', async () => {
    const teacher = await createTeacher();
    const stranger = await createTeacher();
    await createExam(teacher, { title: 'ร่าง', status: 'DRAFT' });
    await createExam(teacher, { title: 'เปิดแล้ว', status: 'PUBLISHED' });
    await createExam(stranger, { title: 'ของคนอื่น', status: 'PUBLISHED' });

    const { items: mine } = await examService.listExams(teacher);
    assert.equal(mine.length, 2);

    const { items: published } = await examService.listExams(teacher, { status: 'PUBLISHED' });
    assert.equal(published.length, 1);
    assert.equal(published[0].title, 'เปิดแล้ว');
  });

  it('ADMIN เห็นข้อสอบทุกชุด', async () => {
    const { createAdmin } = await import('../helpers/fixtures.js');
    const admin = await createAdmin();
    await createExam(await createTeacher(), { title: 'A' });
    await createExam(await createTeacher(), { title: 'B' });
    assert.equal((await examService.listExams(admin)).items.length, 2);
  });

  it('getExamDetail แนบสถิติการส่ง', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const { exam } = await createPublishedExam(teacher, classroom);
    await prisma.submission.create({
      data: { examId: exam.id, studentId: student.id, status: 'IN_PROGRESS' },
    });

    const detail = await examService.getExamDetail(teacher, exam.id);
    assert.equal(detail.questions.length, 2);
    assert.equal(detail.assignments.length, 1);
    assert.deepEqual(detail.submissionStats, [{ status: 'IN_PROGRESS', count: 1 }]);
  });

  it('ครูคนอื่นเปิดรายละเอียดไม่ได้', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    await expectApiError(examService.getExamDetail(await createTeacher(), exam.id), 403);
  });

  it('ADMIN เปิดรายละเอียดข้อสอบของครูคนอื่นได้', async () => {
    const { createAdmin } = await import('../helpers/fixtures.js');
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const detail = await examService.getExamDetail(await createAdmin(), exam.id);
    assert.equal(detail.id, exam.id);
  });

  it('listExams กรองตาม courseId ได้', async () => {
    const teacher = await createTeacher();
    const course = await createCourse(teacher);
    await createExam(teacher, { title: 'ในวิชา', courseId: course.id });
    await createExam(teacher, { title: 'ลอย' });

    const { items } = await examService.listExams(teacher, { courseId: course.id });
    assert.equal(items.length, 1);
    assert.equal(items[0].title, 'ในวิชา');
  });
});

describe('updateExam / deleteExam', () => {
  it('แก้ไขเฉพาะฟิลด์ที่ส่งมา', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher, { title: 'เดิม' });
    const updated = await examService.updateExam(teacher, exam.id, {
      title: 'ใหม่',
      allowedIpRanges: ['10.0.0.0/8'],
    });
    assert.equal(updated.title, 'ใหม่');
    assert.deepEqual(updated.allowedIpRanges, ['10.0.0.0/8']);
  });

  it('แก้ทีละฟิลด์ (description / courseId / timeLimit / displayMode / questionsPerPage)', async () => {
    const teacher = await createTeacher();
    const course = await createCourse(teacher);
    const exam = await createExam(teacher);

    assert.equal(
      (await examService.updateExam(teacher, exam.id, { description: 'อธิบาย' })).description,
      'อธิบาย',
    );
    assert.equal(
      (await examService.updateExam(teacher, exam.id, { courseId: course.id })).courseId,
      course.id,
    );
    assert.equal(
      (await examService.updateExam(teacher, exam.id, { timeLimitMinutes: 45 })).timeLimitMinutes,
      45,
    );
    assert.equal(
      (await examService.updateExam(teacher, exam.id, { defaultDisplayMode: 'PAGINATED' }))
        .defaultDisplayMode,
      'PAGINATED',
    );
    assert.equal(
      (await examService.updateExam(teacher, exam.id, { questionsPerPage: 5 })).questionsPerPage,
      5,
    );
  });

  it('ลบข้อสอบที่มีการส่งแล้ว → 409 แต่ force ได้', async () => {
    const teacher = await createTeacher();
    const student = await createStudent();
    const exam = await createExam(teacher);
    await prisma.submission.create({ data: { examId: exam.id, studentId: student.id } });

    await expectApiError(examService.deleteExam(teacher, exam.id), 409, /force/);
    await examService.deleteExam(teacher, exam.id, { force: true });
    assert.equal(await prisma.exam.count({ where: { id: exam.id } }), 0);
  });

  it('ลบข้อสอบที่ไม่มีการส่งได้เลย', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    await examService.deleteExam(teacher, exam.id);
    assert.equal(await prisma.exam.count(), 0);
  });
});

describe('ข้อคำถาม (addQuestion / update / delete / reorder)', () => {
  it('เพิ่มข้อปรนัยพร้อมตัวเลือก และคิดคะแนนเต็มใหม่', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const question = await examService.addQuestion(teacher, exam.id, {
      type: 'MULTIPLE_CHOICE',
      prompt: '1+1=?',
      points: 2,
      choices: [
        { label: 'A', text: '1', isCorrect: false },
        { label: 'B', text: '2', isCorrect: true },
      ],
    });
    assert.equal(question.choices.length, 2);
    assert.equal(question.order, 1);

    const stored = await prisma.exam.findUnique({ where: { id: exam.id } });
    assert.equal(Number(stored.totalsPoints), 2);
  });

  it('ข้อปรนัยต้องมีเฉลยเดียวและตัวเลือก ≥ 2', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    await expectApiError(
      examService.addQuestion(teacher, exam.id, {
        type: 'MULTIPLE_CHOICE',
        prompt: 'x',
        points: 1,
        choices: [],
      }),
      400,
      /อย่างน้อย 2/,
    );
    await expectApiError(
      examService.addQuestion(teacher, exam.id, {
        type: 'MULTIPLE_CHOICE',
        prompt: 'x',
        points: 1,
        choices: [
          { label: 'A', text: 'a', isCorrect: true },
          { label: 'B', text: 'b', isCorrect: true },
        ],
      }),
      400,
      /1 ตัวเลือกเท่านั้น/,
    );
  });

  it('ลำดับข้อต่อจากข้อสุดท้ายอัตโนมัติ', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    await addTextQuestion(exam, { order: 5 });
    const next = await examService.addQuestion(teacher, exam.id, {
      type: 'SHORT_ANSWER',
      prompt: 'x',
      points: 1,
    });
    assert.equal(next.order, 6);
  });

  it('แก้ข้อ: เปลี่ยนตัวเลือกทั้งหมด', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const question = await addChoiceQuestion(exam, { points: 2 });
    const updated = await examService.updateQuestion(teacher, exam.id, question.id, {
      choices: [
        { label: 'X', text: 'x', isCorrect: true },
        { label: 'Y', text: 'y', isCorrect: false },
      ],
    });
    assert.deepEqual(
      updated.choices.map((choice) => choice.label),
      ['X', 'Y'],
    );
  });

  it('ลบข้อและคิดคะแนนเต็มใหม่', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const first = await examService.addQuestion(teacher, exam.id, {
      type: 'SHORT_ANSWER',
      prompt: 'a',
      points: 3,
    });
    await examService.addQuestion(teacher, exam.id, { type: 'SHORT_ANSWER', prompt: 'b', points: 4 });
    await examService.deleteQuestion(teacher, exam.id, first.id);
    const stored = await prisma.exam.findUnique({ where: { id: exam.id } });
    assert.equal(Number(stored.totalsPoints), 4);
  });

  it('แก้ข้ออัตนัย (ไม่ส่ง choices) ได้ และคงคะแนนเดิมไว้', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const question = await addTextQuestion(exam, { prompt: 'เดิม', points: 2 });

    const updated = await examService.updateQuestion(teacher, exam.id, question.id, { prompt: 'ใหม่' });
    assert.equal(updated.prompt, 'ใหม่');
    assert.equal(Number(updated.points), 2);
  });

  it('แก้ข้อปรนัยโดยไม่ส่ง choices → ใช้ตัวเลือกเดิม (ไม่ลบทิ้ง)', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const question = await addChoiceQuestion(exam, { points: 2 });

    const updated = await examService.updateQuestion(teacher, exam.id, question.id, { points: 5 });
    assert.equal(updated.choices.length, 4);
    assert.equal(Number(updated.points), 5);
  });

  it('แก้/ลบข้อที่ไม่มีอยู่ → 404', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const missing = '11111111-1111-1111-1111-111111111111';

    await expectApiError(
      examService.updateQuestion(teacher, exam.id, missing, { points: 1 }),
      404,
      /ไม่พบข้อสอบข้อนี้/,
    );
    await expectApiError(examService.deleteQuestion(teacher, exam.id, missing), 404, /ไม่พบข้อสอบข้อนี้/);
  });

  it('ชุดข้อสอบที่เปิด/ปิดแล้วแก้คำถามไม่ได้ (409) และ recalculateExamTotals คิดคะแนนใบที่ส่งแล้วใหม่', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const { exam, mc, text } = await createPublishedExam(teacher, classroom);

    // ใบที่ส่งแล้ว ตอบปรนัยถูก 2 คะแนน
    const submission = await prisma.submission.create({
      data: { examId: exam.id, studentId: student.id, status: 'SUBMITTED', submittedAt: new Date() },
    });
    await prisma.answer.create({
      data: {
        submissionId: submission.id,
        questionId: mc.id,
        choiceId: mc.choices[0].id,
        isCorrect: true,
        autoGraded: true,
        awardedPoints: 2,
      },
    });

    // ข้อสอบสถานะ PUBLISHED ห้ามเพิ่ม/แก้/ลบ/จัดลำดับคำถามผ่าน service
    await expectApiError(
      examService.addQuestion(teacher, exam.id, { type: 'SHORT_ANSWER', prompt: 'ใหม่', points: 3 }),
      409,
    );
    await expectApiError(examService.updateQuestion(teacher, exam.id, text.id, { points: 5 }), 409);
    await expectApiError(examService.deleteQuestion(teacher, exam.id, text.id), 409);
    await expectApiError(examService.reorderQuestions(teacher, exam.id, [{ id: mc.id, order: 2 }]), 409);

    // คำนวณคะแนนเต็มใหม่ (เมื่อมีข้อ 3 คะแนนเพิ่มเข้ามา) → คะแนนเต็ม 7 และใบเดิมถูกคำนวณใหม่ (2/7)
    await addTextQuestion(exam, { points: 3, order: 3 });
    await recalculateExamTotals(exam.id);

    const stored = await prisma.submission.findUnique({ where: { id: submission.id } });
    assert.equal(Number(stored.totalScore), 2);
    assert.equal(Number(stored.percent), 28.57);
  });

  it('reorderQuestions ปฏิเสธข้อที่ไม่ได้อยู่ในชุด', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const other = await createExam(teacher);
    const question = await addTextQuestion(other);
    await expectApiError(
      examService.reorderQuestions(teacher, exam.id, [{ id: question.id, order: 1 }]),
      400,
      /ไม่ได้อยู่ในชุด/,
    );
  });

  it('reorderQuestions ตั้งลำดับใหม่ได้', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const a = await addTextQuestion(exam, { order: 1 });
    const b = await addTextQuestion(exam, { order: 2 });
    await examService.reorderQuestions(teacher, exam.id, [
      { id: a.id, order: 2 },
      { id: b.id, order: 1 },
    ]);
    const ordered = await prisma.question.findMany({ where: { examId: exam.id }, orderBy: { order: 'asc' } });
    assert.equal(ordered[1].id, a.id);
    assert.deepEqual(
      ordered.map((question) => question.id),
      [b.id, a.id],
    );
  });

  it('บังคับเพดานจำนวนข้อสูงสุด (500 ข้อ) และคะแนนรวมสูงสุด (99999.99) ทั้ง addQuestion, updateQuestion, importQuestionsFromFile', async () => {
    const teacher = await createTeacher();
    const examMaxCount = await createExam(teacher, { title: 'เต็ม 500 ข้อ' });
    await prisma.question.createMany({
      data: Array.from({ length: examService.MAX_QUESTIONS_PER_EXAM }, (_, index) => ({
        examId: examMaxCount.id,
        type: 'SHORT_ANSWER',
        prompt: `ข้อ ${index + 1}`,
        points: 1,
        order: index + 1,
      })),
    });

    await expectApiError(
      examService.addQuestion(teacher, examMaxCount.id, {
        type: 'SHORT_ANSWER',
        prompt: 'ข้อที่ 501',
        points: 1,
      }),
      400,
      /สูงสุด 500 ข้อ/,
    );

    const csvOne = Buffer.from(
      toCsvRows([Q_HEADER, ['อัตนัย', 'ข้อเกิน', '1', '', '', '', '', '', '', '']], { bom: true }),
      'utf8',
    );
    await expectApiError(
      examService.importQuestionsFromFile(
        teacher,
        examMaxCount.id,
        { buffer: csvOne, filename: 'over.csv' },
        { dryRun: true },
      ),
      400,
      /สูงสุด 500 ข้อ/,
    );
    await expectApiError(
      examService.importQuestionsFromFile(
        teacher,
        examMaxCount.id,
        { buffer: csvOne, filename: 'over.csv' },
        { dryRun: false },
      ),
      400,
      /สูงสุด 500 ข้อ/,
    );

    // ทดสอบเพดานคะแนนรวม 99999.99
    const examMaxPoints = await createExam(teacher, { title: 'คะแนนใกล้เต็ม' });
    await prisma.question.createMany({
      data: Array.from({ length: 100 }, (_, index) => ({
        examId: examMaxPoints.id,
        type: 'SHORT_ANSWER',
        prompt: `ข้อคะแนนสูง ${index + 1}`,
        points: index < 99 ? 1000 : 990,
        order: index + 1,
      })),
    });
    const lastQuestion = await prisma.question.findFirst({
      where: { examId: examMaxPoints.id, order: 100 },
    });

    await expectApiError(
      examService.addQuestion(teacher, examMaxPoints.id, {
        type: 'SHORT_ANSWER',
        prompt: 'เกินเพดาน',
        points: 10,
      }),
      400,
      /ไม่เกิน 99999\.99/,
    );

    await expectApiError(
      examService.updateQuestion(teacher, examMaxPoints.id, lastQuestion.id, { points: 1000 }),
      400,
      /ไม่เกิน 99999\.99/,
    );

    const csvPoints = Buffer.from(
      toCsvRows([Q_HEADER, ['อัตนัย', 'เกินคะแนน', '10', '', '', '', '', '', '', '']], { bom: true }),
      'utf8',
    );
    await expectApiError(
      examService.importQuestionsFromFile(
        teacher,
        examMaxPoints.id,
        { buffer: csvPoints, filename: 'pts.csv' },
        { dryRun: true },
      ),
      400,
      /ไม่เกิน 99999\.99/,
    );
    await expectApiError(
      examService.importQuestionsFromFile(
        teacher,
        examMaxPoints.id,
        { buffer: csvPoints, filename: 'pts.csv' },
        { dryRun: false },
      ),
      400,
      /ไม่เกิน 99999\.99/,
    );
  });
});

describe('importQuestionsFromFile', () => {
  it('import สำเร็จ (all-or-nothing) และอัปเดตคะแนนเต็ม', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const buffer = Buffer.from(toCsvRows([Q_HEADER, mcRow], { bom: true }), 'utf8');

    const result = await examService.importQuestionsFromFile(
      teacher,
      exam.id,
      { buffer, filename: 'q.csv' },
      {},
    );
    assert.equal(result.imported, 1);
    assert.equal(result.incomingPoints, 2);
    assert.equal(result.totalsPoints, 2);
    assert.equal(await prisma.question.count({ where: { examId: exam.id } }), 1);
  });

  it('หลายข้อในไฟล์เดียว → ต่อลำดับจากข้อเดิม และผูกตัวเลือก/คำตอบอ้างอิงครบ', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    await addTextQuestion(exam, { order: 1, prompt: 'ข้อเดิม' });

    const buffer = Buffer.from(
      toCsvRows(
        [
          Q_HEADER,
          mcRow, // ปรนัย 4 ตัวเลือก เฉลย A
          ['อัตนัย', 'จงอธิบายสั้น', '3', '', '', '', '', '', 'แนวคำตอบใหม่', 'อธิบายใหม่'],
        ],
        { bom: true },
      ),
      'utf8',
    );

    const result = await examService.importQuestionsFromFile(
      teacher,
      exam.id,
      { buffer, filename: 'q.csv' },
      {},
    );

    assert.equal(result.imported, 2);
    assert.equal(result.incomingPoints, 5);
    assert.equal(result.totalsPoints, 7); // 2 (ข้อเดิม) + 5 (ที่นำเข้า)
    assert.deepEqual(
      result.questions.map((question) => question.order),
      [2, 3],
    );

    const stored = await prisma.question.findMany({
      where: { examId: exam.id },
      orderBy: { order: 'asc' },
      include: { choices: { orderBy: { order: 'asc' } } },
    });
    assert.equal(stored.length, 3);
    const [, importedMc, importedText] = stored;

    assert.equal(importedMc.type, 'MULTIPLE_CHOICE');
    assert.equal(importedMc.prompt, 'ข้อใดถูก?');
    assert.equal(importedMc.explanation, 'อธิบาย');
    assert.equal(importedMc.referenceText, null);
    assert.deepEqual(
      importedMc.choices.map((choice) => choice.label),
      ['A', 'B', 'C', 'D'],
    );
    assert.deepEqual(
      importedMc.choices.map((choice) => choice.order),
      [0, 1, 2, 3],
    );
    assert.deepEqual(
      importedMc.choices.filter((choice) => choice.isCorrect).map((choice) => choice.label),
      ['A'],
    );

    assert.equal(importedText.type, 'SHORT_ANSWER');
    assert.equal(importedText.referenceText, 'แนวคำตอบใหม่');
    assert.equal(importedText.explanation, 'อธิบายใหม่');
    assert.equal(importedText.choices.length, 0);
  });

  it('ไฟล์ที่มีแต่อัตนัย → ไม่สร้างตัวเลือกเลย', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const buffer = Buffer.from(
      toCsvRows([Q_HEADER, ['อัตนัย', 'จงอธิบาย', '1', '', '', '', '', '', '', '']], { bom: true }),
      'utf8',
    );

    const result = await examService.importQuestionsFromFile(
      teacher,
      exam.id,
      { buffer, filename: 'q.csv' },
      {},
    );

    assert.equal(result.imported, 1);
    assert.equal(result.totalsPoints, 1);
    assert.equal(await prisma.choice.count(), 0);
  });

  it('มีแถวผิด → ไม่นำเข้าสักข้อ + details ระบุแถว', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const buffer = Buffer.from(
      toCsvRows([Q_HEADER, mcRow, ['ปรนัย', '', '2', 'ก', 'ข', '', '', 'A', '', '']]),
      'utf8',
    );

    await expectApiError(
      examService.importQuestionsFromFile(teacher, exam.id, { buffer, filename: 'q.csv' }, {}),
      400,
      /ยังไม่นำเข้าข้อใดเลย/,
      /3\s+ต้องระบุโจทย์/,
    );
    assert.equal(await prisma.question.count(), 0);
  });

  it('dryRun สรุปผลโดยไม่บันทึก', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    const buffer = Buffer.from(toCsvRows([Q_HEADER, mcRow], { bom: true }), 'utf8');

    const result = await examService.importQuestionsFromFile(
      teacher,
      exam.id,
      { buffer, filename: 'q.csv' },
      { dryRun: true },
    );
    assert.equal(result.dryRun, true);
    assert.equal(result.wouldImport, 1);
    assert.equal(result.preview.length, 1);
    assert.equal(await prisma.question.count(), 0);
  });

  it('นำเข้าได้เฉพาะชุด DRAFT', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const { exam } = await createPublishedExam(teacher, classroom);
    const buffer = Buffer.from(toCsvRows([Q_HEADER, mcRow], { bom: true }), 'utf8');

    await expectApiError(
      examService.importQuestionsFromFile(teacher, exam.id, { buffer, filename: 'q.csv' }, {}),
      409,
      /DRAFT/,
    );
  });
});

describe('เกณฑ์ตัดเกรด (replaceCutoffs)', () => {
  it('แทนที่เกณฑ์และคิดเกรดของใบที่ส่งแล้วใหม่', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const { exam, mc, text } = await createPublishedExam(teacher, classroom);

    // จำลองใบที่ตรวจครบแล้ว ได้ 4/4 = 100%
    const submission = await prisma.submission.create({
      data: { examId: exam.id, studentId: student.id, status: 'SUBMITTED', submittedAt: new Date() },
    });
    await prisma.answer.createMany({
      data: [
        {
          submissionId: submission.id,
          questionId: mc.id,
          choiceId: mc.choices[0].id,
          isCorrect: true,
          autoGraded: true,
          awardedPoints: 2,
        },
        {
          submissionId: submission.id,
          questionId: text.id,
          textAnswer: 'ตอบ',
          isCorrect: true,
          autoGraded: false,
          awardedPoints: 2,
        },
      ],
    });

    const cutoffs = await examService.replaceCutoffs(teacher, exam.id, [
      { grade: 'A', minPercent: 50 },
      { grade: 'F', minPercent: 0 },
    ]);
    assert.equal(cutoffs.length, 2);

    const updated = await prisma.submission.findUnique({ where: { id: submission.id } });
    assert.equal(Number(updated.percent), 100);
    assert.equal(updated.grade, 'A');
    assert.equal(updated.status, 'GRADED');
  });

  it('เกรดซ้ำ → 400', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    await expectApiError(
      examService.replaceCutoffs(teacher, exam.id, [
        { grade: 'A', minPercent: 80 },
        { grade: 'A', minPercent: 50 },
      ]),
      400,
      /ซ้ำ/,
    );
  });

  it('minPercent ซ้ำ → 400', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    await expectApiError(
      examService.replaceCutoffs(teacher, exam.id, [
        { grade: 'A', minPercent: 80 },
        { grade: 'B', minPercent: 80 },
      ]),
      400,
      /minPercent ซ้ำ/,
    );
  });

  it('เปลี่ยนเกณฑ์แล้วคิดทุกใบที่ส่งแล้ว (ข้าม IN_PROGRESS, คง RELEASED)', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const { exam, mc } = await createPublishedExam(teacher, classroom);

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

    const inProgressStudent = await createStudent({ fullName: 'กำลังทำ' });
    const inProgress = await createSubmission(exam, inProgressStudent, { status: 'IN_PROGRESS' });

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

    // เกณฑ์ใหม่: A ตั้งแต่ 40% → ใบที่ได้ 2/4 = 50% ต้องได้ A
    await examService.replaceCutoffs(teacher, exam.id, [
      { grade: 'A', minPercent: 40 },
      { grade: 'F', minPercent: 0 },
    ]);

    const storedSubmitted = await prisma.submission.findUnique({ where: { id: submitted.id } });
    assert.equal(storedSubmitted.status, 'GRADED');
    assert.equal(storedSubmitted.grade, 'A');

    const storedInProgress = await prisma.submission.findUnique({ where: { id: inProgress.id } });
    assert.equal(storedInProgress.status, 'IN_PROGRESS');
    assert.equal(storedInProgress.grade, null);

    const storedReleased = await prisma.submission.findUnique({ where: { id: released.id } });
    assert.equal(storedReleased.status, 'RELEASED');
    assert.equal(storedReleased.grade, 'A');
  });
});

describe('assignClassroom / unassignClassroom', () => {
  it('มอบหมายซ้ำ → 409', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const exam = await createExam(teacher);
    await examService.assignClassroom(teacher, exam.id, { classroomId: classroom.id });
    await expectApiError(
      examService.assignClassroom(teacher, exam.id, { classroomId: classroom.id }),
      409,
      /แล้ว/,
    );
  });

  it('unassign ที่ไม่มีอยู่ → 404', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    await expectApiError(
      examService.unassignClassroom(teacher, exam.id, '11111111-1111-1111-1111-111111111111'),
      404,
    );
  });
});

describe('publishExam / closeExam', () => {
  it('ยังไม่มีข้อ หรือยังไม่มอบหมาย → 400', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const exam = await createExam(teacher);
    await expectApiError(examService.publishExam(teacher, exam.id), 400, /ยังไม่มีข้อสอบ/);

    await addTextQuestion(exam);
    await expectApiError(examService.publishExam(teacher, exam.id), 400, /ยังไม่ได้มอบหมาย/);
    void classroom;
  });

  it('publish ใส่เกณฑ์มาตรฐานให้เมื่อยังไม่มี และตั้งสถานะ PUBLISHED', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const exam = await createExam(teacher);
    await addTextQuestion(exam);
    await assignClassroom(exam, classroom);

    const published = await examService.publishExam(teacher, exam.id);
    assert.equal(published.status, 'PUBLISHED');
    assert.equal(await prisma.gradeCutoff.count({ where: { examId: exam.id } }), 8);
  });

  it('closeExam ตั้งสถานะ CLOSED และ auto-finalize ใบคำตอบที่ IN_PROGRESS', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const { exam, mc } = await createPublishedExam(teacher, classroom, { withText: false });

    const student1 = await createStudent({ fullName: 'ยังทำค้าง' });
    const student2 = await createStudent({ fullName: 'ส่งแล้ว' });
    await enroll(student1, classroom);
    await enroll(student2, classroom);

    const subInProgress = await createSubmission(exam, student1, { status: 'IN_PROGRESS' });
    await prisma.answer.create({
      data: {
        submissionId: subInProgress.id,
        questionId: mc.id,
        choiceId: mc.choices[0].id,
      },
    });
    const pastSubmittedAt = new Date('2025-01-01T00:00:00.000Z');
    const subSubmitted = await createSubmission(exam, student2, {
      status: 'SUBMITTED',
      submittedAt: pastSubmittedAt,
    });

    const closed = await examService.closeExam(teacher, exam.id);
    assert.equal(closed.status, 'CLOSED');

    const stored1 = await prisma.submission.findUnique({ where: { id: subInProgress.id } });
    assert.equal(stored1.status, 'GRADED');
    assert.ok(stored1.submittedAt instanceof Date);
    assert.equal(Number(stored1.autoScore), 2);
    assert.equal(Number(stored1.totalScore), 2);

    const stored2 = await prisma.submission.findUnique({ where: { id: subSubmitted.id } });
    assert.equal(stored2.status, 'SUBMITTED');
    assert.equal(stored2.submittedAt.getTime(), pastSubmittedAt.getTime());
  });
});

describe('ฝั่งนักเรียน (listStudentExams / getStudentExamDetail)', () => {
  async function setup() {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const { exam, mc, text } = await createPublishedExam(teacher, classroom);
    return { teacher, classroom, student, exam, mc, text };
  }

  it('แสดงข้อสอบที่เปิดสอบและมอบหมายให้ห้องของนักเรียน', async () => {
    const { exam, student } = await setup();
    const { items: exams } = await examService.listStudentExams(student.id);
    assert.equal(exams.length, 1);
    assert.equal(exams[0].id, exam.id);
    assert.equal(exams[0].canStart, true);
    assert.equal(exams[0].mySubmission, null);
  });

  it('ไม่แสดงข้อสอบของห้องที่ไม่ได้อยู่', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    await createPublishedExam(teacher, classroom);
    const outsider = await createStudent();
    assert.deepEqual((await examService.listStudentExams(outsider.id)).items, []);
  });

  it('หลังส่งแล้ว canStart = false และยังไม่โชว์คะแนนจนกว่าจะปล่อยผล', async () => {
    const { exam, student } = await setup();
    await prisma.submission.create({
      data: {
        examId: exam.id,
        studentId: student.id,
        status: 'SUBMITTED',
        submittedAt: new Date(),
        totalScore: 2,
        percent: 50,
        grade: 'F',
      },
    });
    const [row] = (await examService.listStudentExams(student.id)).items;
    assert.equal(row.canStart, false);
    assert.equal(row.mySubmission.status, 'SUBMITTED');
    assert.equal('totalScore' in row.mySubmission, false);
  });

  it('IN_PROGRESS ที่หมดเวลาแล้ว → canStart = false', async () => {
    const { exam, student } = await setup();
    await prisma.submission.create({
      data: {
        examId: exam.id,
        studentId: student.id,
        status: 'IN_PROGRESS',
        expiresAt: new Date(Date.now() - 60_000),
      },
    });
    const [row] = (await examService.listStudentExams(student.id)).items;
    assert.equal(row.canStart, false);
    assert.equal(row.mySubmission.status, 'IN_PROGRESS');
  });

  it('IN_PROGRESS ที่ยังไม่หมดเวลา → canStart = true', async () => {
    const { exam, student } = await setup();
    await prisma.submission.create({
      data: {
        examId: exam.id,
        studentId: student.id,
        status: 'IN_PROGRESS',
        expiresAt: new Date(Date.now() + 60_000),
      },
    });
    const [row] = (await examService.listStudentExams(student.id)).items;
    assert.equal(row.canStart, true);
    assert.equal(row.mySubmission.status, 'IN_PROGRESS');
  });

  it('IN_PROGRESS ที่ไม่จำกัดเวลา (expiresAt = null) → canStart = true', async () => {
    const { exam, student } = await setup();
    await prisma.submission.create({
      data: {
        examId: exam.id,
        studentId: student.id,
        status: 'IN_PROGRESS',
        expiresAt: null,
      },
    });
    const [row] = (await examService.listStudentExams(student.id)).items;
    assert.equal(row.canStart, true);
    assert.equal(row.mySubmission.status, 'IN_PROGRESS');
  });

  it('หลังปล่อยผล โชว์คะแนนและเกรด', async () => {
    const { exam, student } = await setup();
    await prisma.submission.create({
      data: {
        examId: exam.id,
        studentId: student.id,
        status: 'RELEASED',
        submittedAt: new Date(),
        releasedAt: new Date(),
        totalScore: 3,
        percent: 75,
        grade: 'B+',
      },
    });
    const [row] = (await examService.listStudentExams(student.id)).items;
    assert.equal(row.mySubmission.totalScore, 3);
    assert.equal(row.mySubmission.grade, 'B+');
  });

  it('รายละเอียดข้อสอบสำหรับนักเรียน: ก่อนเริ่มทำไม่คืนโจทย์ และเมื่อเริ่มทำแล้วคืนโจทย์โดยไม่มีเฉลย/คำอธิบาย', async () => {
    const { exam, student } = await setup();

    // ก่อนเริ่มทำ (ยังไม่มี submission IN_PROGRESS) → questions ว่าง แต่บอก questionsCount
    const beforeStart = await examService.getStudentExamDetail(exam.id, student.id, { clientIp: '10.0.0.1' });
    assert.equal(beforeStart.questionsCount, 2);
    assert.equal(beforeStart.questions.length, 0);

    // เริ่มทำ → เห็นคำถาม แต่ไม่มีเฉลย/คำอธิบาย/คะแนน
    const sub = await prisma.submission.create({
      data: { examId: exam.id, studentId: student.id, status: 'IN_PROGRESS' },
    });
    const detail = await examService.getStudentExamDetail(exam.id, student.id, { clientIp: '10.0.0.1' });
    assert.equal(detail.questionsCount, 2);
    assert.equal(detail.questions.length, 2);
    for (const question of detail.questions) {
      assert.equal('explanation' in question, false);
      assert.equal('referenceText' in question, false);
      assert.equal('points' in question, false);
      for (const choice of question.choices) assert.equal('isCorrect' in choice, false);
    }

    // หลังส่งแล้ว → ไม่คืนคำถามอีก
    await prisma.submission.update({
      where: { id: sub.id },
      data: { status: 'SUBMITTED', submittedAt: new Date() },
    });
    const afterSubmit = await examService.getStudentExamDetail(exam.id, student.id, { clientIp: '10.0.0.1' });
    assert.equal(afterSubmit.questions.length, 0);
  });

  it('ข้อสอบยังไม่เปิด → 403', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const exam = await createExam(teacher, { status: 'DRAFT' });
    await assignClassroom(exam, classroom);
    await expectApiError(examService.getStudentExamDetail(exam.id, student.id), 403, /ยังไม่เปิด/);
  });

  it('ยังไม่ถึงเวลา/เลยเวลา → 403', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const exam = await createExam(teacher, { status: 'PUBLISHED' });
    const assignment = await assignClassroom(exam, classroom);

    await prisma.examAssignment.update({
      where: { id: assignment.id },
      data: { availableFrom: new Date(Date.now() + 3_600_000) },
    });
    await expectApiError(examService.getStudentExamDetail(exam.id, student.id), 403, /ยังไม่ถึงเวลา/);

    await prisma.examAssignment.update({
      where: { id: assignment.id },
      data: { availableFrom: null, availableTo: new Date(Date.now() - 3_600_000) },
    });
    await expectApiError(examService.getStudentExamDetail(exam.id, student.id), 403, /เลยเวลา/);
  });

  it('จำกัด IP: เครื่องนอกช่วง → 403, ในช่วง → ผ่าน', async () => {
    const { exam, student, teacher } = await setup();
    await prisma.exam.update({ where: { id: exam.id }, data: { allowedIpRanges: ['203.0.113.0/24'] } });

    await expectApiError(
      examService.getStudentExamDetail(exam.id, student.id, { clientIp: '10.0.0.5' }),
      403,
      /จำกัด IP/,
    );
    const detail = await examService.getStudentExamDetail(exam.id, student.id, { clientIp: '203.0.113.9' });
    assert.equal(detail.id, exam.id);
    void teacher;
  });
});

describe('buildQuestionImportTemplateCsv', () => {
  it('มีหัวคอลัมน์ครบ', () => {
    const { filename, content } = examService.buildQuestionImportTemplateCsv();
    assert.equal(filename, 'exam-questions-template.csv');
    for (const header of Q_HEADER) assert.ok(content.includes(header), header);
  });
});
