/**
 * Message templates, in code (domain-model.md §2.13). Plain text for now.
 *
 * Each template lists its `secretParams`: they are rendered into the message but never written
 * to notification_log. Never pass PHI as a parameter (CLAUDE.md).
 */
export interface TemplateContext {
  clinicName: string;
}

interface Template<P extends Record<string, string | number>> {
  channel: 'EMAIL' | 'SMS';
  secretParams: readonly (keyof P)[];
  render(params: P, ctx: TemplateContext): { subject: string; text: string };
}

function define<P extends Record<string, string | number>>(t: Template<P>): Template<P> {
  return t;
}

export const templates = {
  staff_invite: define<{ link: string; expiresInHours: number }>({
    channel: 'EMAIL',
    secretParams: ['link'],
    render: ({ link, expiresInHours }, { clinicName }) => ({
      subject: `You've been invited to ${clinicName}`,
      text: [
        `You've been given a staff account at ${clinicName}.`,
        '',
        'Set your password to get started:',
        link,
        '',
        `This link works once and expires in ${String(expiresInHours)} hours.`,
        "If you weren't expecting this, you can ignore this email.",
      ].join('\n'),
    }),
  }),
  account_locked: define<{ minutes: number }>({
    channel: 'EMAIL',
    secretParams: [],
    render: ({ minutes }, { clinicName }) => ({
      subject: `Your ${clinicName} account was locked`,
      text: [
        `Someone entered the wrong password for your ${clinicName} staff account several times,`,
        `so we've locked it for ${String(minutes)} minutes.`,
        '',
        "If this was you, wait and try again. If it wasn't, tell the clinic administrator.",
      ].join('\n'),
    }),
  }),
  login_code: define<{ code: string; minutes: number }>({
    channel: 'SMS',
    secretParams: ['code'],
    render: ({ code, minutes }, { clinicName }) => ({
      subject: '',
      // Code first, so it shows in the notification preview. Never asks the patient to share it.
      text: `${code} is your ${clinicName} sign-in code. It expires in ${String(minutes)} minutes. Don't share it with anyone.`,
    }),
  }),
  email_code: define<{ code: string; minutes: number }>({
    channel: 'EMAIL',
    secretParams: ['code'],
    render: ({ code, minutes }, { clinicName }) => ({
      subject: `${code} is your ${clinicName} verification code`,
      text: [
        `Enter this code to confirm your email address with ${clinicName}:`,
        '',
        code,
        '',
        `It expires in ${String(minutes)} minutes. If you didn't ask for it, ignore this email.`,
      ].join('\n'),
    }),
  }),
} as const;

export type TemplateKey = keyof typeof templates;
export type TemplateParams<K extends TemplateKey> = Parameters<(typeof templates)[K]['render']>[0];
