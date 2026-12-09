import { Router } from 'express';
import { clearSessionCookie, setSessionCookie } from '../../platform/auth.js';
import { getConfig } from '../../platform/config.js';
import { defineRoute } from '../../platform/http.js';
import { RateLimiter } from '../../platform/rate-limit.js';
import { PasswordSetupSchema, SignedInUserSchema, StaffLoginSchema } from './identity.contracts.js';
import { getSignedInUser, loginStaff, logout, setPasswordWithToken } from './identity.service.js';

const FIFTEEN_MINUTES = 15 * 60_000;

export function identityRouter(): Router {
  const router = Router();
  // Per IP, per app instance. The account lockout (5 failures) is the per-account limit.
  const loginLimit = new RateLimiter({
    name: 'staff-login',
    limit: 20,
    windowMs: FIFTEEN_MINUTES,
    key: (req) => req.ip,
  });
  const passwordSetupLimit = new RateLimiter({
    name: 'password-setup',
    limit: 10,
    windowMs: FIFTEEN_MINUTES,
    key: (req) => req.ip,
  });
  const cookieOptions = () => ({ secure: getConfig().COOKIE_SECURE });

  defineRoute(router, {
    method: 'post',
    path: '/auth/staff/login',
    summary: 'Staff sign-in with email and password; sets the session cookie',
    tags: ['Auth'],
    access: 'public',
    rateLimit: loginLimit,
    body: StaffLoginSchema,
    response: { status: 200, description: 'Signed in', schema: SignedInUserSchema },
    errors: [
      {
        status: 401,
        description:
          'Wrong email or password, or the account is locked or disabled (invalid_credentials). Deliberately indistinguishable.',
      },
    ],
    handler: async ({ body, context, res }) => {
      const { token, user } = await loginStaff(body, context);
      setSessionCookie(res, token, cookieOptions());
      return user;
    },
  });

  defineRoute(router, {
    method: 'post',
    path: '/auth/logout',
    summary: 'Sign out: revokes this session and clears the cookie',
    tags: ['Auth'],
    access: 'signed-in',
    response: { status: 204, description: 'Signed out', schema: null },
    handler: async ({ actor, context, req, res }) => {
      if (req.sessionId) await logout(actor, req.sessionId, context);
      clearSessionCookie(res, cookieOptions());
      return undefined;
    },
  });

  defineRoute(router, {
    method: 'get',
    path: '/auth/me',
    summary: 'The signed-in user',
    tags: ['Auth'],
    access: 'signed-in',
    response: { status: 200, description: 'The signed-in user', schema: SignedInUserSchema },
    handler: ({ actor }) => getSignedInUser(actor),
  });

  defineRoute(router, {
    method: 'post',
    path: '/auth/password-setup',
    summary: 'Set a password from an emailed invite link',
    tags: ['Auth'],
    access: 'public',
    rateLimit: passwordSetupLimit,
    body: PasswordSetupSchema,
    response: { status: 204, description: 'Password set; sign in with it', schema: null },
    errors: [
      {
        status: 400,
        description: 'Link expired or used (invalid_token), or password too weak (weak_password)',
      },
    ],
    handler: async ({ body, context }) => {
      await setPasswordWithToken(body, context);
      return undefined;
    },
  });

  return router;
}
