import { createHash } from 'node:crypto';
import request from 'supertest';
import { beforeEach, describe, expect, it } from 'vitest';
import { ownerClient } from '../../../test/helpers/db.js';
import {
  APP_ORIGIN,
  PASSWORD,
  configureTestClinic,
  createStaff,
  sessionCookieFrom,
  signIn,
  signedInAs,
  testApp,
  useJobs,
} from '../../../test/helpers/auth.js';
import { memoryOutbox } from '../notifications/notifications.service.js';
import { LOCKOUT_THRESHOLD, sendInvite } from './identity.service.js';

/**
 * Identity over HTTP (M6 acceptance: login, lockout, role checks), against a real Postgres.
 * Every write sends Origin: APP_ORIGIN, as a browser on the clinic's site would.
 */

useJobs();
// A fresh app per test: the per-IP login limit would otherwise build up across the file.
let app = testApp();

const login = (email: string, password: string) =>
  request(app).post('/api/auth/staff/login').set('Origin', APP_ORIGIN).send({ email, password });

async function sql<T extends Record<string, unknown>>(text: string, params: unknown[] = []) {
  return (await (await ownerClient()).query<T>(text, params)).rows;
}

async function jobsFor(name: string, userId: string) {
  return sql<{ data: unknown }>(
    `SELECT data FROM pgboss.job WHERE name = $1 AND data->>'userId' = $2`,
    [name, userId],
  );
}

beforeEach(async () => {
  app = testApp();
  memoryOutbox().emails.length = 0;
  await configureTestClinic(); // emails carry the clinic's name
});

describe('staff login', () => {
  it('signs in and sets a hardened session cookie; only its hash is stored', async () => {
    const staff = await createStaff(['DOCTOR']);
    const res = await login(staff.email.toUpperCase(), PASSWORD); // email is case-insensitive

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      userId: staff.userId,
      email: staff.email,
      emailVerified: false, // the test sets the password directly, not through the invite
      phone: expect.stringMatching(/^\+233\d{9}$/) as string,
      roles: ['DOCTOR'],
    });

    const setCookie = (res.headers['set-cookie'] as unknown as string[])[0] ?? '';
    expect(setCookie).toMatch(/^sid=[A-Za-z0-9_-]{43};/);
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).toContain('Path=/');

    const token = sessionCookieFrom(res.headers['set-cookie']).slice('sid='.length);
    const rows = await sql<{ token_hash: string }>('SELECT token_hash FROM session');
    expect(rows).toEqual([{ token_hash: createHash('sha256').update(token).digest('hex') }]);
  });

  it('GET /auth/me returns the signed-in user', async () => {
    const admin = await signedInAs(app, ['ADMIN']);
    const res = await request(app).get('/api/auth/me').set('Cookie', admin.cookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      userId: admin.userId,
      email: admin.email,
      emailVerified: false, // the test sets the password directly, not through the invite
      phone: expect.stringMatching(/^\+233\d{9}$/) as string,
      roles: ['ADMIN'],
    });
  });

  it('gives the same answer for unknown email, wrong password, no password yet, and disabled', async () => {
    const active = await createStaff(['DOCTOR']);
    const invited = await createStaff(['DOCTOR'], { password: null });
    const disabled = await createStaff(['DOCTOR']);
    await sql(`UPDATE "user" SET status = 'DISABLED' WHERE id = $1`, [disabled.userId]);

    const responses = await Promise.all([
      login('nobody@clinic.test', PASSWORD),
      login(active.email, 'wrong password!!'),
      login(invited.email, PASSWORD),
      login(disabled.email, PASSWORD),
    ]);
    for (const res of responses) {
      expect(res.status).toBe(401);
      expect(res.body).toEqual({
        error: { code: 'invalid_credentials', message: 'Incorrect email or password' },
      });
      expect(res.headers['set-cookie']).toBeUndefined();
    }
  });

  it('audits successes and failures, without the email address', async () => {
    const staff = await createStaff(['DOCTOR']);
    await login(staff.email, 'wrong password!!');
    await login(staff.email, PASSWORD);
    await login('nobody@clinic.test', PASSWORD);

    const rows = await sql<{ action: string; resource_id: string; metadata: unknown }>(
      `SELECT action, resource_id, metadata FROM audit_log
       WHERE action LIKE 'auth.%' ORDER BY at, id`,
    );
    expect(rows).toEqual([
      {
        action: 'auth.login_failed',
        resource_id: staff.userId,
        metadata: { reason: 'wrong_password' },
      },
      { action: 'auth.login_succeeded', resource_id: staff.userId, metadata: null },
      {
        action: 'auth.login_failed',
        resource_id: 'unknown',
        metadata: { reason: 'unknown_email' },
      },
    ]);
    expect(JSON.stringify(rows)).not.toContain('@');
  });
});

