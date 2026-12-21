import { after, before, beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { io as ioClient } from 'socket.io-client';

import { disconnectDatabase, prisma, resetDatabase } from '../helpers/db.js';
import { createClient } from '../helpers/http.js';
import {
  addChoiceQuestion,
  addTextQuestion,
  assignClassroom,
  createClassroom,
  createExam,
  createStudent,
  createTeacher,
  DEFAULT_PASSWORD,
  enroll,
} from '../helpers/fixtures.js';
import { createApp } from '../../src/app.js';
import { closeRealtime, initRealtime } from '../../src/realtime/index.js';
import { RealtimeEvent } from '../../src/realtime/events.js';

/**
 * เทสต์ flow จริงจาก REST -> Socket.IO (end-to-end ในโปรเซสเดียว)
 * ยืนยันว่า action ผ่าน HTTP REST ยิง event ถูกชื่อ ถูก payload และถูกผู้รับ
 */

let server;
let baseUrl;
let client;

before(async () => {
  const app = createApp();
  server = createServer(app);
  initRealtime(server);
  server.listen(0);
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  baseUrl = `http://127.0.0.1:${server.address().port}`;
  client = createClient(baseUrl);
});

after(async () => {
  await closeRealtime();
  await new Promise((resolve) => server.close(resolve));
  await disconnectDatabase();
});

beforeEach(resetDatabase);

async function loginAndConnect(user, role) {
  const loginRes = await client.post('/api/auth/login', {
    email: user.email,
    password: DEFAULT_PASSWORD,
    role,
  });
  assert.equal(loginRes.status, 200);
  const token = loginRes.data.accessToken;

  const socket = ioClient(baseUrl, {
    auth: { token },
    transports: ['websocket'],
    reconnection: false,
    forceNew: true,
  });

  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('timeout waiting for socket connected')), 10_000);
    socket.once(RealtimeEvent.CONNECTED, () => {
      clearTimeout(timer);
      resolve();
    });
    socket.once('connect_error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
  });

  return { token, socket };
}

function waitForEvent(socket, event, timeoutMs = 10_000) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`timeout: ไม่ได้รับ event "${event}"`)), timeoutMs);
    socket.once(event, (payload) => {
      clearTimeout(timer);
      resolve(payload);
    });
  });
}

