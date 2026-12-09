import { Router } from 'express';
import { clearSessionCookie, setSessionCookie } from '../../platform/auth.js';
import { getConfig } from '../../platform/config.js';
import { defineRoute } from '../../platform/http.js';
import { RateLimiter } from '../../platform/rate-limit.js';
import {
  CodeSentSchema,
  PasswordSetupSchema,
  RequestEmailCodeSchema,
  RequestLoginCodeSchema,
  SignedInUserSchema,
  StaffLoginSchema,
  VerifyEmailCodeSchema,
  VerifyLoginCodeSchema,
} from './identity.contracts.js';
import {
  getSignedInUser,
  loginStaff,
  logout,
  patientSessionMaxAgeMs,
  requestEmailCode,
  requestPatientLoginCode,
  setPasswordWithToken,
  verifyEmailCode,
  verifyPatientLoginCode,
} from './identity.service.js';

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
  // Per IP. The per-phone/email limits (one code a minute, 3 per 15 minutes, 5 tries per code)
  // are enforced in the service, across IPs.
  const codeRequestLimit = new RateLimiter({
    name: 'code-request',
    limit: 10,
    windowMs: FIFTEEN_MINUTES,
    key: (req) => req.ip,
  });
  const codeVerifyLimit = new RateLimiter({
    name: 'code-verify',
    limit: 30,
    windowMs: FIFTEEN_MINUTES,
    key: (req) => req.ip,
  });
  const cookieOptions = () => ({ secure: getConfig().COOKIE_SECURE });
  const codeErrors = [
    {
      status: 429,
      description: 'Asked again within a minute (code_recently_sent) or too often (too_many_codes)',
    },
    { status: 503, description: "The code couldn't be sent (code_not_sent)" },
  ];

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

  defineRoute(router, {
    method: 'post',
    path: '/auth/patient/code',
    summary: 'Patient sign-in, step 1: text a 6-digit code to this phone',
    description:
      'The same response whether or not the phone has an account. Signing in for the first time creates the account.',
    tags: ['Auth'],
    access: 'public',
    rateLimit: codeRequestLimit,
    body: RequestLoginCodeSchema,
    response: { status: 202, description: 'Code sent', schema: CodeSentSchema },
    errors: codeErrors,
    handler: ({ body, context }) => requestPatientLoginCode(body.phone, context),
  });

  defineRoute(router, {
    method: 'post',
    path: '/auth/patient/verify',
    summary: 'Patient sign-in, step 2: check the code; sets the session cookie',
    tags: ['Auth'],
    access: 'public',
    rateLimit: codeVerifyLimit,
    body: VerifyLoginCodeSchema,
    response: { status: 200, description: 'Signed in', schema: SignedInUserSchema },
    errors: [{ status: 400, description: 'Wrong, used or expired code (invalid_code)' }],
    handler: async ({ body, context, res }) => {
      const { token, user } = await verifyPatientLoginCode(body, context);
      setSessionCookie(res, token, { ...cookieOptions(), maxAgeMs: patientSessionMaxAgeMs() });
      return user;
    },
  });

  defineRoute(router, {
    method: 'post',
    path: '/auth/email/code',
    summary: "Email a 6-digit code to confirm the patient's email address",
    tags: ['Auth'],
    access: { roles: ['PATIENT'] },
    rateLimit: codeRequestLimit,
    body: RequestEmailCodeSchema,
    response: { status: 202, description: 'Code sent', schema: CodeSentSchema },
    errors: codeErrors,
    handler: ({ actor, body, context }) => requestEmailCode(actor, body.email, context),
  });

  defineRoute(router, {
    method: 'post',
    path: '/auth/email/verify',
    summary: "Check the emailed code; sets the patient's verified email",
    tags: ['Auth'],
    access: { roles: ['PATIENT'] },
    rateLimit: codeVerifyLimit,
    body: VerifyEmailCodeSchema,
    response: { status: 200, description: 'Email verified', schema: SignedInUserSchema },
    errors: [
      { status: 400, description: 'Wrong, used or expired code (invalid_code)' },
      { status: 409, description: 'Another account uses this email (email_taken)' },
    ],
    handler: ({ actor, body, context }) => verifyEmailCode(actor, body, context),
  });

  return router;
}
