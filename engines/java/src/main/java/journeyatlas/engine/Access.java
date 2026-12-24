package journeyatlas.engine;

/** What an access rule decides on: what is asked, who asks, with the user their session has, and the instance. */
public record Access(Action action, Caller caller, Target instance) {
    public enum Action {
        /** The step, its history and its changes. */
        READ,
        /** An event. */
        FIRE
    }

    /** An instance, with the session it belongs to and that session's user; null for none. */
    public record Target(String journey, String id, String session, String user) {}

    /** The default rule: an instance is for its own session, and for its user in any session. */
    public static boolean own(Access a) {
        return a.caller().session().equals(a.instance().session())
                || (a.caller().user() != null && a.caller().user().equals(a.instance().user()));
    }
}
