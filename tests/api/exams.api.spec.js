import { bearer, expect, registerTeacher, test } from './fixtures.js';

/** ทดสอบ API ฝั่งครูสำหรับจัดการชุดข้อสอบ (`/api/exams/*`) */

test.describe('จัดการชุดข้อสอบ (/api/exams/*)', () => {
  test('default-cutoffs, request-ip, template, CRUD ข้อสอบ, คำถาม, import, cutoffs, assignments, publish/close', async ({
    request,
  }) => {
    const teacher = await registerTeacher(request, 'exams.teacher@test.local');
    const auth = bearer(teacher.accessToken);

    // 1) helper endpoints
    const cutoffsDef = await request.get('/api/exams/default-cutoffs', { headers: auth });
    expect(cutoffsDef.status()).toBe(200);
    expect((await cutoffsDef.json()).cutoffs.length).toBeGreaterThan(0);

    const reqIp = await request.get('/api/exams/request-ip', { headers: auth });
    expect(reqIp.status()).toBe(200);
    expect(await reqIp.json()).toHaveProperty('ip');

    const tpl = await request.get('/api/exams/questions/import-template', { headers: auth });
    expect(tpl.status()).toBe(200);
    expect(tpl.headers()['content-type']).toContain('text/csv');

    // 2) สร้างห้องเรียน + สร้าง/แก้ไข/ดูรายละเอียดข้อสอบ
    const roomRes = await request.post('/api/classrooms', {
      headers: auth,
      data: { name: 'ม.4/2' },
    });
    const classroomId = (await roomRes.json()).classroom.id;

    const createExam = await request.post('/api/exams', {
      headers: auth,
      data: { title: 'ข้อสอบกลางภาค', timeLimitMinutes: 45, defaultDisplayMode: 'PAGINATED' },
    });
    expect(createExam.status()).toBe(201);
    const examId = (await createExam.json()).exam.id;

    const listExams = await request.get('/api/exams?status=DRAFT&page=1&limit=10', { headers: auth });
    expect(listExams.status()).toBe(200);
    expect((await listExams.json()).exams.map((e) => e.id)).toContain(examId);

    const patchExam = await request.patch(`/api/exams/${examId}`, {
      headers: auth,
      data: { title: 'ข้อสอบกลางภาค (ปรับปรุง)' },
    });
    expect(patchExam.status()).toBe(200);
    expect((await patchExam.json()).exam.title).toBe('ข้อสอบกลางภาค (ปรับปรุง)');

    // 3) เพิ่ม / แก้ไข / จัดลำดับ / ลบข้อคำถาม
    const q1Res = await request.post(`/api/exams/${examId}/questions`, {
      headers: auth,
      data: {
        type: 'MULTIPLE_CHOICE',
        prompt: '1 + 1 = ?',
        points: 2,
        choices: [
          { label: 'A', text: '1', isCorrect: false },
          { label: 'B', text: '2', isCorrect: true },
        ],
      },
    });
    expect(q1Res.status()).toBe(201);
    const q1Id = (await q1Res.json()).question.id;

    const q2Res = await request.post(`/api/exams/${examId}/questions`, {
      headers: auth,
      data: { type: 'SHORT_ANSWER', prompt: 'อธิบายสั้น ๆ', points: 3 },
    });
    expect(q2Res.status()).toBe(201);
    const q2Id = (await q2Res.json()).question.id;

    const qPatch = await request.patch(`/api/exams/${examId}/questions/${q2Id}`, {
      headers: auth,
      data: { points: 4 },
    });
    expect(qPatch.status()).toBe(200);
    expect((await qPatch.json()).question.points).toBe(4);

    const reorder = await request.put(`/api/exams/${examId}/questions/order`, {
      headers: auth,
      data: {
        items: [
          { id: q2Id, order: 0 },
          { id: q1Id, order: 1 },
        ],
      },
    });
    expect(reorder.status()).toBe(200);

    const qDel = await request.delete(`/api/exams/${examId}/questions/${q2Id}`, { headers: auth });
    expect(qDel.status()).toBe(200);

    // 4) นำเข้าข้อคำถามจาก CSV (?dryRun=true และนำเข้าจริง)
    const csv =
      'ประเภท,โจทย์,คะแนน,ตัวเลือก A,ตัวเลือก B,ตัวเลือก C,ตัวเลือก D,เฉลย,คำตอบอ้างอิง,คำอธิบาย\nSHORT_ANSWER,2 + 2 = ?,3,,,,,,4,สี่';
    const dryImport = await request.post(`/api/exams/${examId}/questions/import?dryRun=true`, {
      headers: auth,
      multipart: {
        file: { name: 'questions.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') },
      },
    });
    expect(dryImport.status()).toBe(200);
    expect((await dryImport.json()).dryRun).toBe(true);

    const realImport = await request.post(`/api/exams/${examId}/questions/import`, {
      headers: auth,
      multipart: {
        file: { name: 'questions.csv', mimeType: 'text/csv', buffer: Buffer.from(csv, 'utf8') },
      },
    });
    expect(realImport.status()).toBe(201);

    // 5) กำหนดเกณฑ์ตัดเกรดและมอบหมายห้องเรียน
    const putCutoffs = await request.put(`/api/exams/${examId}/cutoffs`, {
      headers: auth,
      data: {
        cutoffs: [
          { grade: 'A', minPercent: 80 },
          { grade: 'F', minPercent: 0 },
        ],
      },
    });
    expect(putCutoffs.status()).toBe(200);

    const getCutoffs = await request.get(`/api/exams/${examId}/cutoffs`, { headers: auth });
    expect(getCutoffs.status()).toBe(200);
    expect((await getCutoffs.json()).cutoffs).toHaveLength(2);

    const assign = await request.post(`/api/exams/${examId}/assignments`, {
      headers: auth,
      data: { classroomId },
    });
    expect(assign.status()).toBe(201);
    const assignmentId = (await assign.json()).assignment.id;

    // 6) เปิดสอบ / ปิดสอบ / ยกเลิกการมอบหมาย / ลบข้อสอบ
    const pub = await request.post(`/api/exams/${examId}/publish`, { headers: auth });
    expect(pub.status()).toBe(200);
    expect((await pub.json()).exam.status).toBe('PUBLISHED');

    const close = await request.post(`/api/exams/${examId}/close`, { headers: auth });
    expect(close.status()).toBe(200);
    expect((await close.json()).exam.status).toBe('CLOSED');

    const detail = await request.get(`/api/exams/${examId}`, { headers: auth });
    expect(detail.status()).toBe(200);
    expect((await detail.json()).exam.totalsPoints).toBe(5);

    const unassign = await request.delete(`/api/exams/${examId}/assignments/${assignmentId}`, {
      headers: auth,
    });
    expect(unassign.status()).toBe(200);

    const delExam = await request.delete(`/api/exams/${examId}`, { headers: auth });
    expect(delExam.status()).toBe(200);
  });
});
