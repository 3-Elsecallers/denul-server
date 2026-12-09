import type { Intake } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';

export type { Intake };

export async function insertIntake(data: {
  appointmentId: string;
  reasonForVisit: string;
  symptoms: string;
  symptomDurationText: string | null;
  additionalNotes: string | null;
}): Promise<Intake> {
  return db().intake.create({ data });
}
