import { job } from '../../platform/jobs.js';
import { createMeetingJob, sendMeetingLinkJob } from './video.job-definitions.js';
import { createMeeting, sendMeetingLink } from './video.service.js';

export const videoJobs = [
  job(createMeetingJob, ({ meetingId }) => createMeeting(meetingId)),
  job(sendMeetingLinkJob, ({ meetingId }) => sendMeetingLink(meetingId)),
];
