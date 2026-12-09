import nodemailer from 'nodemailer';
import type { Config } from '../../platform/config.js';

/**
 * Ports and adapters for sending (spec 000 §3.9). Chosen from config, never by callers:
 *   EMAIL_TRANSPORT=smtp    SMTP (Mailpit locally, the clinic's mail server in production)
 *   SMS_TRANSPORT=mailpit   SMS delivered as an email titled "SMS → +233…" (no provider yet)
 *   *_TRANSPORT=memory      kept in memory, for tests
 */

export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface SmsMessage {
  to: string;
  text: string;
}

export interface EmailSender {
  send(message: EmailMessage): Promise<{ providerMessageId: string | null }>;
}

export interface SmsSender {
  send(message: SmsMessage): Promise<{ providerMessageId: string | null }>;
}

export function smtpEmailSender(config: Config): EmailSender {
  const transport = nodemailer.createTransport({
    host: config.SMTP_HOST,
    port: config.SMTP_PORT,
    secure: config.SMTP_SECURE,
    ...(config.SMTP_USER
      ? { auth: { user: config.SMTP_USER, pass: config.SMTP_PASSWORD ?? '' } }
      : {}),
  });
  return {
    async send(message) {
      const info = await transport.sendMail({ from: config.MAIL_FROM, ...message });
      return { providerMessageId: info.messageId };
    },
  };
}

/** Until an SMS provider is chosen: each SMS becomes an email in Mailpit. */
export function mailpitSmsSender(email: EmailSender): SmsSender {
  return {
    async send(message) {
      const digits = message.to.replace(/\D/g, '');
      return email.send({
        to: `sms-${digits}@sms.mailpit.invalid`,
        subject: `SMS → ${message.to}`,
        text: message.text,
      });
    },
  };
}

export interface MemoryOutbox {
  emails: EmailMessage[];
  sms: SmsMessage[];
  /** Make the next sends fail (tests of failure handling). */
  failNext: number;
}

export function memorySenders(outbox: MemoryOutbox): { email: EmailSender; sms: SmsSender } {
  const maybeFail = () => {
    if (outbox.failNext > 0) {
      outbox.failNext -= 1;
      throw new Error('simulated delivery failure');
    }
  };
  return {
    email: {
      send(message) {
        maybeFail();
        outbox.emails.push(message);
        return Promise.resolve({ providerMessageId: `memory-${String(outbox.emails.length)}` });
      },
    },
    sms: {
      send(message) {
        maybeFail();
        outbox.sms.push(message);
        return Promise.resolve({ providerMessageId: `memory-${String(outbox.sms.length)}` });
      },
    },
  };
}
