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
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/** SQLite persistence, with the same tables as the other engines. One connection, used one call at a time. */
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

    private final Connection db;

    Store(Path path) throws Exception {
        Files.createDirectories(path.toAbsolutePath().getParent());
        db = DriverManager.getConnection("jdbc:sqlite:" + path);
        try (Statement st = db.createStatement()) {
            st.execute("PRAGMA journal_mode = WAL");
            st.execute("PRAGMA busy_timeout = 5000");
            for (String sql : SCHEMA) st.execute(sql);
        }
    }

    /** Stores a journey version; returns true when it replaced a different body under the same version. */
    synchronized boolean saveDefinition(String journey, int version, String body) throws SQLException {
        String existing = definitionBody(journey, version);
        if (body.equals(existing)) return false;
        try (PreparedStatement ps = db.prepareStatement("INSERT OR REPLACE INTO definitions (journey, version, body) VALUES (?, ?, ?)")) {
            ps.setString(1, journey);
            ps.setInt(2, version);
            ps.setString(3, body);
            ps.executeUpdate();
        }
        return existing != null;
    }

    synchronized String definitionBody(String journey, int version) throws SQLException {
        try (PreparedStatement ps = db.prepareStatement("SELECT body FROM definitions WHERE journey = ? AND version = ?")) {
            ps.setString(1, journey);
            ps.setInt(2, version);
            try (ResultSet rs = ps.executeQuery()) {
                return rs.next() ? rs.getString(1) : null;
            }
        }
    }

    synchronized void insert(Instance i, Entry entry) throws SQLException {
        inTransaction(() -> {
            try (PreparedStatement ps = db.prepareStatement("""
                    INSERT INTO instances (id, journey, version, state, context, etag, final, outcome, timer_event, timer_due, created_at, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)""")) {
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
            }
            addHistory(i.id(), entry);
            return true;
        });
    }

    synchronized Instance get(String id) throws SQLException {
        try (PreparedStatement ps = db.prepareStatement("SELECT * FROM instances WHERE id = ?")) {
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
        }
    }

    /** Saves a transition if the instance is still at expectedEtag; returns false on a conflict. */
    synchronized boolean update(Instance i, int expectedEtag, Entry entry) throws SQLException {
        return inTransaction(() -> {
            try (PreparedStatement ps = db.prepareStatement("""
                    UPDATE instances SET state = ?, context = ?, etag = ?, final = ?, outcome = ?,
                      timer_event = ?, timer_due = ?, updated_at = ?
                    WHERE id = ? AND etag = ?""")) {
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
            }
            addHistory(i.id(), entry);
            return true;
        });
    }

    synchronized List<Map<String, Object>> history(String id) throws SQLException {
        List<Map<String, Object>> entries = new ArrayList<>();
        try (PreparedStatement ps = db.prepareStatement(
                "SELECT seq, event, from_state, to_state, channel, at FROM history WHERE instance = ? ORDER BY seq")) {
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
        }
        return entries;
    }

    /** Every instance with the channel that started it, for the health dashboard. */
    synchronized List<Health.Row> healthRows() throws SQLException {
        List<Health.Row> out = new ArrayList<>();
        try (PreparedStatement ps = db.prepareStatement("""
                SELECT i.journey, i.final, i.outcome, i.created_at, i.updated_at, h.channel
                FROM instances i LEFT JOIN history h ON h.instance = i.id AND h.seq = 1""");
                ResultSet rs = ps.executeQuery()) {
            while (rs.next()) {
                String channel = rs.getString("channel");
                out.add(new Health.Row(rs.getString("journey"), rs.getInt("final") == 1, rs.getString("outcome"),
                        rs.getString("created_at"), rs.getString("updated_at"), channel == null ? "unknown" : channel));
            }
        }
        return out;
    }

    synchronized List<String> dueTimers(long now) throws SQLException {
        List<String> ids = new ArrayList<>();
        try (PreparedStatement ps = db.prepareStatement(
                "SELECT id FROM instances WHERE timer_due IS NOT NULL AND timer_due <= ? ORDER BY timer_due")) {
            ps.setLong(1, now);
            try (ResultSet rs = ps.executeQuery()) {
                while (rs.next()) ids.add(rs.getString(1));
            }
        }
        return ids;
    }

    private void addHistory(String id, Entry e) throws SQLException {
        int n;
        try (PreparedStatement ps = db.prepareStatement("SELECT COUNT(*) FROM history WHERE instance = ?")) {
            ps.setString(1, id);
            try (ResultSet rs = ps.executeQuery()) {
                rs.next();
                n = rs.getInt(1);
            }
        }
        try (PreparedStatement ps = db.prepareStatement(
                "INSERT INTO history (instance, seq, event, from_state, to_state, channel, at) VALUES (?, ?, ?, ?, ?, ?, ?)")) {
            ps.setString(1, id);
            ps.setInt(2, n + 1);
            ps.setString(3, e.event());
            ps.setString(4, e.from());
            ps.setString(5, e.to());
            ps.setString(6, e.channel());
            ps.setString(7, e.at());
            ps.executeUpdate();
        }
    }

    private interface Work {
        boolean run() throws SQLException;
    }

    private boolean inTransaction(Work work) throws SQLException {
        db.setAutoCommit(false);
        try {
            boolean ok = work.run();
            if (ok) db.commit();
            else db.rollback();
            return ok;
        } catch (SQLException | RuntimeException e) {
            db.rollback();
            throw e;
        } finally {
            db.setAutoCommit(true);
        }
    }

    private static void setLong(PreparedStatement ps, int index, Long value) throws SQLException {
        if (value == null) ps.setNull(index, Types.INTEGER);
        else ps.setLong(index, value);
    }

    @Override
    public synchronized void close() throws SQLException {
        db.close();
    }
}
