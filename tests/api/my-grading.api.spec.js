import { bearer, expect, registerTeacher, test } from './fixtures.js';

/** ทดสอบ API ฝั่งนักเรียน (`/api/my/*`) และฝั่งครูตรวจ/ปล่อยผล (`/api/grading/*`) แบบ black-box */

const PASSWORD = 'Password123!';

test.describe('การสอบและตรวจข้อสอบ (/api/my/* และ /api/grading/*)', () => {
  test('นักเรียนทำข้อสอบ → anti-leak → ครูตรวจอัตนัย → สถิติ/export → ปล่อยผล → นักเรียนดูผลได้', async ({ request }) => {
    // 1) ครูสร้างห้องเรียน + ข้อสอบ (ปรนัย 2 คะแนน + อัตนัย 3 คะแนน) + มอบหมาย + เปิดสอบ
    const teacher = await registerTeacher(request, 'grade.teacher@test.local', 'ครูตรวจ');
    const teacherAuth = bearer(teacher.accessToken);

    const roomRes = await request.post('/api/classrooms', {
      headers: teacherAuth,
      data: { name: 'ม.5/2' },
    });
    const classroom = (await roomRes.json()).classroom;

    const examRes = await request.post('/api/exams', {
      headers: teacherAuth,
      data: { title: 'แบบทดสอบปลายภาค', timeLimitMinutes: 30 },
    });
    const examId = (await examRes.json()).exam.id;

    const mcRes = await request.post(`/api/exams/${examId}/questions`, {
      headers: teacherAuth,
      data: {
        type: 'MULTIPLE_CHOICE',
        prompt: 'เมืองหลวงของไทย?',
        points: 2,
        explanation: 'กรุงเทพมหานคร',
        choices: [
          { label: 'A', text: 'กรุงเทพฯ', isCorrect: true },
          { label: 'B', text: 'เชียงใหม่', isCorrect: false },
        ],
      },
    });
    const mc = (await mcRes.json()).question;
    const correctChoice = mc.choices.find((c) => c.isCorrect);

    const shortRes = await request.post(`/api/exams/${examId}/questions`, {
      headers: teacherAuth,
      data: {
        type: 'SHORT_ANSWER',
        prompt: 'สรุปใจความสำคัญ',
        points: 3,
        referenceText: 'แนวคำตอบตัวอย่าง',
        explanation: 'คำอธิบายเฉลย',
      },
    });
    const shortQ = (await shortRes.json()).question;

    await request.post(`/api/exams/${examId}/assignments`, {
      headers: teacherAuth,
      data: { classroomId: classroom.id },
    });
    expect((await request.post(`/api/exams/${examId}/publish`, { headers: teacherAuth })).status()).toBe(200);

    // 2) นักเรียน 2 คนสมัครและเข้าห้องเรียน
    const s1Res = await request.post('/api/auth/student/register', {
      data: {
        email: 'taker1@test.local',
        password: PASSWORD,
        fullName: 'นักเรียนหนึ่ง',
        studentCode: 'S1',
        joinCode: classroom.joinCode,
      },
    });
    const s1Auth = bearer((await s1Res.json()).accessToken);

    const s2Res = await request.post('/api/auth/student/register', {
      data: {
        email: 'taker2@test.local',
        password: PASSWORD,
        fullName: 'นักเรียนสอง',
        studentCode: 'S2',
        joinCode: classroom.joinCode,
      },
    });
    const s2Auth = bearer((await s2Res.json()).accessToken);

    // 3) ฝั่งนักเรียน: ดูห้องเรียน, ดูรายการข้อสอบ, ดูรายละเอียดข้อสอบ (anti-leak)
    const myRooms = await request.get('/api/my/classrooms', { headers: s1Auth });
    expect(myRooms.status()).toBe(200);
    expect((await myRooms.json()).classrooms).toHaveLength(1);

    const myExams = await request.get('/api/my/exams', { headers: s1Auth });
    expect(myExams.status()).toBe(200);
    const listedExam = (await myExams.json()).exams[0];
    expect(listedExam.id).toBe(examId);
    expect(listedExam.canStart).toBe(true);

    const beforeStart = await request.get(`/api/my/exams/${examId}`, { headers: s1Auth });
    expect(beforeStart.status()).toBe(200);
    const beforeBody = (await beforeStart.json()).exam;
    expect(beforeBody.questionsCount).toBe(2);
    expect(beforeBody.questions).toHaveLength(0);

    // 4) นักเรียน 1 เริ่มทำ -> ดูรายละเอียดข้อสอบ (anti-leak) -> ดูใบทำ -> บันทึกคำตอบ -> ส่งข้อสอบ
    const start1 = await request.post(`/api/my/exams/${examId}/submissions`, {
      headers: s1Auth,
      data: { displayMode: 'SINGLE_PAGE' },
    });
    expect(start1.status()).toBe(201);
    const sub1Id = (await start1.json()).submission.id;

    const examDetail = await request.get(`/api/my/exams/${examId}`, { headers: s1Auth });
    expect(examDetail.status()).toBe(200);
    const detailBody = (await examDetail.json()).exam;
    expect(detailBody.questions).toHaveLength(2);
    for (const q of detailBody.questions) {
      expect(q).not.toHaveProperty('referenceText');
      expect(q).not.toHaveProperty('explanation');
      expect(q).not.toHaveProperty('points');
      for (const c of q.choices ?? []) {
        expect(c).not.toHaveProperty('isCorrect');
      }
    }

    const getSub1 = await request.get(`/api/my/submissions/${sub1Id}`, { headers: s1Auth });
    expect(getSub1.status()).toBe(200);
    expect((await getSub1.json()).submission.status).toBe('IN_PROGRESS');

    const save1 = await request.put(`/api/my/submissions/${sub1Id}/answers`, {
      headers: s1Auth,
      data: {
        answers: [
          { questionId: mc.id, choiceId: correctChoice.id },
          { questionId: shortQ.id, textAnswer: 'ใจความสำคัญของเรื่อง' },
        ],
      },
    });
    expect(save1.status()).toBe(200);

    const submit1 = await request.post(`/api/my/submissions/${sub1Id}/submit`, {
      headers: s1Auth,
      data: {},
    });
    expect(submit1.status()).toBe(200);
    const submitted1 = (await submit1.json()).submission;
    expect(submitted1.status).toBe('SUBMITTED');
    expect(submitted1).not.toHaveProperty('totalScore');
    expect(submitted1).not.toHaveProperty('grade');

    // นักเรียน 2 ส่งคำตอบด้วยเพื่อทดสอบ bulk release
    const start2 = await request.post(`/api/my/exams/${examId}/submissions`, {
      headers: s2Auth,
      data: {},
    });
    const sub2Id = (await start2.json()).submission.id;
    await request.post(`/api/my/submissions/${sub2Id}/submit`, { headers: s2Auth, data: {} });

    // 5) Release gate: ก่อนปล่อยผล นักเรียนดูผลละเอียดไม่ได้ (403)
    const earlyResults = await request.get('/api/my/results', { headers: s1Auth });
    expect(earlyResults.status()).toBe(200);
    expect((await earlyResults.json()).results[0]).not.toHaveProperty('totalScore');

    const earlyDetail = await request.get(`/api/my/results/${sub1Id}`, { headers: s1Auth });
    expect(earlyDetail.status()).toBe(403);

    // 6) ฝั่งครู: ดูรายการรอตรวจ, ดูรายละเอียดคำตอบ, ตรวจอัตนัยทั้งสองคน, ดูสถิติและ export CSV
    const listSubs = await request.get(`/api/grading/exams/${examId}/submissions?status=SUBMITTED`, {
      headers: teacherAuth,
    });
    expect(listSubs.status()).toBe(200);
    expect((await listSubs.json()).submissions).toHaveLength(2);

    const sub1Detail = await request.get(`/api/grading/submissions/${sub1Id}`, { headers: teacherAuth });
    expect(sub1Detail.status()).toBe(200);
    const sub1Answers = (await sub1Detail.json()).submission.answers;
    const sub1ShortAns = sub1Answers.find((a) => a.questionId === shortQ.id);

    const grade1 = await request.patch(`/api/grading/answers/${sub1ShortAns.id}`, {
      headers: teacherAuth,
      data: { isCorrect: true, awardedPoints: 3, graderComment: 'ครบถ้วนดีมาก' },
    });
    expect(grade1.status()).toBe(200);
    expect((await grade1.json()).submission.status).toBe('GRADED');

    const sub2Detail = await request.get(`/api/grading/submissions/${sub2Id}`, { headers: teacherAuth });
    const sub2ShortAns = (await sub2Detail.json()).submission.answers.find((a) => a.questionId === shortQ.id);
    await request.patch(`/api/grading/answers/${sub2ShortAns.id}`, {
      headers: teacherAuth,
      data: { isCorrect: false, awardedPoints: 0, graderComment: 'ยังไม่ตอบ' },
    });

    const statsRes = await request.get(`/api/grading/exams/${examId}/stats`, { headers: teacherAuth });
    expect(statsRes.status()).toBe(200);
    expect((await statsRes.json()).stats.summary.graded).toBe(2);

    const exportRes = await request.get(`/api/grading/exams/${examId}/export`, { headers: teacherAuth });
    expect(exportRes.status()).toBe(200);
    expect(exportRes.headers()['content-type']).toContain('text/csv');

    // 7) ปล่อยผลรายคน (sub1) แล้วปล่อยทั้งชุด (sub2)
    const release1 = await request.post(`/api/grading/submissions/${sub1Id}/release`, {
      headers: teacherAuth,
    });
    expect(release1.status()).toBe(200);
    expect((await release1.json()).submission.status).toBe('RELEASED');

    const releaseAll = await request.post(`/api/grading/exams/${examId}/release`, {
      headers: teacherAuth,
    });
    expect(releaseAll.status()).toBe(200);
    expect((await releaseAll.json()).released).toBe(1);

    // 8) นักเรียนดูผลสอบหลังปล่อยผลสำเร็จ
    const result1 = await request.get(`/api/my/results/${sub1Id}`, { headers: s1Auth });
    expect(result1.status()).toBe(200);
    const result1Body = (await result1.json()).result;
    expect(result1Body.summary.totalScore).toBe(5);
    expect(result1Body.summary.percent).toBe(100);
    expect(result1Body.questions.some((q) => q.result.teacherComment === 'ครบถ้วนดีมาก')).toBe(true);
  });
});
