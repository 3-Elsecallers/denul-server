import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { asAppRole, ownerClient } from '../../../test/helpers/db.js';
import { record } from './audit.service.js';

interface AuditRowDb {
  actor_type: string;
  actor_id: string | null;
  action: string;
  resource_type: string;
  resource_id: string;
  ip: string | null;
  metadata: Record<string, unknown> | null;
}

async function rows(): Promise<AuditRowDb[]> {
  const client = await ownerClient();
  return (await client.query<AuditRowDb>('SELECT * FROM audit_log ORDER BY at')).rows;
}

describe('audit.record', () => {
  it('stores who did what to which resource', async () => {
    const userId = randomUUID();
    const patientId = randomUUID();

    await record({
      actor: { type: 'DOCTOR', userId, roles: ['DOCTOR'] },
      action: 'patient.viewed',
      resource: { type: 'patient', id: patientId },
      metadata: { appointmentId: 'abc', reason: 'consultation' },
      context: { ip: '10.0.0.7', userAgent: 'test' },
    });

    const [row] = await rows();
    expect(row).toMatchObject({
      actor_type: 'DOCTOR',
      actor_id: userId,
      action: 'patient.viewed',
      resource_type: 'patient',
      resource_id: patientId,
      ip: '10.0.0.7',
      metadata: { appointmentId: 'abc', reason: 'consultation' },
    });
  });

  it('records system jobs with no user, and the job name in metadata', async () => {
    await record({
      actor: { type: 'SYSTEM', job: 'appointment.expireHold' },
      action: 'appointment.expired',
      resource: { type: 'appointment', id: randomUUID() },
    });
    const [row] = await rows();
    expect(row?.actor_type).toBe('SYSTEM');
    expect(row?.actor_id).toBeNull();
    expect(row?.metadata).toEqual({ job: 'appointment.expireHold' });
  });

  it('rejects metadata keys that look like PHI or secrets, and writes nothing', async () => {
    await expect(
      record({
        actor: { type: 'ADMIN', userId: randomUUID(), roles: ['ADMIN'] },
        action: 'patient.viewed',
        resource: { type: 'patient', id: randomUUID() },
        metadata: { phone: '+233201234567' },
      }),
    ).rejects.toMatchObject({ code: 'audit_metadata_rejected' });

    expect(await rows()).toHaveLength(0);
  });
});

describe('audit_log is append-only for the application role', () => {
  async function seedOneRow(): Promise<string> {
    await record({
      actor: { type: 'PUBLIC' },
      action: 'auth.login_failed',
      resource: { type: 'user', id: randomUUID() },
    });
    const client = await ownerClient();
    const { rows: r } = await client.query<{ id: string }>('SELECT id FROM audit_log');
    return r[0]!.id;
  }

  it('can read', async () => {
    await seedOneRow();
    const result = await asAppRole('SELECT count(*)::int AS n FROM audit_log');
    expect(result.rows[0]).toEqual({ n: 1 });
  });

  it.each([
    ['UPDATE', "UPDATE audit_log SET action = 'tampered' WHERE id = $1"],
    ['DELETE', 'DELETE FROM audit_log WHERE id = $1'],
  ])('cannot %s', async (_name, sql) => {
    const id = await seedOneRow();
    await expect(asAppRole(sql, [id])).rejects.toMatchObject({ code: '42501' }); // insufficient_privilege
    expect(await rows()).toHaveLength(1);
  });

  it('cannot TRUNCATE', async () => {
    await seedOneRow();
    await expect(asAppRole('TRUNCATE audit_log')).rejects.toMatchObject({ code: '42501' });
    expect(await rows()).toHaveLength(1);
  });
});
