import { randomInt } from 'node:crypto';

import { prisma } from '../lib/prisma.js';
import { ApiError, publicUser } from '../lib/errors.js';
import { hashPassword } from '../lib/password.js';
import { getOwnedClassroom, getOwnedCourse, actorId, isAdminActor } from '../lib/access.js';
import { toCsv } from '../lib/csv.js';
import { STUDENT_IMPORT_HEADERS, readStudentRosterFile } from '../lib/studentImport.js';
import { parsePagination, runPaginated } from '../lib/pagination.js';
import { disconnectUserSockets } from '../realtime/emit.js';

const JOIN_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const STUDENT_CONFLICT_MESSAGE =
  'ไม่สามารถใช้อีเมลหรือรหัสนักเรียนนี้ได้ หากนักเรียนมีบัญชีอยู่แล้วกรุณาให้นักเรียนเข้าร่วมห้องด้วยรหัสเข้าห้อง (joinCode)';

function normalizeEmail(email) {
  return typeof email === 'string' ? email.trim().toLowerCase() : email;
}

function randomCode(length = 6) {
  let code = '';
  for (let index = 0; index < length; index += 1) {
    code += JOIN_CODE_ALPHABET[randomInt(JOIN_CODE_ALPHABET.length)];
  }
  return code;
}

async function generateJoinCode() {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const code = randomCode();
    const exists = await prisma.classroom.findUnique({ where: { joinCode: code } });
    if (!exists) return code;
  }
  throw ApiError.conflict('สร้างรหัสห้องเรียนไม่สำเร็จ กรุณาลองใหม่อีกครั้ง');
}

function randomPassword(length = 12) {
  const alphabet = 'abcdefghjkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let password = '';
  for (let index = 0; index < length; index += 1) {
    password += alphabet[randomInt(alphabet.length)];
  }
  return password;
}

/**
 * รหัสผ่านชั่วคราวของนักเรียนใหม่
 * - ครูระบุเองได้ (ต้องไม่ซ้ำรหัสนักเรียน)
 * - ไม่ระบุ → สุ่มเสมอ ห้ามใช้ studentCode เป็นรหัสผ่าน
 */
function resolveTemporaryPassword(payload) {
  if (payload.password && payload.password === payload.studentCode) {
    throw ApiError.badRequest('รหัสผ่านต้องไม่ซ้ำกับรหัสนักเรียน');
  }
  return payload.password ?? randomPassword();
}

/** ตรวจว่านักเรียนคนนี้อยู่ในความดูแลของครูคนนี้หรือไม่ (ADMIN / อยู่ในห้องของครู / ผู้สร้างที่ยังไม่ถูกย้ายไปห้องครูอื่น) */
async function isStudentManagedByTeacher(client, teacherId, student) {
  if (isAdminActor(teacherId)) return true;
  if (!student || student.role !== 'STUDENT') return false;

  const ownedEnrollment = await client.enrollment.findFirst({
    where: {
      studentId: student.id,
      classroom: { teacherId: actorId(teacherId) },
    },
    select: { id: true },
  });
  if (ownedEnrollment) return true;

  if (student.createdById !== actorId(teacherId)) return false;

  const otherTeacherEnrollment = await client.enrollment.findFirst({
    where: {
      studentId: student.id,
      classroom: { teacherId: { not: actorId(teacherId) } },
    },
    select: { id: true },
  });
  return !otherTeacherEnrollment;
}

/** นักเรียนต้องอยู่ในห้องเรียนของครูคนนี้เท่านั้น (ADMIN เข้าถึงได้ทุกคน) */
export async function assertStudentOfTeacher(teacherId, studentId, db = prisma) {
  const student = await db.user.findFirst({
    where: {
      id: studentId,
      role: 'STUDENT',
      ...(isAdminActor(teacherId)
        ? {}
        : { enrollments: { some: { classroom: { teacherId: actorId(teacherId) } } } }),
    },
  });
  if (!student) throw ApiError.notFound('ไม่พบนักเรียนคนนี้ในห้องเรียนของคุณ');
  return student;
}

/**
 * ป้องกันไม่ให้ครูแก้ไขข้อมูลบัญชีหรือรีเซ็ตรหัสผ่านของนักเรียนที่อยู่ห้องของครูท่านอื่นด้วย
 * (ยกเว้น ADMIN)
 */
