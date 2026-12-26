// This repository's guards and side effects, for J-014 to J-018. Journey files refer to them by
// name; validation fails on a name that is missing here. Guards only read the context, and the session.
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import { getPath } from '@journey-atlas/engine';
import type { Engine, Guard, JsonObject, Provider, Service } from '@journey-atlas/engine';

const EMAIL = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;
// Above this many kronor a month, the simulated screening asks for a person to look.
const KYC_REVIEW_MONTHLY = 250_000;

const filled = (ctx: JsonObject, path: string) => {
  const value = getPath(ctx, path);
  return typeof value === 'string' && value.trim() !== '';
};

export const guards: Record<string, Guard> = {
  // The conformance suite's J-910 and J-911. See "Guards and side effects for J-910" in engines/README.md.
  signedInRecently: (_ctx, session) => !!session?.signedInAt && Date.now() - session.signedInAt < 3000,
  signedInStrongly: (_ctx, session) => session?.level === 'strong',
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
  draftIsComplete: (ctx) => filled(ctx, 'mail.draft.to') && filled(ctx, 'mail.draft.subject'),
  folderIsSent: (ctx) => getPath(ctx, 'mail.folder') === 'sent',
  folderIsArchive: (ctx) => getPath(ctx, 'mail.folder') === 'archive',
  folderIsTrash: (ctx) => getPath(ctx, 'mail.folder') === 'trash',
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

// Who approves the order, by scenario, and the id their session signs in with: a real service would
// look up the customer the personal number belongs to.
const BANKID_PERSON = { user: 'test-testsson', identity: { personalNumber: '190001010000', name: 'Test Testsson', givenName: 'Test', surname: 'Testsson' } };
const BANKID_OTHER = { user: 'prov-provsson', identity: { personalNumber: '190001020000', name: 'Prov Provsson', givenName: 'Prov', surname: 'Provsson' } };

const bankidCollect: Service = async (ctx, signal, session): Promise<JsonObject> => {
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
  const { user, identity } = scenario === 'otherPerson' ? BANKID_OTHER : BANKID_PERSON;
  // A session keeps its user, so say so rather than fail without a reason.
  if (session?.user && session.user !== user) return { bankid: { polls, status: 'failed', hintCode: 'otherUser', qr: null } };
  session?.signIn({ user, level: 'bankid' });
  return { bankid: { polls, status: 'complete', hintCode: null, qr: null }, identity };
};

// The simulated mail service, for J-018. See "Guards and side effects for J-018" in engines/README.md.
// The mailbox lives in the instance's context, starting from this sample.
interface Message { id: string; folder: string; from: string; to: string; subject: string; date: string; unread: boolean; body: string }
const MAIL_FOLDERS = ['inbox', 'sent', 'archive', 'trash'];
const MAILBOX: Message[] = [
  {"id": "m-1", "folder": "inbox", "from": "Ada Lind", "to": "Kim Berg", "subject": "Lunch on Friday?", "date": "2026-12-14", "unread": true, "body": "Hi Kim,\n\nAre you free for lunch on Friday? The new place on the square has a vegetarian special.\n\nAda"},
  {"id": "m-2", "folder": "inbox", "from": "Northbank", "to": "Kim Berg", "subject": "Your December statement is ready", "date": "2026-12-12", "unread": true, "body": "Your statement for December is ready to read in the app.\n\nThis message was sent automatically."},
  {"id": "m-3", "folder": "inbox", "from": "Bo Ek", "to": "Kim Berg", "subject": "Invoice 2026-118 is paid", "date": "2026-12-10", "unread": false, "body": "Thanks, the payment arrived today.\n\nBest regards,\nBo"},
  {"id": "m-4", "folder": "inbox", "from": "Journey Atlas", "to": "Kim Berg", "subject": "Welcome to your mailbox", "date": "2026-12-01", "unread": false, "body": "Folders are beside your messages. Open a message to read it, then archive or delete it.\n\nThis is a sample mailbox: nothing in it is sent anywhere."},
  {"id": "m-5", "folder": "sent", "from": "Kim Berg", "to": "Ada Lind", "subject": "Project kick-off", "date": "2026-12-09", "unread": false, "body": "Hi Ada,\n\nThe kick-off is on Monday at 10. I have booked the big room.\n\nKim"},
  {"id": "m-6", "folder": "sent", "from": "Kim Berg", "to": "Bo Ek", "subject": "Quote for the website", "date": "2026-12-03", "unread": false, "body": "Hi Bo,\n\nHere is the quote we talked about. It is valid until the end of the month.\n\nKim"},
  {"id": "m-7", "folder": "archive", "from": "City Theatre", "to": "Kim Berg", "subject": "Your tickets for Saturday", "date": "2026-11-20", "unread": false, "body": "Thank you for your order. Your two tickets are attached.\n\nDoors open at 18:30."},
  {"id": "m-8", "folder": "archive", "from": "Parcel Service", "to": "Kim Berg", "subject": "Your parcel has been delivered", "date": "2026-11-15", "unread": false, "body": "Your parcel was delivered to your mailbox at 14:12."},
  {"id": "m-9", "folder": "trash", "from": "Prize Desk", "to": "Kim Berg", "subject": "You have won a cruise!", "date": "2026-11-02", "unread": true, "body": "Click here to claim your prize.\n\nThis offer ends today."},
];

function mailbox(ctx: JsonObject): Message[] {
  const messages = getPath(ctx, 'mail.messages');
  return Array.isArray(messages) ? (structuredClone(messages) as unknown as Message[]) : structuredClone(MAILBOX);
}

// The message mail.open names, or a failure when there is none.
function opened(ctx: JsonObject, messages: Message[]): Message {
  const id = getPath(ctx, 'mail.open');
  const message = messages.find((m) => m.id === id);
  if (!message) throw new ServiceError(`there is no message "${String(id)}"`);
  return message;
}

function moveFailure(ctx: JsonObject): void {
  if (getPath(ctx, 'mail.scenario') === 'error') throw new ServiceError('the mail service did not answer');
}

// A folder's messages as the list shows them: newest first, then by id.
function listing(messages: Message[], folder: string): JsonObject[] {
  return messages
    .filter((m) => m.folder === folder)
    .sort((a, b) => (a.date === b.date ? (a.id < b.id ? -1 : 1) : a.date < b.date ? 1 : -1))
    .map((m) => ({ id: m.id, title: folder === 'sent' ? m.to : m.from, subtitle: m.subject, text: m.body.split(/\s+/).filter(Boolean).join(' '), date: m.date, unread: m.unread }));
}

const unreadByFolder = (messages: Message[]): JsonObject =>
  Object.fromEntries(MAIL_FOLDERS.map((f) => [f, messages.filter((m) => m.folder === f && m.unread).length]));

export class ServiceError extends Error {}

let atlas: Engine | null = null;
/** Lets conformance.erase and conformance.release reach the engine, which starts after its handlers are made. */
export const conformWith = (engine: Engine): void => void (atlas = engine);

export const services: Record<string, Service> = {
  // The conformance suite's J-910: signs in whoever the form names, which only a test may do.
  'conformance.signIn': async (ctx, _signal, session) => {
    if (!session) throw new ServiceError('sessions are off');
    session.signIn({ user: String(ctx.who ?? ''), level: String(ctx.level ?? '') });
    if (ctx.level === 'slow') await new Promise((r) => setTimeout(r, 100));
    if (ctx.level === 'too-slow') await new Promise((r) => setTimeout(r, 1000));
    return { signedIn: true };
  },
  'conformance.signOut': async (_ctx, _signal, session) => {
    session?.signOut();
    return undefined;
  },
  // The conformance suite's J-921: changes the share of the journey its context names, which only a test may do.
  'conformance.release': async (ctx) => {
    if (!atlas) throw new ServiceError('the engine has not started');
    const { journey, share, by, reason } = ctx as { journey: string; share: number; by: string; reason: string };
    const { changes, ...release } = await atlas.release(journey, { share, by, reason });
    return { result: { ...release, changes: changes.map(({ at: _at, ...change }) => change) } };
  },
  // The conformance suite's J-916: erases whoever its context names, which only a test may do.
  'conformance.erase': async (ctx) => {
    if (!atlas) throw new ServiceError('the engine has not started');
    const target = typeof ctx.user === 'string' ? { user: ctx.user } : { instance: String(ctx.instance ?? '') };
    return { result: (await atlas.erase(target)) as unknown as JsonObject };
  },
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
  'mail.archive': async (ctx: JsonObject) => {
    moveFailure(ctx);
    const messages = mailbox(ctx);
    opened(ctx, messages).folder = 'archive';
    return { mail: { messages: messages as unknown as JsonObject[] } };
  },
  // Moves a message to the trash, or deletes it for good when it is there already.
  'mail.delete': async (ctx: JsonObject) => {
    moveFailure(ctx);
    const messages = mailbox(ctx);
    const message = opened(ctx, messages);
    const kept = message.folder === 'trash' ? messages.filter((m) => m !== message) : messages;
    message.folder = 'trash';
    return { mail: { messages: kept as unknown as JsonObject[] } };
  },
  // Files the draft in Sent, from whoever is identified, and shows that folder.
  'mail.send': async (ctx: JsonObject) => {
    moveFailure(ctx);
    const messages = mailbox(ctx);
    const next = Math.max(0, ...messages.map((m) => Number(m.id.slice(2)) || 0)) + 1;
    const text = (path: string) => String(getPath(ctx, path) ?? '').trim();
    messages.push({
      id: `m-${next}`,
      folder: 'sent',
      from: filled(ctx, 'identity.name') ? text('identity.name') : 'Kim Berg',
      to: text('mail.draft.to'),
      subject: text('mail.draft.subject'),
      date: new Date().toISOString().slice(0, 10),
      unread: false,
      body: text('mail.draft.body'),
    });
    return { mail: { messages: messages as unknown as JsonObject[], folder: 'sent', draft: null } };
  },
  'mail.discard': async () => ({ mail: { draft: null } }),
};

// Context data providers: J-018's mailbox, and the conformance suite's J-902. See "Guards and side
// effects for J-018" and "Providers for J-902" in engines/README.md.
export const providers: Record<string, Provider> = {
  'mail.mailbox': async (ctx) => {
    const messages = mailbox(ctx);
    const chosen = getPath(ctx, 'mail.folder');
    const folder = typeof chosen === 'string' && MAIL_FOLDERS.includes(chosen) ? chosen : 'inbox';
    const signedIn = filled(ctx, 'identity.name') ? 'yes' : 'no';
    return { mail: { messages: messages as unknown as JsonObject[], folder, list: listing(messages, folder), unread: unreadByFolder(messages), signedIn } };
  },
  // Opens the message mail.open names, and marks it read.
  'mail.message': async (ctx) => {
    const messages = mailbox(ctx);
    const message = opened(ctx, messages);
    message.unread = false;
    const { unread: _, ...shown } = message;
    return { mail: { messages: messages as unknown as JsonObject[], message: shown, unread: unreadByFolder(messages) } };
  },
  'conformance.count': async (ctx) => {
    if (ctx.mode === 'fail-start') throw new ServiceError('the count failed');
    return { loaded: { count: Number(getPath(ctx, 'loaded.count') ?? 0) + 1 } };
  },
  'conformance.check': async (ctx) => {
    if (ctx.mode === 'fail') throw new ServiceError('the check failed');
    return { loaded: { checked: true } };
  },
};
