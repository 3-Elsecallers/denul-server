import { randomInt } from 'node:crypto';

/**
 * The meeting provider port (spec 000 §3.9, ADR-0007). Only the fake exists in the skeleton
 * (Q3); the Google Calendar/Meet adapter follows once Workspace credentials exist.
 */
export interface MeetingProviderPort {
  readonly name: 'FAKE' | 'GOOGLE_MEET';
  /** `title` is non-clinical only, e.g. "Consultation — Dr. Kofi Mensah" (ADR-0007). */
  createMeeting(input: {
    title: string;
    startsAt: Date;
    endsAt: Date;
    attendeeEmails: string[];
  }): Promise<{ meetUrl: string; calendarEventId: string }>;
}

const letters = (n: number) =>
  Array.from({ length: n }, () => String.fromCharCode(97 + randomInt(26))).join('');

/** Returns Meet-shaped links that go nowhere. Tests can make the next calls fail. */
export interface FakeMeetingProvider extends MeetingProviderPort {
  failNext: number;
}

export function fakeMeetingProvider(): FakeMeetingProvider {
  const provider: FakeMeetingProvider = {
    name: 'FAKE',
    failNext: 0,
    createMeeting() {
      if (provider.failNext > 0) {
        provider.failNext -= 1;
        return Promise.reject(new Error('fake meeting provider: simulated failure'));
      }
      return Promise.resolve({
        meetUrl: `https://meet.google.com/${letters(3)}-${letters(4)}-${letters(3)}`,
        calendarEventId: `fake-${letters(12)}`,
      });
    },
  };
  return provider;
}

let current: MeetingProviderPort | undefined;

export function getMeetingProvider(): MeetingProviderPort {
  // MEETING_PROVIDER has one value for now ("fake", checked by config); Google Meet adds a
  // choice here.
  current ??= fakeMeetingProvider();
  return current;
}
