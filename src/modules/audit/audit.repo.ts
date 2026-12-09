import { db } from '../../platform/db.js';
import type { AuditActorType, Prisma } from '../../generated/prisma/client.js';

export interface AuditRow {
  actorType: AuditActorType;
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string;
  ip: string | null;
  userAgent: string | null;
  metadata: Prisma.InputJsonObject | null;
}

/** Insert only. The database role cannot update or delete audit rows (append-only). */
export async function insert(row: AuditRow): Promise<void> {
  await db().auditLog.create({
    data: {
      actorType: row.actorType,
      actorId: row.actorId,
      action: row.action,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      ip: row.ip,
      userAgent: row.userAgent,
      ...(row.metadata ? { metadata: row.metadata } : {}),
    },
  });
}
