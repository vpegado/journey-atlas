package journeyatlas.engine;

import java.time.Instant;

/**
 * The session that acts, which a side effect can sign in or out. Either is saved with the step, or
 * not at all.
 */
public final class ActingSession {
    private Session now;
    private boolean signedIn;
    private boolean ended;

    ActingSession(Session session) {
        now = session;
    }

    /** The session, with what this side effect has done to it so far. */
    public synchronized Session current() {
        return now;
    }

    /**
     * Signs the session in, or in again. Throws ServiceException when it has another user, which fails
     * the side effect unless caught.
     *
     * @param user the person, by an id of the host's choosing: the one identify uses for them
     * @param level how strongly they signed in, in the host's own words; may be null
     */
    public synchronized void signIn(String user, String level) {
        checkUser(user);
        if (ended) throw new ServiceException("the session has ended");
        if (now.user() != null && !now.user().equals(user)) throw new ServiceException("the session has another user");
        // In milliseconds, as it is stored.
        now = new Session(now.id(), user, Instant.ofEpochMilli(System.currentTimeMillis()), level);
        signedIn = true;
    }

    /** Ends the session: its later requests are refused, and its open change streams end. */
    public synchronized void signOut() {
        ended = true;
    }

    static void checkUser(String user) {
        if (user == null || user.isEmpty()) throw new IllegalArgumentException("signing in needs a user id");
    }

    /** What to save, or null when nothing changed. */
    synchronized Store.SessionChange change() {
        return signedIn || ended ? new Store.SessionChange(now, signedIn, ended) : null;
    }
}
