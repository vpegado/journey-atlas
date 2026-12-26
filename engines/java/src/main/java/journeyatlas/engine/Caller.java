package journeyatlas.engine;

/**
 * Who a request comes from, as the host's identify function found it.
 *
 * @param session the session's id: any text but "system". Never the token that proves it, since history shows it
 * @param user the person signed in, by an id of the host's choosing; null while the session is anonymous
 * @param key what decides which version of a journey they start on while a candidate is released gradually, such as
 *     a device's id; null for their user, or their session while it is anonymous
 */
public record Caller(String session, String user, String key) {
    public Caller(String session, String user) {
        this(session, user, null);
    }

    public Caller {
        if (session == null || session.isEmpty() || session.equals("system")) {
            throw new IllegalArgumentException("a caller needs a session id, which cannot be \"system\"");
        }
        if (user != null && user.isEmpty()) throw new IllegalArgumentException("a caller's user is an id or null");
    }
}
