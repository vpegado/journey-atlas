package journeyatlas.engine;

import java.nio.file.Files;
import java.nio.file.Path;
import java.sql.Connection;
import java.sql.DriverManager;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Types;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;

/**
 * SQLite persistence, with the same tables as the other engines. Writes go through one connection,
 * one call at a time. Reads borrow one of several read-only connections, so they run alongside
 * the writer and each other. SQLite's write-ahead log shows a reader every committed write, and a
 * write commits before it returns.
 */
final class Store implements AutoCloseable {
    record Entry(String event, String from, String to, String channel, String at) {}

    private static final String[] SCHEMA = {
        """
        CREATE TABLE IF NOT EXISTS definitions (
          journey TEXT NOT NULL, version INTEGER NOT NULL, body TEXT NOT NULL,
          PRIMARY KEY (journey, version))""",
        """
        CREATE TABLE IF NOT EXISTS instances (
          id TEXT PRIMARY KEY, journey TEXT NOT NULL, version INTEGER NOT NULL,
          state TEXT NOT NULL, context TEXT NOT NULL, etag INTEGER NOT NULL,
          final INTEGER NOT NULL DEFAULT 0, outcome TEXT,
          timer_event TEXT, timer_due INTEGER,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS instances_timer_due ON instances (timer_due) WHERE timer_due IS NOT NULL",
        """
        CREATE TABLE IF NOT EXISTS history (
          instance TEXT NOT NULL, seq INTEGER NOT NULL, event TEXT NOT NULL,
          from_state TEXT, to_state TEXT NOT NULL, channel TEXT NOT NULL, at TEXT NOT NULL,
          PRIMARY KEY (instance, seq))"""
    };

    /** A connection with its compiled statements, by SQL text, so each is prepared once. Used by one thread at a time. */
    private static final class Conn implements AutoCloseable {
        final Connection db;
        private final Map<String, PreparedStatement> statements = new HashMap<>();

        Conn(Path path, String... pragmas) throws SQLException {
            db = DriverManager.getConnection("jdbc:sqlite:" + path);
            try (Statement st = db.createStatement()) {
                for (String pragma : pragmas) st.execute(pragma);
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

    private final Conn writer;
    private final BlockingQueue<Conn> readers;
    private final List<Conn> allReaders = new ArrayList<>();

    Store(Path path) throws Exception {
        Files.createDirectories(path.toAbsolutePath().getParent());
        writer = new Conn(path, "PRAGMA journal_mode = WAL", "PRAGMA busy_timeout = 5000");
        try (Statement st = writer.db.createStatement()) {
            for (String sql : SCHEMA) st.execute(sql);
        }
        int n = Runtime.getRuntime().availableProcessors();
        readers = new ArrayBlockingQueue<>(n);
        for (int i = 0; i < n; i++) {
            Conn reader = new Conn(path, "PRAGMA busy_timeout = 5000", "PRAGMA query_only = ON");
            allReaders.add(reader);
            readers.add(reader);
        }
    }

    private interface Read<T> {
        T run(Conn c) throws SQLException;
    }

    /** Runs a read on a free read-only connection, waiting for one if all are busy. */
    private <T> T read(Read<T> work) throws SQLException {
        Conn c;
        try {
            c = readers.take();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new SQLException("interrupted while waiting for a connection", e);
        }
        try {
            return work.run(c);
        } finally {
            readers.add(c);
        }
    }

    private PreparedStatement prepare(String sql) throws SQLException {
        return writer.prepare(sql);
    }

    /** Stores a journey version; returns true when it replaced a different body under the same version. */
    synchronized boolean saveDefinition(String journey, int version, String body) throws SQLException {
        String existing = definitionBody(journey, version);
        if (body.equals(existing)) return false;
        PreparedStatement ps = prepare("INSERT OR REPLACE INTO definitions (journey, version, body) VALUES (?, ?, ?)");
        ps.setString(1, journey);
        ps.setInt(2, version);
        ps.setString(3, body);
        ps.executeUpdate();
        return existing != null;
    }

    String definitionBody(String journey, int version) throws SQLException {
        return read(c -> {
            PreparedStatement ps = c.prepare("SELECT body FROM definitions WHERE journey = ? AND version = ?");
            ps.setString(1, journey);
            ps.setInt(2, version);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? rs.getString(1) : null;
            }
        });
    }

    synchronized void insert(Instance i, Entry entry) throws SQLException {
        inTransaction(() -> {
            PreparedStatement ps = prepare("""
                    INSERT INTO instances (id, journey, version, state, context, etag, final, outcome, timer_event, timer_due, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""");
            ps.setString(1, i.id());
            ps.setString(2, i.journey());
            ps.setInt(3, i.version());
            ps.setString(4, i.state());
            ps.setString(5, Json.write(i.context()));
            ps.setInt(6, i.etag());
            ps.setInt(7, i.fin() ? 1 : 0);
            ps.setString(8, i.outcome());
            ps.setString(9, i.timerEvent());
            setLong(ps, 10, i.timerDue());
            ps.setString(11, i.createdAt());
            ps.setString(12, i.updatedAt());
            ps.executeUpdate();
            addHistory(i.id(), i.etag(), entry);
            return true;
        });
    }

    Instance get(String id) throws SQLException {
        return read(c -> {
            PreparedStatement ps = c.prepare("SELECT * FROM instances WHERE id = ?");
            ps.setString(1, id);
            try (ResultSet rs = ps.executeQuery()) {
                if (!rs.next()) return null;
                long due = rs.getLong("timer_due");
                Long timerDue = rs.wasNull() ? null : due;
                return new Instance(
                        rs.getString("id"),
                        rs.getString("journey"),
                        rs.getInt("version"),
                        rs.getString("state"),
                        Json.obj(Json.parse(rs.getString("context"))),
                        rs.getInt("etag"),
                        rs.getInt("final") == 1,
                        rs.getString("outcome"),
                        rs.getString("timer_event"),
                        timerDue,
                        rs.getString("created_at"),
                        rs.getString("updated_at"));
            }
        });
    }

    /** Saves a transition if the instance is still at expectedEtag; returns false on a conflict. */
    synchronized boolean update(Instance i, int expectedEtag, Entry entry) throws SQLException {
        return inTransaction(() -> {
            PreparedStatement ps = prepare("""
                    UPDATE instances SET state = ?, context = ?, etag = ?, final = ?, outcome = ?,
                      timer_event = ?, timer_due = ?, updated_at = ?
                    WHERE id = ? AND etag = ?""");
            ps.setString(1, i.state());
            ps.setString(2, Json.write(i.context()));
            ps.setInt(3, i.etag());
            ps.setInt(4, i.fin() ? 1 : 0);
            ps.setString(5, i.outcome());
            ps.setString(6, i.timerEvent());
            setLong(ps, 7, i.timerDue());
            ps.setString(8, i.updatedAt());
            ps.setString(9, i.id());
            ps.setInt(10, expectedEtag);
            if (ps.executeUpdate() != 1) return false;
            addHistory(i.id(), i.etag(), entry);
            return true;
        });
    }

    List<Map<String, Object>> history(String id) throws SQLException {
        return read(c -> {
            List<Map<String, Object>> entries = new ArrayList<>();
            PreparedStatement ps = c.prepare(
                    "SELECT seq, event, from_state, to_state, channel, at FROM history WHERE instance = ? ORDER BY seq");
            ps.setString(1, id);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) {
                    Map<String, Object> e = new LinkedHashMap<>();
                    e.put("seq", rs.getInt(1));
                    e.put("event", rs.getString(2));
                    e.put("from", rs.getString(3));
                    e.put("to", rs.getString(4));
                    e.put("channel", rs.getString(5));
                    e.put("at", rs.getString(6));
                    entries.add(e);
                }
            }
            return entries;
        });
    }

    /** Every instance with the channel that started it, for the health dashboard. */
    List<Health.Row> healthRows() throws SQLException {
        return read(c -> {
            List<Health.Row> out = new ArrayList<>();
            try (ResultSet rs = c.prepare("""
                    SELECT i.journey, i.final, i.outcome, i.created_at, i.updated_at, h.channel
                    FROM instances i LEFT JOIN history h ON h.instance = i.id AND h.seq = 1""").executeQuery()) {
                while (rs.next()) {
                    String channel = rs.getString("channel");
                    out.add(new Health.Row(rs.getString("journey"), rs.getInt("final") == 1, rs.getString("outcome"),
                            rs.getString("created_at"), rs.getString("updated_at"), channel == null ? "unknown" : channel));
                }
            }
            return out;
        });
    }

    List<String> dueTimers(long now) throws SQLException {
        return read(c -> {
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

    // An entry's seq is the etag its transition produced: every instance starts at etag 1 with one
    // entry, and every saved transition adds one entry and one to the etag.
    private void addHistory(String id, int seq, Entry e) throws SQLException {
        PreparedStatement ps = prepare(
                "INSERT INTO history (instance, seq, event, from_state, to_state, channel, at) VALUES (?, ?, ?, ?, ?, ?, ?)");
        ps.setString(1, id);
        ps.setInt(2, seq);
        ps.setString(3, e.event());
        ps.setString(4, e.from());
        ps.setString(5, e.to());
        ps.setString(6, e.channel());
        ps.setString(7, e.at());
        ps.executeUpdate();
    }

    private interface Work {
        boolean run() throws SQLException;
    }

    private boolean inTransaction(Work work) throws SQLException {
        writer.db.setAutoCommit(false);
        try {
            boolean ok = work.run();
            if (ok) writer.db.commit();
            else writer.db.rollback();
            return ok;
        } catch (SQLException | RuntimeException e) {
            writer.db.rollback();
            throw e;
        } finally {
            writer.db.setAutoCommit(true);
        }
    }

    private static void setLong(PreparedStatement ps, int index, Long value) throws SQLException {
        if (value == null) ps.setNull(index, Types.INTEGER);
        else ps.setLong(index, value);
    }

    @Override
    public synchronized void close() throws SQLException {
        for (Conn reader : allReaders) reader.close();
        writer.close();
    }
}
