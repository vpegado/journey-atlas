package journeyatlas.host;

import jakarta.servlet.http.HttpServletRequest;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.security.SecureRandom;
import java.sql.Connection;
import java.sql.PreparedStatement;
import java.sql.ResultSet;
import java.sql.SQLException;
import java.sql.Statement;
import java.sql.Types;
import java.time.Instant;
import java.util.Base64;
import java.util.HexFormat;
import java.util.concurrent.ArrayBlockingQueue;
import java.util.concurrent.BlockingQueue;
import java.util.regex.Matcher;
import java.util.regex.Pattern;
import journeyatlas.engine.Caller;
import journeyatlas.engine.JourneyAtlas;

/**
 * Session tokens this host issues itself, with no gateway in front: see "Tokens" in
 * engines/README.md. A token is 256 random bits; only its hash is stored, so the database holds
 * nothing that opens a session.
 */
final class Tokens implements AutoCloseable {
    private static final String[] SCHEMA = {
        """
        CREATE TABLE IF NOT EXISTS session_tokens (
          hash text PRIMARY KEY, session_id text NOT NULL, signed_in_at bigint, expires_at bigint NOT NULL)""",
        "CREATE INDEX IF NOT EXISTS session_tokens_expires_at ON session_tokens (expires_at)"
    };

    // A token is good for the sign-in it was issued for: signing the session in, which the engine
    // saves in its own table, ends every token from before at that same moment. One planted on
    // someone before they signed in is then worth nothing, with no moment in between.
    private static final String FIND = """
            SELECT t.session_id FROM session_tokens t LEFT JOIN sessions s ON s.id = t.session_id
            WHERE t.hash = ? AND t.expires_at > ? AND t.signed_in_at IS NOT DISTINCT FROM s.signed_in_at AND s.ended_at IS NULL""";

    // Issuing one also deletes some that have expired, so they do not pile up.
    private static final String ISSUE = """
            WITH expired AS (DELETE FROM session_tokens WHERE hash IN (SELECT hash FROM session_tokens WHERE expires_at <= ? LIMIT 100))
            INSERT INTO session_tokens (hash, session_id, signed_in_at, expires_at) VALUES (?, ?, ?, ?)""";

    private static final Pattern BEARER = Pattern.compile("^Bearer +([\\w-]+)$", Pattern.CASE_INSENSITIVE);
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int CONNECTIONS = 5;

    /** A place in the pool: its connection, or null until it is needed, also after one has failed. */
    private static final class Slot {
        Connection db;
    }

    private final String databaseUrl;
    private final long ttlMs;
    private final BlockingQueue<Slot> pool = new ArrayBlockingQueue<>(CONNECTIONS);

    Tokens(String databaseUrl, long ttlMs) throws SQLException {
        this.databaseUrl = databaseUrl;
        this.ttlMs = ttlMs;
        for (int i = 0; i < CONNECTIONS; i++) pool.add(new Slot());
        try (Connection db = JourneyAtlas.connect(databaseUrl); Statement st = db.createStatement()) {
            for (String sql : SCHEMA) st.execute(sql);
        }
    }

    private interface Work<T> {
        T run(Connection db) throws SQLException;
    }

    private <T> T with(Work<T> work) {
        Slot slot;
        try {
            slot = pool.take();
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            throw new IllegalStateException("interrupted while waiting for a connection", e);
        }
        try {
            if (slot.db == null) {
                slot.db = JourneyAtlas.connect(databaseUrl);
                // As in the engine: a plan made while the table is small is kept.
                try (Statement st = slot.db.createStatement()) {
                    st.execute("SET enable_seqscan = off");
                }
            }
            return work.run(slot.db);
        } catch (SQLException e) {
            closeQuietly(slot);
            throw new IllegalStateException(e);
        } finally {
            pool.add(slot);
        }
    }

    private static void closeQuietly(Slot slot) {
        try {
            if (slot.db != null) slot.db.close();
        } catch (SQLException e) {
            // It has failed already; the next use opens another.
        }
        slot.db = null;
    }

    /** A new token for a session, as it is now signed in: null when it is not. */
    String issue(String session, Instant signedInAt) {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        String token = Base64.getUrlEncoder().withoutPadding().encodeToString(bytes);
        long now = System.currentTimeMillis();
        return with(db -> {
            try (PreparedStatement ps = db.prepareStatement(ISSUE)) {
                ps.setLong(1, now);
                ps.setString(2, hash(token));
                ps.setString(3, session);
                if (signedInAt == null) ps.setNull(4, Types.BIGINT);
                else ps.setLong(4, signedInAt.toEpochMilli());
                ps.setLong(5, now + ttlMs);
                ps.executeUpdate();
                return token;
            }
        });
    }

    /** The session of a request's {@code Authorization: Bearer} token, or null without a valid one. */
    Caller identify(HttpServletRequest req) {
        Matcher bearer = BEARER.matcher(req.getHeader("Authorization") == null ? "" : req.getHeader("Authorization"));
        if (!bearer.matches()) return null;
        return with(db -> {
            try (PreparedStatement ps = db.prepareStatement(FIND)) {
                ps.setString(1, hash(bearer.group(1)));
                ps.setLong(2, System.currentTimeMillis());
                try (ResultSet rs = ps.executeQuery()) {
                    // The engine knows the session's user, from when it signed in.
                    return rs.next() ? new Caller(rs.getString(1), null) : null;
                }
            }
        });
    }

    private static String hash(String token) {
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256").digest(token.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    @Override
    public void close() {
        for (Slot slot : pool) closeQuietly(slot);
    }
}
