package journeyatlas.engine;

/**
 * Who a request comes from, as the host's identify function found it.
 *
 * @param session the session's id: any text but "system". Never the token that proves it, since history shows it
 * @param user the person signed in, by an id of the host's choosing; null while the session is anonymous
 */
public record Caller(String session, String user) {
    public Caller {
        if (session == null || session.isEmpty() || session.equals("system")) {
            throw new IllegalArgumentException("a caller needs a session id, which cannot be \"system\"");
        }
        if (user != null && user.isEmpty()) throw new IllegalArgumentException("a caller's user is an id or null");
    }
}
