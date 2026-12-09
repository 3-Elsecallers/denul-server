import { defineJob } from '../../platform/jobs.js';
import { z } from '../../platform/zod.js';

export const CREATE_MEETING_RETRIES = 5;

export const createMeetingJob = defineJob({
  name: 'video.createMeeting',
  schema: z.object({ meetingId: z.uuid() }),
  retryLimit: CREATE_MEETING_RETRIES,
  retryDelaySeconds: 30,
  retryBackoff: true,
});

export const sendMeetingLinkJob = defineJob({
  name: 'video.sendMeetingLink',
  schema: z.object({ meetingId: z.uuid() }),
});
