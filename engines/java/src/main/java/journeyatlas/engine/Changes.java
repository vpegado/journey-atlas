package journeyatlas.engine;

import java.io.IOException;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.SQLException;
import java.sql.Statement;
import java.util.ArrayList;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.TimeUnit;
import org.postgresql.PGConnection;
import org.postgresql.PGNotification;
import org.springframework.http.MediaType;
import org.springframework.web.servlet.mvc.method.annotation.SseEmitter;

/**
 * Change streams: {@code GET /journeys/{id}/instances/{iid}/changes}. One connection listens on the
 * Postgres channel {@code instance_changes}, which every engine process notifies after it saves a
 * transition, and passes each change on to the streams open on that instance. See "Changes" in
 * engines/README.md.
 *
 * <p>It listens only while a stream is open, as Postgres delivers every notification to every
 * listening connection. Each time it starts listening it reads the version of every open stream's
 * instance again, for changes saved before it listened.
 */
final class Changes implements AutoCloseable {
    static final String CHANNEL = "instance_changes";
    /** Told the id of each session that ends, so its open streams end too. */
    static final String ENDED_CHANNEL = "session_ended";
    /** Tells engines that keep instances in memory, as Elixir's does, that one is gone. */
    static final String REMOVED_CHANNEL = "instance_removed";
    /** How often a stream sends a keep-alive comment and reads the instance's version again. */
    static final long KEEP_ALIVE_MS = 15_000;

    /**
     * Tells change streams in every engine process on this database that a transition was
     * committed. It sends after the commit, as a statement of its own, on a connection of its own:
     * a NOTIFY inside the transaction would make Postgres commit every notifying transaction one
     * at a time. The announcements that arrive while one statement runs go together in the next,
     * so under load many transitions share one statement. A failed statement leaves streams to
     * catch up at their next keep-alive.
     */
    static final class Announcer implements AutoCloseable {
        private final Store store;
        private final LinkedBlockingQueue<String> queue = new LinkedBlockingQueue<>();
        private final Thread thread;

        Announcer(Store store) {
            this.store = store;
            thread = Thread.ofPlatform().daemon().name("change-announcer").start(this::run);
        }

        void announce(String id, int etag) {
            queue.add(id + " " + etag);
        }

        private void run() {
            List<String> batch = new ArrayList<>();
            Connection c = null;
            PreparedStatement ps = null;
            while (true) {
                try {
                    batch.add(queue.take());
                } catch (InterruptedException e) {
                    break;
                }
                queue.drainTo(batch);
                try {
                    if (c == null) {
                        c = store.connect();
                        ps = c.prepareStatement("SELECT pg_notify(?, p) FROM unnest(?::text[]) WITH ORDINALITY AS a(p, n) ORDER BY n");
                    }
                    ps.setString(1, CHANNEL);
                    ps.setArray(2, c.createArrayOf("text", batch.toArray()));
                    ps.executeQuery().close();
                } catch (SQLException e) {
                    System.err.println("could not announce " + batch.size() + " changes: " + e.getMessage());
                    try {
                        if (c != null) c.close();
                    } catch (SQLException ignored) {
                        // reconnects for the next batch
                    }
                    c = null;
                }
                batch.clear();
            }
            try {
                if (c != null) c.close();
            } catch (SQLException ignored) {
                // closing on exit
            }
        }

        @Override
        public void close() {
            thread.interrupt();
        }
    }

    /** Reads an instance's current version, failing as the API does for an unknown instance. */
    interface Current {
        int etag() throws Exception;
    }

    /** Asks again whether the client may still follow the instance, throwing a Problem when not. */
    interface Allowed {
        void check() throws Exception;
    }

    /** One open stream. Sends are serialized, and a version is sent only if it is newer. */
    private final class Stream {
        final String id;
        /** The session that follows the instance; null with sessions off. */
        final String session;
        final SseEmitter emitter = new SseEmitter(0L); // 0: no time limit
        private final Allowed allowed;
        private int last;

        Stream(String id, String session, Allowed allowed) {
            this.id = id;
            this.session = session;
            this.allowed = allowed;
        }

        synchronized void change(int etag) {
            if (etag <= last) return;
            last = etag;
            try {
                emitter.send(SseEmitter.event().name("change").data(Json.write(Map.of("etag", "\"v" + etag + "\"")), MediaType.TEXT_PLAIN));
            } catch (IOException | IllegalStateException e) {
                remove(this);
            }
        }

        // Asked again each time, so a session that has ended does not keep its streams.
        void recheck() {
            try {
                allowed.check();
            } catch (Problem e) {
                end();
            } catch (Exception e) {
                // the next keep-alive asks again
            }
        }

        void end() {
            remove(this);
            emitter.complete();
        }

