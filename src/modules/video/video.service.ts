import type { Actor } from '../../platform/actor.js';
import { enqueue } from '../../platform/jobs.js';
import { formatClinicDateTime } from '../../platform/time.js';
import { withTransaction } from '../../platform/transaction.js';
import { record } from '../audit/audit.service.js';
import { alertAdmins, getContact } from '../identity/identity.service.js';
import { deliver } from '../notifications/notifications.service.js';
import { findBookableDoctorName } from '../staff/staff.service.js';
import { getMeetingProvider, type FakeMeetingProvider } from './provider.js';
import * as repo from './video.repo.js';
import {
  CREATE_MEETING_RETRIES,
  createMeetingJob,
  sendMeetingLinkJob,
} from './video.job-definitions.js';

/**
 * Video module: public interface (ADR-0007). One meeting per appointment, created by a job
 * after the appointment is confirmed, then the link is sent to both people.
 */

const SYSTEM: Actor = { type: 'SYSTEM', job: 'video.createMeeting' };

/**
 * Asks for a meeting. Call inside the confirming transaction (A2): the row and the job commit
 * with the confirmation, or not at all.
 */
export async function requestMeeting(input: {
  appointmentId: string;
  doctorUserId: string;
  patientUserId: string;
  startsAt: Date;
  endsAt: Date;
}): Promise<void> {
  const meeting = await repo.insertMeeting({ ...input, provider: getMeetingProvider().name });
  await enqueue(createMeetingJob, { meetingId: meeting.id }, { singletonKey: meeting.id });
}

/** The join link, once created. */
export async function getMeetingUrl(appointmentId: string): Promise<string | null> {
  return (await repo.findMeetingByAppointment(appointmentId))?.meetUrl ?? null;
}

/**
 * Job handler. Retried with backoff; after the last attempt the meeting is marked FAILED and
 * admins are alerted. (Cancelling with a refund, A6, arrives with refunds after the skeleton.)
 */
export async function createMeeting(meetingId: string): Promise<void> {
  const meeting = await repo.findMeeting(meetingId);
  if (meeting?.status !== 'PENDING') return;
  const attempt = await repo.countAttempt(meetingId);

  try {
    const doctorName = (await findBookableDoctorName(meeting.doctorUserId)) ?? 'your doctor';
    const emails = (
      await Promise.all([getContact(meeting.doctorUserId), getContact(meeting.patientUserId)])
    ).flatMap((c) => (c?.email ? [c.email] : []));
    const created = await getMeetingProvider().createMeeting({
      title: `Consultation — ${doctorName}`,
      startsAt: meeting.startsAt,
      endsAt: meeting.endsAt,
      attendeeEmails: emails,
    });
    await withTransaction(async () => {
      if (!(await repo.markCreated(meetingId, created))) return;
      await record({
        actor: SYSTEM,
        action: 'video_meeting.created',
        resource: { type: 'video_meeting', id: meetingId },
        metadata: { appointmentId: meeting.appointmentId, attempt },
      });
      await enqueue(sendMeetingLinkJob, { meetingId }, { singletonKey: meetingId });
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error';
    const final = attempt > CREATE_MEETING_RETRIES;
    await withTransaction(async () => {
      await repo.recordError(meetingId, message, final);
      if (final) {
        await record({
          actor: SYSTEM,
          action: 'video_meeting.failed',
          resource: { type: 'video_meeting', id: meetingId },
          metadata: { appointmentId: meeting.appointmentId, attempts: attempt },
        });
      }
    });
    if (!final) throw err;
    await alertAdmins(
      `The video link for appointment ${meeting.appointmentId} could not be created after ${String(attempt)} attempts. Contact the patient and doctor, and arrange the consultation another way.`,
    );
  }
}

/** Job handler: the join link to the patient (SMS + email) and the doctor (email). */
export async function sendMeetingLink(meetingId: string): Promise<void> {
  const meeting = await repo.findMeeting(meetingId);
  if (meeting?.status !== 'CREATED' || !meeting.meetUrl) return;
  const when = formatClinicDateTime(meeting.startsAt);
  const link = meeting.meetUrl;
  const [patient, doctor] = await Promise.all([
    getContact(meeting.patientUserId),
    getContact(meeting.doctorUserId),
  ]);
  if (patient) {
    await deliver({
      template: 'meeting_link_sms',
      params: { when, link },
      to: patient.phone,
      userId: meeting.patientUserId,
    });
    if (patient.email) {
      await deliver({
        template: 'meeting_link_email',
        params: { when, link },
        to: patient.email,
        userId: meeting.patientUserId,
      });
    }
  }
  if (doctor?.email) {
    await deliver({
      template: 'meeting_link_email',
      params: { when, link },
      to: doctor.email,
      userId: meeting.doctorUserId,
    });
  }
}

/** Tests only: the fake provider, to simulate failures. */
export function fakeMeetingProviderForTests(): FakeMeetingProvider {
  const provider = getMeetingProvider();
  if (provider.name !== 'FAKE') throw new Error('Needs MEETING_PROVIDER=fake');
  return provider as FakeMeetingProvider;
}
