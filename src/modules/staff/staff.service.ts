import type { Actor, RequestContext } from '../../platform/actor.js';
import { AppError } from '../../platform/errors.js';
import { withTransaction } from '../../platform/transaction.js';
import { record } from '../audit/audit.service.js';
import {
  createStaffAccount,
  getStaffAccounts,
  resendInvite,
  type StaffAccount,
} from '../identity/identity.service.js';
import {
  CreateStaffMemberSchema,
  type CreateStaffMemberInput,
  type StaffMember,
} from './staff.contracts.js';
import * as repo from './staff.repo.js';

/**
 * Staff module: public interface. Staff profiles (name, title, regulator registration).
 * Accounts and sign-in belong to identity; this module combines the two for admins.
 * Callers have already checked the ADMIN role (route access); services trust the actor given.
 */

export type { CreateStaffMemberInput, StaffMember } from './staff.contracts.js';

function toStaffMember(profile: repo.StaffProfile, account: StaffAccount): StaffMember {
  return {
    userId: profile.userId,
    fullName: profile.fullName,
    title: profile.title,
    specialty: profile.specialty,
    email: account.email,
    phone: account.phone,
    roles: account.roles,
    registrationBody: profile.registrationBody,
    registrationNumber: profile.registrationNumber,
    status: account.status,
  };
}

/** Creates the account, its profile and the invite email job, all in one transaction. */
export async function createStaffMember(
  actor: Actor,
  input: CreateStaffMemberInput,
  context: RequestContext = {},
): Promise<StaffMember> {
  const data = CreateStaffMemberSchema.parse(input);
  return withTransaction(async () => {
    const account = await createStaffAccount({
      email: data.email,
      phone: data.phone,
      roles: data.roles,
    });
    const profile = await repo.insertProfile({
      userId: account.userId,
      fullName: data.fullName,
      title: data.title,
      specialty: data.specialty,
      registrationBody: data.registrationBody,
      registrationNumber: data.registrationNumber,
    });
    await record({
      actor,
      action: 'staff.created',
      resource: { type: 'user', id: account.userId },
      metadata: { roles: account.roles.join(','), registrationBody: data.registrationBody },
      context,
    });
    return toStaffMember(profile, account);
  });
}

export async function listStaff(): Promise<StaffMember[]> {
  const profiles = await repo.findAllProfiles();
  const accounts = new Map(
    (await getStaffAccounts(profiles.map((p) => p.userId))).map((a) => [a.userId, a]),
  );
  return profiles.flatMap((profile) => {
    const account = accounts.get(profile.userId);
    return account ? [toStaffMember(profile, account)] : [];
  });
}

export async function resendStaffInvite(
  actor: Actor,
  userId: string,
  context: RequestContext = {},
): Promise<void> {
  if (!(await repo.findProfile(userId))) {
    throw new AppError('not_found', 'Staff member not found', 404);
  }
  await withTransaction(async () => {
    await resendInvite(userId);
    await record({
      actor,
      action: 'staff.invite_resent',
      resource: { type: 'user', id: userId },
      context,
    });
  });
}

export interface Doctor {
  userId: string;
  /** e.g. "Dr. Kofi Mensah". */
  displayName: string;
  specialty: string | null;
}

/** Doctors patients can book: signed up (password set) and not disabled. Public information. */
export async function listBookableDoctors(): Promise<Doctor[]> {
  return (await listStaff())
    .filter((m) => m.roles.includes('DOCTOR') && m.status === 'active')
    .map((m) => ({
      userId: m.userId,
      displayName: [m.title, m.fullName].filter(Boolean).join(' '),
      specialty: m.specialty,
    }));
}

export async function findBookableDoctor(userId: string): Promise<Doctor | null> {
  return (await listBookableDoctors()).find((d) => d.userId === userId) ?? null;
}

/** "Dr. Kofi Mensah", for messages; null if not a bookable doctor. */
export async function findBookableDoctorName(userId: string): Promise<string | null> {
  return (await findBookableDoctor(userId))?.displayName ?? null;
}