describe('lockout (5 failures → 15 minutes)', () => {
  it('locks after 5 failures, rejects even the right password, and emails a notice once', async () => {
    const staff = await createStaff(['PHARMACIST']);
    for (let i = 0; i < LOCKOUT_THRESHOLD; i += 1) {
      expect((await login(staff.email, `wrong password ${String(i)}`)).status).toBe(401);
    }

    const locked = await login(staff.email, PASSWORD);
    expect(locked.status).toBe(401);
    expect(locked.body).toEqual({
      error: { code: 'invalid_credentials', message: 'Incorrect email or password' },
    });

    const [user] = await sql<{ minutes: number }>(
      `SELECT round(extract(epoch FROM locked_until - now()) / 60) AS minutes FROM "user" WHERE id = $1`,
      [staff.userId],
    );
    expect(Number(user?.minutes)).toBe(15);
    expect(await jobsFor('identity.sendLockoutNotice', staff.userId)).toHaveLength(1);
    expect(await sql(`SELECT 1 FROM audit_log WHERE action = 'auth.account_locked'`)).toHaveLength(
      1,
    );
  });

  it('lets the right password in once the lock has passed, and resets the count', async () => {
    const staff = await createStaff(['DOCTOR']);
    for (let i = 0; i < LOCKOUT_THRESHOLD; i += 1) await login(staff.email, 'wrong password!!');
    await sql(`UPDATE "user" SET locked_until = now() - interval '1 second' WHERE id = $1`, [
      staff.userId,
    ]);

    expect((await login(staff.email, PASSWORD)).status).toBe(200);
    const [user] = await sql<{ failed_login_count: number; locked_until: Date | null }>(
      'SELECT failed_login_count, locked_until FROM "user" WHERE id = $1',
      [staff.userId],
    );
    expect(user).toEqual({ failed_login_count: 0, locked_until: null });
  });

  it('a success before the threshold resets the count', async () => {
    const staff = await createStaff(['DOCTOR']);
    for (let i = 0; i < LOCKOUT_THRESHOLD - 1; i += 1) await login(staff.email, 'wrong password!!');
    expect((await login(staff.email, PASSWORD)).status).toBe(200);
    for (let i = 0; i < LOCKOUT_THRESHOLD - 1; i += 1) await login(staff.email, 'wrong password!!');
    expect((await login(staff.email, PASSWORD)).status).toBe(200); // not locked
  });
});

describe('sessions', () => {
  it('logout revokes the session and clears the cookie', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    const res = await request(app)
      .post('/api/auth/logout')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', doctor.cookie);
    expect(res.status).toBe(204);
    expect((res.headers['set-cookie'] as unknown as string[])[0]).toMatch(
      /^sid=;.*Expires=Thu, 01 Jan 1970/,
    );

    const me = await request(app).get('/api/auth/me').set('Cookie', doctor.cookie);
    expect(me.status).toBe(401);
    expect(await sql(`SELECT 1 FROM audit_log WHERE action = 'auth.logged_out'`)).toHaveLength(1);
  });

  it('rejects idle-expired, absolutely-expired, revoked and disabled-user sessions', async () => {
    const cases = [
      `UPDATE session SET idle_expires_at = now() - interval '1 second'`,
      `UPDATE session SET absolute_expires_at = now() - interval '1 second'`,
      `UPDATE session SET revoked_at = now()`,
      `UPDATE "user" SET status = 'DISABLED'`,
    ];
    for (const change of cases) {
      const doctor = await signedInAs(app, ['DOCTOR']);
      expect((await request(app).get('/api/auth/me').set('Cookie', doctor.cookie)).status).toBe(
        200,
      );
      await sql(change);
      const res = await request(app).get('/api/auth/me').set('Cookie', doctor.cookie);
      expect(res.status, change).toBe(401);
      await sql(`UPDATE "user" SET status = 'ACTIVE'`);
    }
  });

  it('slides the idle expiry forward, never past the absolute expiry', async () => {
    const doctor = await signedInAs(app, ['DOCTOR']);
    await sql(`UPDATE session SET last_seen_at = now() - interval '5 minutes',
                 idle_expires_at = now() + interval '1 minute',
                 absolute_expires_at = now() + interval '10 minutes'`);
    await request(app).get('/api/auth/me').set('Cookie', doctor.cookie);
    const [session] = await sql<{ capped: boolean; extended: boolean }>(
      `SELECT abs(extract(epoch FROM idle_expires_at - absolute_expires_at)) < 0.001 AS capped,
              idle_expires_at > now() + interval '5 minutes' AS extended FROM session`,
    );
    expect(session).toEqual({ capped: true, extended: true });
  });

  it('treats a garbage or unknown cookie as signed out', async () => {
    for (const cookie of ['sid=garbage', `sid=${'a'.repeat(43)}`]) {
      expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
    }
  });
});

