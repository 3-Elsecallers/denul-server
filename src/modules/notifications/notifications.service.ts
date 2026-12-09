import { getConfig } from '../../platform/config.js';
import { getSettings } from '../clinic-config/clinic-config.service.js';
import {
  mailpitSmsSender,
  memorySenders,
  smtpEmailSender,
  type EmailSender,
  type MemoryOutbox,
  type SmsSender,
} from './adapters.js';
import * as repo from './notifications.repo.js';
import { templates, type TemplateKey, type TemplateParams } from './templates.js';

/**
 * Notifications module: public interface. A leaf module: it renders a template, sends it now,
 * and logs the attempt. Callers pass the recipient's address; modules that want queued sending
 * do it in their own jobs (passing IDs, loading addresses at send time), so no address or
 * secret ever sits in job data.
 */

export type { TemplateKey } from './templates.js';
export type { MemoryOutbox } from './adapters.js';

let senders: { email: EmailSender; sms: SmsSender; outbox?: MemoryOutbox } | undefined;

function getSenders(): NonNullable<typeof senders> {
  if (senders) return senders;
  const config = getConfig();
  const outbox: MemoryOutbox = { emails: [], sms: [], failNext: 0 };
  const memory = memorySenders(outbox);
  const email = config.EMAIL_TRANSPORT === 'smtp' ? smtpEmailSender(config) : memory.email;
  const sms = config.SMS_TRANSPORT === 'mailpit' ? mailpitSmsSender(email) : memory.sms;
  senders = {
    email,
    sms,
    ...(config.EMAIL_TRANSPORT === 'memory' || config.SMS_TRANSPORT === 'memory' ? { outbox } : {}),
  };
  return senders;
}

/** Tests only: messages captured by the memory transport. Throws for real transports. */
export function memoryOutbox(): MemoryOutbox {
  const { outbox } = getSenders();
  if (!outbox) throw new Error('memoryOutbox() needs EMAIL_TRANSPORT or SMS_TRANSPORT=memory');
  return outbox;
}

export interface Delivery<K extends TemplateKey> {
  template: K;
  params: TemplateParams<K>;
  /** Email address or E.164 phone, depending on the template's channel. Not logged. */
  to: string;
  /** Whose notification this is, for the log. */
  userId: string | null;
}

/**
 * Sends now and logs the attempt. Throws if sending fails (after logging FAILED), so a job
 * that calls this is retried.
 */
export async function deliver<K extends TemplateKey>(delivery: Delivery<K>): Promise<void> {
  const template = templates[delivery.template];
  const { clinicName } = await getSettings();
  const message = (
    template.render as (
      p: TemplateParams<K>,
      c: { clinicName: string },
    ) => {
      subject: string;
      text: string;
    }
  )(delivery.params, { clinicName });

  const secret = new Set<string>(template.secretParams as readonly string[]);
  const loggedParams = Object.fromEntries(
    Object.entries(delivery.params).filter(([key]) => !secret.has(key)),
  );

  const { email, sms } = getSenders();
  try {
    const result =
      template.channel === 'EMAIL'
        ? await email.send({ to: delivery.to, subject: message.subject, text: message.text })
        : await sms.send({ to: delivery.to, text: message.text });
    await repo.insertLog({
      userId: delivery.userId,
      channel: template.channel,
      templateKey: delivery.template,
      params: loggedParams,
      status: 'SENT',
      providerMessageId: result.providerMessageId,
      error: null,
      sentAt: new Date(),
    });
  } catch (err) {
    await repo.insertLog({
      userId: delivery.userId,
      channel: template.channel,
      templateKey: delivery.template,
      params: loggedParams,
      status: 'FAILED',
      providerMessageId: null,
      error: err instanceof Error ? err.message.slice(0, 200) : 'unknown error',
      sentAt: null,
    });
    throw err;
  }
}
