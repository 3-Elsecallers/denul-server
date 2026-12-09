import {
  Prisma,
  type Consent,
  type ConsentType,
  type Patient,
  type Sex,
} from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';

export type { Consent, ConsentType, Patient, Sex };

export async function findByUserId(userId: string): Promise<Patient | null> {
  return db().patient.findUnique({ where: { userId } });
}

export async function findById(id: string): Promise<Patient | null> {
  return db().patient.findUnique({ where: { id } });
}

export async function existsWithGhanaCardHash(hash: string): Promise<boolean> {
  return (await db().patient.count({ where: { ghanaCardHash: hash } })) > 0;
}

export async function insertPatient(data: {
  userId: string;
  fullName: string;
  dateOfBirth: Date;
  sex: Sex;
  ghanaCardEncrypted: string;
  ghanaCardHash: string;
  ghanaCardMasked: string;
  ghanaPostGps: string;
  addressLandmark: string | null;
  city: string;
}): Promise<Patient> {
  return db().patient.create({ data });
}

/** Records acceptances; an already-recorded (type, version) is left as it is. */
export async function insertConsents(
  patientId: string,
  consents: { type: ConsentType; version: string }[],
  ip: string | null,
): Promise<void> {
  await db().consent.createMany({
    data: consents.map((c) => ({ patientId, type: c.type, version: c.version, ip })),
    skipDuplicates: true,
  });
}

export async function findConsents(
  patientId: string,
): Promise<Pick<Consent, 'type' | 'version'>[]> {
  return db().consent.findMany({ where: { patientId }, select: { type: true, version: true } });
}

/** A unique-constraint violation (e.g. two registrations with one Ghana Card at once). */
export function isUniqueViolation(err: unknown): boolean {
  return err instanceof Prisma.PrismaClientKnownRequestError && err.code === 'P2002';
}
