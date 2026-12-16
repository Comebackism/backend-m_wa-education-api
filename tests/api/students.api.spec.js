import { bearer, expect, registerTeacher, test } from './fixtures.js';

/** ทดสอบ API จัดการนักเรียน (`/api/students/*`) และการเข้าห้องด้วยรหัส (`/api/classrooms/join`) */

const PASSWORD = 'Password123!';

test.describe('ห้องเรียน & นักเรียน', () => {
  test('POST /api/classrooms/join ให้นักเรียนเข้าห้องด้วยรหัส และกันการเข้าซ้ำ/รหัสผิด', async ({ request }) => {
    const teacher = await registerTeacher(request, 'join.teacher@test.local');
    const teacherAuth = bearer(teacher.accessToken);

    const createdRoom = await request.post('/api/classrooms', {
      headers: teacherAuth,
      data: { name: 'ม.5/1' },
    });
    expect(createdRoom.status()).toBe(201);
    const { classroom } = await createdRoom.json();

    const studentReg = await request.post('/api/auth/student/register', {
      data: { email: 'join.student@test.local', password: PASSWORD, fullName: 'นักเรียนจอย' },
    });
    expect(studentReg.status()).toBe(201);
    const studentAuth = bearer((await studentReg.json()).accessToken);

    const badJoin = await request.post('/api/classrooms/join', {
      headers: studentAuth,
      data: { joinCode: 'NOPE99' },
    });
    expect(badJoin.status()).toBe(404);

    const joined = await request.post('/api/classrooms/join', {
      headers: studentAuth,
      data: { joinCode: classroom.joinCode },
    });
    expect(joined.status()).toBe(201);
    expect((await joined.json()).classroom.id).toBe(classroom.id);

    const duplicate = await request.post('/api/classrooms/join', {
      headers: studentAuth,
      data: { joinCode: classroom.joinCode },
    });
    expect(duplicate.status()).toBe(409);
  });

  test('CRUD นักเรียน (/api/students/*) + reset password + template + import/export CSV', async ({
    request,
  }) => {
    const teacher = await registerTeacher(request, 'students.teacher@test.local');
    const teacherAuth = bearer(teacher.accessToken);

    const roomRes = await request.post('/api/classrooms', {
      headers: teacherAuth,
      data: { name: 'ม.6/1' },
    });
    const classroomId = (await roomRes.json()).classroom.id;

    // 1) ดาวน์โหลดแม่แบบ CSV
    const templateRes = await request.get('/api/students/template', { headers: teacherAuth });
    expect(templateRes.status()).toBe(200);
    expect(templateRes.headers()['content-type']).toContain('text/csv');

    // 2) สร้างนักเรียนพร้อมเข้าห้องเรียน
    const createRes = await request.post('/api/students', {
      headers: teacherAuth,
      data: {
        email: 'managed.student@test.local',
        fullName: 'นักเรียนจัดการ',
        studentCode: 'ST100',
        classroomId,
      },
    });
    expect(createRes.status()).toBe(201);
    const createdBody = await createRes.json();
    const studentId = createdBody.student.id;
    expect(typeof createdBody.temporaryPassword).toBe('string');

    // 3) ค้นหาและแบ่งหน้า
    const listRes = await request.get('/api/students?q=ST100&page=1&limit=10', { headers: teacherAuth });
    expect(listRes.status()).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.students).toHaveLength(1);
    expect(listBody.pagination.total).toBe(1);

    // 4) แก้ไขข้อมูลนักเรียน
    const patchRes = await request.patch(`/api/students/${studentId}`, {
      headers: teacherAuth,
      data: { fullName: 'นักเรียนชื่อใหม่', studentCode: 'ST101' },
    });
    expect(patchRes.status()).toBe(200);
    expect((await patchRes.json()).student.fullName).toBe('นักเรียนชื่อใหม่');

    // 5) รีเซ็ตรหัสผ่านแล้วลองล็อกอินด้วยรหัสผ่านใหม่
    const resetRes = await request.post(`/api/students/${studentId}/reset-password`, {
      headers: teacherAuth,
      data: {},
    });
    expect(resetRes.status()).toBe(200);
    const { password: resetPassword } = await resetRes.json();
    expect(typeof resetPassword).toBe('string');

    const loginNewPass = await request.post('/api/auth/login', {
      data: { email: 'managed.student@test.local', password: resetPassword, role: 'STUDENT' },
    });
    expect(loginNewPass.status()).toBe(200);

    // 6) นำเข้านักเรียนจาก CSV (?dryRun=true และนำเข้าจริง) + export CSV
    const csvContent = 'รหัสนักเรียน,ชื่อ-นามสกุล,อีเมล,รหัสผ่าน\nST200,เด็กนำเข้า,imported@test.local,Password123!';
    const dryImport = await request.post(`/api/classrooms/${classroomId}/students/import?dryRun=true`, {
      headers: teacherAuth,
      multipart: {
        file: { name: 'students.csv', mimeType: 'text/csv', buffer: Buffer.from(csvContent, 'utf8') },
      },
    });
    expect(dryImport.status()).toBe(200);
    expect((await dryImport.json()).dryRun).toBe(true);

    const realImport = await request.post(`/api/classrooms/${classroomId}/students/import`, {
      headers: teacherAuth,
      multipart: {
        file: { name: 'students.csv', mimeType: 'text/csv', buffer: Buffer.from(csvContent, 'utf8') },
      },
    });
    expect(realImport.status()).toBe(201);

    const exportRes = await request.get(`/api/classrooms/${classroomId}/students/export`, {
      headers: teacherAuth,
    });
    expect(exportRes.status()).toBe(200);
    expect(await exportRes.text()).toContain('imported@test.local');

    // 7) นำนักเรียนออกจากทุกห้องของครูคนนี้
    const deleteRes = await request.delete(`/api/students/${studentId}`, { headers: teacherAuth });
    expect(deleteRes.status()).toBe(200);
  });
});
