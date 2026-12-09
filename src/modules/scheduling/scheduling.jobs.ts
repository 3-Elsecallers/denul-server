import { job } from '../../platform/jobs.js';
import { alertLatePayment, expireHold, sendConfirmation, sendReminder } from './booking.js';
import {
  alertLatePaymentJob,
  expireHoldJob,
  sendConfirmationJob,
  sendReminderJob,
} from './scheduling.job-definitions.js';

export const schedulingJobs = [
  job(expireHoldJob, ({ appointmentId }) => expireHold(appointmentId)),
  job(sendConfirmationJob, ({ appointmentId }) => sendConfirmation(appointmentId)),
  job(sendReminderJob, ({ appointmentId, hoursBefore }) =>
    sendReminder(appointmentId, hoursBefore),
  ),
  job(alertLatePaymentJob, ({ appointmentId }) => alertLatePayment(appointmentId)),
];
