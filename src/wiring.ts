import { registerPaymentHandlers } from './modules/scheduling/scheduling.service.js';

/**
 * Connects modules that react to each other without importing each other (e.g. payments
 * calls scheduling when an appointment is paid). Called once by both the API and the worker.
 */
export function wireModules(): void {
  registerPaymentHandlers();
}
