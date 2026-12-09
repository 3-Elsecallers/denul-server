import type { Actor, RequestContext } from '../../platform/actor.js';
import { AppError } from '../../platform/errors.js';
import { ageOn, dateColumnToLocal, localDateOf, localToDateColumn } from '../../platform/time.js';
import { withTransaction } from '../../platform/transaction.js';
import { record } from '../audit/audit.service.js';
import { getSettings, type ClinicSettings } from '../clinic-config/clinic-config.service.js';
import { encryptGhanaCard, hashGhanaCard, maskGhanaCard } from './ghana-card.js';
import {
  MINIMUM_AGE,
  RegisterPatientSchema,
  type PatientProfile,
  type RegisterPatientInput,
} from './patients.contracts.js';
import * as repo from './patients.repo.js';

/**
 * Patients module: public interface. Patient profiles (🩺 date of birth, sex), the Ghana Card
 * (ADR-0017) and policy consents. The account itself (phone, email) belongs to identity.
 */

export type { PatientProfile, RegisterPatientInput } from './patients.contracts.js';

function requirePatient(actor: Actor): string {
  if (actor.type !== 'PATIENT') throw new AppError('forbidden', 'For patients only', 403);
  return actor.userId;
}

/** The consents a patient must hold: one per policy, at the clinic's current version. */
function currentConsents(settings: ClinicSettings) {
  return [
    { type: 'TERMS', version: settings.termsVersion },
    { type: 'PRIVACY', version: settings.privacyVersion },
    // Processing of health data is consented to under the privacy notice's version.
    { type: 'DATA_PROCESSING', version: settings.privacyVersion },
    { type: 'REFUND_POLICY', version: settings.refundPolicyVersion },
  ] as const satisfies { type: repo.ConsentType; version: string }[];
}

function assertAcceptedCurrent(
  accepted: RegisterPatientInput['acceptedPolicies'],
  settings: ClinicSettings,
) {
  if (
    accepted.termsVersion !== settings.termsVersion ||
    accepted.privacyVersion !== settings.privacyVersion ||
    accepted.refundPolicyVersion !== settings.refundPolicyVersion
  ) {
    throw new AppError(
      'policies_changed',
      "The clinic's policies have been updated. Please review and accept the current versions.",
      409,
    );
  }
}

async function policiesCurrent(patientId: string, settings: ClinicSettings): Promise<boolean> {
  const held = new Set((await repo.findConsents(patientId)).map((c) => `${c.type}@${c.version}`));
  return currentConsents(settings).every((c) => held.has(`${c.type}@${c.version}`));
}

function toProfile(patient: repo.Patient, current: boolean): PatientProfile {
  return {
    patientId: patient.id,
    fullName: patient.fullName,
    dateOfBirth: dateColumnToLocal(patient.dateOfBirth),
    sex: patient.sex,
    ghanaCardMasked: patient.ghanaCardMasked,
    ghanaPostGps: patient.ghanaPostGps,
    addressLandmark: patient.addressLandmark,
    city: patient.city,
    policiesCurrent: current,
  };
}

/**
 * Deliberately vague: a duplicate Ghana Card must not be confirmed to the caller (ADR-0017,
 * no enumeration). The clinic resolves genuine conflicts by hand.
 */
const registrationRefused = () =>
  new AppError(
    'registration_refused',
    "We couldn't complete your registration with these details. Please contact the clinic.",
    422,
  );

/**
 * Completes a signed-in patient's registration: profile, Ghana Card and consents, in one
 * transaction. Patients must be adults (decision of 2026-12-09; minors need a guardian flow).
 */
export async function registerPatient(
  actor: Actor,
  input: RegisterPatientInput,
  context: RequestContext = {},
): Promise<PatientProfile> {
  const userId = requirePatient(actor);
  const data = RegisterPatientSchema.parse(input);
  const settings = await getSettings();
  assertAcceptedCurrent(data.acceptedPolicies, settings);

  const today = localDateOf(new Date());
  if (data.dateOfBirth > today) {
    throw new AppError('invalid_date_of_birth', 'Date of birth is in the future', 400);
  }
  if (ageOn(data.dateOfBirth, today) < MINIMUM_AGE) {
    throw new AppError(
      'under_minimum_age',
      `You must be ${String(MINIMUM_AGE)} or older to register. A parent or guardian can contact the clinic.`,
      422,
    );
  }
  if (await repo.findByUserId(userId)) {
    throw new AppError('already_registered', 'You have already registered', 409);
  }

  const ghanaCardHash = hashGhanaCard(data.ghanaCard);
  const refuse = async () => {
    await record({
      actor,
      action: 'patient.registration_rejected',
      resource: { type: 'user', id: userId },
      metadata: { reason: 'duplicate_ghana_card' },
      context,
    });
    return registrationRefused();
  };
  if (await repo.existsWithGhanaCardHash(ghanaCardHash)) throw await refuse();

  try {
    return await withTransaction(async () => {
      const patient = await repo.insertPatient({
        userId,
        fullName: data.fullName,
        dateOfBirth: localToDateColumn(data.dateOfBirth),
        sex: data.sex,
        ghanaCardEncrypted: encryptGhanaCard(data.ghanaCard, userId),
        ghanaCardHash,
        ghanaCardMasked: maskGhanaCard(data.ghanaCard),
        ghanaPostGps: data.ghanaPostGps,
        addressLandmark: data.addressLandmark,
        city: data.city,
      });
      await repo.insertConsents(patient.id, currentConsents(settings), context.ip ?? null);
      await record({
        actor,
        action: 'patient.registered',
        resource: { type: 'patient', id: patient.id },
        context,
      });
      return toProfile(patient, true);
    });
  } catch (err) {
    // Lost a race with another registration of the same card (or the same account).
    if (repo.isUniqueViolation(err)) throw await refuse();
    throw err;
  }
}

/** The signed-in patient's own profile, or null if they haven't registered yet. Audited. */
export async function getOwnProfile(
  actor: Actor,
  context: RequestContext = {},
): Promise<PatientProfile | null> {
  const userId = requirePatient(actor);
  const patient = await repo.findByUserId(userId);
  if (!patient) return null;
  const current = await policiesCurrent(patient.id, await getSettings());
  await record({
    actor,
    action: 'patient.viewed',
    resource: { type: 'patient', id: patient.id },
    metadata: { self: true },
    context,
  });
  return toProfile(patient, current);
}

/** Accepts the clinic's current policy versions (after they change). */
export async function acceptCurrentPolicies(
  actor: Actor,
  accepted: RegisterPatientInput['acceptedPolicies'],
  context: RequestContext = {},
): Promise<void> {
  const userId = requirePatient(actor);
  const settings = await getSettings();
  assertAcceptedCurrent(accepted, settings);
  const patient = await repo.findByUserId(userId);
  if (!patient) throw new AppError('not_registered', 'Complete your registration first', 404);
  await repo.insertConsents(patient.id, currentConsents(settings), context.ip ?? null);
}

/** For booking (A1): the patient's ID and whether the current policies are accepted. */
export async function getBookingProfile(
  userId: string,
): Promise<{ patientId: string; policiesCurrent: boolean } | null> {
  const patient = await repo.findByUserId(userId);
  if (!patient) return null;
  return {
    patientId: patient.id,
    policiesCurrent: await policiesCurrent(patient.id, await getSettings()),
  };
}

/** The account (identity user ID) behind a patient, for notifications. */
export async function getPatientUserId(patientId: string): Promise<string | null> {
  return (await repo.findById(patientId))?.userId ?? null;
}