async function assertCanMutateStudentAccount(teacherId, studentId, db) {
  await db.$queryRaw`SELECT id FROM "users" WHERE id = ${studentId}::uuid FOR UPDATE`;
  const student = await assertStudentOfTeacher(teacherId, studentId, db);
  if (isAdminActor(teacherId)) return student;

  const sharedWithOtherTeacher = await db.enrollment.findFirst({
    where: {
      studentId,
      classroom: { teacherId: { not: actorId(teacherId) } },
    },
    select: { id: true },
  });
  if (sharedWithOtherTeacher) {
    throw ApiError.forbidden('ไม่สามารถแก้ไขบัญชีนักเรียนที่ลงทะเบียนในห้องเรียนของครูท่านอื่นได้');
  }
  return student;
}

export async function createClassroom(teacherId, { name, courseId }) {
  // ห้องเรียนไม่จำเป็นต้องผูกกับรายวิชา — ถ้าไม่ส่ง courseId มา ให้เป็นห้องเรียนลอย
  let resolvedCourseId = null;
  if (courseId) {
    const course = await getOwnedCourse(teacherId, courseId);
    resolvedCourseId = course.id;
  }

  return prisma.classroom.create({
    data: {
      name,
      courseId: resolvedCourseId,
      teacherId: actorId(teacherId),
      joinCode: await generateJoinCode(),
    },
    include: { course: true },
  });
}

export async function listClassrooms(teacherId, { courseId, page, limit } = {}) {
  const where = {
    ...(isAdminActor(teacherId) ? {} : { teacherId: actorId(teacherId) }),
    ...(courseId ? { courseId } : {}),
  };

  return runPaginated(
    parsePagination({ page, limit }),
    (pageArgs = {}) =>
      prisma.classroom.findMany({
        where,
        include: {
          course: true,
          _count: { select: { enrollments: true, examAssignments: true } },
        },
        orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
        ...pageArgs,
      }),
    () => prisma.classroom.count({ where }),
  );
}