        synchronized void keepAlive() {
            try {
                emitter.send(SseEmitter.event().comment("keep-alive"));
            } catch (IOException | IllegalStateException e) {
                remove(this);
            }
        }
    }

    private final Store store;
    private final Map<String, Set<Stream>> streams = new ConcurrentHashMap<>();
    private final Thread listener;
    private final ScheduledExecutorService keepAlive;
    private final Object wanted = new Object(); // notified when the first stream opens
    private volatile boolean closed;

    Changes(Store store) {
        this.store = store;
        listener = Thread.ofPlatform().daemon().name("change-listener").start(this::listen);
        keepAlive = Executors.newSingleThreadScheduledExecutor(r -> Thread.ofPlatform().daemon().name("change-keep-alive").unstarted(r));
        keepAlive.scheduleWithFixedDelay(this::keepAlive, KEEP_ALIVE_MS, KEEP_ALIVE_MS, TimeUnit.MILLISECONDS);
    }

    /**
     * Opens a stream on an instance, starting with its current version. It subscribes before it
     * reads, so a change saved in between is not missed.
     */
    SseEmitter open(String id, String session, Current current, Allowed allowed) throws Exception {
        Stream s = new Stream(id, session, allowed);
        streams.computeIfAbsent(id, k -> ConcurrentHashMap.newKeySet()).add(s);
        synchronized (wanted) {
            wanted.notifyAll();
        }
        try {
            s.change(current.etag());
        } catch (Exception e) {
            remove(s);
            throw e;
        }
        s.emitter.onCompletion(() -> remove(s));
        s.emitter.onTimeout(() -> remove(s));
        s.emitter.onError(e -> remove(s));
        return s.emitter;
    }

    private void remove(Stream s) {
        streams.computeIfPresent(s.id, (k, set) -> {
            set.remove(s);
            return set.isEmpty() ? null : set;
        });
    }

    // Listens while there are streams, polling for notifications every 250 ms so it notices when
    // the last stream has closed. Reconnects a second after the connection breaks.
    private void listen() {
        while (!closed) {
            try {
                awaitStreams();
            } catch (InterruptedException e) {
                return;
            }
            try (Connection c = store.connect(); Statement st = c.createStatement()) {
                PGConnection pg = c.unwrap(PGConnection.class);
                while (!closed && !streams.isEmpty()) {
                    st.execute("LISTEN " + CHANNEL + "; LISTEN " + ENDED_CHANNEL);
                    refresh();
                    while (!closed && !streams.isEmpty()) {
                        PGNotification[] received = pg.getNotifications(250);
                        if (received != null) for (PGNotification n : received) {
                            if (n.getName().equals(ENDED_CHANNEL)) ended(n.getParameter());
                            else notified(n.getParameter());
                        }
                    }
                    st.execute("UNLISTEN " + CHANNEL + "; UNLISTEN " + ENDED_CHANNEL);
                    awaitStreams();
                }
            } catch (SQLException e) {
                if (closed) return;
                System.err.println("change listener lost its connection: " + e.getMessage() + "; reconnecting");
                try {
                    Thread.sleep(1000);
                } catch (InterruptedException ie) {
                    return;
                }
            } catch (InterruptedException e) {
                return;
            }
        }
    }

    private void awaitStreams() throws InterruptedException {
        synchronized (wanted) {
            while (!closed && streams.isEmpty()) wanted.wait();
        }
    }

    private void ended(String session) {
        for (Set<Stream> set : streams.values()) for (Stream s : set) if (session.equals(s.session)) s.end();
    }

    // The payload is "<instance id> <etag>".
    private void notified(String payload) {
        int space = payload.lastIndexOf(' ');
        if (space < 0) return;
        Set<Stream> set = streams.get(payload.substring(0, space));
        if (set == null) return;
        int etag;
        try {
            etag = Integer.parseInt(payload.substring(space + 1));
        } catch (NumberFormatException e) {
            return;
        }
        for (Stream s : set) s.change(etag);
    }

    // Also reads each instance's version again, for a change whose notification was lost.
    private void keepAlive() {
        for (Set<Stream> set : streams.values()) for (Stream s : set) {
            s.recheck();
            s.keepAlive();
        }
        refresh();
    }

    // Reads the version of every open stream's instance, and sends it where it is newer.
    private void refresh() {
        for (var entry : streams.entrySet()) {
            try {
                Instance i = store.get(entry.getKey());
                if (i != null) for (Stream s : entry.getValue()) s.change(i.etag());
            } catch (SQLException e) {
                // the next keep-alive tries again
            }
        }
    }

    @Override
    public void close() {
        closed = true;
        synchronized (wanted) {
            wanted.notifyAll();
        }
        keepAlive.shutdownNow();
        listener.interrupt();
        for (Set<Stream> set : streams.values()) for (Stream s : set) s.emitter.complete();
        streams.clear();
    }
}
