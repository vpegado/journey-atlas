// This repository's guards and side effects, for J-014 to J-017. Journey files refer to them by
// name; validation fails on a name that is missing here. Guards are pure functions of the context.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { getPath } from '@journey-atlas/engine';
import type { Guard, JsonObject, Provider, Service } from '@journey-atlas/engine';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// Above this many kronor a month, the simulated screening asks for a person to look.
const KYC_REVIEW_MONTHLY = 250_000;

const filled = (ctx: JsonObject, path: string) => {
  const value = getPath(ctx, path);
  return typeof value === 'string' && value.trim() !== '';
};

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
  bankidComplete: (ctx) => getPath(ctx, 'bankid.status') === 'complete',
  bankidFailed: (ctx) => getPath(ctx, 'bankid.status') === 'failed',
  customerIsComplete: (ctx) =>
    ['occupation', 'address', 'postalCode', 'city', 'taxCountry'].every((k) => filled(ctx, `customer.${k}`)),
  usageIsComplete: (ctx) => {
    const monthly = getPath(ctx, 'customer.monthlyIncoming');
    return filled(ctx, 'customer.purpose') && filled(ctx, 'customer.sourceOfFunds') && typeof monthly === 'number' && monthly >= 0;
  },
  pepRoleGiven: (ctx) => filled(ctx, 'customer.pepRole'),
  screeningCleared: (ctx) => getPath(ctx, 'screening.status') === 'cleared',
  screeningNeedsReview: (ctx) => getPath(ctx, 'screening.status') === 'review',
  explanationIsComplete: (ctx) => filled(ctx, 'explanation.origin') && filled(ctx, 'explanation.details'),
};

// The simulated BankID service. See "Guards and side effects for J-015" in engines/README.md.
const BANKID_KEY = 'journey-atlas-bankid-simulator';
// The "slow" scenario's second poll takes this long, which is longer than any timeout the tests set.
const BANKID_SLOW_MS = 60_000;
const BANKID_FAILURES = ['userCancel', 'expiredTransaction', 'startFailed', 'certificateErr'];
const hmac = (key: string, text: string) => createHmac('sha256', key).update(text).digest('hex');

function bankidQr(orderRef: string, qrStartToken: string, polls: number): string {
  const time = String(polls * 2);
  return `bankid.${qrStartToken}.${time}.${hmac(hmac(BANKID_KEY, orderRef), time)}`;
}

// Resolves after ms, or rejects when the signal aborts first.
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener('abort', () => { clearTimeout(timer); reject(signal.reason); }, { once: true });
  });
}

async function bankidCollect(ctx: JsonObject, signal: AbortSignal): Promise<JsonObject> {
  const orderRef = String(getPath(ctx, 'bankid.orderRef') ?? '');
  const qrStartToken = String(getPath(ctx, 'bankid.qrStartToken') ?? '');
  const polls = Number(getPath(ctx, 'bankid.polls') ?? 0) + 1;
  const scenario = String(getPath(ctx, 'bankid.scenario') ?? 'complete');
  const qr = bankidQr(orderRef, qrStartToken, polls);
  if (polls === 1) return { bankid: { polls, status: 'pending', hintCode: 'outstandingTransaction', qr } };
  if (scenario === 'error') throw new ServiceError('the BankID service did not answer');
  if (scenario === 'slow') await sleep(BANKID_SLOW_MS, signal);
  if (BANKID_FAILURES.includes(scenario)) return { bankid: { polls, status: 'failed', hintCode: scenario, qr: null } };
  if (polls === 2) return { bankid: { polls, status: 'pending', hintCode: 'userSign', qr } };
  return {
    bankid: { polls, status: 'complete', hintCode: null, qr: null },
    identity: { personalNumber: '190001010000', name: 'Test Testsson', givenName: 'Test', surname: 'Testsson' },
  };
}

export class ServiceError extends Error {}

export const services: Record<string, Service> = {
  // Stand-in for the invoicing service.
  'invoices.send': async (ctx: JsonObject) => {
    const email = String(getPath(ctx, 'client.email') ?? '');
    if (email.endsWith('@fail.example')) throw new ServiceError('invoicing service rejected the invoice');
    return { invoice: { status: 'sent' } };
  },
  'bankid.auth': async () => {
    const orderRef = randomUUID();
    const qrStartToken = randomUUID();
    return {
      bankid: { orderRef, qrStartToken, polls: 0, status: 'pending', hintCode: 'outstandingTransaction', qr: bankidQr(orderRef, qrStartToken, 0) },
      identity: null,
    };
  },
  'bankid.collect': bankidCollect,
  'bankid.cancel': async () => ({ bankid: { status: 'cancelled', hintCode: null, qr: null } }),
  // The simulated screening and case services, for J-016 and J-017. See "Guards and side effects for
  // J-016 and J-017" in engines/README.md.
  'kyc.screen': async (ctx: JsonObject) => {
    const scenario = String(getPath(ctx, 'screening.scenario') ?? 'auto');
    if (scenario === 'error') throw new ServiceError('the screening service did not answer');
    if (scenario === 'match') return { screening: { status: 'match' } };
    const monthly = Number(getPath(ctx, 'customer.monthlyIncoming') ?? 0);
    const review = filled(ctx, 'customer.pepRole') || monthly > KYC_REVIEW_MONTHLY;
    return { screening: { status: review ? 'review' : 'cleared' } };
  },
  'aml.submit': async (ctx: JsonObject) => {
    if (getPath(ctx, 'amlCase.scenario') === 'error') throw new ServiceError('the case service did not answer');
    return { amlCase: { status: 'submitted', caseId: `AML-${randomBytes(4).toString('hex').toUpperCase()}` } };
  },
  'aml.report': async () => ({ amlCase: { status: 'reported' } }),
};

// Context data providers for the conformance suite's J-902. See "Providers for J-902" in engines/README.md.
export const providers: Record<string, Provider> = {
  'conformance.count': async (ctx) => {
    if (ctx.mode === 'fail-start') throw new ServiceError('the count failed');
    return { loaded: { count: Number(getPath(ctx, 'loaded.count') ?? 0) + 1 } };
  },
  'conformance.check': async (ctx) => {
    if (ctx.mode === 'fail') throw new ServiceError('the check failed');
    return { loaded: { checked: true } };
  },
};
