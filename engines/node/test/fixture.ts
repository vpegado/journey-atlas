// A host of the engine's own, for its tests: a three-component design system, copy and two
// journeys, given as values rather than files, and a throwaway database on the local Postgres
// (engines/postgres.sh start), or on the server in DATABASE_URL.
import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

export const components = [
  {
    component: 'Page',
    version: '1.0.0',
    props: { title: { type: 'text', required: true } },
    children: { allowed: ['Field', 'Action'] },
  },
  { component: 'Field', version: '2.0.0', input: { type: 'string' }, props: { bind: { type: 'string', required: true }, label: { type: 'text', required: true }, required: { type: 'boolean' } } },
  { component: 'Action', version: '1.1.0', props: { label: { type: 'text', required: true }, action: { type: 'action', required: true } } },
];

export const copy = [
  {
    'edit.title': { en: 'Your name' },
    'name.label': { en: 'Name' },
    'save': { en: 'Save' },
    'review.title': { en: 'Hello, {name}' },
    'send': { en: 'Send' },
    'offline.title': { en: 'The profile service is not answering' },
    'retry': { en: 'Try again' },
    'done.title': { en: 'Sent' },
    'waiting.title': { en: 'Number {position} in the queue' },
    'cancel': { en: 'Cancel' },
    'over.title': { en: 'Over' },
  },
];

const page = (title: string | { key: string; args: Record<string, string> }, ...children: unknown[]) => ({
  component: 'Page@1',
  props: { title: typeof title === 'string' ? { key: title } : title },
  ...(children.length ? { children } : {}),
});
const action = (label: string, name: string) => ({ component: 'Action', props: { label: { key: label }, action: name } });

/** Edit a name, load the profile for it on review, then place an order. */
export const order = {
  id: 'T-1',
  name: 'Order',
  version: 1,
  locales: ['en'],
  context: { name: {}, profile: {}, order: {} },
  machine: {
    initial: 'edit',
    states: {
      edit: {
        view: page('edit.title', { component: 'Field@2', props: { bind: 'name', label: { key: 'name.label' }, required: true } }, action('save', 'save')),
        on: { save: 'review' },
      },
      review: {
        load: ['profile.lookup'],
        onLoadError: 'offline',
        view: page({ key: 'review.title', args: { name: 'profile.displayName' } }, action('send', 'send')),
        on: { send: { target: 'done', invoke: 'orders.place', onError: 'edit' } },
      },
      offline: { view: page('offline.title', action('retry', 'retry')), on: { retry: 'review' } },
      done: { type: 'final', outcome: 'success', view: page('done.title') },
    },
  },
};

/** Notes kept on one step, then sent on: no side effect and no data to load, so events need no lock. */
export const notes = {
  id: 'T-3',
  name: 'Notes',
  version: 1,
  locales: ['en'],
  context: { name: {} },
  machine: {
    initial: 'edit',
    states: {
      edit: {
        view: page('edit.title', { component: 'Field@2', props: { bind: 'name', label: { key: 'name.label' } } }, action('save', 'save'), action('send', 'send')),
        on: { save: 'edit', send: 'done' },
      },
      done: { type: 'final', outcome: 'success', view: page('done.title') },
    },
  },
};

/** Loads a queue position on start, and a receipt when it times out. */
export const queue = {
  id: 'T-2',
  name: 'Queue',
  version: 1,
  locales: ['en'],
  context: { queue: {}, receipt: {} },
  machine: {
    initial: 'waiting',
    anyState: { expire: { after: 'PT1H', target: 'over' } },
    states: {
      waiting: {
        load: 'queue.position',
        view: page({ key: 'waiting.title', args: { position: 'queue.position' } }, action('cancel', 'cancel')),
        on: { cancel: 'over' },
      },
      over: { type: 'final', outcome: 'abandoned', load: ['receipt.fetch'], view: page('over.title') },
    },
  },
};

/** Calls T-1, and fetches a receipt when it returns, with nowhere to go when that fails. */
export const caller = {
  id: 'T-4',
  name: 'Caller',
  version: 1,
  locales: ['en'],
  context: { who: {}, receipt: {} },
  machine: {
    initial: 'ready',
    states: {
      ready: { view: page('edit.title', action('send', 'order')), on: { order: 'ordering', cancel: 'over' } },
      ordering: { call: { journey: 'T-1', on: { success: { target: 'ordered', context: { who: 'name' } } }, onError: 'over' } },
      ordered: { type: 'final', outcome: 'success', load: 'receipt.fetch', view: page('done.title') },
      over: { type: 'final', outcome: 'abandoned', view: page('over.title') },
    },
  },
};

const ROOT = fileURLToPath(new URL('../../..', import.meta.url));
const DATABASE_URL = process.env.DATABASE_URL ?? `postgres://atlas@localhost/postgres?host=${encodeURIComponent(`${ROOT}engines/.postgres`)}`;

/** A new, empty database, and the function that drops it. */
export async function throwawayDatabase(): Promise<{ url: string; drop: () => Promise<void> }> {
  const admin = new URL(DATABASE_URL);
  admin.pathname = '/postgres';
  const name = `atlas_test_${randomBytes(4).toString('hex')}`;
  const url = new URL(admin);
  url.pathname = `/${name}`;
  const db = new pg.Client({ connectionString: admin.href });
  await db.connect();
  await db.query(`CREATE DATABASE ${name}`);
  return {
    url: url.href,
    drop: async () => {
      await db.query(`DROP DATABASE ${name} WITH (FORCE)`);
      await db.end();
    },
  };
}
