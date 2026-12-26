// Change streams: `GET /journeys/{id}/instances/{iid}/changes`. One connection per process listens
// on the Postgres channel instance_changes, which every engine process notifies after it saves a
// transition, and passes each change on to the streams open on that instance. See "Changes" in
// engines/README.md.
import pg from 'pg';

export const CHANNEL = 'instance_changes';
/** Told the id of each session that ends, so its open streams end too. */
export const ENDED_CHANNEL = 'session_ended';
/** Tells engines that keep instances in memory, as Elixir's does, that one is gone. */
export const REMOVED_CHANNEL = 'instance_removed';

/** How often a stream sends a keep-alive comment and reads the instance's version again. */
export const KEEP_ALIVE_MS = 15_000;

/** One open stream: told each newer version of its instance, and ended when its session does or the engine stops. */
export interface Subscriber {
  /** The session that follows the instance; null with sessions off. */
  session: string | null;
  change(etag: number): void;
  end(): void;
}

// The process listens only while it has a stream open: Postgres delivers every notification to
// every listening connection, and with one per worker that cost the journey benchmark about a
// tenth of its throughput when nobody was watching.
export class Changes {
  private readonly url: string;
  private readonly subscribers = new Map<string, Set<Subscriber>>();
  private count = 0;
  private client: pg.Client | null = null;
  private listening: Promise<void> | null = null;
  private closed = false;
  private retry: NodeJS.Timeout | undefined;

  constructor(url: string) {
    this.url = url;
  }

  /**
   * Adds a stream on an instance, once the process listens, so a version read after this
   * resolves is never older than what the stream is told later. Resolves to the function that
   * removes the stream.
   */
  async subscribe(instance: string, subscriber: Subscriber): Promise<() => void> {
    let set = this.subscribers.get(instance);
    if (!set) this.subscribers.set(instance, (set = new Set()));
    set.add(subscriber);
    this.count++;
    let removed = false;
    const remove = () => {
      if (removed) return;
      removed = true;
      set.delete(subscriber);
      if (set.size === 0 && this.subscribers.get(instance) === set) this.subscribers.delete(instance);
      if (--this.count === 0) this.unlisten();
    };
    try {
      await this.listen();
    } catch (e) {
      remove();
      throw e;
    }
    return remove;
  }

  /** Stops listening and ends every open stream, so the server can close. */
  async close(): Promise<void> {
    this.closed = true;
    clearTimeout(this.retry);
    for (const set of this.subscribers.values()) for (const s of set) s.end();
    this.subscribers.clear();
    const client = this.client;
    this.client = null;
    this.listening = null;
    await client?.end().catch(() => undefined);
  }

  private listen(): Promise<void> {
    if (this.closed) return Promise.reject(new Error('the engine is stopping'));
    this.listening ??= this.connect().then((client) => client.query(`LISTEN ${CHANNEL}; LISTEN ${ENDED_CHANNEL}`)).then(() => undefined);
    return this.listening;
  }

  private unlisten(): void {
    this.listening = null;
    this.client?.query(`UNLISTEN ${CHANNEL}; UNLISTEN ${ENDED_CHANNEL}`).catch(() => undefined);
  }

  private async connect(): Promise<pg.Client> {
    if (this.client) return this.client;
    const client = new pg.Client({ connectionString: this.url });
    const lost = (e?: Error) => {
      if (this.client !== client) return;
      this.client = null;
      this.listening = null;
      client.end().catch(() => undefined);
      if (this.closed || this.count === 0) return;
      // Streams catch up on what they missed at their next keep-alive.
      console.error(`change listener lost its connection${e ? `: ${e.message}` : ''}; reconnecting`);
      this.retry = setTimeout(() => void this.listen().catch(() => undefined), 1000);
    };
    client.on('error', lost);
    client.on('end', () => lost());
    client.on('notification', (n) => (n.channel === ENDED_CHANNEL ? this.ended(n.payload ?? '') : this.notified(n.payload ?? '')));
    this.client = client;
    try {
      await client.connect();
    } catch (e) {
      lost(e as Error);
      throw e;
    }
    return client;
  }

  private ended(session: string): void {
    for (const set of this.subscribers.values()) for (const s of set) if (s.session === session) s.end();
  }

  // The payload is "<instance id> <etag>".
  private notified(payload: string): void {
    const space = payload.lastIndexOf(' ');
    const etag = Number(payload.slice(space + 1));
    const set = this.subscribers.get(payload.slice(0, space));
    if (!set || space < 0 || !Number.isInteger(etag)) return;
    for (const s of set) s.change(etag);
  }
}

/** Whether an Accept header allows text/event-stream. */
export function acceptsEventStream(header: string | undefined): boolean {
  if (!header) return true;
  return header.split(',').some((range) => {
    const [type = '', ...params] = range.trim().split(';').map((s) => s.trim());
    const q = params.find((p) => p.startsWith('q='));
    return ['text/event-stream', 'text/*', '*/*'].includes(type.toLowerCase()) && (!q || Number(q.slice(2)) > 0);
  });
}
