import type { RegistrationBody, StaffProfile } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';

export type { StaffProfile };

export async function insertProfile(data: {
  userId: string;
  fullName: string;
  title: string | null;
  specialty: string | null;
  registrationBody: RegistrationBody;
  registrationNumber: string | null;
}): Promise<StaffProfile> {
  return db().staffProfile.create({ data });
}

export async function findAllProfiles(): Promise<StaffProfile[]> {
  return db().staffProfile.findMany({ orderBy: { fullName: 'asc' } });
}

export async function findProfile(userId: string): Promise<StaffProfile | null> {
  return db().staffProfile.findUnique({ where: { userId } });
}
