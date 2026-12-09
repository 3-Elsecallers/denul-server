import type { Actor, RequestContext } from '../../platform/actor.js';
import { record } from '../audit/audit.service.js';
import { IntakeInputSchema, type IntakeInput } from './consultations.contracts.js';
import * as repo from './consultations.repo.js';

/**
 * Consultations module: public interface. In the skeleton, only the intake 🩺 (domain-model.md
 * §2.7); encounters and clinical notes come later.
 */

export { IntakeInputSchema } from './consultations.contracts.js';
export type { IntakeInput } from './consultations.contracts.js';

/**
 * Records the intake for a new appointment. Call inside the booking transaction (A1), so the
 * appointment and its intake commit together. Audited (clinical data written).
 */
export async function createIntake(
  actor: Actor,
  appointmentId: string,
  input: IntakeInput,
  context: RequestContext = {},
): Promise<{ intakeId: string }> {
  const data = IntakeInputSchema.parse(input);
  const intake = await repo.insertIntake({ appointmentId, ...data });
  await record({
    actor,
    action: 'intake.created',
    resource: { type: 'intake', id: intake.id },
    metadata: { appointmentId },
    context,
  });
  return { intakeId: intake.id };
}
