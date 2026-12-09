/**
 * Who is performing an action. Set on each request by the auth middleware (M6), and passed
 * explicitly into every service call so services never read HTTP state.
 * Actor types match domain-model.md §1.
 */
export type StaffActorType = 'ADMIN' | 'DOCTOR' | 'PHARMACIST' | 'RIDER';

export type Actor =
  | { type: 'PATIENT'; userId: string }
  | { type: StaffActorType; userId: string }
  | { type: 'SYSTEM'; job?: string }
  | { type: 'PUBLIC' };

/** Request context recorded alongside an action (for audit), never business input. */
export interface RequestContext {
  ip?: string;
  userAgent?: string;
}

export function actorUserId(actor: Actor): string | null {
  return 'userId' in actor ? actor.userId : null;
}
