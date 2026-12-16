import { ApiError } from './errors.js';
import { isIpAllowed } from './ipAllowlist.js';
import { prisma } from './prisma.js';

/**
 * รวม helper ตรวจสิทธิ์การเข้าถึงข้อมูล (ownership / enrollment)
 * เพื่อกันไม่ให้ครูคนอื่นหรือนักเรียนคนอื่นเข้าถึงข้อมูลข้ามคน
 *
 * "actor" ที่ส่งเข้ามาคือ user object ของครู ({ id, role })
 * บทบาท ADMIN (เข้าได้ทั้งฝั่งครูและนักเรียน) ข้ามการตรวจเจ้าของได้
 * เพื่อรองรับของเดิม ฟังก์ชันยังรับ string (teacherId) ได้ด้วย
 */
export function actorId(actor) {
  return typeof actor === 'string' ? actor : actor?.id;
}

export function isAdminActor(actor) {
  return typeof actor === 'object' && actor?.role === 'ADMIN';
}

export async function getOwnedCourse(actor, courseId) {
  const course = await prisma.course.findUnique({ where: { id: courseId } });
  if (!course) throw ApiError.notFound('ไม่พบรายวิชา');
  if (!isAdminActor(actor) && course.teacherId !== actorId(actor))
    throw ApiError.forbidden('รายวิชานี้ไม่ใช่ของคุณ');
  return course;
}

export async function getOwnedClassroom(actor, classroomId) {
  const classroom = await prisma.classroom.findUnique({
    where: { id: classroomId },
    include: { course: true },
  });
  if (!classroom) throw ApiError.notFound('ไม่พบห้องเรียน');
  if (!isAdminActor(actor) && classroom.teacherId !== actorId(actor))
    throw ApiError.forbidden('ห้องเรียนนี้ไม่ใช่ของคุณ');
  return classroom;
}

export async function getOwnedExam(actor, examId, include) {
  const exam = await prisma.exam.findUnique({ where: { id: examId }, include });
  if (!exam) throw ApiError.notFound('ไม่พบข้อสอบ');
  if (!isAdminActor(actor) && exam.teacherId !== actorId(actor)) throw ApiError.forbidden('ข้อสอบนี้ไม่ใช่ของคุณ');
  return exam;
}

/**
 * submission ต้องเป็นของข้อสอบที่ครูคนนี้เป็นเจ้าของ
 * ตรวจเจ้าของและดึงข้อมูลตาม include ใน query เดียว (ไม่ยิงซ้ำ 2 รอบ)
 */
export async function getOwnedSubmission(actor, submissionId, include) {
  if (isAdminActor(actor)) {
    const submission = await prisma.submission.findUnique({
      where: { id: submissionId },
      ...(include ? { include } : {}),
    });
    if (!submission) throw ApiError.notFound('ไม่พบการส่งข้อสอบ');
    return submission;
  }

  const callerExamInclude = include?.exam;
  const needExtraExam = !callerExamInclude;
  const needExtraTeacherId = Boolean(callerExamInclude?.select && !callerExamInclude.select.teacherId);

  const effectiveInclude = {
    ...include,
    exam: needExtraExam
      ? { select: { teacherId: true } }
      : needExtraTeacherId
        ? { ...callerExamInclude, select: { ...callerExamInclude.select, teacherId: true } }
        : callerExamInclude,
  };

  const submission = await prisma.submission.findUnique({
    where: { id: submissionId },
    include: effectiveInclude,
  });
  if (!submission) throw ApiError.notFound('ไม่พบการส่งข้อสอบ');
  if (submission.exam.teacherId !== actorId(actor)) {
    throw ApiError.forbidden('การส่งข้อสอบนี้ไม่ใช่ข้อสอบของคุณ');
  }

  if (needExtraExam) {
    delete submission.exam;
  } else if (needExtraTeacherId) {
    delete submission.exam.teacherId;
  }
  return submission;
}

