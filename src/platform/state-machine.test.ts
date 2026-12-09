import { describe, expect, it } from 'vitest';
import { defineStateMachine, IllegalTransitionError } from './state-machine.js';

// A slice of the appointment machine (domain-model.md §4.1) as a realistic fixture.
const machine = defineStateMachine({
  entity: 'appointment',
  statuses: ['pending_payment', 'confirmed', 'expired', 'cancelled_by_patient'] as const,
  transitions: {
    A1_book: { from: null, to: 'pending_payment' },
    A2_confirm: { from: 'pending_payment', to: 'confirmed' },
    A3_expire: { from: 'pending_payment', to: 'expired' },
    A5_cancelByPatient: { from: ['confirmed'], to: 'cancelled_by_patient' },
  },
});

describe('defineStateMachine', () => {
  it('returns the target status for an allowed transition', () => {
    expect(machine.next(null, 'A1_book')).toBe('pending_payment');
    expect(machine.next('pending_payment', 'A2_confirm')).toBe('confirmed');
    expect(machine.next('confirmed', 'A5_cancelByPatient')).toBe('cancelled_by_patient');
  });

  it('rejects a transition from the wrong status with a 409 IllegalTransitionError', () => {
    let error: unknown;
    try {
      machine.next('confirmed', 'A2_confirm');
    } catch (e) {
      error = e;
    }
    expect(error).toBeInstanceOf(IllegalTransitionError);
    expect(error).toMatchObject({
      status: 409,
      code: 'illegal_transition',
      entity: 'appointment',
      transition: 'A2_confirm',
      fromStatus: 'confirmed',
    });
  });

  it('lists the transitions allowed from a status', () => {
    expect(machine.allowedFrom('pending_payment')).toEqual(['A2_confirm', 'A3_expire']);
    expect(machine.allowedFrom('expired')).toEqual([]);
    expect(machine.allowedFrom(null)).toEqual(['A1_book']);
  });

  it('enumerates every illegal pair, and each one is rejected', () => {
    const pairs = machine.illegalPairs();
    // 5 "from" values (null + 4 statuses) × 4 transitions = 20, of which 4 are legal.
    expect(pairs).toHaveLength(16);
    for (const { from, transition } of pairs) {
      expect(() => machine.next(from, transition)).toThrow(IllegalTransitionError);
    }
  });

  it('refuses a definition that uses an unknown status', () => {
    expect(() =>
      defineStateMachine({
        entity: 'order',
        statuses: ['open'] as const,
        // @ts-expect-error — 'closd' is not a declared status (caught by types and at runtime)
        transitions: { close: { from: 'open', to: 'closd' } },
      }),
    ).toThrow(/unknown status "closd"/);
  });
});
