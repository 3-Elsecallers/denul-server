import { Router } from 'express';
import { AppError } from '../../platform/errors.js';
import { defineRoute } from '../../platform/http.js';
import { RateLimiter } from '../../platform/rate-limit.js';
import {
  AcceptedPoliciesSchema,
  PatientProfileSchema,
  RegisterPatientSchema,
} from './patients.contracts.js';
import { acceptCurrentPolicies, getOwnProfile, registerPatient } from './patients.service.js';

export function patientsRouter(): Router {
  const router = Router();
  // Slows guessing whether a Ghana Card is registered (ADR-0017).
  const registerLimit = new RateLimiter({
    name: 'patient-register',
    limit: 10,
    windowMs: 60 * 60_000,
    key: (req) => req.ip,
  });

  defineRoute(router, {
    method: 'post',
    path: '/patients/me',
    summary: "Complete the signed-in patient's registration (profile, Ghana Card, consents)",
    tags: ['Patients'],
    access: { roles: ['PATIENT'] },
    rateLimit: registerLimit,
    body: RegisterPatientSchema,
    response: { status: 201, description: 'Registered', schema: PatientProfileSchema },
    errors: [
      { status: 409, description: 'Already registered, or policies changed (policies_changed)' },
      {
        status: 422,
        description:
          'Under 18 (under_minimum_age), or registration refused (registration_refused). The latter deliberately gives no reason.',
      },
    ],
    handler: ({ actor, body, context }) => registerPatient(actor, body, context),
  });

  defineRoute(router, {
    method: 'get',
    path: '/patients/me',
    summary: "The signed-in patient's profile",
    tags: ['Patients'],
    access: { roles: ['PATIENT'] },
    response: { status: 200, description: 'The profile', schema: PatientProfileSchema },
    errors: [{ status: 404, description: 'Not registered yet (not_registered)' }],
    handler: async ({ actor, context }) => {
      const profile = await getOwnProfile(actor, context);
      if (!profile) throw new AppError('not_registered', 'Complete your registration first', 404);
      return profile;
    },
  });

  defineRoute(router, {
    method: 'post',
    path: '/patients/me/policies',
    summary: "Accept the clinic's current policy versions",
    tags: ['Patients'],
    access: { roles: ['PATIENT'] },
    body: AcceptedPoliciesSchema,
    response: { status: 204, description: 'Accepted', schema: null },
    errors: [{ status: 409, description: 'Not the current versions (policies_changed)' }],
    handler: async ({ actor, body, context }) => {
      await acceptCurrentPolicies(actor, body, context);
      return undefined;
    },
  });

  return router;
}
