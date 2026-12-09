import { randomBytes } from 'node:crypto';
import { transition } from 'xstate';
import { compileJourney } from './journeys.js';
import { deepMerge, getPath, isBlank, isPlainObject, setPath } from './util.js';

export class Problem extends Error {
  constructor(status, slug, title, detail, extra = {}) {
    super(detail ?? title);
    Object.assign(this, { status, slug, title, detail, extra });
  }

  toJSON() {
    return {
      type: `https://atlas.example.com/problems/${this.slug}`,
      title: this.title,
      status: this.status,
      ...(this.detail ? { detail: this.detail } : {}),
      ...this.extra,
    };
  }
}

// Thrown when If-Match does not match: the HTTP layer answers 412 with the current representation.
export class PreconditionFailed extends Error {
  constructor(instance) {
    super('precondition failed');
    this.instance = instance;
  }
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function checkInput(type, value) {
  switch (type) {
    case 'string': return typeof value === 'string' ? null : 'must be a string';
    case 'number': return typeof value === 'number' && Number.isFinite(value) ? null : 'must be a number';
    case 'array': return Array.isArray(value) ? null : 'must be an array';
    case 'date': {
      const ok = typeof value === 'string' && DATE.test(value) && !Number.isNaN(Date.parse(`${value}T00:00:00Z`)) &&
        new Date(`${value}T00:00:00Z`).toISOString().startsWith(value);
      return ok ? null : 'must be a date (YYYY-MM-DD)';
    }
    default: return `has unknown input type "${type}"`;
  }
}

export class Engine {
  constructor({ journeys, store, schemas, copy, registry, analytics, clock = () => Date.now() }) {
    Object.assign(this, { journeys, store, schemas, copy, registry, analytics, clock });
    this.pinned = new Map(); // "id@version" -> compiled journey, for instances on older versions
    this.locks = new Map(); // instance id -> tail of its promise chain
  }

  journey(id) {
    const j = this.journeys.get(id);
    if (!j) throw new Problem(404, 'not-found', 'Journey not found', `No journey "${id}"`);
    return j;
  }

  // The definition an instance runs on: the loaded file if the version matches, else the stored copy.
  definitionFor(instance) {
    const current = this.journeys.get(instance.journey);
    if (current && current.version === instance.version) return current;
    const key = `${instance.journey}@${instance.version}`;
    if (!this.pinned.has(key)) {
      const raw = this.store.definition(instance.journey, instance.version);
      if (!raw) throw new Error(`definition ${key} is missing from the database`);
      const { journey, errors } = compileJourney(raw, { schemas: this.schemas, copy: this.copy, registry: this.registry });
      if (!journey) throw new Error(`stored definition ${key} no longer validates: ${errors.join('; ')}`);
      this.pinned.set(key, journey);
    }
    return this.pinned.get(key);
  }

  // Runs fn while holding the instance's lock, so events on one instance apply one at a time.
  async withLock(id, fn) {
    const previous = this.locks.get(id) ?? Promise.resolve();
    let release;
    const mine = new Promise((r) => (release = r));
    const tail = previous.then(() => mine);
    this.locks.set(id, tail);
    await previous;
    try {
      return await fn();
    } finally {
      release();
      if (this.locks.get(id) === tail) this.locks.delete(id);
    }
  }

  timerFor(journey, stateName, now) {
    if (journey.states[stateName].final || journey.timers.length === 0) return { timerEvent: null, timerDue: null };
    const next = journey.timers.reduce((a, b) => (b.after < a.after ? b : a));
    return { timerEvent: next.event, timerDue: now + next.after };
  }

  start(journeyId, initialContext, channel) {
    const journey = this.journey(journeyId);
    const context = initialContext ?? {};
    if (!isPlainObject(context)) throw new Problem(400, 'bad-request', 'Bad request', 'The initial context must be a JSON object');
    const undeclared = Object.keys(context).filter((k) => !journey.contextKeys.includes(k));
    if (undeclared.length) {
      throw new Problem(422, 'invalid-context', 'Invalid initial context', `Not declared in the journey's context: ${undeclared.join(', ')}`);
    }
    const now = this.clock();
    const at = new Date(now).toISOString();
    const instance = {
      id: randomBytes(8).toString('hex'),
      journey: journey.id,
      version: journey.version,
      state: journey.initial,
      context,
      etag: 1,
      final: journey.states[journey.initial].final,
      outcome: journey.states[journey.initial].outcome,
      ...this.timerFor(journey, journey.initial, now),
      createdAt: at,
      updatedAt: at,
    };
    this.store.insert(instance, { event: 'start', from: null, to: instance.state, channel, at });
    this.emit(journey, instance, { event: 'start', from: null, to: instance.state, channel, at });
    return instance;
  }

  get(journeyId, id) {
    const instance = this.store.get(id);
    if (!instance || instance.journey !== journeyId) throw new Problem(404, 'not-found', 'Instance not found', `No instance "${id}" of ${journeyId}`);
    return instance;
  }

  history(journeyId, id) {
    this.get(journeyId, id);
    return this.store.history(id);
  }

