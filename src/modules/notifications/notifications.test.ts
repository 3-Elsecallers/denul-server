import { GenericContainer, Wait, type StartedTestContainer } from 'testcontainers';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { configureTestClinic } from '../../../test/helpers/auth.js';
import { ownerClient } from '../../../test/helpers/db.js';
import { getConfig } from '../../platform/config.js';
import { mailpitSmsSender, memorySenders, smtpEmailSender, type MemoryOutbox } from './adapters.js';
import { deliver, memoryOutbox } from './notifications.service.js';

beforeEach(async () => {
  await configureTestClinic();
  const outbox = memoryOutbox();
  outbox.emails.length = 0;
  outbox.failNext = 0;
});

describe('deliver', () => {
  it('renders with the clinic name, sends, and logs without secret parameters', async () => {
    await deliver({
      template: 'staff_invite',
      params: { link: 'https://clinic.test/staff/set-password#token=SECRET', expiresInHours: 48 },
      to: 'ama@clinic.test',
      userId: null,
    });
    const [email] = memoryOutbox().emails;
    expect(email?.subject).toBe("You've been invited to Test Clinic");
    expect(email?.text).toContain('#token=SECRET');

    const { rows } = await (await ownerClient()).query('SELECT * FROM notification_log');
    expect(JSON.stringify(rows)).not.toContain('SECRET');
    expect(JSON.stringify(rows)).not.toContain('ama@clinic.test');
  });

  it('logs FAILED and rethrows, so the calling job retries', async () => {
    memoryOutbox().failNext = 1;
    await expect(
      deliver({
        template: 'account_locked',
        params: { minutes: 15 },
        to: 'x@clinic.test',
        userId: null,
      }),
    ).rejects.toThrow('simulated delivery failure');
    const { rows } = await (
      await ownerClient()
    ).query<{ status: string; error: string }>('SELECT status, error FROM notification_log');
    expect(rows).toEqual([{ status: 'FAILED', error: 'simulated delivery failure' }]);
  });
});

describe('Mailpit SMS adapter', () => {
  it('delivers an SMS as an email titled "SMS → <number>"', async () => {
    const outbox: MemoryOutbox = { emails: [], sms: [], failNext: 0 };
    const sms = mailpitSmsSender(memorySenders(outbox).email);
    await sms.send({ to: '+233244000111', text: 'Your code is 123456' });
    expect(outbox.emails).toEqual([
      {
        to: 'sms-233244000111@sms.mailpit.invalid',
        subject: 'SMS → +233244000111',
        text: 'Your code is 123456',
      },
    ]);
  });
});

describe('SMTP adapter against a real Mailpit', () => {
  let mailpit: StartedTestContainer;

  beforeAll(async () => {
    mailpit = await new GenericContainer('axllent/mailpit:v1.34.1')
      .withExposedPorts(1025, 8025)
      .withWaitStrategy(Wait.forHttp('/livez', 8025))
      .start();
  });
  afterAll(async () => {
    await mailpit.stop();
  });

  it('sends a message Mailpit receives', async () => {
    const sender = smtpEmailSender({
      ...getConfig(),
      SMTP_HOST: mailpit.getHost(),
      SMTP_PORT: mailpit.getMappedPort(1025),
      MAIL_FROM: 'Test Clinic <no-reply@clinic.test>',
    });
    const result = await sender.send({
      to: 'kofi@clinic.test',
      subject: 'Hello',
      text: 'Body text',
    });
    expect(result.providerMessageId).toBeTruthy();

    const api = `http://${mailpit.getHost()}:${String(mailpit.getMappedPort(8025))}/api/v1/messages`;
    const list = (await (await fetch(api)).json()) as {
      messages: { Subject: string; To: { Address: string }[]; From: { Address: string } }[];
    };
    expect(list.messages).toHaveLength(1);
    expect(list.messages[0]?.Subject).toBe('Hello');
    expect(list.messages[0]?.To[0]?.Address).toBe('kofi@clinic.test');
    expect(list.messages[0]?.From.Address).toBe('no-reply@clinic.test');
  });
});
