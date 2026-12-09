import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  APP_ORIGIN,
  createStaff,
  signedInAs,
  testApp,
  useJobs,
} from '../../../test/helpers/auth.js';
import { ownerClient } from '../../../test/helpers/db.js';
import { asAppRole } from '../../../test/helpers/db.js';

useJobs();
let app = testApp();
beforeEach(() => {
  app = testApp();
});

const doctor = {
  email: 'Efua@Clinic.test',
  phone: '+233244000222',
  fullName: 'Efua Asante',
  title: 'Dr.',
  specialty: 'General practice',
  roles: ['DOCTOR'],
  registrationBody: 'MDC',
  registrationNumber: 'MDC/RN/54321',
};

async function post(cookie: string, body: object) {
  return request(app).post('/api/staff').set('Origin', APP_ORIGIN).set('Cookie', cookie).send(body);
}

describe('POST /api/staff', () => {
  it('creates the account, the profile, the invite job and an audit entry together', async () => {
    const admin = await signedInAs(app, ['ADMIN']);
    const res = await post(admin.cookie, doctor);

    expect(res.status).toBe(201);
    expect(res.body).toEqual({
      userId: expect.any(String) as string,
      fullName: 'Efua Asante',
      title: 'Dr.',
      specialty: 'General practice',
      email: 'efua@clinic.test',
      phone: '+233244000222',
      roles: ['DOCTOR'],
      registrationBody: 'MDC',
      registrationNumber: 'MDC/RN/54321',
      status: 'invited',
    });
    const db = await ownerClient();
    const { rows } = await db.query(
      `SELECT action, actor_id, metadata FROM audit_log WHERE action = 'staff.created'
       AND resource_id = $1`,
      [(res.body as { userId: string }).userId],
    );
    expect(rows).toEqual([
      {
        action: 'staff.created',
        actor_id: admin.userId,
        metadata: { roles: 'DOCTOR', registrationBody: 'MDC' },
      },
    ]);
  });

  it.each([
    [{ ...doctor, registrationBody: 'NONE', registrationNumber: null }, 'registrationBody'],
    [{ ...doctor, registrationNumber: null }, 'registrationNumber'],
    [{ ...doctor, roles: ['PHARMACIST'], registrationBody: 'MDC' }, 'registrationBody'],
    [{ ...doctor, phone: '024400022' }, 'phone'],
    [{ ...doctor, roles: [] }, 'roles'],
    [{ ...doctor, roles: ['PATIENT'] }, 'roles.0'],
  ])('rejects invalid input (%#)', async (body, path) => {
    const admin = await signedInAs(app, ['ADMIN']);
    const res = await post(admin.cookie, body);
    expect(res.status).toBe(400);
    expect(
      (res.body as { error: { issues: { path: string }[] } }).error.issues.map((i) => i.path),
    ).toContain(path);
  });

  it('accepts a local Ghana phone number and stores it in E.164', async () => {
    const admin = await signedInAs(app, ['ADMIN']);
    const res = await post(admin.cookie, { ...doctor, phone: '024 400 0222' });
    expect((res.body as { phone: string }).phone).toBe('+233244000222');
  });

  it('rejects a duplicate email or phone with 409, and leaves nothing half-created', async () => {
    const admin = await signedInAs(app, ['ADMIN']);
    expect((await post(admin.cookie, doctor)).status).toBe(201);

    const sameEmail = await post(admin.cookie, { ...doctor, phone: '+233244000999' });
    expect(sameEmail.status).toBe(409);
    expect((sameEmail.body as { error: { code: string } }).error.code).toBe('email_taken');
    const samePhone = await post(admin.cookie, {
      ...doctor,
      email: 'other@clinic.test',
      phone: '0244000222',
    });
    expect((samePhone.body as { error: { code: string } }).error.code).toBe('phone_taken');

    const { rows } = await (
      await ownerClient()
    ).query('SELECT count(*)::int AS n FROM staff_profile');
    expect(rows[0]).toEqual({ n: 2 }); // the admin and the one doctor
  });
});

describe('GET /api/staff', () => {
  it('lists staff with their account status', async () => {
    const admin = await signedInAs(app, ['ADMIN']);
    await createStaff(['DOCTOR'], { password: null });
    const res = await request(app).get('/api/staff').set('Cookie', admin.cookie);
    const items = (res.body as { items: { status: string; roles: string[] }[] }).items;
    expect(items.map((i) => [i.roles.join(), i.status]).sort()).toEqual([
      ['ADMIN', 'active'],
      ['DOCTOR', 'invited'],
    ]);
  });
});

describe('database constraints (as the app role)', () => {
  it('a regulated profile needs a registration number', async () => {
    const staff = await createStaff(['DOCTOR']);
    await expect(
      asAppRole(`UPDATE staff_profile SET registration_number = NULL WHERE user_id = $1`, [
        staff.userId,
      ]),
    ).rejects.toMatchObject({ code: '23514' });
  });

  it('stored tokens must be SHA-256 digests, emails lower-case', async () => {
    const staff = await createStaff(['DOCTOR']);
    await expect(
      asAppRole(
        `INSERT INTO session (token_hash, user_id, idle_expires_at, absolute_expires_at)
         VALUES ('raw-token-oops', $1, now(), now())`,
        [staff.userId],
      ),
    ).rejects.toMatchObject({ code: '23514' });
    await expect(
      asAppRole(`UPDATE "user" SET email = 'Upper@Clinic.test' WHERE id = $1`, [staff.userId]),
    ).rejects.toMatchObject({ code: '23514' });
  });
});
