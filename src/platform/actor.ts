/**
 * Who is performing an action. Set on each request by the session middleware
 * (platform/auth.ts), and passed explicitly into every service call so services never read
 * HTTP state. Actor types match domain-model.md §1.
 */
export const STAFF_ROLES = ['ADMIN', 'DOCTOR', 'PHARMACIST', 'RIDER'] as const;
export type StaffRole = (typeof STAFF_ROLES)[number];
export type Role = StaffRole | 'PATIENT';

/**
 * A staff member may hold several roles (e.g. pharmacist + rider). Authorization checks use
 * `roles`. `type` is the most senior role, used to label audit entries and event history.
 */
export interface StaffActor {
  type: StaffRole;
  userId: string;
  roles: readonly StaffRole[];
}

export type Actor =
  | { type: 'PATIENT'; userId: string }
  | StaffActor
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

/** Most senior first: ADMIN > DOCTOR > PHARMACIST > RIDER. */
export function primaryStaffRole(roles: readonly StaffRole[]): StaffRole {
  const role = STAFF_ROLES.find((r) => roles.includes(r));
  if (!role) throw new Error('A staff actor needs at least one staff role');
  return role;
}

export function hasRole(actor: Actor, role: Role): boolean {
  if (actor.type === 'PATIENT') return role === 'PATIENT';
  return 'roles' in actor && actor.roles.includes(role as StaffRole);
}