describe('route access (requireRole)', () => {
  it('401 when signed out, 403 without the role, 200 with it', async () => {
    expect((await request(app).get('/api/staff')).status).toBe(401);

    const doctor = await signedInAs(app, ['DOCTOR']);
    const forbidden = await request(app).get('/api/staff').set('Cookie', doctor.cookie);
    expect(forbidden.status).toBe(403);
    expect(forbidden.body).toEqual({
      error: { code: 'forbidden', message: "You don't have permission to do that" },
    });

    const admin = await signedInAs(app, ['ADMIN']);
    expect((await request(app).get('/api/staff').set('Cookie', admin.cookie)).status).toBe(200);
  });

  it('checks access before validating input, so anonymous callers learn nothing', async () => {
    const res = await request(app)
      .post('/api/staff')
      .set('Origin', APP_ORIGIN)
      .send({ nonsense: true });
    expect(res.status).toBe(401);
  });

  it('combined roles count individually (pharmacist + rider)', async () => {
    const both = await signedInAs(app, ['PHARMACIST', 'RIDER']);
    const me = await request(app).get('/api/auth/me').set('Cookie', both.cookie);
    expect((me.body as { roles: string[] }).roles.sort()).toEqual(['PHARMACIST', 'RIDER']);
  });
});

describe('CSRF guard', () => {
  it('rejects writes from another origin or a cross-site fetch', async () => {
    const staff = await createStaff(['DOCTOR']);
    const foreign = await request(app)
      .post('/api/auth/staff/login')
      .set('Origin', 'https://evil.example')
      .send({ email: staff.email, password: PASSWORD });
    expect(foreign.status).toBe(403);
    expect((foreign.body as { error: { code: string } }).error.code).toBe('cross_origin_rejected');

    const crossSite = await request(app)
      .post('/api/auth/staff/login')
      .set('Sec-Fetch-Site', 'cross-site')
      .send({ email: staff.email, password: PASSWORD });
    expect(crossSite.status).toBe(403);
  });

  it('rejects non-JSON bodies (what a cross-site HTML form would send)', async () => {
    const res = await request(app)
      .post('/api/auth/staff/login')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('email=a%40b.c&password=x');
    expect(res.status).toBe(415);
  });
});

