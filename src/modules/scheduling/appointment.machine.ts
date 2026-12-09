import { defineStateMachine } from '../../platform/state-machine.js';

/**
 * Appointment lifecycle (domain-model.md §4.1). Only the transitions built so far are listed;
 * each feature adds its own. IDs match the domain model so code and docs can be grepped.
 */
export const APPOINTMENT_STATUSES = [
  'pending_payment',
  'confirmed',
  'in_progress',
  'completed',
  'expired',
  'cancelled_by_patient',
  'cancelled_by_clinic',
  'patient_no_show',
  'no_show_disputed',
  'doctor_no_show_reported',
  'doctor_no_show',
  'reschedule_proposed',
] as const;

export type AppointmentStatus = (typeof APPOINTMENT_STATUSES)[number];

export const appointmentMachine = defineStateMachine({
  entity: 'appointment',
  statuses: APPOINTMENT_STATUSES,
  transitions: {
    A1_book: { from: null, to: 'pending_payment' },
    A2_confirm: { from: 'pending_payment', to: 'confirmed' },
    A3_expire: { from: 'pending_payment', to: 'expired' },
  },
});

export type AppointmentTransition = keyof typeof appointmentMachine.transitions;
