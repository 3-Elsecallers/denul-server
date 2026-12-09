import type { Prisma } from '../../generated/prisma/client.js';
import { db } from '../../platform/db.js';

export async function insertLog(data: {
  userId: string | null;
  channel: 'SMS' | 'EMAIL';
  templateKey: string;
  params: Prisma.InputJsonObject;
  status: 'SENT' | 'FAILED';
  providerMessageId: string | null;
  error: string | null;
  sentAt: Date | null;
}): Promise<void> {
  await db().notificationLog.create({ data });
}
