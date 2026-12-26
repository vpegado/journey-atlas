package journeyatlas.engine;

import java.net.URI;
import java.net.URLDecoder;
import java.nio.charset.StandardCharsets;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Types;
import java.time.Instant;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Properties;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;

/**
 * Postgres persistence, with the same tables as the other engines, through a pool of connections,
 * one per CPU.
 */
final class Store implements AutoCloseable {
    /**
     * A history entry; client is the app and its version from Journey-Client, or null, and actor the
     * session that acted, "system" for a timer, or null when the engine was not told.
     */
    record Entry(String event, String from, String to, String channel, String client, String actor, String at) {}

    /** A session as stored. */
    record StoredSession(String user, boolean ended, Instant signedInAt, String level) {}

    /** A sign-in, a sign-out or both, to save: the session as it then is. */
    record SessionChange(Session session, boolean signIn, boolean end) {}

    /** A sign-in that was not saved, as the session has ended or has another user by now. */
    static final class SessionTaken extends RuntimeException {}

    /** A stored session, and an instance with whose it is; null for each there is none of. */
    record Seen(StoredSession session, Access.Target instance) {}

    private static final String[] SCHEMA = {
        """
        CREATE TABLE IF NOT EXISTS definitions (
          journey text NOT NULL, version integer NOT NULL, body text NOT NULL,
          PRIMARY KEY (journey, version))""",
        """
        CREATE TABLE IF NOT EXISTS instances (
          id text PRIMARY KEY, journey text NOT NULL, version integer NOT NULL,
          state text NOT NULL, context text NOT NULL, etag integer NOT NULL,
          final boolean NOT NULL DEFAULT false, outcome text,
          timer_event text, timer_due bigint,
          created_at text NOT NULL, updated_at text NOT NULL)""",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS timer_left bigint",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS fallback_since bigint",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS fallback_ms bigint NOT NULL DEFAULT 0",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS fallbacks integer NOT NULL DEFAULT 0",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS next_journey text",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS next_id text",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS call_journey text",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS call_id text",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS caller_journey text",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS caller_id text",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS session_id text",
        "CREATE INDEX IF NOT EXISTS instances_call_id ON instances (call_id) WHERE call_id IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS instances_timer_due ON instances (timer_due) WHERE timer_due IS NOT NULL",
        """
        CREATE TABLE IF NOT EXISTS history (
          instance text NOT NULL, seq integer NOT NULL, event text NOT NULL,
          from_state text, to_state text NOT NULL, channel text NOT NULL, at text NOT NULL,
          PRIMARY KEY (instance, seq))""",
        "ALTER TABLE history ADD COLUMN IF NOT EXISTS client text",
        "ALTER TABLE history ADD COLUMN IF NOT EXISTS actor text",
        """
        CREATE TABLE IF NOT EXISTS sessions (
          id text PRIMARY KEY, user_id text, created_at text NOT NULL, ended_at text)""",
        "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS signed_in_at bigint",
        "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS sign_in_level text",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS redacted_at text",
        """
        CREATE TABLE IF NOT EXISTS past_instances (
          journey text NOT NULL, final boolean NOT NULL, outcome text, created_at text NOT NULL, updated_at text NOT NULL,
          channel text, fallbacks integer NOT NULL, fallback_ms bigint NOT NULL)""",
        "ALTER TABLE past_instances ADD COLUMN IF NOT EXISTS version integer",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS erase_requested_at text",
        "ALTER TABLE sessions ADD COLUMN IF NOT EXISTS erase_requested_at text",
        "ALTER TABLE instances ADD COLUMN IF NOT EXISTS release_key text",
        """
        CREATE TABLE IF NOT EXISTS releases (
          id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, journey text NOT NULL, version integer NOT NULL, share integer NOT NULL,
          changed_by text NOT NULL, reason text NOT NULL, at text NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS releases_journey ON releases (journey, version, id)",
        "CREATE INDEX IF NOT EXISTS instances_next_id ON instances (next_id) WHERE next_id IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS instances_caller_id ON instances (caller_id) WHERE caller_id IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS instances_session_id ON instances (session_id) WHERE session_id IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS instances_erase_requested_at ON instances (erase_requested_at) WHERE erase_requested_at IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS sessions_user_id ON sessions (user_id) WHERE user_id IS NOT NULL",
        "CREATE INDEX IF NOT EXISTS sessions_erase_requested_at ON sessions (erase_requested_at) WHERE erase_requested_at IS NOT NULL"
    };

    /** A connection with its compiled statements, by SQL text, so each is prepared once. Used by one thread at a time. */
    private static final class Conn implements AutoCloseable {
        final Connection db;
        private final Map<String, PreparedStatement> statements = new HashMap<>();

        Conn(String url, Properties props) throws SQLException {
            db = DriverManager.getConnection(url, props);
            // Lookups by id always use the index. Postgres keeps a statement's plan, and one made while
            // a table is small reads all of it, on every request, until the table is next analyzed.
            try (Statement st = db.createStatement()) {
                st.execute("SET enable_seqscan = off");
            }
        }

        PreparedStatement prepare(String sql) throws SQLException {
            PreparedStatement ps = statements.get(sql);
            if (ps == null) {
                ps = db.prepareStatement(sql);
                statements.put(sql, ps);
            }
            return ps;
        }

        @Override
        public void close() throws SQLException {
            for (PreparedStatement ps : statements.values()) ps.close();
            db.close();
        }
    }

    private final BlockingQueue<Conn> pool;
    private final List<Conn> all = new ArrayList<>();
    private final String jdbc;
    private final Properties props;
    private final Changes.Announcer announcer;

    /** Where and how to connect, from a postgres:// URL. */
    private record Target(String jdbc, Properties props) {}

    /**
     * As in libpq, a {@code host} query parameter that starts with {@code /} names the folder of a
     * Unix socket file, which then replaces the URL's host.
     */
    private static Target target(String url) {
        URI uri = URI.create(url);
        int port = uri.getPort() < 0 ? 5432 : uri.getPort();
        Properties props = new Properties();
        String host = uri.getHost() == null ? "localhost" : uri.getHost();
        for (String param : uri.getRawQuery() == null ? new String[0] : uri.getRawQuery().split("&")) {
            String[] kv = param.split("=", 2);
            if (!kv[0].equals("host") || kv.length < 2) continue;
            String value = URLDecoder.decode(kv[1], StandardCharsets.UTF_8);
            if (value.startsWith("/")) {
                props.setProperty("socketFactory", "org.newsclub.net.unix.AFUNIXSocketFactory$FactoryArg");
                props.setProperty("socketFactoryArg", value + "/.s.PGSQL." + port);
            } else {
                host = value;
            }
        }
        if (uri.getRawUserInfo() != null) {
            String[] user = uri.getRawUserInfo().split(":", 2);
            props.setProperty("user", URLDecoder.decode(user[0], StandardCharsets.UTF_8));
            if (user.length > 1) props.setProperty("password", URLDecoder.decode(user[1], StandardCharsets.UTF_8));
        }
        // Server-side prepared statements from the first use, not the fifth.
        props.setProperty("prepareThreshold", "1");
        return new Target("jdbc:postgresql://" + host + ":" + port + uri.getRawPath(), props);
    }

    /** One connection to the database at a postgres:// URL, outside any pool. */
    static Connection connect(String url) throws SQLException {
        Target t = target(url);
        return DriverManager.getConnection(t.jdbc(), t.props());
    }

    /** Opens the pool for a postgres:// URL and creates the tables. */
    Store(String url) throws SQLException {
        Target t = target(url);
        jdbc = t.jdbc();
        props = t.props();
        int n = Runtime.getRuntime().availableProcessors();
        pool = new ArrayBlockingQueue<>(n);
        for (int i = 0; i < n; i++) {
            Conn c = new Conn(jdbc, props);
            all.add(c);
            pool.add(c);
        }
        try (Statement st = all.getFirst().db.createStatement()) {
            for (String sql : SCHEMA) st.execute(sql);
        }
        announcer = new Changes.Announcer(this);
    }

    /** A new connection of its own, outside the pool, such as one that listens for notifications. */
    Connection connect() throws SQLException {
        return DriverManager.getConnection(jdbc, props);
    }

    private interface Work<T> {
        T run(Conn c) throws SQLException;
    }

    /** Runs work on a free connection, waiting for one if all are busy. */
    private <T> T with(Work<T> work) throws SQLException {
        Conn c;
        try {
            c = pool.take();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new SQLException("interrupted while waiting for a connection", e);
        }
        try {
            return work.run(c);
        } finally {
            pool.add(c);
        }
    }

    /** Stores a journey version; returns true when it replaced a different body under the same version. */
    boolean saveDefinition(String journey, int version, String body) throws SQLException {
        String existing = definitionBody(journey, version);
        if (body.equals(existing)) return false;
        with(c -> {
            PreparedStatement ps = c.prepare("""
                    INSERT INTO definitions (journey, version, body) VALUES (?, ?, ?)
                    ON CONFLICT (journey, version) DO UPDATE SET body = excluded.body""");
            ps.setString(1, journey);
            ps.setInt(2, version);
            ps.setString(3, body);
            return ps.executeUpdate();
        });
        return existing != null;
    }

    String definitionBody(String journey, int version) throws SQLException {
        return with(c -> {
            PreparedStatement ps = c.prepare("SELECT body FROM definitions WHERE journey = ? AND version = ?");
            ps.setString(1, journey);
            ps.setInt(2, version);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? rs.getString(1) : null;
            }
        });
    }

    // The instance and its history entry are saved by one statement, so together and in one round
    // trip. An entry's seq is the etag its transition produced: every instance starts at etag 1 with
    // one entry, and every saved transition adds one entry and one to the etag. created_at and
    // updated_at are the time of the instance's first and latest entry; only the health dashboard
    // reads them. A transition ends a fallback: the time since fallback_since is added to fallback_ms.
    //
    // key is what the host gave to choose its version by; without one, it takes on that of the instance
    // from, which led to it.
    void insert(Instance i, Entry e, String key, String from) throws SQLException {
        with(c -> {
            PreparedStatement ps = c.prepare("""
                    WITH i AS (
                      INSERT INTO instances (id, journey, version, state, context, etag, final, outcome, timer_event, timer_due, created_at, updated_at,
                        caller_journey, caller_id, session_id, release_key)
                      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, COALESCE(?, (SELECT f.release_key FROM instances f WHERE f.id = ?))))
                    INSERT INTO history (instance, seq, event, from_state, to_state, channel, at, client, actor) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)""");
            ps.setString(1, i.id());
            ps.setString(2, i.journey());
            ps.setInt(3, i.version());
            ps.setString(4, i.state());
            ps.setString(5, Json.write(i.context()));
            ps.setInt(6, i.etag());
            ps.setBoolean(7, i.fin());
            ps.setString(8, i.outcome());
            ps.setString(9, i.timerEvent());
            setLong(ps, 10, i.timerDue());
            ps.setString(11, e.at());
            ps.setString(12, e.at());
            setRef(ps, 13, i.caller());
            ps.setString(15, i.session());
            ps.setString(16, key);
            ps.setString(17, from);
            setEntry(ps, 18, i.id(), i.etag(), e);
            return ps.executeUpdate();
        });
    }

    /** A candidate's share, as stored, the key of the instance that leads to a new one, and the user of its session; null for each there is none of. */
    record Choice(int share, String key, String user) {}

    /** What decides the version a new instance of a journey starts on, when it has a candidate, {@code version}. */
    Choice choice(String journey, int version, String from, String session) throws SQLException {
        return with(c -> {
            PreparedStatement ps = c.prepare("""
                    SELECT (SELECT share FROM releases WHERE journey = ? AND version = ? ORDER BY id DESC LIMIT 1),
                      (SELECT release_key FROM instances WHERE id = ?), (SELECT user_id FROM sessions WHERE id = ?)""");
            ps.setString(1, journey);
            ps.setInt(2, version);
            ps.setString(3, from);
            ps.setString(4, session);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return new Choice(rs.getInt(1), rs.getString(2), rs.getString(3));
            }
        });
    }

    void addShare(String journey, int version, int share, String by, String reason, String at) throws SQLException {
        with(c -> {
            PreparedStatement ps = c.prepare("INSERT INTO releases (journey, version, share, changed_by, reason, at) VALUES (?, ?, ?, ?, ?, ?)");
            ps.setString(1, journey);
            ps.setInt(2, version);
            ps.setInt(3, share);
            ps.setString(4, by);
            ps.setString(5, reason);
            ps.setString(6, at);
            return ps.executeUpdate();
        });
    }

    /** Every change to a candidate's share, the latest first. */
    List<Release.Change> shares(String journey, int version) throws SQLException {
        return with(c -> {
            PreparedStatement ps = c.prepare("SELECT share, changed_by, reason, at FROM releases WHERE journey = ? AND version = ? ORDER BY id DESC");
            ps.setString(1, journey);
            ps.setInt(2, version);
            List<Release.Change> out = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) out.add(new Release.Change(rs.getInt(1) / 100.0, rs.getString(2), rs.getString(3), rs.getString(4)));
            }
            return out;
        });
    }

    /** The stored session with this id, and the instance with this id and whose it is, in one round trip. */
    Seen access(String session, String instance) throws SQLException {
        return with(c -> {
            PreparedStatement ps = c.prepare("""
                    SELECT c.id, c.user_id, c.ended_at, c.signed_in_at, c.sign_in_level, i.journey, i.session_id, o.user_id
                    FROM (SELECT 1) AS one LEFT JOIN sessions c ON c.id = ? LEFT JOIN instances i ON i.id = ? AND i.redacted_at IS NULL LEFT JOIN sessions o ON o.id = i.session_id""");
            ps.setString(1, session);
            ps.setString(2, instance);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                StoredSession stored = rs.getString(1) == null ? null : session(rs, 2);
                String journey = rs.getString(6);
                return new Seen(stored, journey == null ? null : new Access.Target(journey, instance, rs.getString(7), rs.getString(8)));
            }
        });
    }

    /**
     * Stores a session, or gives a stored one without a user this one, and returns it as it then is. A
     * session keeps its first user, and takes none once it has ended.
     */
    StoredSession saveSession(String id, String user, String at) throws SQLException {
        return with(c -> {
            PreparedStatement ps = c.prepare("""
                    INSERT INTO sessions (id, user_id, created_at) VALUES (?, ?, ?)
                    ON CONFLICT (id) DO UPDATE SET user_id = CASE WHEN sessions.ended_at IS NULL THEN COALESCE(sessions.user_id, excluded.user_id) ELSE sessions.user_id END
                    RETURNING user_id, ended_at, signed_in_at, sign_in_level""");
            ps.setString(1, id);
            ps.setString(2, user);
            ps.setString(3, at);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                return session(rs, 1);
            }
        });
    }

    /** The session in four columns from {@code at}: user_id, ended_at, signed_in_at and sign_in_level. */
    private static StoredSession session(ResultSet rs, int at) throws SQLException {
        long signedIn = rs.getLong(at + 2);
        Instant signedInAt = rs.wasNull() ? null : Instant.ofEpochMilli(signedIn);
        return new StoredSession(rs.getString(at), rs.getString(at + 1) != null, signedInAt, rs.getString(at + 3));
    }

    /** Signs a session in or out outside any transition. Throws SessionTaken when a sign-in finds it ended or with another user. */
    void changeSession(SessionChange change) throws SQLException {
        with(c -> {
            apply(c, change);
            return null;
        });
        if (change.end()) announceEnded(change.session().id());
    }

    private static void apply(Conn c, SessionChange change) throws SQLException {
        Session s = change.session();
        String now = Instant.now().toString();
        if (change.signIn()) {
            PreparedStatement ps = c.prepare("""
                    INSERT INTO sessions (id, user_id, created_at, signed_in_at, sign_in_level) VALUES (?, ?, ?, ?, ?)
                    ON CONFLICT (id) DO UPDATE SET user_id = excluded.user_id, signed_in_at = excluded.signed_in_at, sign_in_level = excluded.sign_in_level
                    WHERE sessions.ended_at IS NULL AND (sessions.user_id IS NULL OR sessions.user_id = excluded.user_id)""");
            ps.setString(1, s.id());
            ps.setString(2, s.user());
            ps.setString(3, now);
            ps.setLong(4, s.signedInAt().toEpochMilli());
            ps.setString(5, s.level());
            if (ps.executeUpdate() != 1) throw new SessionTaken();
        }
        if (change.end()) {
            PreparedStatement ps = c.prepare("""
                    INSERT INTO sessions (id, user_id, created_at, ended_at) VALUES (?, ?, ?, ?)
                    ON CONFLICT (id) DO UPDATE SET ended_at = COALESCE(sessions.ended_at, excluded.ended_at)""");
            ps.setString(1, s.id());
            ps.setString(2, s.user());
            ps.setString(3, now);
            ps.setString(4, now);
            ps.executeUpdate();
        }
    }

    /** Tells change streams in every engine process that a session has ended. One that is not told ends at its next keep-alive. */
    private void announceEnded(String session) {
        try {
            with(c -> {
                PreparedStatement ps = c.prepare("SELECT pg_notify(?, ?)");
                ps.setString(1, Changes.ENDED_CHANNEL);
                ps.setString(2, session);
                ps.executeQuery().close();
                return null;
            });
        } catch (SQLException e) {
            System.err.println("could not announce that a session ended: " + e.getMessage());
        }
    }

    /** Reads only the columns an instance needs, which makes each read cheaper to decode. */
    Instance get(String id) throws SQLException {
        return with(c -> {
            PreparedStatement ps = c.prepare("""
                    SELECT journey, version, state, context, etag, final, outcome, timer_event, timer_due, timer_left, fallback_since,
                      next_journey, next_id, call_journey, call_id, caller_journey, caller_id, session_id
                    FROM instances WHERE id = ? AND redacted_at IS NULL""");
            ps.setString(1, id);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                long due = rs.getLong("timer_due");
                Long timerDue = rs.wasNull() ? null : due;
                long left = rs.getLong("timer_left");
                Long timerLeft = rs.wasNull() ? null : left;
                long since = rs.getLong("fallback_since");
                Long fallbackSince = rs.wasNull() ? null : since;
                return new Instance(
                        id,
                        rs.getString("journey"),
                        rs.getInt("version"),
                        rs.getString("state"),
                        Json.obj(Json.parse(rs.getString("context"))),
                        rs.getInt("etag"),
                        rs.getBoolean("final"),
                        rs.getString("outcome"),
                        rs.getString("timer_event"),
                        timerDue,
                        timerLeft,
                        fallbackSince,
                        ref(rs, "next"),
                        ref(rs, "call"),
                        ref(rs, "caller"),
                        rs.getString("session_id"));
            }
        });
    }

    /**
     * Marks the step a fallback from now, and counts it, pausing the timer to pausedDue with left
     * when they are not null. Only while the instance is still at etag and not already a fallback, so
     * two answers at once count it once: true when this call marked it.
     */
    boolean startFallback(String id, int etag, long now, Long pausedDue, Long left) throws SQLException {
        return with(c -> {
            PreparedStatement ps = c.prepare("""
                    UPDATE instances SET fallback_since = ?, fallbacks = fallbacks + 1,
                      timer_due = COALESCE(?::bigint, timer_due), timer_left = COALESCE(?::bigint, timer_left)
                    WHERE id = ? AND etag = ? AND fallback_since IS NULL""");
            ps.setLong(1, now);
            setLong(ps, 2, pausedDue);
            setLong(ps, 3, left);
            ps.setString(4, id);
            ps.setInt(5, etag);
            return ps.executeUpdate() == 1;
        });
    }

    /**
     * Ends a fallback at now: its time is added to fallback_ms, and the timer resumes with due when it
     * was paused. Only while the instance is still at etag and in the fallback that was read.
     */
    void endFallback(String id, int etag, Long since, long now, Long due) throws SQLException {
        with(c -> {
            PreparedStatement ps = c.prepare("""
                    UPDATE instances SET fallback_ms = fallback_ms + COALESCE(?::bigint - fallback_since, 0), fallback_since = NULL,
                      timer_due = COALESCE(?::bigint, timer_due), timer_left = NULL
                    WHERE id = ? AND etag = ? AND fallback_since IS NOT DISTINCT FROM ?::bigint""");
            ps.setLong(1, now);
            setLong(ps, 2, due);
            ps.setString(3, id);
            ps.setInt(4, etag);
            setLong(ps, 5, since);
            return ps.executeUpdate();
        });
    }

    /**
     * Saves a transition if the instance is still at expectedEtag; returns false on a conflict. With a
     * change to the session that acts, both are saved in one transaction, or neither: SessionTaken is
     * thrown when the session has ended or has another user by now.
     */
    boolean update(Instance i, int expectedEtag, Entry e, SessionChange change) throws SQLException {
        boolean saved = with(c -> {
            if (change == null) return update(c, i, expectedEtag, e);
            c.db.setAutoCommit(false);
            try {
                boolean updated = update(c, i, expectedEtag, e);
                if (updated) apply(c, change);
                c.db.commit();
                return updated;
            } catch (SQLException | RuntimeException failed) {
                c.db.rollback();
                throw failed;
            } finally {
                c.db.setAutoCommit(true);
            }
        });
        if (!saved) return false;
        announcer.announce(i.id(), i.etag());
        if (change != null && change.end()) announceEnded(change.session().id());
        return true;
    }

    private static boolean update(Conn c, Instance i, int expectedEtag, Entry e) throws SQLException {
        PreparedStatement ps = c.prepare("""
                WITH u AS (
                  UPDATE instances SET state = ?, context = ?, etag = ?, final = ?, outcome = ?,
                    timer_event = ?, timer_due = ?, timer_left = NULL,
                    fallback_ms = fallback_ms + COALESCE(?::bigint - fallback_since, 0), fallback_since = NULL, updated_at = ?,
                    next_journey = ?, next_id = ?, call_journey = ?, call_id = ?
                  WHERE id = ? AND etag = ? RETURNING id)
                INSERT INTO history (instance, seq, event, from_state, to_state, channel, at, client, actor)
                SELECT id, ?, ?, ?, ?, ?, ?, ?, ? FROM u""");
        ps.setString(1, i.state());
        ps.setString(2, Json.write(i.context()));
        ps.setInt(3, i.etag());
        ps.setBoolean(4, i.fin());
        ps.setString(5, i.outcome());
        ps.setString(6, i.timerEvent());
        setLong(ps, 7, i.timerDue());
        ps.setLong(8, Instant.parse(e.at()).toEpochMilli());
        ps.setString(9, e.at());
        setRef(ps, 10, i.next());
        setRef(ps, 12, i.call());
        ps.setString(14, i.id());
        ps.setInt(15, expectedEtag);
        ps.setInt(16, i.etag());
        ps.setString(17, e.event());
        ps.setString(18, e.from());
        ps.setString(19, e.to());
        ps.setString(20, e.channel());
        ps.setString(21, e.at());
        ps.setString(22, e.client());
        ps.setString(23, e.actor());
        return ps.executeUpdate() == 1;
    }

    List<Map<String, Object>> history(String id) throws SQLException {
        return with(c -> {
            List<Map<String, Object>> entries = new ArrayList<>();
            PreparedStatement ps = c.prepare(
                    "SELECT seq, event, from_state, to_state, channel, client, actor, at FROM history WHERE instance = ? ORDER BY seq");
            ps.setString(1, id);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> e = new LinkedHashMap<>();
                    e.put("seq", rs.getInt(1));
                    e.put("event", rs.getString(2));
                    e.put("from", rs.getString(3));
                    e.put("to", rs.getString(4));
                    e.put("channel", rs.getString(5));
                    e.put("client", rs.getString(6));
                    e.put("actor", rs.getString(7));
                    e.put("at", rs.getString(8));
                    entries.add(e);
                }
            }
            return entries;
        });
    }

    // The instances of a journey whose last event was before a time, and that ended in any other
    // outcome than "abandoned" (false); or that ended in it, or still run with neither a timer to come
    // after now nor a called journey to wait for (true). One a caller has yet to take the outcome of is left.
    // With a version, only the instances on it (true), or only the others.
    private static final String EXPIRED = """
            i.journey = ? AND i.redacted_at IS NULL AND i.updated_at COLLATE "C" < ?
            AND CASE WHEN i.final THEN (i.outcome IS NOT DISTINCT FROM 'abandoned') = ? AND NOT EXISTS (SELECT 1 FROM instances c WHERE c.call_id = i.id)
              ELSE ? AND i.call_id IS NULL AND COALESCE(i.timer_due, 0) <= ? END
            AND (?::integer IS NULL OR (i.version = ?) = ?)
            LIMIT ?""";

    /** Which of a journey's instances: only those on this version, or only those on any other. A null version is all of them. */
    record OnVersion(Integer version, boolean only) {}

    private static void setExpired(PreparedStatement ps, String journey, boolean abandoned, String before, long now, int limit, OnVersion of) throws SQLException {
        ps.setString(1, journey);
        ps.setString(2, before);
        ps.setBoolean(3, abandoned);
        ps.setBoolean(4, abandoned);
        ps.setLong(5, now);
        ps.setObject(6, of.version(), java.sql.Types.INTEGER);
        ps.setObject(7, of.version(), java.sql.Types.INTEGER);
        ps.setBoolean(8, of.only());
        ps.setInt(9, limit);
    }

    /**
     * Removes up to {@code limit} instances of a journey whose last event was before {@code before}, with
     * their history, in one statement, and returns how many. What health counts is kept, without anything
     * that says whose they were. One that is being changed is left for the next time.
     */
    int remove(String journey, boolean abandoned, String before, long now, int limit, OnVersion of) throws SQLException {
        return with(c -> {
            PreparedStatement ps = c.prepare("""
                    WITH gone AS (
                      DELETE FROM instances WHERE id = ANY(ARRAY(SELECT i.id FROM instances i WHERE %s FOR UPDATE SKIP LOCKED))
                      RETURNING id, etag, journey, version, final, outcome, created_at, updated_at, fallbacks, fallback_ms),
                    kept AS (
                      INSERT INTO past_instances (journey, version, final, outcome, created_at, updated_at, channel, fallbacks, fallback_ms)
                      SELECT g.journey, g.version, g.final, g.outcome, g.created_at, g.updated_at, h.channel, g.fallbacks, g.fallback_ms
                      FROM gone g LEFT JOIN history h ON h.instance = g.id AND h.seq = 1),
                    entries AS (DELETE FROM history h USING gone g WHERE h.instance = g.id)
                    SELECT id, etag FROM gone""".formatted(EXPIRED));
            setExpired(ps, journey, abandoned, before, now, limit, of);
            List<String> ids = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) gone(rs, ids);
            }
            announceRemoved(c, ids);
            return ids.size();
        });
    }

    /** An instance to redact. */
    record Expired(String id, int version, int etag, Map<String, Object> context) {}

    /** Up to {@code limit} instances that remove would take, with what it takes to redact them instead. */
    List<Expired> expired(String journey, boolean abandoned, String before, long now, int limit, OnVersion of) throws SQLException {
        return with(c -> {
            List<Expired> out = new ArrayList<>();
            PreparedStatement ps = c.prepare("SELECT i.id, i.version, i.etag, i.context FROM instances i WHERE " + EXPIRED);
            setExpired(ps, journey, abandoned, before, now, limit, of);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) out.add(new Expired(rs.getString(1), rs.getInt(2), rs.getInt(3), Json.obj(Json.parse(rs.getString(4)))));
            }
            return out;
        });
    }

    /**
     * Leaves an instance only this context, if it is still at etag: false when it is not. It has no
     * session and no timer then, and its history no longer says who acted. updated_at stays, as health
     * measures by it.
     */
    boolean redact(String id, int etag, Map<String, Object> context, String at) throws SQLException {
        boolean done = with(c -> {
            PreparedStatement ps = c.prepare("""
                    WITH u AS (
                      UPDATE instances SET context = ?, etag = etag + 1, redacted_at = ?, session_id = NULL, release_key = NULL, timer_event = NULL, timer_due = NULL, timer_left = NULL
                      WHERE id = ? AND etag = ? AND redacted_at IS NULL RETURNING id, etag, state),
                    actors AS (UPDATE history SET actor = NULL WHERE instance IN (SELECT id FROM u) AND actor <> 'system')
                    INSERT INTO history (instance, seq, event, from_state, to_state, channel, client, at, actor)
                    SELECT id, etag, 'redacted', state, state, 'system', NULL, ?, 'system' FROM u""");
            ps.setString(1, Json.write(context));
            ps.setString(2, at);
            ps.setString(3, id);
            ps.setInt(4, etag);
            ps.setString(5, at);
            if (ps.executeUpdate() != 1) return false;
            announceRemoved(c, List.of(id));
            return true;
        });
        if (done) announcer.announce(id, etag + 1);
        return done;
    }

    // Open streams hear of it as of any change, and find the instance gone.
    private void gone(ResultSet rs, List<String> ids) throws SQLException {
        announcer.announce(rs.getString(1), rs.getInt(2) + 1);
        ids.add(rs.getString(1));
    }

    // An engine that does not hear it finds out by itself within a minute.
    private static void announceRemoved(Conn c, List<String> ids) {
        if (ids.isEmpty()) return;
        try {
            PreparedStatement ps = c.prepare("SELECT pg_notify(?, p) FROM unnest(?::text[]) AS p");
            ps.setString(1, Changes.REMOVED_CHANNEL);
            ps.setArray(2, ps.getConnection().createArrayOf("text", ids.toArray()));
            ps.executeQuery().close();
        } catch (SQLException e) {
            org.slf4j.LoggerFactory.getLogger(Store.class).error("could not announce that instances are gone: {}", e.getMessage());
        }
    }

    /** An instance to erase, once the time its journey must keep it has passed. */
    record ToErase(String id, String journey, int version, String updatedAt, boolean finished) {}

    /** Whose instances to erase: exactly one is not null. */
    record ErasureTarget(String instance, String session, String user) {}

    private static List<ToErase> toErase(PreparedStatement ps) throws SQLException {
        List<ToErase> out = new ArrayList<>();
        try (ResultSet rs = ps.executeQuery()) {
            while (rs.next()) out.add(new ToErase(rs.getString(1), rs.getString(2), rs.getInt(3), rs.getString(4), rs.getBoolean(5)));
        }
        return out;
    }

    /** Records that a session, or a user's sessions, are to be erased. */
    void requestSessionErasure(String session, String user, String at) throws SQLException {
        with(c -> {
            PreparedStatement ps = c.prepare("UPDATE sessions SET erase_requested_at = ? WHERE id = ?::text OR user_id = ?::text");
            ps.setString(1, at);
            ps.setString(2, session);
            ps.setString(3, user);
            return ps.executeUpdate();
        });
    }

    /**
     * Records that an instance, or those of a session or of a user's sessions, are to be erased, with every
     * instance linked to them by then or call, either way. Returns them all, also those asked for before.
     */
    List<ToErase> requestErasure(ErasureTarget target, String at) throws SQLException {
        return with(c -> {
            PreparedStatement ps = c.prepare("""
                    WITH RECURSIVE found(id) AS (
                      (SELECT id FROM instances WHERE id = ?::text
                       UNION ALL SELECT id FROM instances WHERE session_id = ?::text
                       UNION ALL SELECT i.id FROM sessions s JOIN instances i ON i.session_id = s.id WHERE s.user_id = ?::text)
                      UNION
                      SELECT l.id FROM found f CROSS JOIN LATERAL (
                        SELECT unnest(ARRAY[a.next_id, a.call_id, a.caller_id]) AS id FROM instances a WHERE a.id = f.id
                        UNION ALL SELECT b.id FROM instances b WHERE b.next_id = f.id
                        UNION ALL SELECT b.id FROM instances b WHERE b.call_id = f.id
                        UNION ALL SELECT b.id FROM instances b WHERE b.caller_id = f.id) l WHERE l.id IS NOT NULL)
                    UPDATE instances SET erase_requested_at = COALESCE(erase_requested_at, ?) WHERE id IN (SELECT id FROM found)
                    RETURNING id, journey, version, updated_at, final AND outcome IS DISTINCT FROM 'abandoned'""");
            ps.setString(1, target.instance());
            ps.setString(2, target.session());
            ps.setString(3, target.user());
            ps.setString(4, at);
            return toErase(ps);
        });
    }

    /** One instance of each journey and version that still has instances to erase. */
    List<ToErase> erasureJourneys() throws SQLException {
        return with(c -> toErase(c.prepare(
                "SELECT DISTINCT ON (journey, version) id, journey, version, updated_at, final AND outcome IS DISTINCT FROM 'abandoned' FROM instances WHERE erase_requested_at IS NOT NULL")));
    }

    /** Up to {@code limit} instances to erase of one's journey and version. Unless {@code before} is null, the finished ones only if their last event was before it. */
    List<ToErase> dueErasures(ToErase of, String before, int limit) throws SQLException {
        return with(c -> {
            PreparedStatement ps = c.prepare("""
                    SELECT id, journey, version, updated_at, final AND outcome IS DISTINCT FROM 'abandoned' FROM instances
                    WHERE erase_requested_at IS NOT NULL AND journey = ? AND version = ? AND (?::text IS NULL OR updated_at COLLATE "C" < ? OR NOT (final AND outcome IS DISTINCT FROM 'abandoned')) LIMIT ?""");
            ps.setString(1, of.journey());
            ps.setInt(2, of.version());
            ps.setString(3, before);
            ps.setString(4, before);
            ps.setInt(5, limit);
            return toErase(ps);
        });
    }

    /** How many instances were deleted, and the ids of those they had started. */
    record Erased(int count, List<String> linked) {}

    /**
     * Deletes instances with their history. Unless {@code before} is null, it takes the finished ones only
     * if their last event was before it. It waits for a step being saved. One that still ran counts as started but not
     * finished, with the outcome "erased", so it does not weigh on its journey's health.
     */
    Erased erase(List<String> ids, String before, String at) throws SQLException {
        return with(c -> {
            PreparedStatement ps = c.prepare("""
                    WITH gone AS (
                      DELETE FROM instances WHERE id = ANY(?::text[]) AND (?::text IS NULL OR updated_at COLLATE "C" < ? OR NOT (final AND outcome IS DISTINCT FROM 'abandoned'))
                      RETURNING id, etag, journey, version, final, outcome, created_at, updated_at, fallbacks, fallback_ms, redacted_at, next_id, call_id),
                    kept AS (
                      INSERT INTO past_instances (journey, version, final, outcome, created_at, updated_at, channel, fallbacks, fallback_ms)
                      SELECT g.journey, g.version, g.final, CASE WHEN g.final OR g.redacted_at IS NOT NULL THEN g.outcome ELSE 'erased' END, g.created_at,
                        CASE WHEN g.final OR g.redacted_at IS NOT NULL THEN g.updated_at ELSE ? END, h.channel, g.fallbacks, g.fallback_ms
                      FROM gone g LEFT JOIN history h ON h.instance = g.id AND h.seq = 1),
                    entries AS (DELETE FROM history h USING gone g WHERE h.instance = g.id)
                    SELECT id, etag, next_id, call_id FROM gone""");
            ps.setArray(1, ps.getConnection().createArrayOf("text", ids.toArray()));
            ps.setString(2, before);
            ps.setString(3, before);
            ps.setString(4, at);
            List<String> gone = new ArrayList<>();
            List<String> linked = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    gone(rs, gone);
                    if (rs.getString(3) != null) linked.add(rs.getString(3));
                    if (rs.getString(4) != null) linked.add(rs.getString(4));
                }
            }
            announceRemoved(c, gone);
            return new Erased(gone.size(), linked);
        });
    }

    /**
     * Ends the sessions to be erased that no instance belongs to any more, and forgets whose they were.
     * Their ids stay, so that they stay ended.
     */
    void forgetSessions(String at) throws SQLException {
        List<String> ended = with(c -> {
            PreparedStatement ps = c.prepare("""
                    UPDATE sessions s SET user_id = NULL, signed_in_at = NULL, sign_in_level = NULL, ended_at = COALESCE(s.ended_at, ?), erase_requested_at = NULL
                    WHERE s.erase_requested_at IS NOT NULL AND NOT EXISTS (SELECT 1 FROM instances i WHERE i.session_id = s.id) RETURNING s.id""");
            ps.setString(1, at);
            List<String> ids = new ArrayList<>();
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) ids.add(rs.getString(1));
            }
            return ids;
        });
        for (String id : ended) announceEnded(id);
    }

    /** The instances that wait for a journey they called whose instance is gone. */
    List<String> lostCalls() throws SQLException {
        return with(c -> {
            List<String> ids = new ArrayList<>();
            try (ResultSet rs = c.prepare("""
                    SELECT c.id FROM instances c WHERE c.call_id IS NOT NULL AND NOT c.final
                    AND NOT EXISTS (SELECT 1 FROM instances called WHERE called.id = c.call_id AND called.redacted_at IS NULL)""").executeQuery()) {
                while (rs.next()) ids.add(rs.getString(1));
            }
            return ids;
        });
    }

    /** Removes the sessions no instance belongs to that started, signed in and ended, if they did, before {@code before}. */
    void removeSessions(long before) throws SQLException {
        with(c -> {
            PreparedStatement ps = c.prepare("""
                    DELETE FROM sessions s WHERE s.created_at COLLATE "C" < ? AND COALESCE(s.ended_at, '') COLLATE "C" < ? AND COALESCE(s.signed_in_at, 0) < ?
                    AND NOT EXISTS (SELECT 1 FROM instances i WHERE i.session_id = s.id)""");
            String at = Instant.ofEpochMilli(before).toString();
            ps.setString(1, at);
            ps.setString(2, at);
            ps.setLong(3, before);
            return ps.executeUpdate();
        });
    }

    /** Every instance with the channel that started it, for the health dashboard, also those since removed. */
    List<Health.Row> healthRows() throws SQLException {
        return with(c -> {
            List<Health.Row> out = new ArrayList<>();
            try (ResultSet rs = c.prepare("""
                    SELECT i.journey, i.version, i.final, i.outcome, i.created_at, i.updated_at, h.channel, i.fallbacks, i.fallback_ms
                    FROM instances i LEFT JOIN history h ON h.instance = i.id AND h.seq = 1
                    UNION ALL SELECT journey, version, final, outcome, created_at, updated_at, channel, fallbacks, fallback_ms FROM past_instances""").executeQuery()) {
                while (rs.next()) {
                    String channel = rs.getString("channel");
                    out.add(new Health.Row(rs.getString("journey"), rs.getInt("version"), rs.getBoolean("final"), rs.getString("outcome"),
                            rs.getString("created_at"), rs.getString("updated_at"), channel == null ? "unknown" : channel,
                            rs.getInt("fallbacks"), rs.getLong("fallback_ms")));
                }
            }
            return out;
        });
    }

    List<String> dueTimers(long now) throws SQLException {
        return with(c -> {
            List<String> ids = new ArrayList<>();
            PreparedStatement ps = c.prepare(
                    "SELECT id FROM instances WHERE timer_due IS NOT NULL AND timer_due <= ? ORDER BY timer_due");
            ps.setLong(1, now);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) ids.add(rs.getString(1));
            }
            return ids;
        });
    }

    /** The ended instances whose caller still waits for them. */
    List<String> endedCalls() throws SQLException {
        return with(c -> {
            List<String> ids = new ArrayList<>();
            try (ResultSet rs = c.prepare("""
                    SELECT called.id FROM instances caller JOIN instances called ON called.id = caller.call_id
                    WHERE caller.call_id IS NOT NULL AND called.final""").executeQuery()) {
                while (rs.next()) ids.add(rs.getString(1));
            }
            return ids;
        });
    }

    /** The instance named by the columns {name}_journey and {name}_id, or null. */
    private static Instance.Ref ref(ResultSet rs, String name) throws SQLException {
        String journey = rs.getString(name + "_journey");
        return journey == null ? null : new Instance.Ref(journey, rs.getString(name + "_id"));
    }

    private static void setRef(PreparedStatement ps, int first, Instance.Ref ref) throws SQLException {
        ps.setString(first, ref == null ? null : ref.journey());
        ps.setString(first + 1, ref == null ? null : ref.id());
    }

    private static void setEntry(PreparedStatement ps, int first, String id, int seq, Entry e) throws SQLException {
        ps.setString(first, id);
        ps.setInt(first + 1, seq);
        ps.setString(first + 2, e.event());
        ps.setString(first + 3, e.from());
        ps.setString(first + 4, e.to());
        ps.setString(first + 5, e.channel());
        ps.setString(first + 6, e.at());
        ps.setString(first + 7, e.client());
        ps.setString(first + 8, e.actor());
    }

    private static void setLong(PreparedStatement ps, int index, Long value) throws SQLException {
        if (value == null) ps.setNull(index, Types.BIGINT);
        else ps.setLong(index, value);
    }

    @Override
    public void close() throws SQLException {
        announcer.close();
        for (Conn c : all) c.close();
    }
}
