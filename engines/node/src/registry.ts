// Named guards and side effects. Journey files refer to these by name; validation fails on a name
// that is missing here. Guards are pure functions of the context.
import type { Guard, JsonObject, Service } from './types.ts';
import { getPath } from './util.ts';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

export const guards: Record<string, Guard> = {
  clientIsValid: (ctx) => {
    const name = getPath(ctx, 'client.name');
    const email = getPath(ctx, 'client.email');
    return typeof name === 'string' && name.trim() !== '' && typeof email === 'string' && EMAIL.test(email);
  },
  invoiceHasLines: (ctx) => {
    const lines = getPath(ctx, 'invoice.lines');
    return Array.isArray(lines) && lines.length > 0;
  },
  invoiceIsComplete: (ctx) => {
    const amount = getPath(ctx, 'invoice.amount');
    const due = getPath(ctx, 'invoice.dueDate');
    return typeof amount === 'number' && amount > 0 && typeof due === 'string' && due !== '';
  },
};

export class ServiceError extends Error {}

export const services: Record<string, Service> = {
  // Stand-in for the invoicing service.
  'invoices.send': async (ctx: JsonObject) => {
    const email = String(getPath(ctx, 'client.email') ?? '');
    if (email.endsWith('@fail.example')) throw new ServiceError('invoicing service rejected the invoice');
    return { invoice: { status: 'sent' } };
  },
};