describe('REST → Socket.IO end-to-end flow', () => {
  it('publish -> submit -> grade -> single & bulk release ยิง realtime event ครบและตรงคน', async () => {
    const teacher = await createTeacher();
    const classroom = await createClassroom(teacher);
    const student1 = await createStudent();
    const student2 = await createStudent();
    const outsider = await createStudent();
    await enroll(student1, classroom);
    await enroll(student2, classroom);

    const exam = await createExam(teacher, { status: 'DRAFT', title: 'สอบ Realtime' });
    const mc = await addChoiceQuestion(exam, { points: 2, order: 1 });
    const shortQ = await addTextQuestion(exam, { points: 2, order: 2 });
    await assignClassroom(exam, classroom);

    const tConn = await loginAndConnect(teacher, 'TEACHER');
    const s1Conn = await loginAndConnect(student1, 'STUDENT');
    const s2Conn = await loginAndConnect(student2, 'STUDENT');
    const outConn = await loginAndConnect(outsider, 'STUDENT');

    let outsiderGotPublish = false;
    outConn.socket.on(RealtimeEvent.EXAM_PUBLISHED, () => {
      outsiderGotPublish = true;
    });

    try {
      // 1) Publish exam -> student1 & student2 receive exam:published
      const s1Published = waitForEvent(s1Conn.socket, RealtimeEvent.EXAM_PUBLISHED);
      const s2Published = waitForEvent(s2Conn.socket, RealtimeEvent.EXAM_PUBLISHED);

      const pubRes = await client.post(`/api/exams/${exam.id}/publish`, undefined, { token: tConn.token });
      assert.equal(pubRes.status, 200);

      const [p1, p2] = await Promise.all([s1Published, s2Published]);
      assert.equal(p1.examId, exam.id);
      assert.equal(p1.title, 'สอบ Realtime');
      assert.ok(p1.serverTime);
      assert.equal(p2.examId, exam.id);

      // 2) Student1 starts, saves, submits -> teacher receives submission:submitted
      const start1 = await client.post(`/api/my/exams/${exam.id}/submissions`, {}, { token: s1Conn.token });
      assert.equal(start1.status, 201);
      const sub1Id = start1.data.submission.id;

      await client.put(
        `/api/my/submissions/${sub1Id}/answers`,
        {
          answers: [
            { questionId: mc.id, choiceId: mc.choices[0].id },
            { questionId: shortQ.id, textAnswer: 'คำตอบ 1' },
          ],
        },
        { token: s1Conn.token },
      );

      const submittedEvent = waitForEvent(tConn.socket, RealtimeEvent.SUBMISSION_SUBMITTED);
      const submit1 = await client.post(`/api/my/submissions/${sub1Id}/submit`, {}, { token: s1Conn.token });
      assert.equal(submit1.status, 200);
      const subPayload = await submittedEvent;
      assert.deepEqual(
        { examId: subPayload.examId, submissionId: subPayload.submissionId, studentId: subPayload.studentId },
        { examId: exam.id, submissionId: sub1Id, studentId: student1.id },
      );

      // Student2 also submits
      const start2 = await client.post(`/api/my/exams/${exam.id}/submissions`, {}, { token: s2Conn.token });
      assert.equal(start2.status, 201);
      const sub2Id = start2.data.submission.id;
      await client.post(`/api/my/submissions/${sub2Id}/submit`, {}, { token: s2Conn.token });

      // 3) Teacher grades subjective answers -> teacher receives submission:graded
      const ans1 = await prisma.answer.findFirst({ where: { submissionId: sub1Id, questionId: shortQ.id } });
      const ans2 = await prisma.answer.findFirst({ where: { submissionId: sub2Id, questionId: shortQ.id } });

      const gradedEvent = waitForEvent(tConn.socket, RealtimeEvent.SUBMISSION_GRADED);
      const grade1 = await client.patch(
        `/api/grading/answers/${ans1.id}`,
        { isCorrect: true, awardedPoints: 2, graderComment: 'ดีมาก' },
        { token: tConn.token },
      );
      assert.equal(grade1.status, 200);
      const gPayload = await gradedEvent;
      assert.equal(gPayload.examId, exam.id);
      assert.equal(gPayload.submissionId, sub1Id);
      assert.equal(gPayload.answerId, ans1.id);

      await client.patch(
        `/api/grading/answers/${ans2.id}`,
        { isCorrect: false, awardedPoints: 0, graderComment: 'ยังไม่ถูก' },
        { token: tConn.token },
      );

      // 4) Single release for student1 -> student1 receives result:released (student2 does not)
      let s2GotEarlyRelease = false;
      const earlyListener = () => {
        s2GotEarlyRelease = true;
      };
      s2Conn.socket.once(RealtimeEvent.RESULT_RELEASED, earlyListener);

      const s1Released = waitForEvent(s1Conn.socket, RealtimeEvent.RESULT_RELEASED);
      const rel1 = await client.post(`/api/grading/submissions/${sub1Id}/release`, undefined, {
        token: tConn.token,
      });
      assert.equal(rel1.status, 200);
      const r1Payload = await s1Released;
      assert.equal(r1Payload.examId, exam.id);
      assert.equal(r1Payload.submissionId, sub1Id);

      await new Promise((resolve) => setTimeout(resolve, 100));
      s2Conn.socket.off(RealtimeEvent.RESULT_RELEASED, earlyListener);
      assert.equal(s2GotEarlyRelease, false);
      assert.equal(outsiderGotPublish, false);

      // 5) Bulk release for remaining graded submission (student2) -> student2 receives result:released
      const s2Released = waitForEvent(s2Conn.socket, RealtimeEvent.RESULT_RELEASED);
      const relBulk = await client.post(`/api/grading/exams/${exam.id}/release`, undefined, {
        token: tConn.token,
      });
      assert.equal(relBulk.status, 200);
      assert.equal(relBulk.data.released, 1);

      const r2Payload = await s2Released;
      assert.equal(r2Payload.examId, exam.id);
      assert.ok(r2Payload.serverTime);

      // 6) replaceCutoffs changes grade of released submission -> student1 receives result:released
      const s1CutoffReleased = waitForEvent(s1Conn.socket, RealtimeEvent.RESULT_RELEASED);
      const cutoffsRes = await client.put(
        `/api/exams/${exam.id}/cutoffs`,
        {
          cutoffs: [
            { grade: 'S', minPercent: 90 },
            { grade: 'F', minPercent: 0 },
          ],
        },
        { token: tConn.token },
      );
      assert.equal(cutoffsRes.status, 200);
      const cutoffEvent = await s1CutoffReleased;
      assert.equal(cutoffEvent.examId, exam.id);
      assert.equal(cutoffEvent.submissionId, sub1Id);

      // 7) closeExam & finalize-expired emit submission:submitted for IN_PROGRESS submissions
      const student3 = await createStudent();
      await enroll(student3, classroom);
      const s3Conn = await loginAndConnect(student3, 'STUDENT');
      try {
        const start3 = await client.post(`/api/my/exams/${exam.id}/submissions`, {}, { token: s3Conn.token });
        assert.equal(start3.status, 201);
        const sub3Id = start3.data.submission.id;

        await prisma.submission.update({
          where: { id: sub3Id },
          data: { expiresAt: new Date(Date.now() - 60_000) },
        });

        const expiredSubmitted = waitForEvent(tConn.socket, RealtimeEvent.SUBMISSION_SUBMITTED);
        const finRes = await client.post(
          `/api/grading/exams/${exam.id}/finalize-expired`,
          {},
          {
            token: tConn.token,
          },
        );
        assert.equal(finRes.status, 200);
        assert.equal(finRes.data.finalized, 1);
        const finPayload = await expiredSubmitted;
        assert.deepEqual(
          {
            examId: finPayload.examId,
            submissionId: finPayload.submissionId,
            studentId: finPayload.studentId,
          },
          { examId: exam.id, submissionId: sub3Id, studentId: student3.id },
        );

        const student4 = await createStudent();
        await enroll(student4, classroom);
        const s4Conn = await loginAndConnect(student4, 'STUDENT');
        try {
          const start4 = await client.post(
            `/api/my/exams/${exam.id}/submissions`,
            {},
            { token: s4Conn.token },
          );
          assert.equal(start4.status, 201);
          const sub4Id = start4.data.submission.id;

          const closeSubmitted = waitForEvent(tConn.socket, RealtimeEvent.SUBMISSION_SUBMITTED);
          const closeRes = await client.post(`/api/exams/${exam.id}/close`, {}, { token: tConn.token });
          assert.equal(closeRes.status, 200);
          const closePayload = await closeSubmitted;
          assert.deepEqual(
            {
              examId: closePayload.examId,
              submissionId: closePayload.submissionId,
              studentId: closePayload.studentId,
            },
            { examId: exam.id, submissionId: sub4Id, studentId: student4.id },
          );
        } finally {
          s4Conn.socket.close();
        }
      } finally {
        s3Conn.socket.close();
      }
    } finally {
      tConn.socket.close();
      s1Conn.socket.close();
      s2Conn.socket.close();
      outConn.socket.close();
    }
  });
});
