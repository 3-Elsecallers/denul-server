import type { VideoMeeting } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';

export type { VideoMeeting };

export async function insertMeeting(data: {
  appointmentId: string;
  provider: 'FAKE' | 'GOOGLE_MEET';
  doctorUserId: string;
  patientUserId: string;
  startsAt: Date;
  endsAt: Date;
}): Promise<VideoMeeting> {
  return db().videoMeeting.create({ data });
}

export async function findMeeting(id: string): Promise<VideoMeeting | null> {
  return db().videoMeeting.findUnique({ where: { id } });
}

export async function findMeetingByAppointment(
  appointmentId: string,
): Promise<VideoMeeting | null> {
  return db().videoMeeting.findUnique({ where: { appointmentId } });
}

/** Counts an attempt; returns the new count. */
export async function countAttempt(id: string): Promise<number> {
  const meeting = await db().videoMeeting.update({
    where: { id },
    data: { attempts: { increment: 1 } },
    select: { attempts: true },
  });
  return meeting.attempts;
}

export async function markCreated(
  id: string,
  data: { meetUrl: string; calendarEventId: string },
): Promise<boolean> {
  const result = await db().videoMeeting.updateMany({
    where: { id, status: 'PENDING' },
    data: { status: 'CREATED', ...data, lastError: null },
  });
  return result.count === 1;
}

export async function recordError(id: string, error: string, failed: boolean): Promise<void> {
  await db().videoMeeting.update({
    where: { id },
    data: { lastError: error.slice(0, 200), ...(failed ? { status: 'FAILED' } : {}) },
  });
}
