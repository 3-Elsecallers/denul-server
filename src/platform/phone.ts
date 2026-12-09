import { z } from './zod.js';

/**
 * Phone numbers are stored in E.164 (domain-model.md §1), normalized on input. People in Ghana
 * usually type the local form, so these are accepted and converted:
 *   "024 400 0111", "0244000111", "+233 24 400 0111", "233244000111", "00233244000111"
 * → "+233244000111". Other countries must be given in international form ("+…").
 */
export function normalizePhone(input: string): string {
  const compact = input.replace(/[\s\-().]/g, '');
  if (/^0\d{9}$/.test(compact)) return `+233${compact.slice(1)}`;
  if (/^233\d{9}$/.test(compact)) return `+${compact}`;
  if (/^00\d+$/.test(compact)) return `+${compact.slice(2)}`;
  return compact;
}

export const PhoneSchema = z
  .string()
  .transform(normalizePhone)
  .pipe(
    z
      .string()
      .regex(/^\+[1-9]\d{7,14}$/, 'enter a phone number like 024 400 0111 or +233 24 400 0111'),
  )
  .openapi({ example: '+233244000111', description: 'Local Ghana or international format' });