describe('rate limits', () => {
  it('limits login attempts per IP (20 per 15 minutes) with Retry-After', async () => {
    const limited = testApp(); // fresh limiter
    let last = await request(limited)
      .post('/api/auth/staff/login')
      .set('Origin', APP_ORIGIN)
      .send({});
    for (let i = 0; i < 20; i += 1) {
      last = await request(limited)
        .post('/api/auth/staff/login')
        .set('Origin', APP_ORIGIN)
        .send({ email: 'x@clinic.test', password: 'whatever' });
    }
    expect(last.status).toBe(429);
    expect(Number(last.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('invite → set password → sign in', () => {
  async function inviteLink(userId: string): Promise<string> {
    await sendInvite(userId); // what the worker does for identity.sendInvite
    const email = memoryOutbox().emails.at(-1);
    const match = /#token=([A-Za-z0-9_-]{43})/.exec(email?.text ?? '');
    if (!match?.[1]) throw new Error('no invite link in email');
    return match[1];
  }

  const setPassword = (token: string, password: string) =>
    request(app)
      .post('/api/auth/password-setup')
      .set('Origin', APP_ORIGIN)
      .send({ token, password });

  it('admin creates a doctor; the job carries only the user ID; the link sets the password', async () => {
    const admin = await signedInAs(app, ['ADMIN']);
    const created = await request(app)
      .post('/api/staff')
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie)
      .send({
        email: 'kofi@clinic.test',
        phone: '+233244000111',
        fullName: 'Kofi Mensah',
        title: 'Dr.',
        roles: ['DOCTOR'],
        registrationBody: 'MDC',
        registrationNumber: 'MDC/RN/12345',
      });
    expect(created.status).toBe(201);
    const { userId, status } = created.body as { userId: string; status: string };
    expect(status).toBe('invited');

    const jobs = await jobsFor('identity.sendInvite', userId);
    expect(jobs).toEqual([{ data: { userId } }]);

    const token = await inviteLink(userId);
    const email = memoryOutbox().emails.at(-1);
    expect(email?.to).toBe('kofi@clinic.test');
    expect(email?.text).toContain(`${APP_ORIGIN}/staff/set-password#token=`);

    // The link is never stored: not in the log, not as a token.
    const logs = await sql<{ params: unknown; status: string }>(
      'SELECT params, status FROM notification_log',
    );
    expect(logs).toEqual([{ params: { expiresInHours: 48 }, status: 'SENT' }]);
    expect(JSON.stringify(await sql('SELECT * FROM password_setup_token'))).not.toContain(token);

    expect((await setPassword(token, 'a sound passphrase for the clinic')).status).toBe(204);
    expect((await login('kofi@clinic.test', 'a sound passphrase for the clinic')).status).toBe(200);

    const [user] = await sql<{ verified: boolean }>(
      'SELECT email_verified_at IS NOT NULL AS verified FROM "user" WHERE id = $1',
      [userId],
    );
    expect(user?.verified).toBe(true);
  });

  it('a weak password is refused without using up the link', async () => {
    const staff = await createStaff(['DOCTOR'], {
      email: 'abena.owusu@clinic.test',
      password: null,
    });
    const token = await inviteLink(staff.userId);

    for (const [password, message] of [
      ['short', 'Use at least 12 characters'],
      ['password1234', 'This password is too common. Choose something less predictable'],
      ['aaaaaaaaaaaaaaaa', 'This password is too common. Choose something less predictable'],
      ['abena.owusu-2026!', "Don't use your email address in your password"],
    ] as const) {
      const res = await setPassword(token, password);
      expect(res.status, password).toBe(400);
      expect(res.body).toEqual({ error: { code: 'weak_password', message } });
    }
    expect((await setPassword(token, 'a much better passphrase')).status).toBe(204);
  });

  it('links work once, expire, and are replaced by a newer invite', async () => {
    const staff = await createStaff(['DOCTOR'], { password: null });
    const first = await inviteLink(staff.userId);
    const second = await inviteLink(staff.userId);
    const invalid = {
      error: {
        code: 'invalid_token',
        message: 'This link has expired or was already used. Ask for a new one.',
      },
    };

    expect((await setPassword(first, 'a sound passphrase here')).body).toEqual(invalid);

    await sql(`UPDATE password_setup_token SET expires_at = now() - interval '1 second'
               WHERE consumed_at IS NULL`);
    expect((await setPassword(second, 'a sound passphrase here')).body).toEqual(invalid);

    const third = await inviteLink(staff.userId);
    expect((await setPassword(third, 'a sound passphrase here')).status).toBe(204);
    expect((await setPassword(third, 'another passphrase here')).body).toEqual(invalid);
  });

  it('setting a password signs out existing sessions', async () => {
    const staff = await createStaff(['DOCTOR']);
    const cookie = await signIn(app, staff.email);
    await sql('UPDATE "user" SET password_hash = NULL WHERE id = $1', [staff.userId]);
    const token = await inviteLink(staff.userId);
    await setPassword(token, 'a sound passphrase here');
    expect((await request(app).get('/api/auth/me').set('Cookie', cookie)).status).toBe(401);
  });

  it('resending an invite to someone already active is refused', async () => {
    const admin = await signedInAs(app, ['ADMIN']);
    const staff = await createStaff(['DOCTOR']);
    const res = await request(app)
      .post(`/api/staff/${staff.userId}/invite`)
      .set('Origin', APP_ORIGIN)
      .set('Cookie', admin.cookie);
    expect(res.status).toBe(409);
  });
});
