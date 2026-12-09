import { defineJob } from '../../platform/jobs.js';
import { z } from '../../platform/zod.js';

// Definitions live apart from handlers (identity.jobs.ts) so the service can enqueue them
// without an import cycle. Data is IDs only: addresses and tokens are loaded/created at send time.

export const sendInviteJob = defineJob({
  name: 'identity.sendInvite',
  schema: z.object({ userId: z.uuid() }),
});

export const sendLockoutNoticeJob = defineJob({
  name: 'identity.sendLockoutNotice',
  schema: z.object({ userId: z.uuid() }),
});
