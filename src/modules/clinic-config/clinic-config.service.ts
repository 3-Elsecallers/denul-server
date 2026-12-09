import type { Actor } from '../../platform/actor.js';
import { withTransaction } from '../../platform/transaction.js';
import { AppError } from '../../platform/errors.js';
import { record } from '../audit/audit.service.js';
import {
  ConfigureClinicSchema,
  SaveConsultationTypeSchema,
  type ClinicProfile,
  type ConfigureClinicInput,
  type SaveConsultationTypeInput,
} from './clinic-config.contracts.js';
import * as repo from './clinic-config.repo.js';

/**
 * Clinic-config module: public interface. Owns the clinic's settings (one row) and its
 * consultation types. Everything clinic-specific that isn't a secret lives here (ADR-0001).
 */

export type { ConfigureClinicInput, SaveConsultationTypeInput } from './clinic-config.contracts.js';
export type ClinicSettings = repo.ClinicSettings;
export type ConsultationType = repo.ConsultationType;

function notConfigured(): AppError {
  return new AppError('clinic_not_configured', 'The clinic has not been set up yet', 503);
}

/** Full settings, for other modules (grace periods, hold times, …). */
export async function getSettings(): Promise<ClinicSettings> {
  const settings = await repo.findSettings();
  if (!settings) throw notConfigured();
  return settings;
}

/** What the public web app may see. */
export async function getPublicProfile(): Promise<ClinicProfile> {
  const s = await getSettings();
  return {
    clinicName: s.clinicName,
    logoUrl: s.logoUrl,
    primaryColor: s.primaryColor,
    accentColor: s.accentColor,
    contactPhone: s.contactPhone,
    contactEmail: s.contactEmail,
    address: s.address,
    policies: {
      termsVersion: s.termsVersion,
      privacyVersion: s.privacyVersion,
      refundPolicyVersion: s.refundPolicyVersion,
    },
  };
}

export async function configureClinic(
  actor: Actor,
  input: ConfigureClinicInput,
): Promise<ClinicSettings> {
  const data = ConfigureClinicSchema.parse(input);
  return withTransaction(async () => {
    const saved = await repo.upsertSettings(data);
    await record({
      actor,
      action: 'clinic.configured',
      resource: { type: 'clinic_settings', id: String(saved.id) },
    });
    return saved;
  });
}

/** Creates or updates a consultation type, matched by name. */
export async function saveConsultationType(
  actor: Actor,
  input: SaveConsultationTypeInput,
): Promise<ConsultationType> {
  const data = SaveConsultationTypeSchema.parse(input);
  return withTransaction(async () => {
    const saved = await repo.upsertConsultationTypeByName(data);
    await record({
      actor,
      action: 'consultation_type.saved',
      resource: { type: 'consultation_type', id: saved.id },
      metadata: { feePesewas: saved.feePesewas, isActive: saved.isActive },
    });
    return saved;
  });
}

export async function listActiveConsultationTypes(): Promise<ConsultationType[]> {
  return repo.findActiveConsultationTypes();
}

export async function getConsultationType(id: string): Promise<ConsultationType | null> {
  return repo.findConsultationType(id);
}