/** submission ต้องเป็นของนักเรียนคนนี้ (1 query) */
export async function getOwnStudentSubmission(studentId, submissionId, include) {
  const submission = await prisma.submission.findUnique({
    where: { id: submissionId },
    ...(include ? { include } : {}),
  });
  if (!submission) throw ApiError.notFound('ไม่พบการส่งข้อสอบ');
  if (submission.studentId !== studentId) throw ApiError.forbidden('การส่งข้อสอบนี้ไม่ใช่ของคุณ');
  return submission;
}

/**
 * ข้อสอบที่นักเรียนคนนี้มีสิทธิ์ทำ (เปิดสอบแล้ว + ถูก assign เข้าห้องที่ตัวเองอยู่ + อยู่ในช่วงเวลา + ผ่าน IP restriction)
 * รองรับกรณีนร.อยู่หลายห้องที่ได้รับมอบหมาย: เลือกห้องที่เปิดให้ทำอยู่ตอนนี้ (หน้าต่างกว้างสุดก่อน)
 */
export async function getExamForStudent(examId, studentId, include, { clientIp } = {}) {
  const callerAssignments = include?.assignments;
  const assignmentsInclude = callerAssignments
    ? {
        ...callerAssignments,
        include: {
          ...callerAssignments.include,
          classroom: {
            ...callerAssignments.include?.classroom,
            include: {
              ...callerAssignments.include?.classroom?.include,
              enrollments: { where: { studentId }, select: { studentId: true } },
            },
          },
        },
      }
    : {
        include: {
          classroom: {
            include: {
              enrollments: { where: { studentId }, select: { studentId: true } },
            },
          },
        },
      };

  const exam = await prisma.exam.findUnique({
    where: { id: examId },
    include: {
      ...include,
      assignments: assignmentsInclude,
    },
  });
  if (!exam) throw ApiError.notFound('ไม่พบข้อสอบ');
  if (exam.status !== 'PUBLISHED') throw ApiError.forbidden('ข้อสอบนี้ยังไม่เปิดให้ทำ');

  const enrolledAssignments = exam.assignments.filter(
    (item) => (item.classroom?.enrollments?.length ?? 0) > 0,
  );
  if (enrolledAssignments.length === 0) {
    throw ApiError.forbidden('คุณไม่ได้อยู่ในห้องเรียนที่ได้รับมอบหมายข้อสอบนี้');
  }

  const now = new Date();
  const openAssignments = enrolledAssignments.filter(
    (item) =>
      (!item.availableFrom || now >= item.availableFrom) && (!item.availableTo || now <= item.availableTo),
  );

  if (openAssignments.length === 0) {
    const notYetOpen = enrolledAssignments.find((item) => item.availableFrom && now < item.availableFrom);
    if (notYetOpen) throw ApiError.forbidden('ยังไม่ถึงเวลาทำข้อสอบ');
    throw ApiError.forbidden('เลยเวลาทำข้อสอบแล้ว');
  }

  if (!isIpAllowed(clientIp, exam.allowedIpRanges)) {
    throw ApiError.forbidden('เครื่องนี้ไม่ได้รับอนุญาตให้ทำข้อสอบชุดนี้ (จำกัด IP) กรุณาเชื่อมต่อผ่านเครือข่ายที่กำหนด');
  }

  // เลือกการมอบหมายที่ปิดช้าที่สุด (null = ไม่จำกัดเวลาปิด) เผื่อใช้จำกัด expiresAt ตอนเริ่มทำ
  openAssignments.sort((a, b) => {
    const aEnd = a.availableTo ? a.availableTo.getTime() : Number.POSITIVE_INFINITY;
    const bEnd = b.availableTo ? b.availableTo.getTime() : Number.POSITIVE_INFINITY;
    return bEnd - aEnd;
  });
  Object.defineProperty(exam, 'activeAssignment', {
    value: openAssignments[0],
    enumerable: false,
    configurable: true,
  });

  return exam;
}