  async fire(journeyId, id, event, body, { ifMatch, channel }) {
    this.journey(journeyId);
    return this.withLock(id, async () => {
      const instance = this.get(journeyId, id);
      const journey = this.definitionFor(instance);
      if (instance.final) throw new Problem(409, 'journey-finished', 'Journey finished', `The instance ended in "${instance.state}"`);
      if (ifMatch && !etagMatches(ifMatch, instance.etag)) throw new PreconditionFailed(instance);

      const state = journey.states[instance.state];
      const tr = state.on[event] ?? journey.anyEvents[event];
      if (!tr) throw new Problem(409, 'event-not-allowed', 'Event not allowed', `"${event}" is not allowed in "${instance.state}"`);

      // Inputs: only the current step's fields, of the right type, required ones non-empty.
      if (!isPlainObject(body)) throw new Problem(400, 'bad-request', 'Bad request', 'The event body must be a JSON object');
      const inputs = new Map(state.inputs.map((i) => [i.bind, i]));
      const errors = [];
      const candidate = structuredClone(instance.context);
      for (const [field, value] of Object.entries(body)) {
        const input = inputs.get(field);
        if (!input) { errors.push({ field, message: 'is not a field of this step' }); continue; }
        const problem = checkInput(input.type, value);
        if (problem) errors.push({ field, message: problem });
        else setPath(candidate, field, value);
      }
      for (const input of state.inputs) {
        if (input.required && !errors.some((e) => e.field === input.bind) && isBlank(getPath(candidate, input.bind))) {
          errors.push({ field: input.bind, message: 'is required' });
        }
      }
      if (errors.length) throw new Problem(422, 'invalid-input', 'Invalid input', 'Some fields are not valid', { errors });

      const snapshot = journey.machine.resolveState({ value: instance.state, context: candidate });
      if (!snapshot.can({ type: event })) {
        throw new Problem(422, 'guard-failed', 'Guard failed', `"${tr.guard}" does not hold, so "${event}" cannot happen`, { guard: tr.guard });
      }

      let context = candidate;
      let firedEvent = event;
      if (tr.invoke) {
        try {
          const result = await this.registry.services[tr.invoke](structuredClone(candidate));
          if (result !== undefined) context = deepMerge(candidate, result);
        } catch (e) {
          if (!tr.onError) throw new Problem(502, 'invoke-failed', 'Side effect failed', `${tr.invoke}: ${e.message}`);
          firedEvent = `${event}:error`;
        }
      }
      const [next] = transition(journey.machine, snapshot, { type: firedEvent });
      return this.commit(journey, instance, event, next.value, context, channel);
    });
  }

  commit(journey, instance, event, target, context, channel) {
    const now = this.clock();
    const at = new Date(now).toISOString();
    const targetState = journey.states[target];
    const updated = {
      ...instance,
      state: target,
      context,
      etag: instance.etag + 1,
      final: targetState.final,
      outcome: targetState.outcome,
      ...this.timerFor(journey, target, now),
      updatedAt: at,
    };
    const entry = { event, from: instance.state, to: target, channel, at };
    if (!this.store.update(updated, instance.etag, entry)) throw new PreconditionFailed(this.store.get(instance.id));
    this.emit(journey, updated, entry);
    return updated;
  }

  // Fires every due timer. Called by the sweeper; safe to call at any time.
  async sweep() {
    const now = this.clock();
    for (const id of this.store.dueTimers(now)) {
      await this.withLock(id, async () => {
        const instance = this.store.get(id);
        if (!instance || instance.final || instance.timerDue === null || instance.timerDue > now) return;
        const journey = this.definitionFor(instance);
        const timer = journey.timers.find((t) => t.event === instance.timerEvent);
        const snapshot = journey.machine.resolveState({ value: instance.state, context: instance.context });
        const [next] = transition(journey.machine, snapshot, { type: timer.event });
        this.commit(journey, instance, timer.event, next.value, instance.context, 'system');
      });
    }
  }

  emit(journey, instance, entry) {
    this.analytics({
      name: `${journey.id}.${entry.from ?? entry.to}.${entry.event}`,
      journey: journey.id,
      journeyVersion: journey.version,
      instance: instance.id,
      event: entry.event,
      from: entry.from,
      to: entry.to,
      outcome: journey.states[entry.to].final ? journey.states[entry.to].outcome : null,
      channel: entry.channel,
      at: entry.at,
    });
  }

  representation(instance, { locale, channel }) {
    const journey = this.definitionFor(instance);
    const state = journey.states[instance.state];
    const base = `/journeys/${journey.id}/instances/${instance.id}`;
    const actions = {};
    if (!state.final) {
      const snapshot = journey.machine.resolveState({ value: instance.state, context: instance.context });
      const hasInputs = state.inputs.length > 0;
      const events = [...Object.entries(state.on), ...Object.entries(journey.anyEvents).filter(([e]) => !(e in state.on))];
      for (const [event, tr] of events) {
        if ((tr.guard && hasInputs) || snapshot.can({ type: event })) {
          actions[event] = { method: 'POST', href: `${base}/events/${encodeURIComponent(event)}` };
        }
      }
    }
    const rep = {
      journey: journey.id,
      version: journey.version,
      instance: instance.id,
      state: instance.state,
      ...(state.final ? { outcome: state.outcome } : {}),
      view: state.view ? this.copy.resolveView(state.view, this.schemas, { locale, channel, context: instance.context }) : null,
      context: instance.context,
      actions,
      links: {
        self: { href: base },
        journey: { href: `/journeys/${journey.id}` },
        history: { href: `${base}/history` },
      },
    };
    return rep;
  }
}

export function etagOf(instance) {
  return `"v${instance.etag}"`;
}

function etagMatches(header, etag) {
  return header
    .split(',')
    .map((s) => s.trim())
    .some((t) => t === '*' || t === `"v${etag}"`);
}
