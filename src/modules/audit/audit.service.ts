import { actorUserId, type Actor, type RequestContext } from '../../platform/actor.js';
import { AppError } from '../../platform/errors.js';
import { SENSITIVE_KEYS } from '../../platform/logger.js';
import * as repo from './audit.repo.js';

/**
 * Audit module: public interface (spec 000 §3.5).
 *
 * Every read or write of clinical data, and every security-relevant action, records an entry.
 * Call `record` inside the same transaction as the action it describes, so an action and its
 * audit entry commit or roll back together.
 */

/**
 * The closed list of audit actions. Typos fail the type check.
 * Naming: <resource>.<verb in past tense>. Extend as features add actions.
 */
export const AUDIT_ACTIONS = [
  'clinic.configured',
  'consultation_type.saved',
  'auth.login_succeeded',
  'auth.login_failed',
  'auth.logged_out',
  'auth.account_locked',
  'auth.password_set',
  'auth.code_sent',
  'auth.email_verified',
  'staff.created',
  'staff.invite_resent',
  'patient.registered',
  'patient.registration_rejected',
  'patient.viewed',
  'patient.ghana_card_revealed',
  'availability.updated',
  'availability.exception_added',
  'availability.exception_removed',
  'appointment.booked',
  'intake.created',
  'appointment.confirmed',
  'appointment.expired',
  'payment.initialized',
  'payment.succeeded',
  'payment.amount_mismatch',
  'payment.late_payment_unresolved',
  'payment.webhook_received',
  'payment.webhook_rejected',
  'video_meeting.created',
  'video_meeting.failed',
] as const;

export type AuditAction = (typeof AUDIT_ACTIONS)[number];

/** Context for an entry. IDs, counts, flags and codes only: never PHI. */
export type AuditMetadata = Record<string, string | number | boolean | null>;

export interface AuditEntry {
  actor: Actor;
  action: AuditAction;
  resource: { type: string; id: string };
  metadata?: AuditMetadata;
  context?: RequestContext;
}

const SENSITIVE = new Set<string>(SENSITIVE_KEYS.map((k) => k.toLowerCase()));

/** Rejects metadata keys that look like PHI or secrets. A programming error, so it throws loudly. */
function assertSafeMetadata(metadata: AuditMetadata | undefined): void {
  if (!metadata) return;
  for (const key of Object.keys(metadata)) {
    if (SENSITIVE.has(key.toLowerCase())) {
      throw new AppError(
        'audit_metadata_rejected',
        `Audit metadata key "${key}" is not allowed (possible PHI or secret)`,
        500,
      );
    }
  }
}

export async function record(entry: AuditEntry): Promise<void> {
  assertSafeMetadata(entry.metadata);

  const metadata: AuditMetadata | undefined =
    entry.actor.type === 'SYSTEM' && entry.actor.job
      ? { ...entry.metadata, job: entry.actor.job }
      : entry.metadata;

  await repo.insert({
    actorType: entry.actor.type,
    actorId: actorUserId(entry.actor),
    action: entry.action,
    resourceType: entry.resource.type,
    resourceId: entry.resource.id,
    ip: entry.context?.ip ?? null,
    userAgent: entry.context?.userAgent ?? null,
    metadata: metadata ?? null,
  });
}
