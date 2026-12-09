import { Router } from 'express';
import { defineRoute } from '../../platform/http.js';
import { ClinicProfileSchema } from './clinic-config.contracts.js';
import { getPublicProfile } from './clinic-config.service.js';

export function clinicConfigRouter(): Router {
  const router = Router();

  defineRoute(router, {
    method: 'get',
    path: '/clinic',
    summary: 'Public clinic profile (name, branding, contact details)',
    tags: ['Clinic'],
    access: 'public',
    response: { status: 200, description: 'The clinic profile', schema: ClinicProfileSchema },
    errors: [
      { status: 503, description: 'The clinic has not been set up yet (clinic_not_configured)' },
    ],
    handler: () => getPublicProfile(),
  });

  return router;
}
