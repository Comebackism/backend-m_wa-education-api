import { expect, test } from './fixtures.js';

/** เส้นทางยืนยันตัวตน — สมัคร, เข้าสู่ระบบ, ต่ออายุ token, ออกจากระบบ */

const PASSWORD = 'Password123!';

test.describe('การยืนยันตัวตน', () => {
  test('สมัครครู → เข้าสู่ระบบ → ดูข้อมูลตัวเอง', async ({ request }) => {
    const email = 'teacher.auth@test.local';

    const register = await request.post('/api/auth/teacher/register', {
      data: { email, password: PASSWORD, fullName: 'ครูสมชาย ใจดี' },
    });
    expect(register.status()).toBe(201);
    const registered = await register.json();
    expect(registered.user).toMatchObject({ email, role: 'TEACHER' });
    expect(registered.user).not.toHaveProperty('passwordHash');
    expect(typeof registered.accessToken).toBe('string');
    expect(typeof registered.refreshToken).toBe('string');

    const login = await request.post('/api/auth/login', {
      data: { email, password: PASSWORD, role: 'TEACHER' },
    });
    expect(login.status()).toBe(200);
    const { accessToken } = await login.json();

    const me = await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${accessToken}` } });
    expect(me.status()).toBe(200);
    expect((await me.json()).user.email).toBe(email);
  });

  test('รหัสผ่านผิด → 401 และไม่เปิดเผยข้อมูลผู้ใช้', async ({ request }) => {
    const email = 'wrong-pass@test.local';
    await request.post('/api/auth/teacher/register', {
      data: { email, password: PASSWORD, fullName: 'ครูเอ' },
    });

    const response = await request.post('/api/auth/login', {
      data: { email, password: 'not-the-password', role: 'TEACHER' },
    });

    expect(response.status()).toBe(401);
    const body = await response.json();
    expect(body.error.code).toBe('UNAUTHORIZED');
    expect(body.user).toBeUndefined();
  });

  test('เข้าเส้นทางที่ต้องล็อกอินโดยไม่มี token → 401', async ({ request }) => {
    const response = await request.get('/api/auth/me');

    expect(response.status()).toBe(401);
    expect((await response.json()).error.code).toBe('UNAUTHORIZED');
  });

  test('สมัครซ้ำอีเมลเดิม → 409', async ({ request }) => {
    const data = { email: 'duplicate@test.local', password: PASSWORD, fullName: 'ครูซ้ำ' };

    expect((await request.post('/api/auth/teacher/register', { data })).status()).toBe(201);

    const again = await request.post('/api/auth/teacher/register', { data });
    expect(again.status()).toBe(409);
    expect((await again.json()).error.code).toBe('CONFLICT');
  });

  test('refresh token ใช้ได้ครั้งเดียว (rotate)', async ({ request }) => {
    const register = await request.post('/api/auth/teacher/register', {
      data: { email: 'rotate@test.local', password: PASSWORD, fullName: 'ครูอาร์' },
    });
    const { refreshToken } = await register.json();

    const first = await request.post('/api/auth/refresh', { data: { refreshToken } });
    expect(first.status()).toBe(200);
    const rotated = await first.json();
    expect(rotated.refreshToken).not.toBe(refreshToken);

    // token เดิมถูกเพิกถอนไปแล้ว
    const reuse = await request.post('/api/auth/refresh', { data: { refreshToken } });
    expect(reuse.status()).toBe(401);
  });

  test('ออกจากระบบแล้ว refresh token และ access token ของ session นั้นใช้ต่อไม่ได้ (session อื่นยังใช้ได้)', async ({
    request,
  }) => {
    const email = 'logout@test.local';
    const register = await request.post('/api/auth/teacher/register', {
      data: { email, password: PASSWORD, fullName: 'ครูออก' },
    });
    const { accessToken: access1, refreshToken: refresh1 } = await register.json();

    const login2 = await request.post('/api/auth/login', {
      data: { email, password: PASSWORD, role: 'TEACHER' },
    });
    expect(login2.status()).toBe(200);
    const { accessToken: access2 } = await login2.json();

    expect((await request.post('/api/auth/logout', { data: { refreshToken: refresh1 } })).status()).toBe(204);

    const me1 = await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${access1}` } });
    expect(me1.status()).toBe(401);

    const me2 = await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${access2}` } });
    expect(me2.status()).toBe(200);

    const afterLogout = await request.post('/api/auth/refresh', { data: { refreshToken: refresh1 } });
    expect(afterLogout.status()).toBe(401);
  });

  test('POST /api/auth/logout-all เพิกถอนทุก session และตัด access token ทุกเครื่องทันที', async ({ request }) => {
    const email = 'logout-all@test.local';
    const register = await request.post('/api/auth/teacher/register', {
      data: { email, password: PASSWORD, fullName: 'ครูออกทุกเครื่อง' },
    });
    const { accessToken: access1, refreshToken: refresh1 } = await register.json();

    const login2 = await request.post('/api/auth/login', {
      data: { email, password: PASSWORD, role: 'TEACHER' },
    });
    expect(login2.status()).toBe(200);
    const { accessToken: access2, refreshToken: refresh2 } = await login2.json();

    const unauth = await request.post('/api/auth/logout-all');
    expect(unauth.status()).toBe(401);

    const outAll = await request.post('/api/auth/logout-all', {
      headers: { Authorization: `Bearer ${access1}` },
    });
    expect(outAll.status()).toBe(204);

    expect(
      (await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${access1}` } })).status(),
    ).toBe(401);
    expect(
      (await request.get('/api/auth/me', { headers: { Authorization: `Bearer ${access2}` } })).status(),
    ).toBe(401);
    expect((await request.post('/api/auth/refresh', { data: { refreshToken: refresh1 } })).status()).toBe(
      401,
    );
    expect((await request.post('/api/auth/refresh', { data: { refreshToken: refresh2 } })).status()).toBe(
      401,
    );
  });

  test('ล็อกอินผิดรูปแบบ (อีเมลไม่ถูกต้อง) → 400', async ({ request }) => {
    const response = await request.post('/api/auth/login', {
      data: { email: 'not-an-email', password: 'x' },
    });

    expect(response.status()).toBe(400);
    expect((await response.json()).error.details).toBeDefined();
  });

  test('ล็อกอินผิดช่องทางบทบาท → 403', async ({ request }) => {
    const email = 'role@test.local';
    await request.post('/api/auth/teacher/register', {
      data: { email, password: PASSWORD, fullName: 'ครูโรล' },
    });

    const response = await request.post('/api/auth/login', {
      data: { email, password: PASSWORD, role: 'STUDENT' },
    });

    expect(response.status()).toBe(403);
  });

  test('PATCH /api/auth/password เปลี่ยนรหัสผ่านสำเร็จและเพิกถอน refresh token เดิม', async ({ request }) => {
    const email = 'change-pass@test.local';
    const register = await request.post('/api/auth/teacher/register', {
      data: { email, password: PASSWORD, fullName: 'ครูเปลี่ยนรหัส' },
    });
    expect(register.status()).toBe(201);
    const { accessToken, refreshToken: oldRefresh } = await register.json();

    const newPassword = 'NewPassword456!';
    const changed = await request.patch('/api/auth/password', {
      headers: { Authorization: `Bearer ${accessToken}` },
      data: { currentPassword: PASSWORD, newPassword },
    });
    expect(changed.status()).toBe(200);
    const body = await changed.json();
    expect(typeof body.accessToken).toBe('string');
    expect(typeof body.refreshToken).toBe('string');
    expect(body.refreshToken).not.toBe(oldRefresh);

    // refresh token เก่าถูกเพิกถอน
    const oldRefreshRes = await request.post('/api/auth/refresh', { data: { refreshToken: oldRefresh } });
    expect(oldRefreshRes.status()).toBe(401);

    // รหัสเดิมเข้าไม่ได้ รหัสใหม่เข้าได้
    const oldLogin = await request.post('/api/auth/login', {
      data: { email, password: PASSWORD, role: 'TEACHER' },
    });
    expect(oldLogin.status()).toBe(401);

    const newLogin = await request.post('/api/auth/login', {
      data: { email, password: newPassword, role: 'TEACHER' },
    });
    expect(newLogin.status()).toBe(200);
  });

  test('PATCH /api/auth/password รหัสผ่านปัจจุบันผิดหรือซ้ำของเดิม → 400', async ({ request }) => {
    const register = await request.post('/api/auth/teacher/register', {
      data: { email: 'bad-pass-change@test.local', password: PASSWORD, fullName: 'ครูพาส' },
    });
    const { accessToken } = await register.json();

    const wrongCurrent = await request.patch('/api/auth/password', {
      headers: { Authorization: `Bearer ${accessToken}` },
      data: { currentPassword: 'WrongPassword1!', newPassword: 'NewPassword456!' },
    });
    expect(wrongCurrent.status()).toBe(400);

    const samePassword = await request.patch('/api/auth/password', {
      headers: { Authorization: `Bearer ${accessToken}` },
      data: { currentPassword: PASSWORD, newPassword: PASSWORD },
    });
    expect(samePassword.status()).toBe(400);
  });
});
