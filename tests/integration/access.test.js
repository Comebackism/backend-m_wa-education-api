import { after, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  getExamForStudent,
  getOwnedClassroom,
  getOwnedCourse,
  getOwnedExam,
  getOwnedSubmission,
  getOwnStudentSubmission,
} from '../../src/lib/access.js';
import { disconnectDatabase, resetDatabase } from '../helpers/db.js';
import {
  assignClassroom,
  createAdmin,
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

/** เทสต์ตัวช่วยตรวจสิทธิ์การเข้าถึงข้อมูลใน src/lib/access.js (ใช้ฐานข้อมูลจริง) */

beforeEach(resetDatabase);
after(disconnectDatabase);

const MISSING = '11111111-1111-1111-1111-111111111111';

describe('ownership & access helpers (ฐานข้อมูลจริง)', () => {
  it('getOwnedCourse: เจ้าของและ ADMIN เข้าถึงได้ / ครูคนอื่น → 403 / ไม่พบ → 404', async () => {
    const owner = await createTeacher();
    const other = await createTeacher();
    const course = await createCourse(owner);

    const own = await getOwnedCourse(owner, course.id);
    assert.equal(own.id, course.id);

    const byAdmin = await getOwnedCourse(await createAdmin(), course.id);
    assert.equal(byAdmin.id, course.id);

    await expectApiError(getOwnedCourse(other, course.id), 403);
    await expectApiError(getOwnedCourse(owner, MISSING), 404);
  });

  it('getOwnedClassroom: ADMIN เข้าถึงห้องของครูคนอื่นได้', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const owned = await getOwnedClassroom(await createAdmin(), classroom.id);
    assert.equal(owned.id, classroom.id);
    assert.ok(owned.course === null || typeof owned.course === 'object');
  });

  it('getOwnedClassroom: ไม่พบ → 404 และครูคนอื่น → 403', async () => {
    const teacher = await createTeacher();
    const other = await createTeacher();
    const classroom = await createClassroom(teacher);

    await expectApiError(getOwnedClassroom(other, classroom.id), 403);
    await expectApiError(getOwnedClassroom({ id: 'x', role: 'TEACHER' }, MISSING), 404);
  });

  it('getOwnedExam: ADMIN เข้าถึงข้อสอบของครูคนอื่นได้', async () => {
    const teacher = await createTeacher();
    const exam = await createExam(teacher);
    assert.equal((await getOwnedExam(await createAdmin(), exam.id)).id, exam.id);
  });

  it('getOwnedExam: ไม่พบ → 404 และครูคนอื่น → 403', async () => {
    const teacher = await createTeacher();
    const other = await createTeacher();
    const exam = await createExam(teacher);

    await expectApiError(getOwnedExam(other, exam.id), 403);
    await expectApiError(getOwnedExam({ id: 'x', role: 'TEACHER' }, MISSING), 404);
  });

  it('getOwnedSubmission: ADMIN เข้าถึงใบของครูคนอื่นได้', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const { exam } = await createPublishedExam(teacher, classroom);
    const submission = await createSubmission(exam, student);

    const owned = await getOwnedSubmission(await createAdmin(), submission.id);
    assert.equal(owned.id, submission.id);
  });

  it('getOwnedSubmission: ไม่พบ → 404 และครูคนอื่น → 403', async () => {
    const teacher = await createTeacher();
    const other = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    await enroll(student, classroom);
    const { exam } = await createPublishedExam(teacher, classroom);
    const submission = await createSubmission(exam, student);

    await expectApiError(getOwnedSubmission(other, submission.id), 403);
    await expectApiError(getOwnedSubmission({ id: 'x', role: 'TEACHER' }, MISSING), 404);
  });

  it('getOwnStudentSubmission: เจ้าของเข้าถึงได้ / นักเรียนคนอื่น → 403 / ไม่พบ → 404', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    const otherStudent = await createStudent();
    await enroll(student, classroom);
    const { exam } = await createPublishedExam(teacher, classroom);
    const submission = await createSubmission(exam, student);

    const own = await getOwnStudentSubmission(student.id, submission.id);
    assert.equal(own.id, submission.id);

    await expectApiError(getOwnStudentSubmission(otherStudent.id, submission.id), 403);
    await expectApiError(getOwnStudentSubmission(student.id, MISSING), 404);
  });

  it('getExamForStudent: ไม่พบข้อสอบ → 404 และข้อสอบ DRAFT/ไม่อยู่ในห้อง → 403', async () => {
    await expectApiError(getExamForStudent(MISSING, MISSING), 404);

    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student = await createStudent();
    const outsider = await createStudent();
    await enroll(student, classroom);

    const draftExam = await createExam(teacher, { status: 'DRAFT' });
    await assignClassroom(draftExam, classroom);
    await expectApiError(getExamForStudent(draftExam.id, student.id), 403);

    const { exam } = await createPublishedExam(teacher, classroom);
    const allowed = await getExamForStudent(exam.id, student.id);
    assert.equal(allowed.id, exam.id);
    await expectApiError(getExamForStudent(exam.id, outsider.id), 403);
  });
});
