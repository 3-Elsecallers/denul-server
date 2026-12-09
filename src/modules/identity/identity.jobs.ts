import { job } from '../../platform/jobs.js';
import { sendInviteJob, sendLockoutNoticeJob } from './identity.job-definitions.js';
import { sendInvite, sendLockoutNotice } from './identity.service.js';

export const identityJobs = [
  job(sendInviteJob, ({ userId }) => sendInvite(userId)),
  job(sendLockoutNoticeJob, ({ userId }) => sendLockoutNotice(userId)),
];