export async function getClassroomDetail(teacherId, classroomId) {
  const classroom = await getOwnedClassroom(teacherId, classroomId);
  const [studentPage, studentsCount, assignments] = await Promise.all([
    listStudents(classroomId),
    prisma.enrollment.count({ where: { classroomId, student: { role: 'STUDENT' } } }),
    prisma.examAssignment.findMany({
      where: { classroomId },
      include: { exam: { select: { id: true, title: true, status: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    }),
  ]);
  return { ...classroom, students: studentPage.items, studentsCount, examAssignments: assignments };
}

export async function listStudents(classroomId, { page, limit, maxUnpaginated } = {}) {
  const where = { classroomId, student: { role: 'STUDENT' } };

  const { items, pagination } = await runPaginated(
    parsePagination({ page, limit }),
    (pageArgs = {}) =>
      prisma.enrollment.findMany({
        // เฉพาะบัญชีนักเรียนจริง (กันบัญชี ADMIN ที่ถูกผูกเข้าห้องเพื่อดูฝั่งนักเรียนโผล่ในรายชื่อ)
        where,
        include: { student: true },
        orderBy: [{ student: { fullName: 'asc' } }, { id: 'asc' }],
        ...pageArgs,
      }),
    () => prisma.enrollment.count({ where }),
    { maxUnpaginated },
  );

  const students = items.map((enrollment) => ({
    ...publicUser(enrollment.student),
    enrolledAt: enrollment.enrolledAt,
  }));

  return { items: students, pagination };
}

const CSV_STUDENT_HEADERS = ['ลำดับ', 'รหัสนักเรียน', 'ชื่อ-นามสกุล', 'อีเมล', 'สถานะบัญชี', 'วันที่เข้าห้อง'];

/**
 * คอลัมน์ของแม่แบบนำเข้ารายชื่อนักเรียน (ใช้ชุดเดียวกับตัวอ่านไฟล์ใน lib/studentImport.js)
 * - รหัสนักเรียน: เว้นว่างได้ ระบบจะไม่ผูกให้
 * - รหัสผ่าน: เว้นว่างได้ ระบบจะสุ่มให้แล้วคืนค่ากลับมา
 */
const CSV_STUDENT_TEMPLATE_HEADERS = STUDENT_IMPORT_HEADERS;

/** แม่แบบ CSV ว่างสำหรับกรอกรายชื่อนักเรียน (ปุ่ม "ดาวน์โหลดแม่แบบ") */
export function buildStudentRosterTemplateCsv() {
  return {
    filename: 'student_roster_template.csv',
    content: toCsv(CSV_STUDENT_TEMPLATE_HEADERS, []),
  };
}

/**
 * ส่งออกรายชื่อนักเรียนในห้องเป็น CSV (สำหรับครู) — เปิดใน Excel ได้ทันที (UTF-8 BOM)
 */
export async function exportClassroomStudentsCsv(teacherId, classroomId) {
  const classroom = await getOwnedClassroom(teacherId, classroomId);
  const { items: students } = await listStudents(classroomId, { maxUnpaginated: 5000 });

  const rows = students.map((student, index) => [
    index + 1,
    student.studentCode ?? '',
    student.fullName,
    student.email,
    student.isActive ? 'ใช้งาน' : 'ระงับ',
    student.enrolledAt ? new Date(student.enrolledAt).toISOString() : '',
  ]);

  return {
    classroomName: classroom.name,
    filename: `classroom-${classroom.id}-students.csv`,
    count: students.length,
    content: toCsv(CSV_STUDENT_HEADERS, rows),
  };
}

async function resolveManagedStudentForClassroom(db, teacherId, payload, email) {
  const byId = payload.studentId ? await db.user.findUnique({ where: { id: payload.studentId } }) : null;
  const byEmail = email ? await db.user.findUnique({ where: { email } }) : null;
  const byCode = payload.studentCode
    ? await db.user.findUnique({ where: { studentCode: payload.studentCode } })
    : null;

  if (payload.studentId && (!byId || !(await isStudentManagedByTeacher(db, teacherId, byId)))) {
    throw ApiError.notFound('ไม่พบนักเรียนคนนี้ในห้องเรียนของคุณ');
  }
  if (byEmail && !(await isStudentManagedByTeacher(db, teacherId, byEmail))) {
    throw ApiError.conflict(STUDENT_CONFLICT_MESSAGE);
  }
  if (byCode && !(await isStudentManagedByTeacher(db, teacherId, byCode))) {
    throw ApiError.conflict(STUDENT_CONFLICT_MESSAGE);
  }

  if (byId && byEmail && byId.id !== byEmail.id) {
    throw ApiError.conflict('studentId และอีเมลตรงกับบัญชีคนละคน');
  }
  if (byId && byCode && byId.id !== byCode.id) {
    throw ApiError.conflict('studentId และรหัสนักเรียนตรงกับบัญชีคนละคน');
  }
  if (byEmail && byCode && byEmail.id !== byCode.id) {
    throw ApiError.conflict('อีเมลกับรหัสนักเรียนตรงกับบัญชีคนละคน');
  }
  if (!byId && !byEmail && email && byCode) {
    throw ApiError.conflict('รหัสนักเรียนนี้ถูกใช้งานโดยบัญชีอื่นแล้ว');
  }

  const student = byId ?? byEmail ?? byCode ?? null;
  if (student && student.role !== 'STUDENT') {
    throw ApiError.badRequest('ผู้ใช้รายนี้ไม่ใช่บทบาท STUDENT');
  }
  return student;
}

/**
 * เพิ่มนักเรียนเข้าห้องเรียน (ปุ่ม "+" ของครู)
 * - ถ้ามีบัญชีอยู่แล้ว → ส่ง studentId / email / studentCode มาเพื่อผูกเข้าห้อง
 * - ถ้ายังไม่มีบัญชี → ส่ง email + fullName มา ระบบจะสร้างบัญชีให้ พร้อมรหัสผ่านชั่วคราว
 */
export async function addStudentToClassroom(teacherId, classroomId, payload) {
  await getOwnedClassroom(teacherId, classroomId);

  const email = normalizeEmail(payload.email);
  const prechecked = await resolveManagedStudentForClassroom(prisma, teacherId, payload, email);

  let temporaryPassword = null;
  let passwordHash = null;
  if (!prechecked) {
    if (!email || !payload.fullName) {
      throw ApiError.badRequest('ต้องระบุ email และ fullName เมื่อสร้างบัญชีนักเรียนใหม่');
    }
    temporaryPassword = resolveTemporaryPassword(payload);
    passwordHash = await hashPassword(temporaryPassword);
  }

  try {
    const result = await prisma.$transaction(async (tx) => {
      let student = await resolveManagedStudentForClassroom(tx, teacherId, payload, email);
      let usedTempPassword = null;

      if (!student) {
        if (!email || !payload.fullName) {
          throw ApiError.badRequest('ต้องระบุ email และ fullName เมื่อสร้างบัญชีนักเรียนใหม่');
        }
        if (!passwordHash) {
          temporaryPassword = resolveTemporaryPassword(payload);
          passwordHash = await hashPassword(temporaryPassword);
        }
        usedTempPassword = temporaryPassword;
        student = await tx.user.create({
          data: {
            email,
            fullName: payload.fullName,
            studentCode: payload.studentCode ?? null,
            role: 'STUDENT',
            passwordHash,
            createdById: actorId(teacherId),
          },
        });
      }

      const existing = await tx.enrollment.findUnique({
        where: { classroomId_studentId: { classroomId, studentId: student.id } },
      });
      if (existing) throw ApiError.conflict('นักเรียนคนนี้อยู่ในห้องเรียนนี้แล้ว');

      await tx.enrollment.create({ data: { classroomId, studentId: student.id } });
      return { student, temporaryPassword: usedTempPassword };
    });

    return { student: publicUser(result.student), temporaryPassword: result.temporaryPassword };
  } catch (error) {
    if (error?.code !== 'P2002') throw error;
    const metaText = JSON.stringify(error.meta ?? '');
    if (
      metaText.includes('Enrollment') ||
      metaText.includes('enrollments') ||
      metaText.includes('classroomId')
    ) {
      throw ApiError.conflict('นักเรียนคนนี้อยู่ในห้องเรียนนี้แล้ว');
    }
    throw ApiError.conflict(STUDENT_CONFLICT_MESSAGE);
  }
}

/** ข้อความสรุปผลการนำเข้ารายชื่อ ให้ frontend แสดงในกล่องแจ้งเตือนได้เลย */
function buildStudentImportMessage(created, enrolled, skipped) {
  const parts = [];
  if (created > 0) parts.push(`สร้างบัญชีใหม่ ${created} คน`);
  if (enrolled > 0) parts.push(`ผูกเข้าห้อง ${enrolled} คน`);
  if (skipped > 0) parts.push(`ข้าม ${skipped} คน (อยู่ในห้องนี้แล้ว)`);
  if (parts.length === 0) return 'ไม่มีรายชื่อที่ต้องนำเข้า';
  return `นำเข้ารายชื่อนักเรียนสำเร็จ — ${parts.join(' · ')}`;
}

async function resolveStudentImportPlan(client, teacherId, classroomId, students) {
  const emails = students.map((student) => student.email);
  const codes = students.map((student) => student.studentCode).filter(Boolean);
  const teacherScopeId = actorId(teacherId);
  const admin = isAdminActor(teacherId);

  const userSelect = {
    id: true,
    email: true,
    fullName: true,
    studentCode: true,
    role: true,
    createdById: true,
    ...(!admin
      ? {
          enrollments: {
            select: { classroom: { select: { teacherId: true } } },
          },
        }
      : {}),
  };

  const usersByEmail = await client.user.findMany({ where: { email: { in: emails } }, select: userSelect });
  const usersByCode =
    codes.length > 0
      ? await client.user.findMany({ where: { studentCode: { in: codes } }, select: userSelect })
      : [];
  const emailMap = new Map(usersByEmail.map((user) => [user.email, user]));
  const codeMap = new Map(usersByCode.map((user) => [user.studentCode, user]));

  const canManage = (user) => {
    if (admin) return true;
    if (user.role !== 'STUDENT') return false;
    const enrollments = user.enrollments ?? [];
    if (enrollments.some((e) => e.classroom.teacherId === teacherScopeId)) return true;
    if (user.createdById !== teacherScopeId) return false;
    return !enrollments.some((e) => e.classroom.teacherId !== teacherScopeId);
  };

  const dbErrors = [];
  const plan = [];

  for (const row of students) {
    const matchEmail = emailMap.get(row.email) ?? null;
    const matchCode = row.studentCode ? (codeMap.get(row.studentCode) ?? null) : null;

    if ((matchEmail && !canManage(matchEmail)) || (matchCode && !canManage(matchCode))) {
      dbErrors.push({
        row: row.rowNumber,
        message: 'ไม่สามารถนำเข้าอีเมลหรือรหัสนักเรียนนี้ได้ กรุณาให้นักเรียนเข้าร่วมห้องด้วยรหัสเข้าห้อง (joinCode)',
      });
      continue;
    }
    if (matchEmail && matchEmail.role !== 'STUDENT') {
      dbErrors.push({ row: row.rowNumber, message: 'อีเมลนี้ถูกใช้โดยบัญชีที่ไม่ใช่บทบาทนักเรียน' });
      continue;
    }
    if (matchCode && matchCode.role !== 'STUDENT') {
      dbErrors.push({ row: row.rowNumber, message: 'รหัสนักเรียนนี้ถูกใช้โดยบัญชีที่ไม่ใช่บทบาทนักเรียน' });
      continue;
    }
    if (matchEmail && matchCode && matchEmail.id !== matchCode.id) {
      dbErrors.push({ row: row.rowNumber, message: 'อีเมลกับรหัสนักเรียนตรงกับบัญชีคนละคน' });
      continue;
    }
    if (!matchEmail && matchCode) {
      dbErrors.push({
        row: row.rowNumber,
        message: 'รหัสนักเรียนนี้ถูกใช้โดยบัญชีอื่นแล้ว (อีเมลไม่ตรงกับบัญชีเดิม)',
      });
      continue;
    }

    plan.push({ ...row, existing: matchEmail ?? null });
  }

  if (dbErrors.length > 0) {
    throw ApiError.badRequest(`ไฟล์มีข้อผิดพลาด ${dbErrors.length} แถว — ยังไม่นำเข้ารายชื่อใดเลย`, dbErrors);
  }

  const existingIds = plan.filter((row) => row.existing).map((row) => row.existing.id);
  const enrollments =
    existingIds.length > 0
      ? await client.enrollment.findMany({
          where: { classroomId, studentId: { in: existingIds } },
          select: { studentId: true },
        })
      : [];
  const enrolledIds = new Set(enrollments.map((enrollment) => enrollment.studentId));

  return { plan, enrolledIds };
}

/**
 * นำเข้ารายชื่อนักเรียนจากไฟล์ CSV / .xlsx (ปุ่ม "นำเข้า CSV" ของครู)
 * - ตรวจทุกแถวก่อนแบบ all-or-nothing: ถ้ามีแถวผิด (รูปแบบ หรือชนกับบัญชีเดิม)
 *   จะไม่นำเข้าสักคน แล้วคืน error.details = [{ row, message }] ให้แก้ไฟล์
 * - คนที่มีบัญชีอยู่แล้ว → ผูกเข้าห้องให้ · ถ้าอยู่ในห้องนี้แล้ว → ข้าม (ไม่ถือเป็น error)
 * - คนที่ยังไม่มีบัญชี → สร้างบัญชี STUDENT ให้ พร้อมรหัสผ่าน (ครูระบุ หรือระบบสุ่ม 12 ตัว)
 * - dryRun = true → ตรวจและสรุปผลโดยไม่บันทึก
 */
export async function importStudentsFromFile(
  teacherId,
  classroomId,
  { buffer, filename },
  { dryRun = false } = {},
) {
  await getOwnedClassroom(teacherId, classroomId);

  const { students, errors } = await readStudentRosterFile(buffer, filename);
  if (errors.length > 0) {
    throw ApiError.badRequest(`ไฟล์มีข้อผิดพลาด ${errors.length} แถว — ยังไม่นำเข้ารายชื่อใดเลย`, errors);
  }

  // ---- ตรวจซ้ำรอบแรกก่อนทำ bcrypt / dryRun ----
  const { plan: initialPlan, enrolledIds: initialEnrolledIds } = await resolveStudentImportPlan(
    prisma,
    teacherId,
    classroomId,
    students,
  );

  const previewItems = initialPlan.map((row) => {
    if (row.existing) {
      return {
        row: row.rowNumber,
        email: row.existing.email,
        fullName: row.existing.fullName,
        studentCode: row.existing.studentCode ?? row.studentCode,
        status: initialEnrolledIds.has(row.existing.id) ? 'skipped' : 'enrolled',
        temporaryPassword: null,
      };
    }
    return {
      row: row.rowNumber,
      email: row.email,
      fullName: row.fullName,
      studentCode: row.studentCode,
      status: 'created',
      temporaryPassword: row.password ?? randomPassword(),
    };
  });

  if (dryRun) {
    const wouldCreate = previewItems.filter((item) => item.status === 'created').length;
    const wouldEnroll = previewItems.filter((item) => item.status === 'enrolled').length;
    const wouldSkip = previewItems.filter((item) => item.status === 'skipped').length;
    return {
      classroomId,
      dryRun: true,
      total: students.length,
      wouldCreate,
      wouldEnroll,
      wouldSkip,
      students: previewItems.map(({ temporaryPassword: _temporaryPassword, ...rest }) => rest),
    };
  }

  // bcrypt ทำงานหนัก: hash ทีละคนก่อนเข้า transaction เพื่อไม่ให้ธุรกรรมถือ lock นาน
  const passwordHashes = new Map();
  for (const item of previewItems) {
    if (item.status === 'created') {
      passwordHashes.set(item.row, await hashPassword(item.temporaryPassword));
    }
  }
  const tempPasswordByRow = new Map(previewItems.map((item) => [item.row, item.temporaryPassword]));

  // ---- ตรวจซ้ำ + สร้างบัญชีใหม่ + ผูกเข้าห้องทั้งหมดใน transaction เดียว ----
  const items = await prisma.$transaction(async (tx) => {
    const { plan, enrolledIds } = await resolveStudentImportPlan(tx, teacherId, classroomId, students);

    const txItems = plan.map((row) => {
      if (row.existing) {
        return {
          row: row.rowNumber,
          email: row.existing.email,
          fullName: row.existing.fullName,
          studentCode: row.existing.studentCode ?? row.studentCode,
          status: enrolledIds.has(row.existing.id) ? 'skipped' : 'enrolled',
          temporaryPassword: null,
        };
      }
      return {
        row: row.rowNumber,
        email: row.email,
        fullName: row.fullName,
        studentCode: row.studentCode,
        status: 'created',
        temporaryPassword: tempPasswordByRow.get(row.rowNumber) ?? row.password ?? randomPassword(),
      };
    });

    const createdItems = txItems.filter((item) => item.status === 'created');
    if (createdItems.length > 0) {
      await tx.user.createMany({
        data: createdItems.map((item) => ({
          email: item.email,
          fullName: item.fullName,
          studentCode: item.studentCode ?? null,
          role: 'STUDENT',
          passwordHash: passwordHashes.get(item.row),
          createdById: actorId(teacherId),
        })),
      });
    }

    const createdUsers =
      createdItems.length > 0
        ? await tx.user.findMany({
            where: { email: { in: createdItems.map((item) => item.email) } },
            select: { id: true, email: true },
          })
        : [];
    const createdIdByEmail = new Map(createdUsers.map((user) => [user.email, user.id]));
    const existingIdByRow = new Map(plan.map((row) => [row.rowNumber, row.existing?.id ?? null]));

    const enrollmentRows = txItems
      .filter((item) => item.status !== 'skipped')
      .map((item) => ({
        classroomId,
        studentId:
          item.status === 'created' ? createdIdByEmail.get(item.email) : existingIdByRow.get(item.row),
      }));

    if (enrollmentRows.length > 0) {
      await tx.enrollment.createMany({ data: enrollmentRows });
    }

    return txItems;
  });

  const created = items.filter((item) => item.status === 'created').length;
  const enrolled = items.filter((item) => item.status === 'enrolled').length;
  const skipped = items.filter((item) => item.status === 'skipped').length;

  return {
    classroomId,
    dryRun: false,
    total: students.length,
    created,
    enrolled,
    skipped,
    message: buildStudentImportMessage(created, enrolled, skipped),
    students: items,
  };
}

export async function removeStudentFromClassroom(teacherId, classroomId, studentId) {
  await getOwnedClassroom(teacherId, classroomId);
  const result = await prisma.enrollment.deleteMany({ where: { classroomId, studentId } });
  if (result.count === 0) throw ApiError.notFound('ไม่พบนักเรียนคนนี้ในห้องเรียน');
  return { studentId, classroomId };
}

/** ตรวจสิทธิ์แบบเบา ๆ (ใช้เมื่อไม่ต้องคืนข้อมูลห้อง) */
export async function ensureOwned(teacherId, classroomId) {
  await getOwnedClassroom(teacherId, classroomId);
  return { id: classroomId };
}

export async function updateClassroom(teacherId, classroomId, payload) {
  await getOwnedClassroom(teacherId, classroomId);

  if (payload.courseId) {
    await getOwnedCourse(teacherId, payload.courseId);
  }

  return prisma.classroom.update({
    where: { id: classroomId },
    data: {
      ...(payload.name !== undefined ? { name: payload.name } : {}),
      ...(payload.courseId !== undefined ? { courseId: payload.courseId } : {}),
      ...(payload.regenerateJoinCode ? { joinCode: await generateJoinCode() } : {}),
    },
    include: { course: true },
  });
}

export async function deleteClassroom(teacherId, classroomId) {
  const classroom = await getOwnedClassroom(teacherId, classroomId);

  await prisma.$transaction(async (tx) => {
    const locked = await tx.$queryRaw`SELECT id FROM "classrooms" WHERE id = ${classroomId}::uuid FOR UPDATE`;
    if (locked.length === 0) throw ApiError.notFound('ไม่พบห้องเรียน');

    const submissionCount = await tx.submission.count({
      where: {
        exam: { assignments: { some: { classroomId: classroom.id } } },
        student: { enrollments: { some: { classroomId: classroom.id } } },
      },
    });
    if (submissionCount > 0) {
      throw ApiError.conflict('ห้องเรียนนี้มีข้อสอบที่มีการส่งคำตอบแล้ว — ลบไม่ได้เพื่อไม่ให้ประวัติคะแนนหาย');
    }

    await tx.classroom.delete({ where: { id: classroomId } });
  });

  return { id: classroomId };
}

/** ห้องเรียนทั้งหมดที่นักเรียนคนนี้อยู่ */
export async function listStudentClassrooms(studentId, { page, limit } = {}) {
  const where = { studentId };

  const { items, pagination } = await runPaginated(
    parsePagination({ page, limit }),
    (pageArgs = {}) =>
      prisma.enrollment.findMany({
        where,
        include: {
          classroom: {
            include: {
              course: { select: { id: true, code: true, title: true } },
              teacher: { select: { id: true, fullName: true } },
            },
          },
        },
        orderBy: [{ enrolledAt: 'desc' }, { id: 'asc' }],
        ...pageArgs,
      }),
    () => prisma.enrollment.count({ where }),
  );

  const classrooms = items.map((enrollment) => ({
    ...enrollment.classroom,
    enrolledAt: enrollment.enrolledAt,
  }));

  return { items: classrooms, pagination };
}

/** นักเรียนกรอกรหัสห้องเรียนเพื่อเข้าห้องเอง */ export async function joinClassroom(studentId, joinCode) {
  const classroom = await prisma.classroom.findUnique({
    where: { joinCode: joinCode.toUpperCase() },
    include: { course: { select: { id: true, code: true, title: true } } },
  });
  if (!classroom) throw ApiError.notFound('ไม่พบห้องเรียนที่ตรงกับรหัสนี้');

  const existing = await prisma.enrollment.findUnique({
    where: { classroomId_studentId: { classroomId: classroom.id, studentId } },
  });
  if (existing) throw ApiError.conflict('คุณอยู่ในห้องเรียนนี้แล้ว');

  await prisma.enrollment.create({ data: { classroomId: classroom.id, studentId } });
  return classroom;
}

/** รวมรายชื่อนักเรียนทั้งหมดของครูคนนี้ (ทุกห้องเรียน) */
export async function listTeacherStudents(teacherId, { q, page, limit } = {}) {
  const teacherScope = isAdminActor(teacherId) ? {} : { teacherId: actorId(teacherId) };

  const where = {
    // เฉพาะนักเรียนจริง — ไม่นับบัญชี ADMIN ที่ผูกเข้าห้องเพื่อทดสอบฝั่งนักเรียน
    role: 'STUDENT',
    enrollments: { some: { classroom: teacherScope } },
    ...(q
      ? {
          OR: [
            { fullName: { contains: q, mode: 'insensitive' } },
            { email: { contains: q, mode: 'insensitive' } },
            { studentCode: { contains: q, mode: 'insensitive' } },
          ],
        }
      : {}),
  };

  // แบ่งหน้าบน "นักเรียน" (ไม่ใช่ enrollment) เพื่อไม่ให้คนเดียวถูกตัดข้ามหน้า
  const { items, pagination } = await runPaginated(
    parsePagination({ page, limit }),
    (pageArgs = {}) =>
      prisma.user.findMany({
        where,
        include: {
          enrollments: {
            where: { classroom: teacherScope },
            include: { classroom: { select: { id: true, name: true } } },
          },
        },
        orderBy: [{ fullName: 'asc' }, { id: 'asc' }],
        ...pageArgs,
      }),
    () => prisma.user.count({ where }),
  );

  const students = items.map((student) => {
    const { enrollments, ...rest } = student;
    return {
      ...publicUser(rest),
      classrooms: enrollments.map((enrollment) => enrollment.classroom),
    };
  });

  return { items: students, pagination };
}

export async function createStudent(teacherId, payload) {
  const email = normalizeEmail(payload.email);
  const { classroomId, ...studentPayload } = payload;
  if (classroomId) {
    return addStudentToClassroom(teacherId, classroomId, { ...studentPayload, email });
  }

  if (!email || !payload.fullName) {
    throw ApiError.badRequest('ต้องระบุ email และ fullName');
  }

  const exists = await prisma.user.findFirst({
    where: {
      OR: [{ email }, ...(payload.studentCode ? [{ studentCode: payload.studentCode }] : [])],
    },
    select: { id: true },
  });
  if (exists) throw ApiError.conflict(STUDENT_CONFLICT_MESSAGE);

  const temporaryPassword = resolveTemporaryPassword(payload);
  const student = await prisma.user.create({
    data: {
      email,
      fullName: payload.fullName,
      studentCode: payload.studentCode ?? null,
      role: 'STUDENT',
      passwordHash: await hashPassword(temporaryPassword),
      createdById: actorId(teacherId),
    },
  });

  return { student: publicUser(student), temporaryPassword };
}

export async function updateStudent(teacherId, studentId, payload) {
  const email = payload.email !== undefined ? normalizeEmail(payload.email) : undefined;

  const { student, revoked } = await prisma.$transaction(async (tx) => {
    const currentStudent = await assertCanMutateStudentAccount(teacherId, studentId, tx);
    const emailChanged = email !== undefined && email !== currentStudent.email;
    const shouldRevoke = payload.isActive === false || emailChanged;

    if (email !== undefined) {
      const emailTaken = await tx.user.findFirst({
        where: { email, NOT: { id: studentId } },
      });
      if (emailTaken) throw ApiError.conflict(STUDENT_CONFLICT_MESSAGE);
    }

    if (payload.studentCode) {
      const taken = await tx.user.findFirst({
        where: { studentCode: payload.studentCode, NOT: { id: studentId } },
      });
      if (taken) throw ApiError.conflict(STUDENT_CONFLICT_MESSAGE);
    }

    const updated = await tx.user.update({
      where: { id: studentId },
      data: {
        ...(payload.fullName !== undefined ? { fullName: payload.fullName } : {}),
        ...(email !== undefined ? { email } : {}),
        ...(payload.studentCode !== undefined ? { studentCode: payload.studentCode } : {}),
        ...(payload.isActive !== undefined ? { isActive: payload.isActive } : {}),
        ...(shouldRevoke ? { tokenVersion: { increment: 1 } } : {}),
      },
    });

    if (shouldRevoke) {
      await tx.refreshToken.updateMany({
        where: { userId: studentId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
    }

    return { student: updated, revoked: shouldRevoke };
  });

  if (revoked) {
    disconnectUserSockets(studentId);
  }
  return publicUser(student);
}

/**
 * "ลบนักเรียน" = เอานักเรียนออกจากทุกห้องเรียนของครูคนนี้เท่านั้น
 * - ไม่ลบบัญชีผู้ใช้ และไม่แตะข้อมูลของครูคนอื่น
 * - ประวัติการส่งข้อสอบ/คำตอบยังอยู่ครบ (ตรวจย้อนหลังได้)
 * ชื่อฟังก์ชันสื่อตรงกับสิ่งที่ทำ (unenroll) แม้ route จะยังเป็น DELETE /students/:id
 * ถ้าต้องการปิดการใช้งานบัญชีจริง ๆ ให้ใช้ PATCH /students/:id { isActive: false }
 */
export async function removeStudentFromTeacherClassrooms(teacherId, studentId) {
  await assertStudentOfTeacher(teacherId, studentId);

  const removed = await prisma.enrollment.deleteMany({
    where: isAdminActor(teacherId)
      ? { studentId }
      : { studentId, classroom: { teacherId: actorId(teacherId) } },
  });

  return {
    id: studentId,
    removedFromClassrooms: removed.count,
  };
}

export async function resetStudentPassword(teacherId, studentId, newPassword) {
  const password = newPassword ?? randomPassword();
  const passwordHash = await hashPassword(password);

  await prisma.$transaction(async (tx) => {
    await assertCanMutateStudentAccount(teacherId, studentId, tx);
    await tx.user.update({
      where: { id: studentId },
      data: { passwordHash, tokenVersion: { increment: 1 } },
    });
    await tx.refreshToken.updateMany({
      where: { userId: studentId, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  });

  disconnectUserSockets(studentId);
  return { password };
}
