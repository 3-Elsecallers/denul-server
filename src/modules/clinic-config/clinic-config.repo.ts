import type { ClinicSettings, ConsultationType } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';

export type { ClinicSettings, ConsultationType };

export type ClinicSettingsWrite = Omit<ClinicSettings, 'id' | 'createdAt' | 'updatedAt'>;
export type ConsultationTypeWrite = Pick<
  ConsultationType,
  'name' | 'description' | 'durationMinutes' | 'feePesewas' | 'isActive'
>;

const SETTINGS_ID = 1;

export async function findSettings(): Promise<ClinicSettings | null> {
  return db().clinicSettings.findUnique({ where: { id: SETTINGS_ID } });
}

export async function upsertSettings(data: ClinicSettingsWrite): Promise<ClinicSettings> {
  return db().clinicSettings.upsert({
    where: { id: SETTINGS_ID },
    create: { id: SETTINGS_ID, ...data },
    update: data,
  });
}

export async function upsertConsultationTypeByName(
  data: ConsultationTypeWrite,
): Promise<ConsultationType> {
  return db().consultationType.upsert({
    where: { name: data.name },
    create: data,
    update: data,
  });
}

export async function findActiveConsultationTypes(): Promise<ConsultationType[]> {
  return db().consultationType.findMany({
    where: { isActive: true },
    orderBy: { name: 'asc' },
  });
}

export async function findConsultationType(id: string): Promise<ConsultationType | null> {
  return db().consultationType.findUnique({ where: { id } });
}
