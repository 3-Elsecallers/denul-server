import { Router } from 'express';
import { defineRoute } from '../../platform/http.js';
import {
  CreateStaffMemberSchema,
  StaffListSchema,
  StaffMemberSchema,
  StaffUserIdParamsSchema,
} from './staff.contracts.js';
import { createStaffMember, listStaff, resendStaffInvite } from './staff.service.js';

export function staffRouter(): Router {
  const router = Router();

  defineRoute(router, {
    method: 'post',
    path: '/staff',
    summary: 'Create a staff member; they are emailed a link to set their password',
    tags: ['Staff'],
    access: { roles: ['ADMIN'] },
    body: CreateStaffMemberSchema,
    response: { status: 201, description: 'Created (status: invited)', schema: StaffMemberSchema },
    errors: [
      { status: 409, description: 'Email or phone already in use (email_taken, phone_taken)' },
    ],
    handler: ({ actor, body, context }) => createStaffMember(actor, body, context),
  });

  defineRoute(router, {
    method: 'get',
    path: '/staff',
    summary: 'All staff members',
    tags: ['Staff'],
    access: { roles: ['ADMIN'] },
    response: { status: 200, description: 'Staff, by name', schema: StaffListSchema },
    handler: async () => ({ items: await listStaff() }),
  });

  defineRoute(router, {
    method: 'post',
    path: '/staff/:userId/invite',
    summary: 'Email a new set-password link (the previous one stops working)',
    tags: ['Staff'],
    access: { roles: ['ADMIN'] },
    params: StaffUserIdParamsSchema,
    response: { status: 202, description: 'Invite queued', schema: null },
    errors: [
      { status: 404, description: 'No such staff member (not_found)' },
      { status: 409, description: 'They have already set a password (already_active)' },
    ],
    handler: async ({ actor, params, context }) => {
      await resendStaffInvite(actor, params.userId, context);
      return undefined;
    },
  });

  return router;
}
